// Vue principale : une ligne par client, expandable pour voir les factures
import { useState, useEffect, useRef, useMemo } from 'react'
import { ancienneteRelance } from '../../lib/pilotageRelances'
import toast from 'react-hot-toast'
import { buildEncoursHtml, fmtEurosEmail } from '../../lib/relanceEmail'
import type { FactureLigne } from '../../lib/relanceEmail'
import type { CompteClient, FactureDetail, StatutFacture, CommentaireFacture } from '../../types/client'
import { LignesFactures } from './LignesFactures'
import { Pagination } from '../Pagination'
import { useRole } from '../../contexts/RoleContext'
import { RisqueCell, NiveauCell, AncienneteCell } from './RelanceRisqueCell'
import type { NiveauRelance } from './RelanceRisqueCell'
import type { AlerteScore } from '../../hooks/useAlertesScore'

interface Props {
  clients: CompteClient[]
  chargement: boolean
  recherche: string
  getFactures: (code: string) => FactureDetail[]
  estChargement: (code: string) => boolean
  onExpand: (code: string) => void
  onChargerHistorique: (code: string) => void
  estHistoriqueCharge: (code: string) => boolean
  onStatutChange: (numero: string, statut: StatutFacture | null) => void
  onStatutsChange?: (numeros: string[], statut: StatutFacture | null) => Promise<boolean>
  onNePasRelancerChange?: (numeros: string[], valeur: boolean) => Promise<boolean>
  onHistorique: (fac: FactureDetail) => void
  onOptions: (client: CompteClient) => void
  onRelancer: (client: CompteClient) => void
  onCompenser?: (client: CompteClient) => void
  onCorriger?: (client: CompteClient) => void
  dernieresRelances?: Map<string, string>
  commentaires?: Map<string, CommentaireFacture>
  onOuvrirCommentaire?: (fac: FactureDetail) => void
  modeSelection?: boolean
  selection?: Set<string>
  onToggleSelection?: (code: string) => void
  onSelectionnerPage?: (codes: string[]) => void
  creditParClient?: Map<string, number>
  nbPiecesParClient?: Map<string, number>
  onToggleASuivre?: (codeDso: string) => void
  alertesSignal?: Map<string, AlerteScore>
  clientsEnAttente?: Set<string>
  // Date du calcul affiché. undefined = non fourni, le bandeau reste muet.
  dateCalcul?: string | null
}

const PAGE_SIZE = 25

// joursDepuis et ancienneteRelance vivent desormais dans lib/pilotageRelances :
// le filtre de pilotage applique la MEME regle d'anciennete que cette colonne.
// En double, l'une aurait fini corrigee sans l'autre, et le filtre aurait
// contredit ce que la colonne affiche.

/**
 * Grille de lecture de la colonne Niveau, au survol d'un « ? ».
 * Elle existe parce que la distinction N0 / tiret n'est pas devinable : un
 * zéro ressemble à une absence, alors qu'il désigne précisément un client
 * qu'il faut relancer et que personne n'a relancé.
 */
function AideNiveaux() {
  const LIGNES: { code: string; cls: string; texte: string }[] = [
    { code: 'N0',    cls: 'text-[#94A3B8]', texte: 'Échu au-delà du délai d\'alerte, jamais relancé. À relancer.' },
    { code: 'N1',    cls: 'text-[#0F172A]', texte: 'Une relance envoyée sur les factures encore ouvertes.' },
    { code: 'N2',    cls: 'text-[#0F172A]', texte: 'Deux relances envoyées.' },
    { code: 'N3',    cls: 'text-[#B91C1C]', texte: 'Trois relances ou plus. Mise en demeure recommandée.' },
    { code: 'GEL',   cls: 'text-[#94A3B8]', texte: 'Procédure collective. Hors cycle de relance.' },
    { code: 'PAUSE', cls: 'text-[#94A3B8]', texte: 'Client mis en attente. Niveau suspendu, pas remis à zéro.' },
    { code: '—',     cls: 'text-[#CBD5E1]', texte: 'Hors cycle : tout est soldé, ou rien n\'est assez ancien.' },
  ]
  return (
    <div className="relative group ml-1">
      <button
        type="button"
        aria-label="Comment lire la colonne Niveau"
        className="w-4 h-4 rounded-full border border-gray-300 text-gray-400 text-[9px] font-bold leading-none flex items-center justify-center hover:border-gray-500 hover:text-gray-600 transition-colors cursor-help"
      >
        ?
      </button>
      <div className="invisible group-hover:visible absolute left-0 top-6 z-30 w-[340px] rounded-lg border border-gray-200 bg-white shadow-xl p-3">
        <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-2">
          Niveau de relance
        </p>
        <ul className="space-y-1.5">
          {LIGNES.map(l => (
            <li key={l.code} className="flex gap-2 items-baseline">
              <span className={`font-mono text-[11px] font-semibold w-[42px] shrink-0 ${l.cls}`}>{l.code}</span>
              <span className="text-[11px] text-gray-600 leading-snug">{l.texte}</span>
            </li>
          ))}
        </ul>
        <p className="text-[10px] text-gray-400 mt-2.5 pt-2 border-t border-gray-100 leading-snug">
          Le niveau se calcule sur les factures encore ouvertes. Il redescend à
          mesure qu'elles sont réglées.
        </p>
      </div>
    </div>
  )
}

function fmt(n: number) {
  return n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
}

// Deux etats, volontairement : le filtre est le miroir exact du bouton Relancer.
// Une seule source, donc aucune contradiction possible entre les deux.
type EtatRelance = 'a_relancer' | 'aujourdhui'
const RELANCE_ETATS_TOUS = new Set<EtatRelance>(['a_relancer', 'aujourdhui'])

/** Vrai si la date tombe le jour civil courant, en heure locale. Volontairement
 *  pas "il y a moins de 24 h" : le marqueur doit se remettre a zero a minuit. */
function estAujourdhui(iso: string): boolean {
  const d = new Date(iso), n = new Date()
  return d.getFullYear() === n.getFullYear()
    && d.getMonth() === n.getMonth()
    && d.getDate() === n.getDate()
}

const STATUT_LABELS: Record<string, string> = {
  sauvegarde:   'Sauvegarde',
  liquidation:  'Liquidation',
  redressement: 'Redressement',
  cloture:      'Clôture',
}
const STATUT_CLASSES: Record<string, string> = {
  sauvegarde:   'bg-amber-50 border-amber-200 text-amber-700',
  liquidation:  'bg-red-50 border-red-200 text-red-700',
  redressement: 'bg-orange-50 border-orange-200 text-orange-700',
  cloture:      'bg-gray-50 border-gray-200 text-gray-500',
}
const STATUT_ICONES = {
  liquidation:  () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>,
  redressement: () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>,
  sauvegarde:   () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>,
  cloture:      () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>,
}

type SortDir = 'asc' | 'desc'

// Cinq colonnes n'affichent pas le champ dont elles portent le nom. Niveau, J+
// et Risque viennent de alertesSignal ; Encours TTC et Pièces actives sont
// recalculés depuis le cache des factures. Toutes passent donc par un
// accesseur : trier sur le nom de champ classerait sur un chiffre que personne
// ne voit à l'écran.
//
// C'est ce qui arrivait à Encours TTC, qui affiche le solde net des avoirs et
// se triait sur l'encours brut : tout client porteur d'un avoir descendait
// sous des montants plus petits que le sien.
const COL_NIVEAU = 'niveau_relance'
const COL_ANCIENNETE = 'jours_derniere_relance'
const COL_RISQUE = 'note_risque'
const COL_ENCOURS = 'encours_total'
const COL_PIECES = 'nb_impayees'

/** `videEnBas` : une valeur absente n'est pas une petite valeur, elle ne se
 *  classe pas. Les clients jamais relancés restent en bas dans les deux sens,
 *  sinon inverser le tri les remonterait en tête d'une liste de relance. */
function sortRows<T>(data: T[], valeur: (row: T) => unknown, dir: SortDir, videEnBas = false): T[] {
  return [...data].sort((a, b) => {
    const av = valeur(a), bv = valeur(b)
    if (videEnBas) {
      const aVide = av === null || av === undefined
      const bVide = bv === null || bv === undefined
      if (aVide || bVide) return aVide && bVide ? 0 : aVide ? 1 : -1
    }
    const x = av ?? '', y = bv ?? ''
    const cmp = typeof x === 'number' && typeof y === 'number'
      ? x - y
      : String(x).localeCompare(String(y), 'fr-FR', { numeric: true })
    return dir === 'asc' ? cmp : -cmp
  })
}

function ColTh({ label, col, sort, dir, onSort, align = 'left', title }: {
  label: string; col: string
  sort: string; dir: SortDir
  onSort: (col: string) => void
  align?: 'left' | 'right' | 'center'
  title?: string
}) {
  const active = sort === col
  const alignCls = align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start'
  return (
    <th
      onClick={() => onSort(col)}
      title={title}
      className={`px-2 py-2.5 text-[10px] font-semibold uppercase tracking-wider cursor-pointer select-none hover:text-gray-600 transition-colors ${active ? 'text-ockham-teal' : 'text-gray-400'}`}
    >
      <span className={`flex items-center gap-1 leading-tight ${alignCls}`}>
        {label}
        <span className={`text-[9px] ${active ? 'text-ockham-teal' : 'text-gray-300'}`}>
          {active ? (dir === 'asc' ? '▲' : '▼') : '⬍'}
        </span>
      </span>
    </th>
  )
}

async function copierEncours(c: CompteClient, factures: FactureDetail[]) {
  const date = new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' })
  const lignes = factures.filter(f => Math.abs(f.reste_du) > 0.005)
  const total = lignes.reduce((s, f) => s + f.reste_du, 0)

  const factureLignes: FactureLigne[] = lignes.map(f => ({
    numero: f.numero_piece,
    montantTtc: f.montant_ttc,
    restedu: f.reste_du,
    echeance: f.date_echeance ?? null,
    pdfUrl: (f as FactureDetail & { axonaut_pdf_url?: string | null }).axonaut_pdf_url ?? null,
  }))

  // Un bloc autonome, et non un email. Passer par le constructeur d'email
  // déposait dans le message de l'opérateur le filet navy — une barre noire en
  // travers de son texte — et « Propulsé par Ockham Finance » juste au-dessus
  // de SA signature. Voir buildEncoursHtml pour le raisonnement complet.
  const html = buildEncoursHtml(c.nom, factureLignes)

  const sep = '─'.repeat(68)
  const plainText = [
    `ENCOURS CLIENT — ${c.nom} (${c.code_dso})`,
    `État au ${date}`,
    sep,
    `  ${'Facture'.padEnd(16)}   ${'Restant dû'.padStart(14)}   Échéance`,
    sep,
    ...lignes.map(f => {
      const ech = f.date_echeance
        ? new Date(f.date_echeance).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: '2-digit' })
        : '—'
      return `  ${f.numero_piece.padEnd(16)}   ${fmtEurosEmail(f.reste_du).padStart(14)}   ${ech}`
    }),
    sep,
    `  ${'Solde net'.padEnd(16)}   ${fmtEurosEmail(total).padStart(14)}`,
    // Pas de mention Ockham : comme la version riche, ce bloc est collé dans
    // le message de l'opérateur, au-dessus de sa propre signature.
  ].join('\n')

  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plainText], { type: 'text/plain' }),
      }),
    ])
  } catch {
    await navigator.clipboard.writeText(plainText)
  }
  toast.success(`Encours ${c.nom} copié`)
}

export function TableComptesClients({ clients, chargement, recherche, getFactures, estChargement, onExpand, onChargerHistorique, estHistoriqueCharge, onStatutChange, onStatutsChange, onNePasRelancerChange, onHistorique, onOptions, onRelancer, onCompenser, onCorriger, dernieresRelances, commentaires, onOuvrirCommentaire, modeSelection = false, selection = new Set(), onToggleSelection, onSelectionnerPage, creditParClient, nbPiecesParClient, onToggleASuivre, alertesSignal, clientsEnAttente, dateCalcul }: Props) {
  const { peutModifier } = useRole()
  const [ouvert, setOuvert] = useState<string | null>(null)
  const [page, setPage] = useState(0)
  const [sortCol, setSortCol] = useState<string>(COL_ENCOURS)
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [filtreAlertes, setFiltreAlertes] = useState(false)
  const [filtreASuivre, setFiltreASuivre] = useState(false)
  const [filtreNiveau, setFiltreNiveau] = useState<'tous' | NiveauRelance>('tous')
  const [pendingUnfollow, setPendingUnfollow] = useState<string | null>(null)
  const [filtresRelance, setFiltresRelance] = useState<Set<EtatRelance>>(new Set(RELANCE_ETATS_TOUS))
  const [relancePopupOpen, setRelancePopupOpen] = useState(false)
  const relancePopupPos = useRef<{ top: number; left: number }>({ top: 0, left: 0 })
  const relancePopupRef = useRef<HTMLDivElement>(null)
  const checkboxToutRef = useRef<HTMLInputElement>(null)

  const nbAlertes = clients.filter(c => c.relance_auto_alerte).length

  // Réinitialiser la page uniquement quand la recherche change (pas lors d'un refresh data)
  useEffect(() => { setPage(0) }, [recherche])
  // Fermer le panneau ouvert uniquement si le client n'est plus dans la liste
  useEffect(() => { if (ouvert && !clients.find(c => c.code_dso === ouvert)) setOuvert(null) }, [clients, ouvert])
  useEffect(() => {
    if (!relancePopupOpen) return
    function onClickOutside(e: MouseEvent) {
      if (relancePopupRef.current && !relancePopupRef.current.contains(e.target as Node)) setRelancePopupOpen(false)
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [relancePopupOpen])

  function toggle(code: string) {
    if (modeSelection) { onToggleSelection?.(code); return }
    if (ouvert === code) { setOuvert(null) }
    else { setOuvert(code); onExpand(code) }
  }

  function handleSort(col: string) {
    setSortCol(prev => {
      if (prev === col) {
        setSortDir(d => d === 'asc' ? 'desc' : 'asc')
        return col
      }
      setSortDir('desc')
      return col
    })
    setPage(0)
  }

  // Ces calculs et ce hook doivent rester AVANT les early returns pour ne jamais
  // modifier le nombre de hooks appelés entre deux rendus (règle React).
  function etatRelance(c: CompteClient): EtatRelance {
    const derniere = dernieresRelances?.get(c.code_dso)
    return derniere && estAujourdhui(derniere) ? 'aujourdhui' : 'a_relancer'
  }
  function toggleRelance(v: EtatRelance) {
    setFiltresRelance(prev => { const next = new Set(prev); if (next.has(v)) next.delete(v); else next.add(v); return next })
    setPage(0)
  }
  const clientsFiltresBase = clients
    .filter(c => !filtreAlertes || c.relance_auto_alerte)
    .filter(c => !filtreASuivre || c.a_suivre)
    .filter(c => filtresRelance.size === RELANCE_ETATS_TOUS.size || filtresRelance.has(etatRelance(c)))

  const niveauCounts = useMemo(() => {
    const counts: Record<string, number> = { '0': 0, '1': 0, '2': 0, '3': 0, 'gel': 0 }
    if (!alertesSignal) return counts
    for (const c of clientsFiltresBase) {
      const a = alertesSignal.get(c.code_dso)
      // Pas de score calculé : le client n'est pas en retard, il n'entre dans
      // aucun niveau. Le compter en N0 gonflerait la liste "jamais relancé"
      // avec des clients qu'il n'y a aucune raison de relancer.
      if (!a) continue
      if (a.est_gele) { counts['gel']++; continue }
      counts[String(a.niveau_relance)]++
    }
    return counts
  }, [clientsFiltresBase, alertesSignal])

  const clientsFiltres = clientsFiltresBase
    .filter(c => {
      if (!alertesSignal || filtreNiveau === 'tous') return true
      const a = alertesSignal.get(c.code_dso)
      if (filtreNiveau === 'gel') return a?.est_gele ?? false
      if (!a) return false
      if (a.est_gele) return false
      return a.niveau_relance === filtreNiveau
    })
  // RÈGLE : chaque branche ci-dessous doit reproduire À L'IDENTIQUE l'expression
  // qui calcule la cellule correspondante dans le <tbody>, valeurs par défaut
  // comprises. Toute divergence rouvre le bug : la liste se classe sur un
  // chiffre absent de l'écran.
  //
  // Les trois colonnes issues de alertes_score. Un seul test pour deux faits,
  // parce qu'ils ont la même cause : la valeur vient d'ailleurs que de la ligne
  // client, et elle peut ne pas exister du tout. Un client sans ligne de score
  // n'a donc pas un petit score, il n'en a pas — d'où videEnBas, qui le laisse
  // en bas dans les deux sens. Encours et Pièces, eux, valent toujours un
  // nombre : ils se trient par accesseur mais ne sont jamais vides.
  const triAlerte = sortCol === COL_NIVEAU || sortCol === COL_ANCIENNETE || sortCol === COL_RISQUE
  function valeurTri(c: CompteClient): unknown {
    // Solde net : même soustraction qu'à l'affichage (ligne « soldeNet »).
    if (sortCol === COL_ENCOURS) return c.encours_total - (creditParClient?.get(c.code_dso) ?? 0)
    // Pièces actives : avoirs compris, comptes _compte exclus — et le même
    // repli sur nb_impayees quand le cache des factures n'est pas fourni.
    if (sortCol === COL_PIECES) return nbPiecesParClient?.get(c.code_dso) ?? c.nb_impayees
    if (!triAlerte) return (c as unknown as Record<string, unknown>)[sortCol]
    const a = alertesSignal?.get(c.code_dso)
    // Le gel ne se traite pas pareil selon la colonne, et c'est volontaire :
    // RisqueCell AFFICHE le score d'un client gelé (barré), alors que
    // NiveauCell et AncienneteCell le masquent. Le tri suit l'affichage.
    if (sortCol === COL_RISQUE) return a?.score_risque ?? null
    if (!a || a.est_gele) return null
    if (sortCol === COL_NIVEAU) return a.niveau_relance
    return ancienneteRelance(a.jours_derniere_relance, dernieresRelances?.get(c.code_dso))
  }
  const clientsTries = sortRows(clientsFiltres, valeurTri, sortDir, triAlerte)
  const nbPages = Math.ceil(clientsTries.length / PAGE_SIZE)
  const clientsPage = clientsTries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  const thProps = { sort: sortCol, dir: sortDir, onSort: handleSort }

  const tousPageCoches = modeSelection && clientsPage.length > 0 && clientsPage.every(c => selection.has(c.code_dso))
  const quelquesPageCoches = modeSelection && clientsPage.some(c => selection.has(c.code_dso)) && !tousPageCoches
  useEffect(() => {
    if (checkboxToutRef.current) checkboxToutRef.current.indeterminate = quelquesPageCoches
  }, [quelquesPageCoches])

  if (chargement) return <div className="bg-white border border-gray-200 rounded-xl shadow-sm flex items-center justify-center py-16 text-sm text-gray-400">Chargement…</div>
  if (!clients.length) return <div className="bg-white border border-gray-200 rounded-xl shadow-sm flex items-center justify-center py-16 text-sm text-gray-400">Aucun client trouvé.</div>

  // overflow-x-auto, plus clip : les colonnes ayant désormais une largeur fixe,
  // elles ne se compressent plus sur un écran étroit. Couper aurait rendu les
  // boutons Relancer inatteignables ; on fait défiler à la place. Sans danger
  // pour les menus : ils sont tous en position fixed.
  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-x-auto min-h-[1400px]">
      {nbAlertes > 0 && (
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-gray-100 bg-amber-50">
          <span className="w-2 h-2 rounded-full bg-amber-500 flex-shrink-0" />
          <span className="text-xs text-amber-700 font-medium flex-1">
            {nbAlertes} client{nbAlertes > 1 ? 's' : ''} avec une alerte de contact
          </span>
          <button
            onClick={() => { setFiltreAlertes(f => !f); setPage(0) }}
            className={`text-[11px] font-semibold px-2.5 py-1 rounded-md border transition-colors ${
              filtreAlertes
                ? 'bg-amber-500 text-white border-amber-500'
                : 'bg-white text-amber-700 border-amber-300 hover:bg-amber-100'
            }`}
          >
            {filtreAlertes ? 'Voir tous' : 'Filtrer'}
          </button>
        </div>
      )}
      {dateCalcul !== undefined && dateCalcul !== new Date().toISOString().split('T')[0] && (
        <div className="flex items-center gap-2 px-4 py-2 border-b border-amber-200 bg-amber-50">
          <span className="text-xs text-amber-700 font-medium">
            {dateCalcul
              ? `Niveaux et scores calculés le ${new Date(dateCalcul).toLocaleDateString('fr-FR')}, pas aujourd'hui.`
              : "Niveaux et scores jamais calculés. La colonne Niveau est vide — ce n'est pas un N0."}
          </span>
        </div>
      )}
      {alertesSignal && alertesSignal.size > 0 && (
        <div className="flex items-center gap-1 px-4 py-2 border-b border-gray-100 bg-gray-50/50">
          <span className="px-2 text-[10px] font-bold uppercase tracking-wider text-gray-400 border-r border-gray-200 pr-2 mr-1">Niveau</span>
          {(['tous', 0, 1, 2, 3, 'gel'] as const).map(v => {
            const active = filtreNiveau === v
            const count = v === 'tous' ? null : niveauCounts[String(v)]
            const label = v === 'tous' ? 'Tous' : v === 'gel' ? 'GEL' : `N${v}`
            const colorActive = v === 3 ? 'bg-[#B91C1C] text-white' : v === 'gel' ? 'bg-slate-500 text-white' : 'bg-[#0E1A2B] text-white'
            const colorText = v === 3 ? 'text-[#B91C1C]' : (v === 'gel' || v === 0) ? 'text-slate-400' : 'text-gray-600'
            const titre = v === 'tous' ? 'Tous les clients'
              : v === 'gel' ? 'Clients en procédure collective, hors cycle de relance'
              : v === 0 ? 'En retard, jamais relancé sur les factures encore ouvertes'
              : `${v} relance${v > 1 ? 's' : ''} envoyée${v > 1 ? 's' : ''} sur les factures encore ouvertes`
            return (
              <button
                key={String(v)}
                onClick={() => { setFiltreNiveau(active && v !== 'tous' ? 'tous' : v); setPage(0) }}
                title={titre}
                className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-semibold transition-colors ${active ? colorActive : `${colorText} hover:bg-gray-100`}`}
              >
                {label}{count !== null && <span className={`ml-1 font-normal ${active ? 'opacity-70' : 'text-gray-400'}`}>{count}</span>}
              </button>
            )
          })}
          <AideNiveaux />
        </div>
      )}
      {/* table-fixed : les largeurs ci-dessous font loi, le navigateur ne les
          recalcule plus selon le contenu de la page affichée. Sans ça, une
          colonne se rétrécit dès que la page n'a que des valeurs courtes, puis
          s'élargit à la page suivante — et une valeur trop large part à la
          ligne, ce qui fait sauter la hauteur de la ligne entière.
          Seul « Nom » n'a pas de largeur : il absorbe ce qui reste, donc le
          tableau ne dépasse jamais son cadre, quelle que soit la fenêtre. */}
      <table className="w-full table-fixed min-w-[1000px]">
        {/* Chaque largeur tient le plus large des deux : le contenu, ou
            l'en-tête avec sa flèche de tri. Un en-tête d'un seul mot
            (GROUPEMENT, RISQUE) ne peut pas revenir à la ligne : s'il déborde,
            il déborde pour de bon. D'où la marge sur ces colonnes-là. */}
        <colgroup>
          <col className="w-9" />       {/* chevron / case à cocher */}
          <col className="w-[92px]" />  {/* Code */}
          <col />                       {/* Nom — prend tout ce qui reste */}
          <col className="w-[116px]" /> {/* Encours TTC */}
          <col className="w-[84px]" />  {/* Pièces actives */}
          <col className="w-[76px]" />  {/* Risque */}
          <col className="w-[80px]" />  {/* Niveau : jauge + code N */}
          <col className="w-[60px]" />  {/* J+ */}
          <col className="w-[68px]" />  {/* À suivre */}
          <col className="w-[112px]" /> {/* Statut juridique */}
          <col className="w-[108px]" /> {/* Groupement */}
          <col className="w-[152px]" /> {/* Relances : deux boutons */}
        </colgroup>
        <thead>
          <tr className="bg-gray-50 border-b border-gray-100">
            <th className="w-8 px-2 py-2.5 text-center">
              {modeSelection && (
                <input
                  ref={checkboxToutRef}
                  type="checkbox"
                  checked={tousPageCoches}
                  onChange={() => {
                    if (tousPageCoches) onSelectionnerPage?.([])
                    else onSelectionnerPage?.(clientsPage.map(c => c.code_dso))
                  }}
                  className="accent-ockham-teal w-4 h-4 rounded cursor-pointer"
                />
              )}
            </th>
            <ColTh label="Code" col="code_dso" {...thProps} align="left" />
            <ColTh label="Nom" col="nom" {...thProps} align="left" />
            <ColTh label="Encours TTC" col={COL_ENCOURS} {...thProps} align="right" title="Solde net : encours facturé moins les avoirs et sur-lettrages. Le tri suit ce montant." />
            <ColTh label="Pièces actives" col={COL_PIECES} {...thProps} align="center" />
            <ColTh label="Risque" col={COL_RISQUE} {...thProps} align="left" />
            <ColTh
              label="Niveau" col={COL_NIVEAU} {...thProps} align="left"
              title="Relances envoyées au client sur les factures encore ouvertes. N3 : mise en demeure recommandée."
            />
            <ColTh
              label="J+" col={COL_ANCIENNETE} {...thProps} align="right"
              title="Ancienneté de la dernière relance, en jours, sur une facture encore ouverte. Recalculé chaque nuit : une relance envoyée aujourd’hui n’apparaît ici que demain."
            />
            <th
              onClick={() => { setFiltreASuivre(f => !f); setPage(0) }}
              className={`px-2 py-2.5 text-center cursor-pointer select-none hover:text-gray-600 transition-colors ${filtreASuivre ? 'text-ockham-teal' : 'text-gray-400'}`}
              title={filtreASuivre ? 'Voir tous les clients' : 'Filtrer : À Suivre uniquement'}
            >
              <span className="flex items-center justify-center gap-1 text-[10px] font-semibold uppercase tracking-wider">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                  <circle cx="12" cy="12" r="3" {...(filtreASuivre ? { fill: 'currentColor', fillOpacity: '0.3' } : {})}/>
                </svg>
                À Suivre
                {filtreASuivre && <span className="text-[9px]">▼</span>}
              </span>
            </th>
            <ColTh label="Statut juridique" col="statut_juridique" {...thProps} align="left" />
            <ColTh label="Groupement" col="code_groupement" {...thProps} align="left" />
            <th
              onMouseDown={e => e.stopPropagation()}
              onClick={e => {
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                relancePopupPos.current = { top: rect.bottom + 4, left: Math.max(4, rect.right - 215) }
                setRelancePopupOpen(o => !o)
              }}
              className={`text-center px-2 py-2.5 text-[10px] font-semibold uppercase tracking-wider cursor-pointer select-none hover:text-gray-600 transition-colors ${filtresRelance.size < RELANCE_ETATS_TOUS.size ? 'text-ockham-teal' : 'text-gray-400'}`}
            >
              <span className="flex items-center justify-center gap-1">
                Relances
                <span className={`text-[9px] ${filtresRelance.size < RELANCE_ETATS_TOUS.size ? 'text-ockham-teal' : 'text-gray-300'}`}>{filtresRelance.size < RELANCE_ETATS_TOUS.size - 1 ? '▼' : '⬍'}</span>
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {clientsPage.map(c => {
            const estOuvert = ouvert === c.code_dso
            const factures = getFactures(c.code_dso)
            // nb_factures_total - nb_impayees = factures entièrement réglées (stats SQL, indépendant du cache)
            const nbReglees = c.nb_factures_total - c.nb_impayees
            const estSelectionne = selection.has(c.code_dso)
            const credit = creditParClient?.get(c.code_dso) ?? 0
            const soldeNet = c.encours_total - credit
            const nbPieces = nbPiecesParClient?.get(c.code_dso) ?? c.nb_impayees
            const alerte = alertesSignal?.get(c.code_dso)
            // Pas de ligne de score veut dire deux choses distinctes : le
            // client est en pause, ou il est hors cycle. Aucune des deux n'est
            // un N0, qui signifie « en retard et jamais relancé ».
            const signalLevel: NiveauRelance = c.relance_bloquee ? 'stop'
              : alerte?.est_gele ? 'gel'
              : alerte ? (alerte.niveau_relance as 0 | 1 | 2 | 3)
              : clientsEnAttente?.has(c.code_dso) ? 'attente'
              : 'hors_cycle'
            const signalScore = alerte?.score_risque ?? null
            // Meme source que le filtre : le bouton et le filtre ne peuvent pas
            // se contredire.
            const relanceEtat = etatRelance(c)
            return (
              <>
                <tr
                  key={c.code_dso}
                  onClick={() => toggle(c.code_dso)}
                  // h-16 : toutes les lignes font la même hauteur, qu'un nom
                  // tienne sur une ligne ou deux. Sans ça la grille respire
                  // différemment à chaque ligne et l'œil ne suit plus.
                  className={`h-16 cursor-pointer transition-colors border-b border-gray-50 ${
                    modeSelection
                      ? estSelectionne ? 'bg-ockham-teal-muted' : c.relance_bloquee ? 'bg-slate-100/70 hover:bg-slate-100' : 'hover:bg-gray-50'
                      : estOuvert ? 'bg-ockham-teal-muted border-b-0' : c.relance_bloquee ? 'bg-slate-100/70 hover:bg-slate-100' : 'hover:bg-gray-50'
                  }`}
                >
                  <td className="px-2 py-3 text-center" onClick={e => { e.stopPropagation(); toggle(c.code_dso) }}>
                    {modeSelection ? (
                      c.relance_bloquee ? (
                        <span title="Relances suspendues : ce compte ne peut pas être relancé">
                          <input type="checkbox" checked={false} disabled readOnly
                            className="w-4 h-4 rounded opacity-30 cursor-not-allowed" />
                        </span>
                      ) : (
                        <input
                          type="checkbox"
                          checked={estSelectionne}
                          onChange={() => onToggleSelection?.(c.code_dso)}
                          className="accent-ockham-teal w-4 h-4 rounded cursor-pointer"
                        />
                      )
                    ) : (
                      <span className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[10px] transition-transform ${estOuvert ? 'bg-ockham-teal text-white rotate-90' : 'bg-gray-100 text-gray-500'}`}>▶</span>
                    )}
                  </td>
                  <td className="px-2 py-3">
                    <span className="inline-block font-mono text-xs font-bold text-ockham-teal bg-ockham-teal-muted px-2 py-0.5 rounded whitespace-nowrap">{c.code_dso}</span>
                  </td>
                  <td className="px-2 py-3">
                    {/* leading-tight : deux lignes de nom tiennent dans les
                        64 px de la ligne, sans la pousser. */}
                    <span className="text-sm font-semibold text-gray-800 leading-tight line-clamp-2">{c.nom}</span>
                  </td>
                  <td className="px-2 py-3 text-right">
                    <span className={`font-mono font-bold text-sm tabular-nums whitespace-nowrap ${soldeNet > 0 ? 'text-gray-900' : 'text-gray-400'}`}>{fmt(soldeNet)}</span>
                  </td>
                  <td className="px-2 py-3 text-center">
                    <span className={`text-sm font-bold tabular-nums ${nbPieces > 0 ? 'text-gray-800' : 'text-gray-300'}`}>{nbPieces}</span>
                  </td>
                  <td className="px-2 py-3">
                    <RisqueCell score={signalScore} frozen={alerte?.est_gele ?? false} />
                  </td>
                  <td className="px-2 py-3">
                    <NiveauCell level={signalLevel} />
                  </td>
                  <td className="px-2 py-3 text-right">
                    <AncienneteCell
                      level={signalLevel}
                      jours={ancienneteRelance(
                        alerte?.jours_derniere_relance ?? null,
                        dernieresRelances?.get(c.code_dso),
                      )}
                    />
                  </td>
                  <td className="px-2 py-3 text-center">
                    <button
                      onClick={e => { e.stopPropagation(); c.a_suivre ? setPendingUnfollow(c.code_dso) : onToggleASuivre?.(c.code_dso) }}
                      disabled={!peutModifier || !onToggleASuivre}
                      title={c.a_suivre ? 'Retirer de "À Suivre"' : 'Marquer À Suivre'}
                      className={`p-1 rounded transition-colors ${
                        c.a_suivre
                          ? 'text-ockham-teal'
                          : 'text-gray-300 hover:text-ockham-teal'
                      } ${(!peutModifier || !onToggleASuivre) ? 'cursor-default' : 'cursor-pointer'}`}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={c.a_suivre ? '2.5' : '2'} strokeLinecap="round" strokeLinejoin="round">
                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                        <circle cx="12" cy="12" r="3" {...(c.a_suivre ? { fill: 'currentColor', fillOpacity: '0.35' } : {})}/>
                      </svg>
                    </button>
                  </td>
                  <td className="px-2 py-3">
                    {c.statut_juridique ? (() => {
                      const Icon = STATUT_ICONES[c.statut_juridique!]
                      return (
                        <span className={`inline-flex items-center gap-1.5 text-[10px] font-medium px-2 py-0.5 rounded border ${STATUT_CLASSES[c.statut_juridique!]}`}>
                          {Icon && <Icon />}
                          {STATUT_LABELS[c.statut_juridique!]}
                        </span>
                      )
                    })() : (
                      <span className="text-[10px] text-gray-300">—</span>
                    )}
                  </td>
                  <td className="px-2 py-3">
                    {c.code_groupement ? (
                      <span className="font-mono text-[11px] bg-gray-50 text-gray-500 px-2 py-0.5 rounded border border-gray-200">{c.code_groupement}</span>
                    ) : <span className="text-[10px] text-gray-300">—</span>}
                  </td>
                  <td className="px-2 py-3 text-center">
                    <div className="flex items-center justify-center gap-1.5">
                      {estOuvert ? (
                        <>
                          {/* Mode déroulé : icônes SVG compactes */}
                          {peutModifier && (() => {
                            if (c.relance_bloquee) return (
                              <button disabled title={`Relances suspendues${c.relance_bloquee_motif ? ' — ' + c.relance_bloquee_motif : ''}`}
                                className="w-7 h-7 flex items-center justify-center rounded-md border border-slate-300 text-slate-400 bg-slate-100 cursor-not-allowed">
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9"/><line x1="7" y1="17" x2="17" y2="7"/></svg>
                              </button>
                            )
                            if (c.nb_impayees === 0) return (
                              <button disabled title="Aucune facture impayée"
                                className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-200 text-gray-300 bg-gray-50 cursor-not-allowed">
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
                              </button>
                            )
                            return (
                              <button
                                onClick={e => { e.stopPropagation(); onRelancer(c) }}
                                title={relanceEtat === 'aujourdhui' ? 'Déjà relancé aujourd’hui' : 'Relancer'}
                                className={`w-7 h-7 flex items-center justify-center rounded-md border transition-all ${
                                  relanceEtat === 'aujourdhui'
                                    ? 'bg-emerald-50 text-emerald-600 border-emerald-300 hover:bg-emerald-100'
                                    : 'bg-ockham-teal text-white border-ockham-teal hover:bg-ockham-teal-dark'
                                }`}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
                              </button>
                            )
                          })()}
                          {onCompenser && peutModifier && (() => {
                            const aSources = factures.some(f => f.reste_du < -0.005 && !f.numero_piece.startsWith('411_'))
                            if (!aSources) return null
                            return (
                              <button
                                onClick={e => { e.stopPropagation(); onCompenser(c) }}
                                title="Compenser un avoir ou un crédit avec une ou plusieurs factures"
                                className="w-7 h-7 flex items-center justify-center rounded-md border border-violet-300 text-violet-700 bg-violet-50 hover:bg-violet-100 hover:border-violet-400 transition-all"
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>
                              </button>
                            )
                          })()}
                          {onCorriger && peutModifier && (() => {
                            // getFactures ne renvoie que les factures ouvertes tant que
                            // l'historique du client n'a pas ete charge. Or une affectation
                            // erronee rend justement la facture soldee, donc invisible ici.
                            // On se fie donc au compteur de la ligne, toujours complet :
                            // s'il existe une facture reglee, il y a quelque chose a corriger.
                            const aAffectation = nbReglees > 0 || factures.some(f =>
                              f.montant_ttc - f.reste_du > 0.005 && !f.numero_piece.startsWith('411_')
                            )
                            if (!aAffectation) return null
                            return (
                              <button
                                onClick={e => { e.stopPropagation(); onCorriger(c) }}
                                title="Corriger une affectation de reglement entre factures"
                                className="w-7 h-7 flex items-center justify-center rounded-md border border-amber-300 text-amber-700 bg-amber-50 hover:bg-amber-100 hover:border-amber-400 transition-all"
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 2v6h6"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L3 8"/></svg>
                              </button>
                            )
                          })()}
                          <button
                            onClick={e => { e.stopPropagation(); copierEncours(c, factures) }}
                            title="Copier l'encours pour un mail"
                            className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-300 text-gray-500 bg-white hover:border-ockham-teal hover:text-ockham-teal transition-all"
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                          </button>
                          <div className="relative inline-block">
                            <button
                              onClick={e => { e.stopPropagation(); onOptions(c) }}
                              title="Options"
                              className="w-7 h-7 flex items-center justify-center rounded-md border border-gray-300 text-gray-500 bg-white hover:border-ockham-teal hover:text-ockham-teal transition-all"
                            >
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                            </button>
                            {c.relance_auto_alerte && (
                              <span className="absolute -top-1.5 -right-1.5 w-3 h-3 rounded-full bg-amber-500 border-2 border-white"
                                title="Problème de contact détecté — ouvrez Options › Relances pour traiter." />
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          {/* Mode replié : boutons texte Relancer + Options uniquement */}
                          {peutModifier && (() => {
                            if (c.relance_bloquee) return (
                              <button disabled
                                className="text-[10px] font-semibold px-2.5 py-1 rounded-md border border-slate-300 text-slate-400 bg-slate-100 cursor-not-allowed"
                                title={`Relances suspendues${c.relance_bloquee_motif ? ' — ' + c.relance_bloquee_motif : ''}`}
                              >
                                Suspendu
                              </button>
                            )
                            if (c.nb_impayees === 0) return (
                              <button disabled
                                className="text-[10px] font-semibold px-2.5 py-1 rounded-md border border-gray-200 text-gray-300 bg-gray-50 cursor-not-allowed"
                                title="Aucune facture impayée"
                              >
                                ✉ Relancer
                              </button>
                            )
                            return (
                              <button
                                onClick={e => { e.stopPropagation(); onRelancer(c) }}
                                title={relanceEtat === 'aujourdhui' ? 'Déjà relancé aujourd’hui' : 'Relancer'}
                                className={`text-[10px] font-semibold px-2.5 py-1 rounded-md border transition-all ${
                                  relanceEtat === 'aujourdhui'
                                    ? 'bg-emerald-50 text-emerald-600 border-emerald-300 hover:bg-emerald-100'
                                    : 'bg-ockham-teal text-white border-ockham-teal hover:bg-ockham-teal-dark'
                                }`}
                              >
                                {relanceEtat === 'aujourdhui' ? '✓ Relancé' : '✉ Relancer'}
                              </button>
                            )
                          })()}
                          <div className="relative inline-block">
                            <button
                              onClick={e => { e.stopPropagation(); onOptions(c) }}
                              className="text-[10px] font-semibold text-gray-600 bg-white border border-gray-300 shadow-sm px-2.5 py-1 rounded-md hover:border-ockham-teal hover:text-ockham-teal transition-all"
                            >
                              ⚙ Options
                            </button>
                            {c.relance_auto_alerte && (
                              <span className="absolute -top-1.5 -right-1.5 w-3 h-3 rounded-full bg-amber-500 border-2 border-white"
                                title="Problème de contact détecté — ouvrez Options › Relances pour traiter." />
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </td>
                </tr>

                {estOuvert && !modeSelection && (
                  <tr key={`${c.code_dso}-fac`}>
                    <td colSpan={12} className="px-0 py-0 border-b border-gray-100">
                      <div className="bg-gray-50 border-l-2 border-ockham-teal ml-0 overflow-hidden">
                        {factures.length === 0 && nbReglees > 0 && !estHistoriqueCharge(c.code_dso) ? (
                          // Toutes les factures sont réglées — pas d'impayée en mémoire
                          <div className="py-3 text-center">
                            <p className="text-xs text-emerald-600 font-medium mb-2">✓ Toutes les factures sont réglées</p>
                            <button
                              onClick={e => { e.stopPropagation(); onChargerHistorique(c.code_dso) }}
                              className="text-[11px] font-medium text-ockham-teal hover:text-ockham-teal-dark hover:underline transition-colors"
                            >
                              + Charger {nbReglees} facture{nbReglees > 1 ? 's' : ''} réglée{nbReglees > 1 ? 's' : ''}
                            </button>
                          </div>
                        ) : (
                          <>
                            <LignesFactures
                              factures={factures}
                              chargement={estChargement(c.code_dso)}
                              onStatutChange={onStatutChange}
                              onStatutsChange={onStatutsChange}
                              onNePasRelancerChange={onNePasRelancerChange}
                              onHistorique={onHistorique}
                              commentaires={commentaires}
                              onOuvrirCommentaire={onOuvrirCommentaire}
                              recherche={recherche}
                              compact
                            />
                            {nbReglees > 0 && !estHistoriqueCharge(c.code_dso) && (
                              <div className="mt-2 text-center">
                                <button
                                  onClick={e => { e.stopPropagation(); onChargerHistorique(c.code_dso) }}
                                  className="text-[11px] font-medium text-ockham-teal hover:text-ockham-teal-dark hover:underline transition-colors"
                                >
                                  + Charger {nbReglees} facture{nbReglees > 1 ? 's' : ''} réglée{nbReglees > 1 ? 's' : ''}
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                )}
              </>
            )
          })}
        </tbody>
      </table>

      <Pagination page={page} total={nbPages} onChange={setPage} />

      {pendingUnfollow && (() => {
        const clientCible = clients.find(c => c.code_dso === pendingUnfollow)
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm mx-4 overflow-hidden">
              <div className="px-6 py-4 flex items-center gap-3" style={{ background: '#0E1A2B' }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#4CC5BB" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                  <circle cx="12" cy="12" r="3" fill="#4CC5BB" fillOpacity="0.3"/>
                </svg>
                <h2 className="text-sm font-bold text-white">Ne plus suivre ce client ?</h2>
              </div>
              <div className="px-5 py-5 flex flex-col items-center gap-4 text-center">
                <p className="text-xs text-gray-500 leading-relaxed">
                  Retirer <span className="font-semibold text-gray-800">{clientCible?.nom ?? pendingUnfollow}</span> de la liste "À suivre" ?
                </p>
                <div className="flex gap-2.5 justify-center">
                  <button
                    onClick={() => { onToggleASuivre?.(pendingUnfollow); setPendingUnfollow(null) }}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[11.5px] font-semibold border border-teal-600/30 bg-teal-600/[0.07] text-teal-700 hover:bg-teal-600/[0.14] transition-colors"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                    Oui, retirer
                  </button>
                  <button
                    onClick={() => setPendingUnfollow(null)}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[11.5px] font-semibold border border-red-500/25 bg-red-500/[0.06] text-red-600 hover:bg-red-500/[0.12] transition-colors"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    Annuler
                  </button>
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {relancePopupOpen && (
        <div
          ref={relancePopupRef}
          className="fixed z-50 bg-white border border-gray-200 rounded-xl shadow-lg py-2 min-w-[215px]"
          style={{ top: relancePopupPos.current.top, left: relancePopupPos.current.left }}
        >
          <div className="px-4 pb-1.5 border-b border-gray-100 mb-1">
            <button
              onClick={() => { setFiltresRelance(filtresRelance.size < RELANCE_ETATS_TOUS.size ? new Set(RELANCE_ETATS_TOUS) : new Set()); setPage(0) }}
              className="text-[10px] font-semibold text-ockham-teal hover:text-ockham-teal-dark transition-colors cursor-pointer"
            >
              {filtresRelance.size === RELANCE_ETATS_TOUS.size ? 'Tout décocher' : 'Tout cocher'}
            </button>
          </div>
          <label className="flex items-center gap-2.5 px-4 py-1.5 hover:bg-gray-50 transition-colors cursor-pointer">
            <input type="checkbox" checked={filtresRelance.has('a_relancer')} onChange={() => toggleRelance('a_relancer')} className="accent-ockham-teal w-3.5 h-3.5" />
            <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold px-2 py-0.5 rounded-md border bg-ockham-teal text-white border-ockham-teal">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
              À relancer
            </span>
          </label>
          <label className="flex items-center gap-2.5 px-4 py-1.5 hover:bg-gray-50 transition-colors cursor-pointer">
            <input type="checkbox" checked={filtresRelance.has('aujourdhui')} onChange={() => toggleRelance('aujourdhui')} className="accent-emerald-500 w-3.5 h-3.5" />
            <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold px-2 py-0.5 rounded-md border bg-emerald-50 text-emerald-600 border-emerald-300">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
              Relancé aujourd’hui
            </span>
          </label>
        </div>
      )}
    </div>
  )
}
