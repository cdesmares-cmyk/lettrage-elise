// Onglet 3 — Compte Client : vue clients / nébuleuse / factures avec drill-down (Sprint 3)
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { IcDownload, IcSearch, IcNetwork, IcUser, IcFileText, IcEdit, IcLoader } from '../components/Icones'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { useComptesClients } from '../hooks/useComptesClients'
import { useAppData } from '../contexts/AppDataContext'
import { useRelances } from '../hooks/useRelances'
import { useFacturesClient } from '../hooks/useFacturesClient'
import { useCommentairesFactures } from '../hooks/useCommentairesFactures'
import { BarreKpis } from '../components/compte-client/BarreKpis'
import { TableComptesClients } from '../components/compte-client/TableComptesClients'
import { TableNebuleuse } from '../components/compte-client/TableNebuleuse'
import { TableFacturesFlat } from '../components/compte-client/TableFacturesFlat'
import { PanneauOptions } from '../components/compte-client/PanneauOptions'
import { BarreFiltrePilotage } from '../components/compte-client/BarreFiltrePilotage'
import { useFiltrePilotage } from '../hooks/useFiltrePilotage'
import { clientCorrespond, codesAvecFactureDansPlage, CLES_FILTRE } from '../lib/pilotageRelances'
import { useDerniersEchanges } from '../hooks/useDerniersEchanges'
import { PanneauCommentaireFacture } from '../components/compte-client/PanneauCommentaireFacture'
import { ModalCompensation } from '../components/compte-client/ModalCompensation'
import { ModalCorrectionClient } from '../components/compte-client/ModalCorrectionClient'
import { ModalHistorique } from '../components/compte-client/ModalHistorique'
import { ModalExport } from '../components/compte-client/ModalExport'
import { ModalExportNebuleuse } from '../components/compte-client/ModalExportNebuleuse'
import { ModalCompositionRelance } from '../components/relances/ModalCompositionRelance'
import { ModalRelanceMasse } from '../components/relances/ModalRelanceMasse'
import { useGmailAuth } from '../hooks/useGmailAuth'
import { useOutlookAuth } from '../hooks/useOutlookAuth'
import { useAlertesScore } from '../hooks/useAlertesScore'
import toast from 'react-hot-toast'
import { exporterXls } from '../lib/exportXls'
import { ancienneteRelance } from '../lib/pilotageRelances'
import { supabase } from '../lib/supabase'
import type { CompteClient, FactureDetail, VueMode } from '../types/client'
import { OngletsGlissants } from '../components/ui/OngletsGlissants'

const VUES: { val: VueMode; label: string; icon: React.ReactNode }[] = [
  { val: 'nebuleuse', label: 'Nébuleuse', icon: <IcNetwork size={13} /> },
  { val: 'clients', label: 'Comptes client', icon: <IcUser size={13} /> },
  { val: 'factures', label: 'Factures', icon: <IcFileText size={13} /> },
  { val: 'fil_du_jour', label: 'Fil du jour', icon: <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg> },
]

export function PageCompteClient() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [vue, setVue] = useState<VueMode>('clients')
  const [clientOptionsDso, setClientOptionsDso] = useState<string | null>(null)
  const [panneauOngletInitial, setPanneauOngletInitial] = useState<'infos' | 'contacts' | 'relances' | 'bodacc' | 'commentaires'>('infos')
  const [facCommentaireOngletInitial, setFacCommentaireOngletInitial] = useState<'infos' | 'equipe' | 'commentaires'>('infos')
  const [clientRelance, setClientRelance] = useState<CompteClient | null>(null)
  /** Le client vers le panneau duquel REVENIR si la relance est abandonnee.
   *  Pose uniquement quand la relance a ete ouverte DEPUIS ce panneau : une
   *  relance lancee depuis une ligne de liste n'a aucun panneau d'ou elle
   *  viendrait, et en ouvrir un a la fermeture serait une surprise. */
  const [retourOptionsDso, setRetourOptionsDso] = useState<string | null>(null)
  const [clientCorrection, setClientCorrection] = useState<CompteClient | null>(null)
  const gmailAuth    = useGmailAuth()
  const outlookAuth  = useOutlookAuth()
  const messagerie   = gmailAuth.estConnecte ? gmailAuth : outlookAuth
  const [facHistorique, setFacHistorique] = useState<FactureDetail | null>(null)
  const [facCommentaire, setFacCommentaire] = useState<FactureDetail | null>(null)
  const [clientCompensationDso, setClientCompensationDso] = useState<string | null>(null)
  const [exportOuvert, setExportOuvert] = useState(false)
  const [exportNebOuvert, setExportNebOuvert] = useState(false)
  const [modeSelection, setModeSelection] = useState(false)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [relanceMasseOuverte, setRelanceMasseOuverte] = useState(false)
  const [exportSelectionEnCours, setExportSelectionEnCours] = useState(false)
  // Les dates vivent dans le filtre de pilotage, pour n'avoir qu'un seul
  // selecteur de plage sur l'ecran. Voir useFiltrePilotage plus bas.

  const [inputRecherche, setInputRecherche] = useState('')
  const [rechercheEnAttente, setRechercheEnAttente] = useState(false)
  const rechercheDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [filtreCommercial, setFiltreCommercial] = useState('')
  // A QUEL TITRE la personne choisie est rattachee au client. Sans ce
  // commutateur, l'etiquette « Tous les utilisateurs » deviendrait fausse en
  // silence des qu'un client porte deux titulaires : la liste n'en montrerait
  // qu'un sans dire lequel.
  const [filtreTitre, setFiltreTitre] = useState<'tous' | 'commercial' | 'relance'>('tous')
  const [utilisateurs, setUtilisateurs] = useState<{ id: string; nom: string; prenom: string; role: string }[]>([])

  useEffect(() => {
    supabase
      .from('utilisateurs')
      .select('id, prenom, nom, role')
      .not('role', 'in', '(externe,superadmin)')
      // Comptes desactives exclus de la liste de choix (migration 221).
      .eq('actif', true)
      .order('nom')
      .then(({ data }) => {
        setUtilisateurs((data as { id: string; prenom: string; nom: string; role: string }[] | null) ?? [])
      })
  }, [])

  const { facturesActives } = useAppData()
  const comptes = useComptesClients()
  const { alertes: alertesScore, dateCalcul: dateCalculScores, clientsEnAttente } = useAlertesScore()
  const { profil } = useAuth()
  const { filtre, setFiltre, reinitialiser: reinitialiserFiltre } = useFiltrePilotage(profil?.organisation_id)
  const factureDateDebut = filtre.dateEmissionDebut
  const factureDateFin   = filtre.dateEmissionFin

  // Pré-filtre depuis URL : /compte-client?client=CODE_DSO (ouvert depuis la modale lettrage)
  useEffect(() => {
    const clientParam = searchParams.get('client')
    if (!clientParam) return
    setVue('clients')
    setInputRecherche(clientParam)
    comptes.setRecherche(clientParam)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function handleRechercheChange(valeur: string) {
    setInputRecherche(valeur)
    setRechercheEnAttente(true)
    if (rechercheDebounceRef.current) clearTimeout(rechercheDebounceRef.current)
    rechercheDebounceRef.current = setTimeout(() => {
      comptes.setRecherche(valeur)
      setRechercheEnAttente(false)
    }, 1000)
  }

  // Tous les utilisateurs actifs hors externe/superadmin (déjà filtrés côté query)
  const commerciauxActifs = utilisateurs

  // Réinitialise le filtre si l'utilisateur sélectionné n'existe plus dans la liste
  useEffect(() => {
    if (!filtreCommercial) return
    if (!utilisateurs.find(u => u.id === filtreCommercial)) setFiltreCommercial('')
  }, [utilisateurs, filtreCommercial])

  const clientsParCommercial = useMemo(() => {
    if (!filtreCommercial) return comptes.clients
    const u = utilisateurs.find(x => x.id === filtreCommercial)
    if (!u) return comptes.clients
    const fullName = u.prenom ? `${u.nom} ${u.prenom}` : u.nom
    // Le repli sur le texte ne vaut QUE pour le commercial : lui seul porte un
    // jumeau texte, herite de la migration 117. Le responsable relance est un
    // lien et rien d'autre, donc aucune comparaison de nom ici.
    const estCommercial = (c: CompteClient) =>
      (c.commercial_id && c.commercial_id === u.id) ||
      (!c.commercial_id && (c.commercial === fullName || c.commercial === u.nom))
    const estResponsable = (c: CompteClient) =>
      c.responsable_relance_id === u.id
    return comptes.clients.filter(c => {
      if (filtreTitre === 'commercial') return estCommercial(c)
      if (filtreTitre === 'relance')    return estResponsable(c)
      return estCommercial(c) || estResponsable(c)
    })
  }, [comptes.clients, filtreCommercial, filtreTitre, utilisateurs])

  const alertesSignal = useMemo(
    () => new Map(alertesScore.map(a => [a.code_client, a])),
    [alertesScore]
  )

  // Fil du jour : top 25 clients triés par score_fil_du_jour > 0
  const clientsFilDuJour = useMemo(() => {
    if (!alertesScore.length) return []
    const scoreMap = new Map(alertesScore.map(a => [a.code_client, a.score_fil_du_jour]))
    return comptes.clients
      .filter(c => (scoreMap.get(c.code_dso) ?? 0) > 0)
      .filter(c => !c.statut_juridique || c.statut_juridique === 'cloture')
      .sort((a, b) => (scoreMap.get(b.code_dso) ?? 0) - (scoreMap.get(a.code_dso) ?? 0))
      .slice(0, 25)
  }, [comptes.clients, alertesScore])
  const clientOptions = clientOptionsDso ? (comptes.clients.find(c => c.code_dso === clientOptionsDso) ?? null) : null
  const factures = useFacturesClient()
  const { commentaires, chargerTous, sauvegarder, definirNePasRelancer } = useCommentairesFactures()
  const { relances, recharger: rechargerRelances, derniereRelanceAutoParClient } = useRelances()
  const { derniersEchangesParClient, rechargerEchanges } = useDerniersEchanges()
  const dernieresRelances = useMemo(() => {
    const map = new Map<string, string>()
    for (const r of relances) {
      if (!r.envoyee_le || r.statut === 'brouillon') continue
      // Une relance interne notifie un commercial : le client n'a rien recu.
      // Elle ne doit donc pas colorer le bouton ni alimenter les filtres.
      if (r.type !== 'externe') continue
      const actuelle = map.get(r.code_client)
      if (!actuelle || r.envoyee_le > actuelle) map.set(r.code_client, r.envoyee_le)
    }
    // Les envois du robot comptent autant : c'est le client qui recoit l'email,
    // peu importe qui l'a declenche. Sans cette fusion, un client relance
    // automatiquement le matin restait affiche « a relancer », et un operateur
    // pouvait lui ecrire une seconde fois dans la journee.
    for (const [code, envoyeLe] of derniereRelanceAutoParClient) {
      const actuelle = map.get(code)
      if (!actuelle || envoyeLe > actuelle) map.set(code, envoyeLe)
    }
    // Les echanges hors Ockham comptent aussi : un appel passe hier est un
    // contact client, meme si rien n'est parti de l'outil. Arrete avec Clement
    // le 2026-11-02. Sans cette fusion, l'ecran affiche « jamais relance » pour
    // un client qu'un collegue a eu au telephone la veille, et on le relance
    // une seconde fois. Le NIVEAU, lui, ne bouge pas : il se calcule en SQL et
    // ne lit pas cette table.
    for (const [code, echangeLe] of derniersEchangesParClient) {
      const actuelle = map.get(code)
      if (!actuelle || echangeLe > actuelle) map.set(code, echangeLe)
    }
    return map
  }, [relances, derniereRelanceAutoParClient, derniersEchangesParClient])

  // Les clients ayant une facture ouverte dans la plage de dates. Calcule une
  // fois par changement de plage : une traversee des factures coute quelques
  // millisecondes, la refaire a chaque frappe se verrait.
  const codesDansPlage = useMemo(
    () => codesAvecFactureDansPlage(facturesActives, filtre.dateEmissionDebut, filtre.dateEmissionFin),
    [facturesActives, filtre.dateEmissionDebut, filtre.dateEmissionFin]
  )

  // Le filtre de pilotage s'applique APRES le filtre commercial : les deux se
  // cumulent, « mes clients, en N2, pas rappeles depuis 30 jours ».
  //
  // Tout est en memoire, donc c'est une traversee de tableau sur quelques
  // milliers de clients : aucun appel reseau, aucune latence perceptible.
  const clientsFiltres = useMemo(() => {
    const ctx = {
      alertes: alertesSignal,
      dernieresRelances,
      clientsEnAttente: clientsEnAttente ?? new Set<string>(),
      codesDansPlage,
    }
    return clientsParCommercial.filter(c => clientCorrespond(c, filtre, ctx))
  }, [clientsParCommercial, filtre, alertesSignal, dernieresRelances, clientsEnAttente, codesDansPlage])

  // L'objectif : ce que le pool cible represente.
  const totauxFiltre = useMemo(() => ({
    nbClients:  clientsFiltres.length,
    nbFactures: clientsFiltres.reduce((s, c) => s + (c.nb_impayees ?? 0), 0),
    encours:    clientsFiltres.reduce((s, c) => s + (c.encours_total ?? 0), 0),
  }), [clientsFiltres])

  useEffect(() => { chargerTous() }, [])

  const toggleSelection = useCallback((code: string) => {
    setSelection(prev => {
      const next = new Set(prev)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  }, [])

  const selectionnerPage = useCallback((codes: string[]) => {
    setSelection(new Set(codes))
  }, [])

  function basculerModeSelection() {
    setModeSelection(v => { if (v) setSelection(new Set()); return !v })
  }

  const clientsSelectionnes = useMemo(
    () => comptes.clients.filter(c => selection.has(c.code_dso) && c.nb_impayees > 0),
    [comptes.clients, selection]
  )
  const totalSelectionne = useMemo(
    () => comptes.clients.filter(c => selection.has(c.code_dso)).reduce((s, c) => s + c.encours_total, 0),
    [comptes.clients, selection]
  )

  async function exporterSelection() {
    if (!selection.size || exportSelectionEnCours) return
    setExportSelectionEnCours(true)
    const codes = [...selection]
    await factures.chargerFactures(codes)
    const data = factures.getFactures(codes)
    if (data.length) {
      try {
        await exporterXls(data, `extraction_selection_${new Date().toISOString().split('T')[0]}`)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Erreur lors de l'export.")
      }
    }
    setExportSelectionEnCours(false)
  }

  // KPIs dynamiques en vue "factures" selon la plage de dates ET le commercial
  // sélectionnés. Utilise facturesActives directement (même source que l'export)
  // pour garantir la cohérence.
  //
  // Les KPIs doivent suivre le filtre commercial : un encours global posé
  // au-dessus d'un tableau cadré sur une personne se lit comme l'encours de
  // cette personne. Sans ce recalcul, le total du haut contredirait les lignes
  // du bas — et c'est le total que l'utilisateur retient.
  const kpisVueFiltree = useMemo(() => {
    if (vue !== 'factures' || (!factureDateDebut && !factureDateFin && !filtreCommercial)) return comptes.kpis
    let facs = facturesActives
    if (filtreCommercial) {
      const codes = new Set(clientsFiltres.map(c => c.code_dso))
      facs = facs.filter(f => codes.has(f.code_client))
    }
    if (factureDateDebut) facs = facs.filter(f => (f.date_emission ?? '') >= factureDateDebut)
    if (factureDateFin)   facs = facs.filter(f => (f.date_emission ?? '') <= factureDateFin)
    const credits = facs.filter(f => f.reste_du > 0.005)
    const debits  = facs.filter(f => f.reste_du < -0.005)
    return {
      nbClientsActifs: new Set(credits.map(f => f.code_client)).size,
      encoursSommeNette: facs.reduce((s, f) => s + f.reste_du, 0),
      encoursTotalTtc: credits.reduce((s, f) => s + f.reste_du, 0),
      encoursTotalAvoirs: debits.reduce((s, f) => s + Math.abs(f.reste_du), 0),
      nbFacturesAttente: credits.length,
      nbAvoirsCredits: credits.filter(f => f.est_avoir).length,
    }
  }, [vue, factureDateDebut, factureDateFin, filtreCommercial, clientsFiltres, facturesActives, comptes.kpis])

  function fmtEncours(n: number) {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} M€`
    if (n >= 10_000)    return `${Math.round(n / 1_000)} k€`
    return n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
  }

  // Vide les parametres de navigation (?client=, ?onglet=, ?facture=) en
  // GARDANT ceux du filtre. Un setSearchParams({}) effacerait la liste de
  // travail en cours des qu'on ouvre un client depuis une notification.
  const viderParamsSaufFiltre = useCallback(() => {
    setSearchParams(prev => {
      const p = new URLSearchParams()
      for (const k of CLES_FILTRE) {
        const v = prev.get(k)
        if (v !== null) p.set(k, v)
      }
      return p
    }, { replace: true })
  }, [setSearchParams])

  // Ouverture automatique de la fiche client depuis un lien email ou notification (?client=CODE&onglet=commentaires)
  useEffect(() => {
    const codeCible = searchParams.get('client')
    if (!codeCible || comptes.chargement || comptes.clients.length === 0) return
    const cible = comptes.clients.find(c => c.code_dso === codeCible)
    if (cible) {
      setVue('clients')
      setInputRecherche(codeCible)
      comptes.setRecherche(codeCible)
      setClientOptionsDso(cible.code_dso)
      // Le paramètre n'acceptait que 'commentaires'. Le module Nettoyage
      // renvoie ici sur 'contacts' ; autant accepter tous les onglets du
      // panneau plutôt que d'en ajouter un au cas par cas.
      const ongletParam = searchParams.get('onglet')
      if (ongletParam && ['infos', 'contacts', 'relances', 'bodacc', 'commentaires'].includes(ongletParam)) {
        setPanneauOngletInitial(ongletParam as typeof panneauOngletInitial)
      }
      viderParamsSaufFiltre()
    }
  }, [searchParams, comptes.clients, comptes.chargement, viderParamsSaufFiltre])

  // Ouverture automatique du panneau facture depuis une notification (?facture=PIECE_NUMBER)
  useEffect(() => {
    const facParam = searchParams.get('facture')
    if (!facParam || facturesActives.length === 0) return
    const fac = facturesActives.find(f => f.numero_piece === facParam)
    if (fac) {
      setFacCommentaire(fac)
      setFacCommentaireOngletInitial('commentaires')
      viderParamsSaufFiltre()
    }
  }, [searchParams, facturesActives, viderParamsSaufFiltre])

  return (
    <div>
      {/* En-tête */}
      <div className="flex items-center justify-between mb-5">
        <div>
          <h1 className="text-xl font-bold text-gray-900 tracking-tight">Compte client</h1>
          <p className="text-sm text-gray-500 mt-0.5">Vue consolidée des encours, factures et historique de lettrage</p>
        </div>
        <button
          onClick={() => vue === 'nebuleuse' ? setExportNebOuvert(true) : setExportOuvert(true)}
          className="flex items-center gap-2 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 px-4 py-2 rounded-lg transition-colors"
        >
          <IcDownload size={14} /> Extraction XLS
        </button>
      </div>

      {/* KPIs */}
      <BarreKpis kpis={kpisVueFiltree} chargement={comptes.chargement} rafraichissement={comptes.enRafraichissement} />

      {/* Rendue en PERMANENCE, vidée sur les vues qui ne se filtrent pas :
          sans ça, toute la page remontait de la hauteur de cette rangée au
          changement d'onglet, et la barre des vues sautait sous le curseur. */}
      <BarreFiltrePilotage
        filtre={filtre}
        setFiltre={setFiltre}
        reinitialiser={reinitialiserFiltre}
        nbClients={totauxFiltre.nbClients}
        nbFactures={totauxFiltre.nbFactures}
        encours={totauxFiltre.encours}
        indisponible={vue !== 'clients' && vue !== 'factures'}
      />

      {/* Toolbar : toggle vue + recherche */}
      <div className="flex items-center gap-3 mb-4 flex-wrap">
{/* Le fond actif etait peint sur le bouton selectionne : au changement, un
            fond disparaissait et un autre apparaissait ailleurs, sans rien entre
            les deux. Il voyage maintenant d'un onglet a l'autre. Le clic, lui,
            change la vue au meme instant qu'avant : l'animation suit, elle ne
            commande rien. */}
        <OngletsGlissants
          options={VUES}
          valeur={vue}
          onChange={setVue}
          ariaLabel="Vue de l'écran Compte client"
        />

        <div className="flex items-center gap-2 bg-white border border-gray-200 rounded-lg px-3 py-1.5 flex-1 max-w-xs">
          <IcSearch size={13} className="text-gray-400 flex-shrink-0" />
          <input
            type="text"
            value={inputRecherche}
            onChange={e => handleRechercheChange(e.target.value)}
            placeholder="Code, client, n° facture, e-mail contact…"
            className="text-xs text-gray-700 placeholder-gray-400 outline-none w-full bg-transparent"
          />
          {(rechercheEnAttente || comptes.chargementServeur) ? (
            <IcLoader size={13} className="text-ockham-teal flex-shrink-0" />
          ) : inputRecherche ? (
            <button
              onClick={() => {
                if (rechercheDebounceRef.current) clearTimeout(rechercheDebounceRef.current)
                setInputRecherche('')
                setRechercheEnAttente(false)
                comptes.setRecherche('')
              }}
              className="text-gray-400 hover:text-gray-600 text-xs"
            >✕</button>
          ) : null}
        </div>

        {(vue === 'clients' || vue === 'factures') && commerciauxActifs.length > 0 && (
          <div className="relative">
            <select
              value={filtreCommercial}
              onChange={e => setFiltreCommercial(e.target.value)}
              className={`text-xs font-semibold pl-3 pr-7 py-1.5 rounded-lg border appearance-none bg-white outline-none transition-colors cursor-pointer ${
                filtreCommercial
                  ? 'border-ockham-teal text-ockham-teal'
                  : 'border-gray-200 text-gray-500 hover:border-gray-300'
              }`}
            >
              <option value="">Tous les utilisateurs</option>
              {commerciauxActifs.map(u => {
                const label = u.prenom ? `${u.nom} ${u.prenom}` : u.nom
                return <option key={u.id} value={u.id}>{label}</option>
              })}
            </select>
            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none text-[10px]">▾</span>
          </div>
        )}

        {/* A quel titre. Ne s'affiche qu'une fois quelqu'un choisi : sans
            personne selectionnee, il ne filtrerait rien et n'ajouterait que du
            bruit dans la barre. */}
        {(vue === 'clients' || vue === 'factures') && filtreCommercial && (
          /* Meme composant que les quatre vues, en taille compacte : deux
             commutateurs sur une meme barre d'outils doivent se comporter
             pareil, sinon chacun doit etre appris separement. */
          <OngletsGlissants
            taille="compacte"
            valeur={filtreTitre}
            onChange={setFiltreTitre}
            ariaLabel="À quel titre la personne est rattachée au client"
            options={[
              { val: 'tous', label: 'Les deux', title: 'Clients où cette personne est commercial ou responsable relance' },
              { val: 'commercial', label: 'Commercial', title: 'Uniquement les clients dont elle est le commercial' },
              { val: 'relance', label: 'Relance', title: 'Uniquement les clients dont elle est le responsable relance' },
            ]}
          />
        )}

        {vue === 'clients' && (
          <button
            onClick={basculerModeSelection}
            className={`flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold px-3 py-1.5 rounded-lg border transition-colors ${
              modeSelection
                ? 'bg-ockham-teal text-white border-ockham-teal'
                : 'bg-white text-gray-600 border-gray-200 hover:border-ockham-teal hover:text-ockham-teal'
            }`}
          >
            <IcEdit size={12} />
            {modeSelection ? `✓ Sélection de clients (${selection.size})` : 'Sélection de clients'}
          </button>
        )}

      </div>

      {/* Bandeau sélection */}
      {modeSelection && vue === 'clients' && (
        <div className="flex items-center gap-4 bg-ockham-navy px-5 py-3 rounded-xl mb-4 flex-wrap">
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <span className="text-sm font-bold text-white tabular-nums">{selection.size} client{selection.size > 1 ? 's' : ''} sélectionné{selection.size > 1 ? 's' : ''}</span>
            {selection.size > 0 && (
              <span className="text-xs text-ockham-teal font-semibold tabular-nums">{fmtEncours(totalSelectionne)}</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {selection.size > 0 && (
              <button
                onClick={() => setSelection(new Set())}
                className="text-[11px] text-white/50 hover:text-white transition-colors"
              >
                Tout désélectionner
              </button>
            )}
            <div className="flex flex-col items-end gap-0.5">
              <button
                onClick={() => setRelanceMasseOuverte(true)}
                disabled={clientsSelectionnes.length === 0}
                className="text-xs font-semibold px-3 py-1.5 bg-ockham-teal hover:bg-ockham-teal-dark disabled:opacity-40 text-white rounded-lg transition-colors"
              >
                ✉ Relancer ({Math.min(clientsSelectionnes.length, 25)}{clientsSelectionnes.length > 25 ? '/25' : ''})
              </button>
              {clientsSelectionnes.length > 25 && (
                <span className="text-[10px] text-amber-300">Max 25 par session</span>
              )}
            </div>
            <button
              onClick={exporterSelection}
              disabled={selection.size === 0 || exportSelectionEnCours}
              className="text-xs font-semibold px-3 py-1.5 bg-white/10 hover:bg-white/20 disabled:opacity-40 text-white border border-white/20 rounded-lg transition-colors"
            >
              {exportSelectionEnCours ? '…' : <><IcDownload size={13} className="inline-block mr-1.5" />Exporter la sélection</>}
            </button>
          </div>
        </div>
      )}

      {/* Contenu selon la vue */}
      {vue === 'clients' && (
        <TableComptesClients
          clients={clientsFiltres}
          chargement={comptes.chargement}
          recherche={comptes.recherche}
          getFactures={code => factures.getFactures(code)}
          estChargement={code => factures.estChargement(code)}
          onExpand={() => {}}
          onChargerHistorique={code => factures.chargerToutesFactures(code)}
          estHistoriqueCharge={code => factures.estHistoriqueCharge(code)}
          onStatutChange={factures.mettreAJourStatut}
          onStatutsChange={factures.mettreAJourStatuts}
          onNePasRelancerChange={definirNePasRelancer}
          onHistorique={setFacHistorique}
          onOptions={c => setClientOptionsDso(c.code_dso)}
          onRelancer={setClientRelance}
          onCompenser={c => { setClientCompensationDso(c.code_dso); factures.chargerToutesFactures(c.code_dso) }}
          dernieresRelances={dernieresRelances}
          commentaires={commentaires}
          onOuvrirCommentaire={setFacCommentaire}
          modeSelection={modeSelection}
          selection={selection}
          onToggleSelection={toggleSelection}
          onSelectionnerPage={selectionnerPage}
          creditParClient={comptes.creditParClient}
          nbPiecesParClient={comptes.nbPiecesParClient}
          onToggleASuivre={comptes.toggleASuivre}
          alertesSignal={alertesSignal}
          clientsEnAttente={clientsEnAttente}
          dateCalcul={dateCalculScores}
          onCorriger={c => { setClientCorrection(c); factures.rafraichirFacturesClient(c.code_dso) }}
        />
      )}

      {vue === 'fil_du_jour' && (
        <div>
          {clientsFilDuJour.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-gray-200 mb-3"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
              <p className="text-sm font-semibold text-gray-400">Aucun client à traiter aujourd'hui</p>
              <p className="text-xs text-gray-300 mt-1">Les scores sont recalculés chaque nuit. Revenez demain.</p>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2 mb-3">
                <span className="text-xs font-bold text-ockham-navy">{clientsFilDuJour.length} client{clientsFilDuJour.length > 1 ? 's' : ''} à traiter aujourd'hui</span>
                <span className="text-[10px] text-gray-400">· Triés par priorité de relance</span>
              </div>
              <TableComptesClients
                clients={clientsFilDuJour}
                chargement={comptes.chargement}
                recherche=""
                getFactures={code => factures.getFactures(code)}
                estChargement={code => factures.estChargement(code)}
                onExpand={() => {}}
                onChargerHistorique={code => factures.chargerToutesFactures(code)}
                estHistoriqueCharge={code => factures.estHistoriqueCharge(code)}
                onStatutChange={factures.mettreAJourStatut}
                onStatutsChange={factures.mettreAJourStatuts}
                onNePasRelancerChange={definirNePasRelancer}
                onHistorique={setFacHistorique}
                onOptions={c => setClientOptionsDso(c.code_dso)}
                onRelancer={setClientRelance}
                onCompenser={c => { setClientCompensationDso(c.code_dso); factures.chargerToutesFactures(c.code_dso) }}
                dernieresRelances={dernieresRelances}
                commentaires={commentaires}
                onOuvrirCommentaire={setFacCommentaire}
                creditParClient={comptes.creditParClient}
                nbPiecesParClient={comptes.nbPiecesParClient}
                onToggleASuivre={comptes.toggleASuivre}
                alertesSignal={alertesSignal}
                clientsEnAttente={clientsEnAttente}
                dateCalcul={dateCalculScores}
                onCorriger={c => { setClientCorrection(c); factures.rafraichirFacturesClient(c.code_dso) }}
              />
            </>
          )}
        </div>
      )}

      {vue === 'nebuleuse' && (
        <TableNebuleuse
          groupes={comptes.nebuleuse}
          chargement={comptes.chargement}
          getFactures={codes => factures.getFactures(codes)}
          estChargement={codes => factures.estChargement(codes)}
          onExpand={() => {}}
          onStatutChange={factures.mettreAJourStatut}
          onStatutsChange={factures.mettreAJourStatuts}
          onNePasRelancerChange={definirNePasRelancer}
          onHistorique={setFacHistorique}
          commentaires={commentaires}
          onOuvrirCommentaire={setFacCommentaire}
          recherche={comptes.recherche}
          alertesSignal={alertesSignal}
          nbPiecesParClient={comptes.nbPiecesParClient}
        />
      )}

      {vue === 'factures' && (
        <TableFacturesFlat
          clients={clientsFiltres}
          getFactures={codes => factures.getFactures(codes)}
          estChargement={codes => factures.estChargement(codes)}
          onExpand={() => {}}
          onStatutChange={factures.mettreAJourStatut}
          onStatutsChange={factures.mettreAJourStatuts}
          onNePasRelancerChange={definirNePasRelancer}
          onRelancer={codeClient => {
            const c = comptes.clients.find(x => x.code_dso === codeClient)
            if (c) setClientRelance(c)
          }}
          // Le code client ouvre le recap d'encours, pas la fiche : on EST
          // deja sur la fiche, et naviguer ferait perdre la liste en cours
          // de depouillement.
          onOuvrirRecap={setClientOptionsDso}
          derniereRelanceParClient={dernieresRelances}
          commentaires={commentaires}
          onOuvrirCommentaire={setFacCommentaire}
          dateDebut={filtre.dateEmissionDebut}
          dateFin={filtre.dateEmissionFin}
          onDateDebutChange={(v: string) => setFiltre(f => ({ ...f, dateEmissionDebut: v }))}
          onDateFinChange={(v: string) => setFiltre(f => ({ ...f, dateEmissionFin: v }))}
          recherche={comptes.recherche}
        />
      )}

      {/* Panneau Commentaire Facture */}
      <PanneauCommentaireFacture
        facture={facCommentaire}
        commentaire={facCommentaire ? (commentaires.get(facCommentaire.numero_piece) ?? null) : null}
        onFermer={() => { setFacCommentaire(null); setFacCommentaireOngletInitial('infos') }}
        onSauvegarder={sauvegarder}
        onStatutChange={factures.mettreAJourStatut}
        ongletInitial={facCommentaireOngletInitial}
      />

      {/* Panneau Options */}
      <PanneauOptions
        key={clientOptionsDso ?? 'none'}
        client={clientOptions}
        onFermer={() => { setClientOptionsDso(null); setPanneauOngletInitial('infos') }}
        // LE BOUTON FLOTTANT EST OFFERT DEPUIS TOUTES LES VUES, et c'est une
        // correction : je l'avais d'abord réservé à la vue Factures, en
        // jugeant qu'il ferait doublon avec le bouton Relancer de chaque ligne
        // de la vue Comptes client.
        //
        // C'était faux. QUAND LE PANNEAU EST OUVERT, LE VOILE COUVRE LA LIGNE :
        // son bouton n'est plus atteignable. Sans bouton flottant, il faut
        // fermer le panneau, retrouver la ligne, puis cliquer — trois gestes
        // pour revenir à une action qu'on venait d'avoir sous les yeux.
        //
        // La règle est donc simple et sans exception : le panneau propose
        // toujours de relancer le client qu'il affiche.
        //
        // Le panneau se ferme en ouvrant la relance : les deux se posent au
        // même niveau, et les superposer donnerait une fenêtre par-dessus un
        // tiroir sans qu'on sache lequel on quitte en cliquant dans le vide.
        // La vue, elle, ne change pas — on revient sur la liste intacte.
        onRelancer={clientOptions ? () => {
          setRetourOptionsDso(clientOptions.code_dso)
          setClientOptionsDso(null)
          setPanneauOngletInitial('infos')
          setClientRelance(clientOptions)
        } : undefined}
        ongletInitial={panneauOngletInitial}
        onSauvegarder={comptes.sauvegarderOptions}
        onEchangeEnregistre={rechargerEchanges}
      />

      {/* Modale Compensation unifiée */}
      {clientCompensationDso && (
        <ModalCompensation
          codeDso={clientCompensationDso}
          nomClient={comptes.clients.find(c => c.code_dso === clientCompensationDso)?.nom ?? clientCompensationDso}
          factures={factures.getFactures(clientCompensationDso)}
          onFermer={() => setClientCompensationDso(null)}
          onRefreshFactures={() => factures.rafraichirFacturesClient(clientCompensationDso)}
        />
      )}

      {/* Modale Correction d'affectation */}
      {clientCorrection && (
        <ModalCorrectionClient
          codeDso={clientCorrection.code_dso}
          nomClient={clientCorrection.nom}
          factures={factures.getFactures(clientCorrection.code_dso)}
          pret={factures.estHistoriqueCharge(clientCorrection.code_dso)}
          onFermer={() => setClientCorrection(null)}
          onRefreshFactures={() => factures.rafraichirFacturesClient(clientCorrection.code_dso)}
        />
      )}

      {/* Modal Historique */}
      <ModalHistorique
        facture={facHistorique}
        onFermer={() => setFacHistorique(null)}
        chargerHistorique={factures.chargerHistorique}
      />

      {/* Modal Export Nébuleuse */}
      <ModalExportNebuleuse
        ouvert={exportNebOuvert}
        groupes={comptes.nebuleuse}
        getFactures={codes => factures.getFactures(codes)}
        chargerFactures={codes => factures.chargerFactures(codes)}
        onFermer={() => setExportNebOuvert(false)}
      />

      {/* Modal Composition Relance (client unique) */}
      <ModalCompositionRelance
        client={clientRelance}
        niveauClient={clientRelance ? alertesSignal.get(clientRelance.code_dso)?.niveau_relance ?? null : null}
        joursDerniereRelance={clientRelance
          ? ancienneteRelance(
              alertesSignal.get(clientRelance.code_dso)?.jours_derniere_relance ?? null,
              dernieresRelances.get(clientRelance.code_dso),
            )
          : null}
        // ABANDONNER RAMÈNE D'OÙ L'ON VIENT, ENVOYER FAIT AVANCER.
        //
        // Fermer sans envoyer — clic dans le vide, Échap, croix — rouvre le
        // panneau du client. On y était une seconde plus tôt, et le refermer
        // obligerait à refaire le chemin : retrouver la ligne, recliquer le
        // code. Un abandon ne doit rien coûter.
        //
        // Une fois la relance PARTIE, c'est l'inverse : ce client est traité,
        // on retourne à la liste pour prendre le suivant. Rouvrir son panneau
        // ajouterait un clic de fermeture à chaque tour de boucle.
        //
        // Le retour n'a lieu que si la relance venait du panneau. Lancée
        // depuis une ligne de liste, elle n'a pas de panneau d'origine, et en
        // ouvrir un à la fermeture serait une surprise.
        onFermer={() => {
          setClientRelance(null)
          if (retourOptionsDso) { setClientOptionsDso(retourOptionsDso); setRetourOptionsDso(null) }
        }}
        onSent={() => { setClientRelance(null); setRetourOptionsDso(null); rechargerRelances() }}
        gmailAuth={messagerie}
        commentaires={commentaires}
        onOuvrirContacts={clientRelance ? () => {
          setPanneauOngletInitial('contacts')
          setClientOptionsDso(clientRelance.code_dso)
          setClientRelance(null)
          // On rejoint le panneau par ce chemin-ci : la consigne de retour
          // n'a plus d'objet, et la laisser rouvrirait le panneau une seconde
          // fois à la prochaine fermeture de relance.
          setRetourOptionsDso(null)
        } : undefined}
      />

      {/* Modal Relance Massive */}
      {relanceMasseOuverte && (
        <ModalRelanceMasse
          clients={clientsSelectionnes.slice(0, 25)}
          gmailAuth={messagerie}
          commentaires={commentaires}
          onFermer={() => setRelanceMasseOuverte(false)}
          onFini={() => { setRelanceMasseOuverte(false); setModeSelection(false); setSelection(new Set()); rechargerRelances() }}
        />
      )}

      {/* Modal Export */}
      <ModalExport
        ouvert={exportOuvert}
        clients={comptes.clients}
        getFactures={codes => factures.getFactures(Array.isArray(codes) ? codes : [codes])}
        chargerFactures={codes => factures.chargerFactures(Array.isArray(codes) ? codes : [codes])}
        onFermer={() => setExportOuvert(false)}
      />

    </div>
  )
}
