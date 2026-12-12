// Hook d'import contacts — upsert (email+code_client) et désactivation (colonne delete)
import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { calculerHash, detecterMapping, parserCSV, parserXLSX } from '../lib/parseursImport'
import { CHAMPS_CONTACTS } from '../lib/champsImport'
import { photographier, executerSousFilet, verifierClesHomogenes } from '../lib/photoImport'
import type { LigneMapping, ResultatAnalyse, ResultatValidation, ResultatImport } from '../types/import'
import { useAuth } from '../contexts/AuthContext'

interface RowImportRef { id: string; cree_le: string }
interface RowImportId { id: string }
interface RowContact { id: string; email: string; code_client: string }

async function parserFichier(fichier: File) {
  const ext = fichier.name.split('.').pop()?.toLowerCase()
  if (ext === 'csv') return parserCSV(fichier)
  const r = await parserXLSX(fichier)
  return {
    colonnes: r.colonnes,
    lignes: r.lignes.map(l =>
      Object.fromEntries(Object.entries(l).map(([k, v]) => [k, String(v ?? '')])),
    ) as Record<string, string>[],
  }
}

function appliquerMapping(ligne: Record<string, string>, mapping: LigneMapping[]): Record<string, unknown> {
  const res: Record<string, unknown> = {}
  for (const m of mapping) {
    if (!m.champ_cible) continue
    const val = (ligne[m.colonne_source] ?? '').trim()
    res[m.champ_cible] = val || null
  }
  return res
}

function normaliserEmail(email: string): string {
  return email.trim().toLowerCase()
}

// Les cinq rôles que l'application connaît — ceux de l'écran de saisie.
//
// Le champ est du texte libre en base depuis la migration 040, « pour permettre
// des rôles personnalisés ». Mais rien n'a jamais été construit pour les
// exploiter : l'écran n'en propose pas, le badge du panneau Contacts retombe
// sur « Autre » quand il ne reconnaît pas, et la relance automatique n'en lit
// que deux. Dans les faits, c'est une énumération. L'import s'aligne dessus.
export const ROLES_CONNUS = ['comptabilite', 'relance', 'direction', 'terrain', 'autre'] as const

// Le rôle arrivait brut du fichier, sans le traitement appliqué à l'email.
// Une colonne « Relance » dans un classeur Excel devenait un rôle « Relance »
// en base, que la relance automatique ne reconnaissait pas. Au 2026-10-31,
// 100 % des contacts importés étaient dans ce cas, aucun contact saisi à la
// main ne l'était.
//
// On normalise sans traduire : « Comptabilité » devient « comptabilite », mais
// « Service compta » reste « service compta ». Rien n'est perdu, et ce qui
// n'est pas reconnu reste visible pour être rangé à la main.
function normaliserRole(role: string): string {
  return role.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
}

export function useImportContacts() {
  const [chargement, setChargement] = useState(false)
  const { utilisateur } = useAuth()

  async function analyserFichier(fichier: File): Promise<ResultatAnalyse> {
    const [hash, { colonnes, lignes }] = await Promise.all([
      calculerHash(fichier),
      parserFichier(fichier),
    ])
    const mapping = detecterMapping(colonnes, CHAMPS_CONTACTS).map((m, i) => ({
      ...m,
      exemple: String(lignes[0]?.[colonnes[i]] ?? ''),
    }))
    return { colonnes, apercu: lignes.slice(0, 5), mapping, hash }
  }

  async function preparerImport(
    fichier: File,
    mapping: LigneMapping[],
    hash: string,
  ): Promise<ResultatValidation> {
    const { data: d1 } = await supabase
      .from('imports')
      .select('id, cree_le')
      .eq('hash_fichier', hash)
      // Un import echoue ou annule n'a rien laisse en base : son fichier doit
      // pouvoir etre rejoue. Sans ce filtre, garder la ligne au lieu de
      // l'effacer (migration 197) bloquerait toute nouvelle tentative.
      .in('statut', ['en_cours', 'termine'])
      .maybeSingle()
    const dejaImporte = d1 as unknown as RowImportRef | null
    if (dejaImporte) {
      const d = new Date(dejaImporte.cree_le).toLocaleDateString('fr-FR')
      throw new Error(`Ce fichier a déjà été importé le ${d}.`)
    }

    const { lignes } = await parserFichier(fichier)

    const colEmail = mapping.find(m => m.champ_cible === 'email')?.colonne_source
    const colCode = mapping.find(m => m.champ_cible === 'code_client')?.colonne_source
    if (!colCode) throw new Error('La colonne Code client (pivot) doit être mappée.')
    if (!colEmail) throw new Error('La colonne Email doit être mappée.')

    const colNom = mapping.find(m => m.champ_cible === 'nom')?.colonne_source
    const colDelete = mapping.find(m => m.champ_cible === 'delete')?.colonne_source
    const colId = mapping.find(m => m.champ_cible === 'id_contact')?.colonne_source

    // ── ARRÊT TOTAL SI UN IDENTIFIANT APPARAÎT DEUX FOIS ──────────────────
    //
    // Depuis le 2026-12-12, `id_contact` n'est plus ignoré : quand il est
    // fourni, c'est lui qui désigne le contact à modifier, et non plus le
    // couple email + code client. C'est ce qui permet enfin de corriger une
    // adresse par un export-réimport, au lieu de créer un doublon.
    //
    // Le revers : une ligne dupliquée dans Excel pour créer un second contact,
    // dont on aurait oublié de vider la colonne identifiant, n'ajouterait pas
    // un contact — elle en écraserait un.
    //
    // Deux lignes portant le même identifiant n'ont AUCUN cas d'usage
    // légitime. On refuse donc le fichier entier plutôt que d'en deviner
    // l'intention : décision de Clément, et c'est la bonne — l'erreur devient
    // impossible au lieu de devenir visible.
    if (colId) {
      const vusId = new Map<string, number>()
      const collisions: string[] = []
      for (let idx = 0; idx < lignes.length; idx++) {
        const id = (lignes[idx][colId] ?? '').trim()
        if (!id) continue
        const premier = vusId.get(id)
        if (premier !== undefined) {
          collisions.push(`« ${id} » lignes ${premier + 2} et ${idx + 2}`)
        } else {
          vusId.set(id, idx)
        }
      }
      if (collisions.length) {
        // +2 sur l'index : l'en-tête occupe la ligne 1 du tableur, et les
        // humains comptent à partir de 1. C'est le numéro qu'ils liront dans
        // Excel en allant corriger.
        throw new Error(
          `Import interrompu — le même identifiant de contact apparaît plusieurs fois : `
          + `${collisions.slice(0, 5).join(' · ')}`
          + `${collisions.length > 5 ? ` et ${collisions.length - 5} autre(s)` : ''}. `
          + `Deux lignes ne peuvent pas désigner le même contact. `
          + `Videz la colonne « id_contact » des lignes que vous vouliez créer, puis recommencez.`
        )
      }
    }

    // Validation format + dédoublonnage intra-fichier (email+code_client)
    const vus = new Map<string, number>() // cle → index première occurrence
    const lignesValides: Record<string, string>[] = []
    const lignesErreur: { ligne: Record<string, string>; raison: string }[] = []
    const lignesDoublon = new Set<number>()

    for (let idx = 0; idx < lignes.length; idx++) {
      const l = lignes[idx]
      const email = normaliserEmail(l[colEmail] ?? '')
      const code = (l[colCode] ?? '').trim()
      const nom = colNom ? (l[colNom] ?? '').trim() : ''

      if (!email || !email.includes('@')) {
        lignesErreur.push({ ligne: l, raison: 'email invalide ou manquant' })
        continue
      }
      if (!code) {
        lignesErreur.push({ ligne: l, raison: 'code client manquant' })
        continue
      }
      if (!nom) {
        lignesErreur.push({ ligne: l, raison: 'nom manquant' })
        continue
      }

      const cle = `${email}|${code}`
      if (vus.has(cle)) {
        // Marque les deux occurrences comme doublons
        const premierIdx = vus.get(cle)!
        lignesDoublon.add(premierIdx)
        lignesDoublon.add(idx)
      } else {
        vus.set(cle, idx)
      }
    }

    // Retire les doublons intra-fichier
    for (let idx = 0; idx < lignes.length; idx++) {
      const l = lignes[idx]
      if (lignesDoublon.has(idx)) continue
      const email = normaliserEmail(l[colEmail] ?? '')
      const code = (l[colCode] ?? '').trim()
      const nom = colNom ? (l[colNom] ?? '').trim() : ''
      if (!email || !email.includes('@') || !code || !nom) continue
      lignesValides.push(l)
    }

    const nbDoublonsIntraFichier = lignesDoublon.size

    // Recherche des contacts existants en base (par email + code_client)
    const paires = lignesValides.map(l => ({
      email: normaliserEmail(l[colEmail] ?? ''),
      code_client: (l[colCode] ?? '').trim(),
    }))

    const emailsUniques = [...new Set(paires.map(p => p.email))]
    const existantsMap = new Map<string, string>() // "email|code" → id

    for (let i = 0; i < emailsUniques.length; i += 500) {
      const { data } = await supabase
        .from('contacts_client')
        .select('id, email, code_client')
        .in('email', emailsUniques.slice(i, i + 500))
      const rows = data as unknown as RowContact[] | null
      rows?.forEach(r => existantsMap.set(`${normaliserEmail(r.email)}|${r.code_client}`, r.id))
    }

    const lignesAInserer = lignesValides.map(l => appliquerMapping(l, mapping))
    const aSupprimer = colDelete
      ? lignesValides.filter(l => (l[colDelete] ?? '').trim().toLowerCase() === 'delete')
      : []
    const aNouveaux = lignesValides.filter(l => {
      const cle = `${normaliserEmail(l[colEmail] ?? '')}|${(l[colCode] ?? '').trim()}`
      return !existantsMap.has(cle) && !(colDelete && (l[colDelete] ?? '').toLowerCase() === 'delete')
    })
    const aMettreAJour = lignesValides.filter(l => {
      const cle = `${normaliserEmail(l[colEmail] ?? '')}|${(l[colCode] ?? '').trim()}`
      return existantsMap.has(cle) && !(colDelete && (l[colDelete] ?? '').toLowerCase() === 'delete')
    })

    // Aperçu sur les 10 premières lignes brutes (valides ET invalides) pour que l'utilisateur
    // voie exactement ce qui se passe ligne par ligne, avec la raison si erreur de format.
    const apercu = lignes.slice(0, 10).map((l, idx) => {
      const email = normaliserEmail(l[colEmail] ?? '')
      const code = (l[colCode] ?? '').trim()
      const nom = colNom ? (l[colNom] ?? '').trim() : ''

      if (!email || !email.includes('@'))
        return { donnees: l, statut: 'invalide' as const, cle_pivot: email || '—', message: 'email invalide ou manquant' }
      if (!code)
        return { donnees: l, statut: 'invalide' as const, cle_pivot: email, message: 'code client manquant' }
      if (!nom)
        return { donnees: l, statut: 'invalide' as const, cle_pivot: email, message: 'nom manquant' }
      if (lignesDoublon.has(idx))
        return { donnees: l, statut: 'doublon' as const, cle_pivot: email }

      const cle = `${email}|${code}`
      const estSuppression = colDelete && (l[colDelete] ?? '').toLowerCase() === 'delete'
      if (estSuppression)
        return { donnees: l, statut: 'modification' as const, cle_pivot: email, message: 'sera désactivé' }
      if (existantsMap.has(cle))
        return { donnees: l, statut: 'modification' as const, cle_pivot: email }
      return { donnees: l, statut: 'nouveau' as const, cle_pivot: email }
    })

    // Valeurs de rôle hors liste, comptées avant l'écriture. On conserve
    // l'orthographe du fichier : c'est elle qu'il faut corriger à la source.
    const roleParValeur = new Map<string, number>()
    const colRole = mapping.find(m => m.champ_cible === 'role_contact')?.colonne_source
    if (colRole) {
      for (const l of lignesValides) {
        const brut = (l[colRole] ?? '').trim()
        if (!brut) continue
        if ((ROLES_CONNUS as readonly string[]).includes(normaliserRole(brut))) continue
        roleParValeur.set(brut, (roleParValeur.get(brut) ?? 0) + 1)
      }
    }

    return {
      lignes_a_inserer: lignesAInserer,
      apercu,
      roles_non_reconnus: [...roleParValeur.entries()]
        .map(([valeur, nb]) => ({ valeur, nb }))
        .sort((a, b) => b.nb - a.nb),
      nb_total: lignesValides.length,
      nb_nouvelles: aNouveaux.length,
      nb_doublons: aMettreAJour.length,
      nb_invalides: lignesErreur.length + nbDoublonsIntraFichier + aSupprimer.length,
      hash,
      nom_fichier: fichier.name,
    }
  }

  async function executerImport(resultat: ResultatValidation): Promise<ResultatImport> {
    setChargement(true)
    try {
      const { data: d2, error: errImport } = await supabase
        .from('imports')
        .insert({
          type: 'import_contacts' as const,
          nom_fichier: resultat.nom_fichier,
          hash_fichier: resultat.hash,
          nb_lignes_total: resultat.nb_total,
          nb_lignes_inserees: resultat.nb_nouvelles + resultat.nb_doublons,
          nb_lignes_doublons: 0,
          cree_par: utilisateur?.id ?? null,
          // Voir migration 197 : un import garde sa ligne même s'il échoue.
          statut: 'en_cours' as const,
        } as never)
        .select('id')
        .single()
      if (errImport) throw errImport
      const importRec = d2 as unknown as RowImportId | null
      if (!importRec) throw new Error('Enregistrement d\'import non créé.')

      return await executerSousFilet(importRec.id, async () => {
        // Séparer les lignes à supprimer (actif = false) des lignes à upsert
        const aSupprimer = resultat.lignes_a_inserer.filter(
          l => String(l['delete'] ?? '').toLowerCase() === 'delete'
        )
        const aUpsert = resultat.lignes_a_inserer.filter(
          l => String(l['delete'] ?? '').toLowerCase() !== 'delete'
        )

        // ── LA PHOTO, AVANT LA MOINDRE ÉCRITURE ──────────────────────────
        //
        // C'est le seul import qui SUPPRIME des lignes, et une suppression ne
        // se devine pas : sans photo, un contact effacé par la colonne
        // « delete » ne pourrait jamais être recréé. Il est archivé en
        // 'supprimee', ce qui autorise l'annulation à le réinsérer tel quel.
        //
        // Les lignes upsertées sont archivées en 'ecrasee'. On envoie toutes
        // les clés : la fonction SQL ne retient que celles qui existent déjà
        // et ignore les créations, qui se défont par leur import_id.
        //
        // L'email est mis en minuscules des deux côtés — ici comme dans
        // l'upsert plus bas. Une clé qui ne correspondrait pas à la ligne
        // réelle produirait une photo vide, donc un faux filet.
        const cle = (l: Record<string, unknown>) => ({
          email:       String(l['email'] ?? '').toLowerCase().trim(),
          code_client: String(l['code_client'] ?? ''),
        })

        await photographier(
          importRec.id, 'contacts_client',
          aSupprimer.filter(l => l['email'] && l['code_client']).map(cle),
          'supprimee',
        )
        await photographier(
          importRec.id, 'contacts_client',
          aUpsert.filter(l => l['email'] && l['code_client']).map(cle),
        )

        // Supprimer les contacts marqués delete
        for (const l of aSupprimer) {
          if (!l['email'] || !l['code_client']) continue
          await supabase
            .from('contacts_client')
            .delete()
            .eq('email', String(l['email']).toLowerCase())
            .eq('code_client', String(l['code_client']))
        }

        // ── LES LIGNES QUI PORTENT UN IDENTIFIANT SE MODIFIENT PAR LUI ─────
        //
        // L'export écrit une colonne `id_contact` que l'import jetait
        // (`delete r['id_contact']`). La clé restait donc le couple
        // email + code client : corriger une adresse dans le fichier exporté
        // créait un SECOND contact, et l'ancien, fautif, restait actif — les
        // relances partaient aux deux. Reproduit le 2026-12-12.
        //
        // Avec l'identifiant, l'email redevient une donnée modifiable comme
        // une autre. Le risque de la ligne dupliquée dans Excel est traité en
        // amont, dans preparerImport : deux fois le même identifiant arrête
        // l'import entier.
        //
        // UN IDENTIFIANT MAL FORMÉ NE FAIT RIEN ÉCHOUER. Une cellule qui ne
        // contient pas un UUID est ignorée, et la ligne retombe sur l'ancien
        // comportement. Un fichier bricolé à la main ne doit pas bloquer un
        // import par ailleurs valide.
        const estUuid = (v: unknown) =>
          typeof v === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.trim())

        const parId = aUpsert.filter(l => estUuid(l['id_contact']))
        const parEmail = aUpsert.filter(l => !estUuid(l['id_contact']))

        if (parId.length) {
          await photographier(
            importRec.id, 'contacts_client',
            parId.map(l => ({ id: String(l['id_contact']).trim() })),
          )
        }

        for (const l of parId) {
          const r = { ...l } as Record<string, unknown>
          const id = String(r['id_contact']).trim()
          delete r['id_contact']
          delete r['delete']
          if (r['email']) r['email'] = String(r['email']).toLowerCase().trim()
          const role = normaliserRole(String(r['role_contact'] ?? ''))
          r['role_contact'] = (ROLES_CONNUS as readonly string[]).includes(role) ? role : 'autre'
          r['import_id'] = importRec!.id
          const { error } = await supabase
            .from('contacts_client')
            .update(r as never)
            .eq('id', id)
          if (error) throw error
        }

        // Upsert par lots de 500 (ON CONFLICT sur email+code_client)
        for (let i = 0; i < parEmail.length; i += 500) {
          const lot = parEmail.slice(i, i + 500).map(row => {
            const r = { ...row } as Record<string, unknown>
            // Normaliser email, retirer champ delete
            if (r['email']) r['email'] = String(r['email']).toLowerCase().trim()
            delete r['delete']
            delete r['id_contact']
            // Normalisation puis rangement dans la liste fermée. Une valeur
            // hors liste devient « autre », comme une valeur vide : on ne
            // rejette jamais la ligne pour une étiquette mal écrite, le contact
            // vaut bien plus que son rôle. Ce qui a été rangé est signalé à
            // l'écran de validation, avant l'écriture.
            const role = normaliserRole(String(r['role_contact'] ?? ''))
            r['role_contact'] = (ROLES_CONNUS as readonly string[]).includes(role) ? role : 'autre'
            r['import_id'] = importRec!.id
            return r
          })
          verifierClesHomogenes(lot, 'Import de contacts')
          const { error } = await supabase
            .from('contacts_client')
            .upsert(lot as never, { onConflict: 'organisation_id,email,code_client', ignoreDuplicates: false })
          if (error) throw error
        }

        return { import_id: importRec.id, nb_inserees: resultat.nb_nouvelles + resultat.nb_doublons }
      })
    } finally {
      setChargement(false)
    }
  }

  return { analyserFichier, preparerImport, executerImport, chargement }
}
