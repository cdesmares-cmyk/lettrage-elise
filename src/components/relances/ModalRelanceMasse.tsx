import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import { useAppData } from '../../contexts/AppDataContext'
import { buildHtml, buildHtmlFromScenario, resolveBalises } from '../../lib/relanceEmail'
import type { GmailToken } from '../../hooks/useGmailAuth'
import type { CompteClient, CommentaireFacture } from '../../types/client'
import type { Contact } from '../../hooks/useContacts'

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function fmtEncours(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} M€`
  if (n >= 10_000)    return `${Math.round(n / 1_000)} k€`
  return n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
}

interface GmailAuthProps {
  estConnecte: boolean
  provider?: 'gmail' | 'outlook'
  token: GmailToken | null
  connecterGmail: () => void
  envoyerEmail: (p: { destinataires: string[]; objet: string; corpsHtml: string }) => Promise<{ threadId: string } | null>
  recupererSignature: () => Promise<string | null>
}

interface Props {
  clients: CompteClient[]
  gmailAuth: GmailAuthProps
  commentaires: Map<string, CommentaireFacture>
  onFermer: () => void
  onFini: () => void
}

interface EtatClient {
  client: CompteClient
  contacts: Contact[]
  nomForm: string
  emailForm: string
  ajoutEnCours: boolean
}

interface Resultat {
  nom: string
  succes: boolean
  raison?: string
}

export function ModalRelanceMasse({ clients, gmailAuth, commentaires, onFermer, onFini }: Props) {
  const { utilisateur, profil } = useAuth()
  const { facturesActives, scenarios } = useAppData()
  const { estConnecte, provider = 'gmail', token: gmailToken, envoyerEmail, recupererSignature } = gmailAuth
  const nomProvider = provider === 'outlook' ? 'Outlook' : 'Gmail'

  const [etats, setEtats] = useState<EtatClient[]>(clients.map(c => ({ client: c, contacts: [], nomForm: '', emailForm: '', ajoutEnCours: false })))
  const [chargementContacts, setChargementContacts] = useState(true)
  const [scenarioId, setScenarioId] = useState<string | null>(null)
  const [sujet, setSujet] = useState('')
  const [progression, setProgression] = useState<{ enCours: boolean; current: number; total: number; resultats: Resultat[]; termine: boolean }>({ enCours: false, current: 0, total: 0, resultats: [], termine: false })
  const [enArrierePlan, setEnArrierePlan] = useState(false)

  // Un envoi en masse part TOUJOURS chez les contacts du client. Un scénario
  // interne s'adresse a un commercial : son texte n'a rien a faire dans la
  // boite d'un client. Ici, contrairement a la modale a l'unite, il n'existe
  // aucun routage vers les operateurs — donc on ne propose que l'externe.
  const scenariosExternes = useMemo(
    () => scenarios.filter(s => s.type === 'externe'),
    [scenarios]
  )

  // Sélectionne le scénario externe de niveau 1 par défaut.
  // Aucun repli sur scenarios[0] : c'est ce repli qui a envoyé une
  // notification interne chez de vrais clients. Sans scénario externe,
  // on ne choisit rien et l'envoi reste bloqué.
  useEffect(() => {
    if (!scenariosExternes.length || scenarioId !== null) return
    const defaut = scenariosExternes.find(s => s.niveau === 1) ?? scenariosExternes[0]
    setScenarioId(defaut.id)
    setSujet(defaut.objet)
  }, [scenariosExternes])

  // Pré-remplit le sujet quand l'opérateur change de scénario
  function changerScenario(id: string) {
    const s = scenariosExternes.find(sc => sc.id === id)
    if (!s) return
    setScenarioId(id)
    setSujet(s.objet)
  }

  const scenarioCourant = scenariosExternes.find(s => s.id === scenarioId) ?? null

  // Le perimetre de chaque client, calcule UNE fois et utilise aux deux bouts :
  // ce qui s'affiche dans la liste et ce qui part dans l'email. Deux calculs
  // separes finiraient par diverger, et c'est le montant affiche que
  // l'operateur croit avoir verifie.
  //
  // Math.abs, comme la relance a l'unite : un avoir non solde, un double
  // paiement ou un trop-percu portent un reste_du NEGATIF. Les ecarter
  // reclamait au client plus qu'il ne doit, sans montrer le credit qu'il
  // attend. Le gabarit d'email sait deja les afficher — en vert, sans badge de
  // retard, et le total est la somme nette.
  const perimetres = useMemo(() => {
    const m = new Map<string, { lignes: typeof facturesActives; net: number; nbCredits: number }>()
    for (const e of etats) {
      const lignes = facturesActives.filter(f =>
        f.code_client === e.client.code_dso &&
        Math.abs(f.reste_du) > 0.005 &&
        !commentaires.get(f.numero_piece)?.ne_pas_relancer
      )
      m.set(e.client.code_dso, {
        lignes,
        net: lignes.reduce((s, f) => s + f.reste_du, 0),
        nbCredits: lignes.filter(f => f.reste_du < 0).length,
      })
    }
    return m
  }, [etats, facturesActives, commentaires])

  // Aucun filtre sur le montant, volontairement : un solde nul ou crediteur se
  // relance quand meme. Le net est affiche sur chaque ligne, c'est la qu'il se
  // controle — a l'oeil, avant d'envoyer, pas par une regle automatique.
  // Seul cas non envoye : zero ligne, un mail vide n'a aucun sens.

  // Chargement des contacts pour tous les clients en une seule requête
  useEffect(() => {
    if (!clients.length) return
    const codes = clients.map(c => c.code_dso)
    supabase
      .from('contacts_client')
      .select('id, code_client, prenom, nom, email, telephone, role_contact, actif')
      .in('code_client', codes)
      .eq('actif', true)
      .then(({ data }) => {
        const contactsParClient = new Map<string, Contact[]>()
        for (const c of (data ?? []) as Contact[]) {
          const liste = contactsParClient.get(c.code_client) ?? []
          liste.push(c)
          contactsParClient.set(c.code_client, liste)
        }
        setEtats(prev => prev.map(e => ({ ...e, contacts: contactsParClient.get(e.client.code_dso) ?? [] })))
        setChargementContacts(false)
      })
  }, [])

  const ajouterContact = useCallback(async (idx: number) => {
    const e = etats[idx]
    if (!e.nomForm.trim() || !e.emailForm.trim()) return
    setEtats(prev => prev.map((x, i) => i === idx ? { ...x, ajoutEnCours: true } : x))
    const { data, error } = await supabase
      .from('contacts_client')
      .insert({ code_client: e.client.code_dso, nom: e.nomForm.trim(), prenom: null, email: e.emailForm.trim(), telephone: null, role_contact: 'relance', actif: true } as never)
      .select('id, code_client, prenom, nom, email, telephone, role_contact, actif')
      .single()
    if (error || !data) {
      toast.error('Erreur ajout contact')
      setEtats(prev => prev.map((x, i) => i === idx ? { ...x, ajoutEnCours: false } : x))
      return
    }
    toast.success('Contact ajouté')
    setEtats(prev => prev.map((x, i) => i === idx ? { ...x, contacts: [...x.contacts, data as Contact], nomForm: '', emailForm: '', ajoutEnCours: false } : x))
  }, [etats])

  const avecContact    = etats.filter(e => e.contacts.some(c => c.email))
  const sansContact    = etats.filter(e => !e.contacts.some(c => c.email))
  // Le total reellement reclame : la somme des montants nets qui partiront,
  // pas la somme des encours de fiche. L'operateur doit pouvoir rapprocher ce
  // total de la somme des lignes affichees en dessous.
  const totalEncours   = avecContact.reduce((s, e) => s + (perimetres.get(e.client.code_dso)?.net ?? 0), 0)
  // Sans scénario externe retenu, rien ne part : le bouton reste éteint.
  const peutEnvoyer    = !progression.enCours && !progression.termine && avecContact.length > 0
                         && scenarioCourant?.type === 'externe'

/**
 * Fenetre de securite avant le premier envoi de la sequence.
 *
 * Le pendant des 10 secondes d'annulation de la relance unitaire : tant
 * qu'elle court, aucun email n'est parti et la sequence entiere peut etre
 * abandonnee sans consequence.
 */
const DELAI_DEMARRAGE_S = 10

  const arretDemande = useRef(false)
  const [arretAffiche, setArretAffiche] = useState(false)
  const [compteARebours, setCompteARebours] = useState(0)

  function demanderArret() {
    arretDemande.current = true
    setArretAffiche(true)
  }

  async function handleEnvoyer() {
    if (!utilisateur || !peutEnvoyer) return
    arretDemande.current = false
    setArretAffiche(false)
    // Verrou de dernier recours. L'interface ne propose plus que de l'externe,
    // mais ce test ne dépend pas de l'interface : si un scénario interne
    // revenait un jour dans la liste, l'envoi s'arrêterait quand même ici.
    if (scenarioCourant?.type !== 'externe') {
      toast.error('Scénario interne : il notifie un commercial, il ne part pas chez un client.')
      return
    }
    const signature = estConnecte ? await recupererSignature() : null
    const cibles = etats.filter(e => e.contacts.some(c => c.email))
    setProgression({ enCours: true, current: 0, total: cibles.length, resultats: [], termine: false })

    // FENÊTRE DE SÉCURITÉ AVANT LE PREMIER ENVOI.
    //
    // Sans elle, le premier email part dans la seconde : le bouton d'arrêt
    // existe mais n'a aucune chance d'être atteint à temps. Ces dix secondes
    // sont le pendant de l'annulation de la relance unitaire — rien n'est
    // parti tant qu'elles courent, et la séquence entière peut être abandonnée
    // sans conséquence.
    for (let reste = DELAI_DEMARRAGE_S; reste > 0 && !arretDemande.current; reste--) {
      setCompteARebours(reste)
      await sleep(1000)
    }
    setCompteARebours(0)
    if (arretDemande.current) {
      setProgression(prev => ({ ...prev, enCours: false, termine: false }))
      toast("Séquence annulée — aucun email n'est parti.", { icon: '↩' })
      return
    }

    const resultats: Resultat[] = []

    let arrete = false
    for (const e of cibles) {
      if (arretDemande.current) { arrete = true; break }
      const contactsEmail = e.contacts.filter(c => c.email)
      // Le perimetre affiche dans la liste, pas un second calcul.
      const perimetre = perimetres.get(e.client.code_dso)
      const impayees = perimetre?.lignes ?? []
      if (!impayees.length) {
        const r: Resultat = { nom: e.client.nom, succes: false, raison: 'Aucune facture impayée' }
        resultats.push(r)
        setProgression(prev => ({ ...prev, current: prev.current + 1, resultats: [...prev.resultats, r] }))
        continue
      }

      const factureLignes = impayees.map(f => ({ numero: f.numero_piece, montantTtc: f.montant_ttc, restedu: f.reste_du, echeance: f.date_echeance, pdfUrl: f.axonaut_pdf_url }))
      const montantDu     = impayees.reduce((s, f) => s + f.reste_du, 0)
      // Voir ModalCompositionRelance : [Nom organisation] n'etait alimentee que
      // par le robot. En masse, l'objet vient de setSujet(s.objet), donc des
      // scenarios — il porte la balise lui aussi.
      const ctx           = { nomClient: e.client.nom, codeClient: e.client.code_dso, montantDu, nomOrg: profil?.nom_organisation }
      const objetResolu   = resolveBalises(sujet.trim() || e.client.nom, ctx)
      const objetClient   = objetResolu.includes(e.client.code_dso) ? objetResolu : `${objetResolu} — ${e.client.nom} (${e.client.code_dso})`
      const corpsHtml     = scenarioCourant
        ? buildHtmlFromScenario(resolveBalises(scenarioCourant.corps_texte, ctx), factureLignes, signature)
        : buildHtml(factureLignes, signature)

      let gmailThreadId: string | undefined
      if (estConnecte) {
        const destinataires = contactsEmail.map(c => c.email!)
        const res = await envoyerEmail({ destinataires, objet: objetClient, corpsHtml })
        if (!res) {
          const r: Resultat = { nom: e.client.nom, succes: false, raison: `Échec envoi ${nomProvider}` }
          resultats.push(r)
          setProgression(prev => ({ ...prev, current: prev.current + 1, resultats: [...prev.resultats, r] }))
          continue
        }
        gmailThreadId = res.threadId
      }

      const payload: Record<string, unknown> = {
        code_client:        e.client.code_dso,
        operateur_id:       utilisateur.id,
        contacts_ids:       contactsEmail.map(c => c.id),
        contacts_snapshot:  contactsEmail.map(c => ({ id: c.id, nom: c.nom, prenom: c.prenom ?? null, email: c.email, role_contact: c.role_contact ?? null })),
        factures_ids:       impayees.map(f => f.numero_piece),
        objet:              objetClient,
        corps_html:         corpsHtml,
        statut:             'envoyee',
        envoyee_le:         new Date().toISOString(),
        points_attribues:   10,
        // Ecrit explicitement, plus laisse au defaut de la colonne : ce qui
        // part chez un client se declare, ca ne se deduit pas.
        // (relances ne porte pas de scenario_id — cette colonne est sur
        // relances_auto_log, la table du robot. Retrouver quel scenario est
        // parti chez qui passe donc encore par le texte de l'objet.)
        type:               'externe',
      }
      if (gmailThreadId) payload.gmail_thread_id = gmailThreadId

      const { error } = await supabase.from('relances').insert(payload as never)
      const r: Resultat = error ? { nom: e.client.nom, succes: false, raison: 'Erreur enregistrement' } : { nom: e.client.nom, succes: true }
      resultats.push(r)
      setProgression(prev => ({ ...prev, current: prev.current + 1, resultats: [...prev.resultats, r] }))

      // Délai 2-5 secondes entre chaque envoi (sauf après le dernier)
      if (e !== cibles[cibles.length - 1] && !arretDemande.current) {
        await sleep(2000 + Math.random() * 3000)
      }
    }

    const nbSucces = resultats.filter(r => r.succes).length
    setProgression(prev => ({ ...prev, enCours: false, termine: true }))
    if (arrete) {
      const restants = cibles.length - resultats.length
      toast(
        `Séquence arrêtée · ${nbSucces} relance${nbSucces > 1 ? 's' : ''} envoyée${nbSucces > 1 ? 's' : ''}, ${restants} non envoyée${restants > 1 ? 's' : ''}.`,
        { icon: '⏹', duration: 6000 },
      )
    } else {
      toast.success(`${nbSucces} relance${nbSucces > 1 ? 's' : ''} envoyée${nbSucces > 1 ? 's' : ''} · +${nbSucces * 10} pts`)
    }
    onFini()
  }

  return (
    <>
      {/* Barre de progression arrière-plan (bas droite) */}
      {progression.enCours && enArrierePlan && (
        <div className="fixed bottom-6 right-6 z-[9999] bg-white border border-gray-200 rounded-2xl shadow-2xl px-5 py-4 w-72 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs font-bold text-ockham-navy">Relance en cours…</p>
            <span className="text-[11px] font-semibold tabular-nums text-ockham-teal">{progression.current}/{progression.total}</span>
          </div>
          <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-ockham-teal rounded-full transition-all duration-500"
              style={{ width: `${progression.total > 0 ? (progression.current / progression.total) * 100 : 0}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-[10px] text-gray-400">Les emails sont envoyés en arrière-plan.</p>
            <button
              onClick={demanderArret}
              disabled={arretAffiche}
              className="text-[10px] font-semibold text-red-600 border border-red-200 bg-red-50 hover:bg-red-100 disabled:opacity-40 px-2.5 py-1 rounded-lg transition-colors cursor-pointer flex-shrink-0"
            >
              {arretAffiche ? 'Arrêt…' : '⏹ Arrêter'}
            </button>
          </div>
        </div>
      )}

      <div className={enArrierePlan ? 'hidden' : ''}>
      <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40" onClick={!progression.enCours ? onFermer : undefined} />
      {/* `pointer-events-none` sur le cadre : en z-50 et transparent, il
          couvrait le voile en z-40 et avalait tous les clics. Le garde-fou
          ci-dessus — pas de fermeture pendant un envoi en cours — n'avait
          d'ailleurs jamais eu l'occasion de servir, puisque aucun clic
          n'atteignait le voile. */}
      <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[72px] pb-4 pointer-events-none">
        <div className="pointer-events-auto bg-white rounded-2xl shadow-2xl w-full max-w-6xl max-h-[calc(100vh-88px)] flex flex-col overflow-hidden">

          {/* Header */}
          <div
            className="flex items-center justify-between px-6 py-4 flex-shrink-0"
            style={{ background: 'linear-gradient(135deg, #0E1A2B 0%, #1a2d44 100%)', borderTop: '2px solid #4CC5BB' }}
          >
            <div>
              <p className="text-sm font-bold text-white">Relance massive — <span className="text-ockham-teal">{clients.length} client{clients.length > 1 ? 's' : ''} sélectionné{clients.length > 1 ? 's' : ''}</span></p>
              <p className="text-xs text-white/50 mt-0.5">
                Montant réclamé : {fmtEncours(totalEncours)} · {avecContact.length} prêt{avecContact.length > 1 ? 's' : ''} · {sansContact.length} sans contact
              </p>
            </div>
            {!progression.enCours && (
              <button onClick={onFermer} className="w-7 h-7 rounded-full border border-white/20 text-white/60 hover:bg-white/10 hover:text-white text-sm flex items-center justify-center transition-colors">✕</button>
            )}
          </div>

          {/* Corps */}
          <div className="flex-1 overflow-hidden flex min-h-0">

            {/* Colonne gauche */}
            <div className="w-2/5 border-r border-gray-100 overflow-y-auto px-5 py-4 space-y-5">

              {/* Statut messagerie */}
              {estConnecte ? (
                <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                  <span className="text-emerald-600 text-sm">✓</span>
                  <p className="text-xs text-emerald-700 truncate">Envoi depuis <span className="font-semibold">{nomProvider}</span> <span className="font-mono">({gmailToken?.gmail_email})</span></p>
                </div>
              ) : (
                <div className="flex items-center justify-between bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  <p className="text-xs text-amber-700">Aucune boite mail connectée — les relances seront enregistrées sans envoi</p>
                  <button
                    onClick={() => { onFermer(); window.dispatchEvent(new CustomEvent('ockham:ouvrir-integrations')) }}
                    className="text-xs font-semibold text-ockham-teal hover:underline ml-3 flex-shrink-0"
                  >
                    → Intégrations
                  </button>
                </div>
              )}

              {/* Scénario */}
              <div>
                <label className="flex items-center gap-2 text-[11px] font-bold text-ockham-teal uppercase tracking-wider mb-2">
                  <span><span className="text-ockham-navy/40 mr-1">1 —</span>Scénario de relance</span>
                  {/* Mêmes jetons que la pastille EXT de la modale à l'unité :
                      un seul code couleur pour « ça part chez le client ». */}
                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-ockham-teal-muted text-ockham-teal border border-ockham-teal/20 tracking-normal">
                    EXT
                  </span>
                </label>
                {scenariosExternes.length > 0 ? (
                  <>
                    <select
                      value={scenarioId ?? ''}
                      onChange={e => changerScenario(e.target.value)}
                      disabled={progression.enCours || progression.termine}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-ockham-teal disabled:opacity-50 cursor-pointer"
                    >
                      {scenariosExternes.map(s => (
                        <option key={s.id} value={s.id}>Niveau {s.niveau} — {s.nom}</option>
                      ))}
                    </select>
                    <p className="text-[10px] text-gray-400 mt-1">
                      Seuls les scénarios externes sont proposés. Un scénario interne notifie un
                      commercial : il s’envoie client par client, depuis la fiche du client.
                    </p>
                  </>
                ) : (
                  <div className="border border-amber-200 bg-amber-50 rounded-lg px-3 py-2.5">
                    <p className="text-xs font-semibold text-amber-800">Aucun scénario externe.</p>
                    <p className="text-[11px] text-amber-700 mt-0.5">
                      Un envoi en masse part chez les clients : il lui faut un scénario externe.
                      À créer dans Admin → Scénarios de relance.
                    </p>
                  </div>
                )}
              </div>

              {/* Sujet */}
              <div>
                <label className="block text-[11px] font-bold text-ockham-teal uppercase tracking-wider mb-2">
                  <span className="text-ockham-navy/40 mr-1">2 —</span>Sujet commun
                </label>
                <input
                  value={sujet}
                  onChange={e => setSujet(e.target.value)}
                  disabled={progression.enCours || progression.termine}
                  placeholder="Objet de l'email…"
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-ockham-teal disabled:opacity-50"
                />
                <p className="text-[10px] text-gray-400 mt-1">Les balises [Nom client] / [Code client] sont résolues automatiquement par email.</p>
              </div>

              {/* Info */}
              <div className="bg-gray-50 border border-gray-200 rounded-lg px-3 py-3 space-y-1">
                <p className="text-[11px] text-gray-600 font-medium">Chaque client reçoit un email individuel avec ses propres factures.</p>
                <p className="text-[10px] text-gray-400">Les factures marquées "Ne pas relancer" sont exclues automatiquement.</p>
                <p className="text-[10px] text-gray-400">Les avoirs et les trop-perçus sont déduits du montant réclamé.</p>
              </div>

              {/* Récap */}
              {!chargementContacts && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
                    <span className="text-gray-700 font-medium">{avecContact.length} client{avecContact.length > 1 ? 's' : ''} prêt{avecContact.length > 1 ? 's' : ''} à envoyer</span>
                  </div>
                  {sansContact.length > 0 && (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="w-2 h-2 rounded-full bg-amber-400 flex-shrink-0" />
                      <span className="text-amber-700 font-medium">{sansContact.length} client{sansContact.length > 1 ? 's' : ''} sans contact — à compléter ci-contre</span>
                    </div>
                  )}
                </div>
              )}

              {/* Barre de progression */}
              {progression.enCours && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-gray-500">
                    <span>Envoi en cours…</span>
                    <span className="font-semibold tabular-nums">{progression.current}/{progression.total}</span>
                  </div>
                  <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-ockham-teal rounded-full transition-all duration-500"
                      style={{ width: `${progression.total > 0 ? (progression.current / progression.total) * 100 : 0}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Résultats */}
              {progression.resultats.length > 0 && (
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {progression.resultats.map((r, i) => (
                    <div key={i} className={`flex items-center gap-2 text-xs px-2 py-1 rounded ${r.succes ? 'text-emerald-700' : 'text-red-600'}`}>
                      <span>{r.succes ? '✓' : '✗'}</span>
                      <span className="font-medium truncate">{r.nom}</span>
                      {!r.succes && r.raison && <span className="text-gray-400 truncate">— {r.raison}</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Colonne droite — liste clients */}
            <div className="w-3/5 overflow-y-auto px-5 py-4">
              <p className="text-[11px] font-bold text-ockham-teal uppercase tracking-wider mb-3">
                <span className="text-ockham-navy/40 mr-1">3 —</span>Clients sélectionnés
              </p>

              {chargementContacts ? (
                <div className="flex items-center gap-2 py-8 justify-center text-xs text-gray-400">
                  <span className="w-3 h-3 border border-gray-300 border-t-transparent rounded-full animate-spin" />
                  Chargement des contacts…
                </div>
              ) : (
                <div className="space-y-2">
                  {etats.map((e, idx) => {
                    const contactsEmail = e.contacts.filter(c => c.email)
                    const perimetre = perimetres.get(e.client.code_dso)
                    const aContact = contactsEmail.length > 0
                    return (
                      <div
                        key={e.client.code_dso}
                        className={`border rounded-xl px-4 py-3 transition-colors ${aContact ? 'bg-white border-gray-200' : 'bg-amber-50/60 border-amber-200'}`}
                      >
                        <div className="flex items-start gap-3">
                          {/* Statut icône */}
                          <span className={`mt-0.5 w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 text-[10px] font-bold ${aContact ? 'bg-emerald-100 text-emerald-600' : 'bg-amber-100 text-amber-600'}`}>
                            {aContact ? '✓' : '⚠'}
                          </span>

                          <div className="flex-1 min-w-0">
                            {/* Identité */}
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-semibold text-gray-800 truncate">{e.client.nom}</span>
                              <span className="font-mono text-[10px] text-ockham-teal bg-ockham-teal-muted px-1.5 py-0.5 rounded">{e.client.code_dso}</span>
                              {/* Le montant NET qui partira dans l'email, pas
                                  l'encours de la fiche client : c'est celui-la
                                  qu'il faut pouvoir verifier avant d'envoyer. */}
                              <span className={`text-[11px] font-bold tabular-nums ${
                                (perimetre?.net ?? 0) < 0 ? 'text-emerald-600' : 'text-gray-700'
                              }`}>
                                {fmtEncours(perimetre?.net ?? 0)}
                              </span>
                              <span className="text-[10px] text-gray-400 tabular-nums">
                                {perimetre?.lignes.length ?? 0} ligne{(perimetre?.lignes.length ?? 0) > 1 ? 's' : ''}
                              </span>
                              {!!perimetre?.nbCredits && (
                                <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  {perimetre.nbCredits} avoir{perimetre.nbCredits > 1 ? 's' : ''} déduit{perimetre.nbCredits > 1 ? 's' : ''}
                                </span>
                              )}
                            </div>

                            {/* Contacts existants */}
                            {aContact && (
                              <div className="mt-1.5 space-y-0.5">
                                {contactsEmail.map(c => (
                                  <p key={c.id} className="text-[11px] text-ockham-teal">
                                    {[c.prenom, c.nom].filter(Boolean).join(' ')} — <span className="font-mono">{c.email}</span>
                                  </p>
                                ))}
                              </div>
                            )}

                            {/* Form ajout contact si aucun */}
                            {!aContact && (
                              <div className="mt-2 space-y-1.5">
                                <p className="text-[11px] text-amber-700 font-medium">Aucun contact — ajoutez-en un pour pouvoir envoyer</p>
                                <div className="flex items-center gap-1.5">
                                  <input
                                    value={e.nomForm}
                                    onChange={ev => setEtats(prev => prev.map((x, i) => i === idx ? { ...x, nomForm: ev.target.value } : x))}
                                    placeholder="Nom *"
                                    className="flex-1 border border-amber-200 focus:border-ockham-teal rounded-lg px-2.5 py-1.5 text-xs outline-none bg-white"
                                  />
                                  <input
                                    type="email"
                                    value={e.emailForm}
                                    onChange={ev => setEtats(prev => prev.map((x, i) => i === idx ? { ...x, emailForm: ev.target.value } : x))}
                                    placeholder="Email *"
                                    className="flex-1 border border-amber-200 focus:border-ockham-teal rounded-lg px-2.5 py-1.5 text-xs outline-none bg-white"
                                  />
                                  <button
                                    onClick={() => ajouterContact(idx)}
                                    disabled={e.ajoutEnCours || !e.nomForm.trim() || !e.emailForm.trim()}
                                    className="text-[11px] font-semibold px-3 py-1.5 bg-ockham-teal text-white rounded-lg hover:bg-ockham-teal-dark disabled:opacity-40 transition-colors whitespace-nowrap"
                                  >
                                    {e.ajoutEnCours ? '…' : '+ Ajouter'}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Footer */}
          <div className="flex gap-2 px-6 py-4 border-t border-gray-100 flex-shrink-0">
            {!progression.termine ? (
              <>
                {progression.enCours ? (
                  <button
                    onClick={() => setEnArrierePlan(true)}
                    className="flex-1 text-sm font-semibold text-white bg-emerald-500 hover:bg-emerald-600 py-2.5 rounded-lg transition-colors"
                  >
                    ✓ Retourner à la navigation
                  </button>
                ) : (
                  <button
                    onClick={onFermer}
                    className="flex-1 text-sm font-medium text-gray-500 border border-gray-200 py-2.5 rounded-lg hover:border-gray-300 transition-colors"
                  >
                    Annuler
                  </button>
                )}
                {/* CE BOUTON N'EST PAS REMPLACE PAR UN BOUTON-BARRE, et c'est
                    deliberé. Il porte deja la sortie de secours — pendant
                    l'envoi il devient « Arreter » — et un composant qui ne
                    saurait qu'afficher une progression la ferait disparaitre.
                    Une barre qui enleve le moyen de s'arreter est exactement
                    ce qu'on voulait eviter.

                    La barre vient donc DANS le bouton : le remplissage suit le
                    vrai compteur current/total, jamais une horloge. Le libelle
                    et l'action ne bougent pas. */}
                <button
                  onClick={progression.enCours ? demanderArret : handleEnvoyer}
                  disabled={progression.enCours ? arretAffiche : !peutEnvoyer}
                  role={progression.enCours ? 'progressbar' : undefined}
                  aria-valuemin={progression.enCours ? 0 : undefined}
                  aria-valuemax={progression.enCours ? progression.total : undefined}
                  aria-valuenow={progression.enCours ? progression.current : undefined}
                  className={`relative overflow-hidden flex-[2] flex items-center justify-center gap-2 disabled:opacity-40 text-sm font-semibold py-2.5 rounded-lg transition-colors ${
                    progression.enCours
                      ? 'bg-red-600 hover:bg-red-700 text-white'
                      : 'bg-ockham-teal hover:bg-ockham-teal-dark text-white'
                  }`}
                >
                  {progression.enCours && progression.total > 0 && (
                    <span
                      aria-hidden
                      className="absolute inset-y-0 left-0 bg-white/20"
                      style={{
                        width: `${(progression.current / progression.total) * 100}%`,
                        transition: 'width .4s cubic-bezier(.4,0,.2,1)',
                      }}
                    />
                  )}
                  <span className="relative z-[1] inline-flex items-center gap-2">
                  {compteARebours > 0
                    ? `⏹ Annuler · démarrage dans ${compteARebours} s`
                    : progression.enCours
                    ? (arretAffiche
                        // L'envoi en cours va jusqu'au bout : on n'interrompt
                        // pas un email à moitié parti.
                        ? `Arrêt après l'envoi en cours… ${progression.current}/${progression.total}`
                        : `⏹ Arrêter la séquence · ${progression.current}/${progression.total}`)
                    : estConnecte
                      ? `✉ Envoyer ${avecContact.length} email${avecContact.length > 1 ? 's' : ''} via ${nomProvider}`
                      : `✉ Enregistrer ${avecContact.length} relance${avecContact.length > 1 ? 's' : ''}`}
                  </span>
                </button>
              </>
            ) : (
              <button
                onClick={onFermer}
                className="flex-1 text-sm font-semibold text-white bg-ockham-teal hover:bg-ockham-teal-dark py-2.5 rounded-lg transition-colors"
              >
                ✓ Fermer
              </button>
            )}
          </div>
        </div>
      </div>
      </div>
    </>
  )
}
