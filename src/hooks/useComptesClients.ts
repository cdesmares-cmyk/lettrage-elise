// Données agrégées clients — lit depuis AppDataContext (chargé une fois au démarrage)
import { useState, useMemo, useRef, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import { useAppData } from '../contexts/AppDataContext'
import toast from 'react-hot-toast'
import type { CompteClient, GroupeNebuleuse, KpisCompteClient, StatutJuridique } from '../types/client'

// Échappe les caractères spéciaux PostgreSQL ILIKE (%  _  \)
function escapeIlike(s: string): string {
  return s.replace(/[\\%_]/g, '\\$&')
}

export function useComptesClients() {
  const { clients: raw, facturesActives, chargement, enRafraichissement, rafraichir, mettreAJourClientLocal } = useAppData()
  const [recherche, setRechercheState] = useState('')
  // Codes clients trouvés côté serveur (factures soldées hors cache)
  const [codesFallback, setCodesFallback] = useState<Set<string>>(new Set())
  const [chargementServeur, setChargementServeur] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Compteur de version pour ignorer les réponses périmées (frappe rapide)
  const searchVersionRef = useRef(0)

  const rechercherServeur = useCallback(async (terme: string) => {
    if (terme.length < 2) { setCodesFallback(new Set()); return }
    const version = ++searchVersionRef.current
    setChargementServeur(true)
    try {
      const escaped = escapeIlike(terme)
      const [{ data: dataFact }, { data: dataContacts }] = await Promise.all([
        supabase
          .from('factures')
          .select('code_client')
          .ilike('numero_piece', `%${escaped}%`)
          .limit(200),
        supabase
          .from('contacts_client')
          .select('code_client')
          .or(`email.ilike.%${escaped}%,nom.ilike.%${escaped}%,prenom.ilike.%${escaped}%`)
          .limit(200),
      ])
      if (version !== searchVersionRef.current) return
      const codes = new Set<string>()
      for (const r of (dataFact ?? []) as { code_client: string }[]) codes.add(r.code_client)
      for (const r of (dataContacts ?? []) as { code_client: string }[]) codes.add(r.code_client)
      setCodesFallback(codes)
    } catch {
      if (version !== searchVersionRef.current) return
      setCodesFallback(new Set())
    } finally {
      if (version === searchVersionRef.current) setChargementServeur(false)
    }
  }, [])

  function setRecherche(terme: string) {
    setRechercheState(terme)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (terme.length < 2) { setCodesFallback(new Set()); return }
    debounceRef.current = setTimeout(() => rechercherServeur(terme), 350)
  }

  const clients = useMemo((): CompteClient[] => {
    if (!recherche.trim()) return raw
    const q = recherche.toLowerCase()
    // Cache local d'abord
    const codesAvecFacture = new Set(
      facturesActives
        .filter(f => f.numero_piece.toLowerCase().includes(q))
        .map(f => f.code_client)
    )
    // Union avec les codes trouvés côté serveur (factures soldées)
    for (const code of codesFallback) codesAvecFacture.add(code)

    return raw.filter(c =>
      c.code_dso.toLowerCase().includes(q) ||
      c.nom.toLowerCase().includes(q) ||
      (c.plateforme ?? '').toLowerCase().includes(q) ||
      (c.code_groupement ?? '').toLowerCase().includes(q) ||
      codesAvecFacture.has(c.code_dso)
    )
  }, [raw, recherche, facturesActives, codesFallback])

  const kpis = useMemo((): KpisCompteClient => {
    const credits = facturesActives.filter(f => f.reste_du > 0.005)
    const debits  = facturesActives.filter(f => f.reste_du < -0.005)
    return {
      nbClientsActifs: clients.filter(c => c.encours_total > 0).length,
      encoursSommeNette: facturesActives.reduce((s, f) => s + f.reste_du, 0),
      encoursTotalTtc: credits.reduce((s, f) => s + f.reste_du, 0),
      encoursTotalAvoirs: debits.reduce((s, f) => s + Math.abs(f.reste_du), 0),
      nbFacturesAttente: credits.length,
      nbAvoirsCredits: credits.filter(f => f.est_avoir).length,
    }
  }, [clients, facturesActives])

  const nebuleuse = useMemo((): GroupeNebuleuse[] => {
    // Uniquement les clients avec un code_groupement explicite
    const groups = new Map<string, CompteClient[]>()
    for (const c of raw) {
      if (!c.code_groupement) continue
      if (!groups.has(c.code_groupement)) groups.set(c.code_groupement, [])
      groups.get(c.code_groupement)!.push(c)
    }
    return Array.from(groups.entries())
      .map(([key, cls]) => {
        const sorted = [...cls].sort((a, b) =>
          (b.derniere_emission ?? '').localeCompare(a.derniere_emission ?? '')
        )
        return {
          groupe_key: key,
          nom_groupe: sorted[0].nom,
          codes_clients: cls.map(c => c.code_dso),
          nb_clients: cls.length,
          nb_factures: cls.reduce((s, c) => s + c.nb_factures_total, 0),
          nb_impayees: cls.reduce((s, c) => s + c.nb_impayees, 0),
          encours_total: cls.reduce((s, c) => s + c.encours_total, 0),
          note_risque: Math.max(...cls.map(c => c.note_risque)),
          clients: cls,
        }
      })
      .filter(g => g.nb_clients > 1)  // vrais groupes uniquement
      .sort((a, b) => b.encours_total - a.encours_total)
  }, [raw])

  const nebuleuseFiltered = useMemo((): GroupeNebuleuse[] => {
    if (!recherche.trim()) return nebuleuse
    const q = recherche.toLowerCase()
    const codesAvecFacture = new Set(
      facturesActives
        .filter(f => f.numero_piece.toLowerCase().includes(q))
        .map(f => f.code_client)
    )
    return nebuleuse.filter(g =>
      g.groupe_key.toLowerCase().includes(q) ||
      g.nom_groupe.toLowerCase().includes(q) ||
      g.clients.some(c =>
        c.code_dso.toLowerCase().includes(q) ||
        c.nom.toLowerCase().includes(q) ||
        codesAvecFacture.has(c.code_dso)
      )
    )
  }, [nebuleuse, recherche, facturesActives])

  async function sauvegarderOptions(codeDso: string, opts: {
    statut_juridique: StatutJuridique | null
    commercial: string | null
    commercial_id: string | null
    operateur: string | null
    plateforme: string | null
    code_groupement: string | null
    siret: string | null
    note_client?: string | null
    responsable_relance_id?: string | null
  }) {
    // Mise à jour locale immédiate — l'UI reflète le changement sans attendre Supabase
    mettreAJourClientLocal(codeDso, opts)
    toast.success('Informations enregistrées.')
    // Persist en arrière-plan
    const { error } = await supabase
      .from('clients')
      .update(opts as never)
      .eq('code_dso', codeDso)
    if (error) { toast.error(error.message); return false }
    return true
  }

  async function toggleASuivre(codeDso: string) {
    const client = raw.find(c => c.code_dso === codeDso)
    if (!client) return
    const nouvelleValeur = !client.a_suivre
    mettreAJourClientLocal(codeDso, { a_suivre: nouvelleValeur })
    await supabase.from('clients').update({ a_suivre: nouvelleValeur } as never).eq('code_dso', codeDso)
  }

  // Avoirs + sur-lettrages par client (reste_du < 0, hors _compte) — pour affichage solde net
  const creditParClient = useMemo(() => {
    const map = new Map<string, number>()
    for (const f of facturesActives) {
      if (f.reste_du >= 0 || f.numero_piece.startsWith('411_')) continue
      map.set(f.code_client, (map.get(f.code_client) ?? 0) + Math.abs(f.reste_du))
    }
    return map
  }, [facturesActives])

  // Nb pièces actives par client : abs(reste_du) > 0, hors _compte (avoirs inclus)
  const nbPiecesParClient = useMemo(() => {
    const map = new Map<string, number>()
    for (const f of facturesActives) {
      if (Math.abs(f.reste_du) <= 0.005 || f.numero_piece.startsWith('411_')) continue
      map.set(f.code_client, (map.get(f.code_client) ?? 0) + 1)
    }
    return map
  }, [facturesActives])

  return { clients, chargement, enRafraichissement, chargementServeur, recherche, setRecherche, kpis, nebuleuse: nebuleuseFiltered, rafraichir, sauvegarderOptions, toggleASuivre, creditParClient, nbPiecesParClient }
}
