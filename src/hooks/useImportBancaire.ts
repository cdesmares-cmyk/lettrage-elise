// Hook d'import des relevés bancaires CSV (section 5.1 du CDC)
import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { calculerHash, detecterMapping, parseDate, parseNombre, parserCSV, parserXLSX } from '../lib/parseursImport'
import { CHAMPS_BANCAIRES } from '../lib/champsImport'
import { executerSousFilet } from '../lib/photoImport'

async function parserFichier(fichier: File) {
  const ext = fichier.name.split('.').pop()?.toLowerCase()
  return ext === 'csv' ? parserCSV(fichier) : parserXLSX(fichier).then(r => ({
    colonnes: r.colonnes,
    lignes: r.lignes.map(l =>
      Object.fromEntries(Object.entries(l).map(([k, v]) => [k, String(v ?? '')])),
    ) as Record<string, string>[],
  }))
}
import type { LigneMapping, ResultatAnalyse, ResultatValidation, ResultatImport } from '../types/import'
import { useAuth } from '../contexts/AuthContext'

// Types locaux pour contourner les limitations d'inférence Supabase avec TS6
interface RowImportRef { id: string; cree_le: string }
interface RowIdOperation { id_operation: string }
interface RowImportId { id: string }

function appliquerMapping(
  ligne: Record<string, string>,
  mapping: LigneMapping[]
): Record<string, unknown> {
  const res: Record<string, unknown> = {}
  for (const m of mapping) {
    if (!m.champ_cible) continue
    const val = ligne[m.colonne_source]
    if (m.champ_cible === 'debit' || m.champ_cible === 'credit') {
      res[m.champ_cible] = parseNombre(val)
    } else if (m.champ_cible === 'date_operation') {
      res[m.champ_cible] = parseDate(val)
    } else {
      res[m.champ_cible] = val || null
    }
  }
  return res
}

export function useImportBancaire() {
  const [chargement, setChargement] = useState(false)
  const { utilisateur } = useAuth()

  // Étape 2→3 : lit les en-têtes et 5 premières lignes, détecte le mapping automatique
  async function analyserFichier(fichier: File): Promise<ResultatAnalyse> {
    const [hash, { colonnes, lignes }] = await Promise.all([
      calculerHash(fichier),
      parserFichier(fichier),
    ])
    const mapping = detecterMapping(colonnes, CHAMPS_BANCAIRES).map((m, i) => ({
      ...m,
      exemple: String(lignes[0]?.[colonnes[i]] ?? ''),
    }))
    return { colonnes, apercu: lignes.slice(0, 5), mapping, hash }
  }

  // Étape 3→4 : applique le mapping, vérifie les doublons pivot en base
  async function preparerImport(
    fichier: File,
    mapping: LigneMapping[],
    hash: string
  ): Promise<ResultatValidation> {
    // Anti-replay au niveau fichier (hash unique)
    const { data: d1 } = await supabase
      .from('imports')
      .select('id, cree_le')
      .eq('hash_fichier', hash)
      // Un import echoue ou annule n'a rien laisse en base : son fichier doit
      // pouvoir etre rejoue. Sans ce filtre, garder la ligne au lieu de
      // l'effacer (migration 197) bloquerait toute nouvelle tentative.
      .in('statut', ['en_cours', 'termine'])
      .maybeSingle()
    const dejaimporte = d1 as unknown as RowImportRef | null
    if (dejaimporte) {
      const d = new Date(dejaimporte.cree_le).toLocaleDateString('fr-FR')
      throw new Error(`Ce fichier a déjà été importé le ${d}.`)
    }

    const { lignes } = await parserCSV(fichier)
    const colPivot   = mapping.find(m => m.champ_cible === 'id_operation')?.colonne_source
    const colDate    = mapping.find(m => m.champ_cible === 'date_operation')?.colonne_source
    const colLibelle = mapping.find(m => m.champ_cible === 'libelle')?.colonne_source
    const colRef     = mapping.find(m => m.champ_cible === 'detail')?.colonne_source
    if (!colPivot) throw new Error('La colonne N° Opération (pivot) doit être mappée.')

    // Clé d'unicité : pivot réel si présent et non tronqué par Excel, sinon clé synthétique
    // Couvre les remises CHQ/LCR sans numéro d'opération, et les exports Excel qui convertissent
    // les longues références en notation scientifique (ex. 2,6225E+14).
    function cleEffective(ligne: Record<string, string>): string {
      const pivot = (ligne[colPivot as string] ?? '').trim()
      const pivotTronque = /^-?\d+[,.]?\d*[Ee][+\-]?\d+$/.test(pivot)
      if (pivot && !pivotTronque) return pivot
      const d  = (ligne[colDate    ?? ''] ?? '').trim()
      const lb = (ligne[colLibelle ?? ''] ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
      const rf = (ligne[colRef     ?? ''] ?? '').trim()
      if (!pivotTronque) return `SYNTH|${d}|${lb}|${rf}`
      // Pivot tronqué par Excel (notation scientifique) : empreinte de toute la ligne.
      // Le montant seul ne suffit pas si deux opérations du même batch ont le même montant.
      // \x1F = ASCII Unit Separator, valide en PostgreSQL text, absent des données bancaires.
      return `HASH|${Object.values(ligne).join('\x1F')}`
    }

    const toutesLesCles = [...new Set(lignes.map(l => cleEffective(l)))]

    // Vérification par lots de 500 (limite URL Supabase)
    const existantes = new Set<string>()
    for (let i = 0; i < toutesLesCles.length; i += 500) {
      const { data: d2 } = await supabase
        .from('lignes_bancaires')
        .select('id_operation')
        .in('id_operation', toutesLesCles.slice(i, i + 500))
      const rows = d2 as unknown as RowIdOperation[] | null
      rows?.forEach(r => existantes.add(r.id_operation))
    }

    // Doublons vs base de données
    const lignesEnBase = lignes.filter(l => existantes.has(cleEffective(l)))
    const candidats    = lignes.filter(l => !existantes.has(cleEffective(l)))

    // Doublons intra-fichier : même clé en double dans le fichier
    const vuesDansFichier = new Set<string>()
    const nouvelles: typeof lignes = []
    const doublonsIntraFichier: typeof lignes = []
    for (const l of candidats) {
      const cle = cleEffective(l)
      if (vuesDansFichier.has(cle)) { doublonsIntraFichier.push(l) }
      else { vuesDansFichier.add(cle); nouvelles.push(l) }
    }

    // Aperçu avec détection de doublon en ordre de lecture
    const vuesApercu = new Set<string>()
    const apercu = lignes.slice(0, 10).map(l => {
      const cle = cleEffective(l)
      const estDoublon = existantes.has(cle) || vuesApercu.has(cle)
      vuesApercu.add(cle)
      return { donnees: l, statut: estDoublon ? 'doublon' as const : 'nouveau' as const, cle_pivot: cle }
    })

    const totalCreditFichier = Math.round(
      lignes.reduce((s, l) => {
        const m = appliquerMapping(l, mapping)
        return s + (typeof m['credit'] === 'number' && m['credit'] > 0 ? m['credit'] : 0)
      }, 0) * 100
    ) / 100

    return {
      lignes_doublons: [...lignesEnBase, ...doublonsIntraFichier],
      // id_operation = toujours cleEffective : gère les 3 cas (pivot normal, vide, scientifique)
      lignes_a_inserer: nouvelles.map(l => {
        const mapped = appliquerMapping(l, mapping)
        mapped['id_operation'] = cleEffective(l)
        return mapped
      }),
      apercu,
      nb_total: lignes.length,
      nb_nouvelles: nouvelles.length,
      nb_doublons: (lignes.length - candidats.length) + doublonsIntraFichier.length,
      total_credit_fichier: totalCreditFichier,
      hash,
      nom_fichier: fichier.name,
    }
  }

  // Étape 4→succès : insère l'enregistrement d'import puis les lignes bancaires
  async function executerImport(resultat: ResultatValidation): Promise<ResultatImport> {
    setChargement(true)
    try {
      const { data: d3, error: errImport } = await supabase
        .from('imports')
        .insert({
          type: 'csv_bancaire' as const,
          nom_fichier: resultat.nom_fichier,
          hash_fichier: resultat.hash,
          nb_lignes_total: resultat.nb_total,
          nb_lignes_inserees: resultat.nb_nouvelles,
          nb_lignes_doublons: resultat.nb_doublons,
          cree_par: utilisateur?.id ?? null,
          // Voir migration 197 : un import garde sa ligne même s'il échoue.
          statut: 'en_cours' as const,
        } as never)
        .select('id')
        .single()
      if (errImport) throw errImport
      const importRec = d3 as unknown as RowImportId | null
      if (!importRec) throw new Error('Enregistrement d\'import non créé.')

      // AUCUNE PHOTO ICI, et c'est voulu. Cet import n'écrit que des lignes
      // neuves, toutes tamponnées de son import_id : leur état d'avant est
      // l'absence, et défaire une création c'est simplement la supprimer.
      // Archiver quoi que ce soit coûterait du volume pour une information
      // que le tampon donne déjà.
      return await executerSousFilet(importRec.id, async () => {
        for (let i = 0; i < resultat.lignes_a_inserer.length; i += 500) {
          const lot = resultat.lignes_a_inserer.slice(i, i + 500).map(l => ({
            ...l,
            import_id: importRec.id,
          }))
          // `as never` car les lignes sont validées par le mapping — TS6 ne peut pas inférer ici
          const { error } = await supabase.from('lignes_bancaires').insert(lot as never)
          if (error) throw error
        }

        return { import_id: importRec.id, nb_inserees: resultat.nb_nouvelles }
      })
    } finally {
      setChargement(false)
    }
  }

  return { analyserFichier, preparerImport, executerImport, chargement }
}
