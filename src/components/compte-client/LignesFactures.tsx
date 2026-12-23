// Sous-tableau factures partagé entre la vue clients (expand) et la vue factures flat
import { useState, useRef, useEffect } from 'react'
import type { FactureDetail, StatutFacture, CommentaireFacture, StatutJuridique } from '../../types/client'
import { useRole } from '../../contexts/RoleContext'
import { IcFileText, IcInfo } from '../Icones'
import { BadgeStatutFacture, OptionsStatutFacture } from '../BadgeStatutFacture'
import { CodeClient } from '../ui/CodeClient'
import { STATUTS_FACTURE, libelleStatut } from '../../lib/statutsFacture'
import { SEUIL_RERELANCE_JOURS } from '../../lib/relanceGardeFou'
import { NumeroPiece } from '../NumeroPiece'

interface Props {
  factures: FactureDetail[]
  chargement: boolean
  onStatutChange: (numero: string, statut: StatutFacture | null) => void
  /**
   * Quand fourni, active la sélection multiple et sa barre d'action.
   *
   * Absent sur les écrans de consultation : la case à cocher n'y apparaît même
   * pas, plutôt qu'un bouton grisé qui laisse croire à une permission.
   */
  onStatutsChange?: (numeros: string[], statut: StatutFacture | null) => Promise<boolean>
  /** Exclure ou réintégrer plusieurs factures dans les relances, d'un coup. */
  onNePasRelancerChange?: (numeros: string[], valeur: boolean) => Promise<boolean>
  onHistorique?: (fac: FactureDetail) => void
  onRelancer?: (codeClient: string) => void
  /** Ouvre le recap d'encours du client, sans quitter la liste. */
  onOuvrirRecap?: (codeClient: string) => void
  derniereRelanceParClient?: Map<string, string>
  compact?: boolean
  commentaires?: Map<string, CommentaireFacture>
  onOuvrirCommentaire?: (fac: FactureDetail) => void
  recherche?: string
  // Quand fourni (vue plate uniquement) : active la colonne BODACC et masque Montant TTC
  statutJuridiqueMap?: Map<string, StatutJuridique | null>
  filtresBodacc?: Set<StatutJuridique | null>
  onBodaccToggle?: (v: StatutJuridique | null) => void
  onBodaccSetAll?: (selectAll: boolean) => void
  // Quand fourni depuis le parent (vue flat), le tri s'applique sur l'ensemble des données avant pagination
  controlSort?: { col: string; dir: SortDir; onChange: (col: string) => void }
}

const _fmt = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const _today = new Date()

function fmt(n: number) { return _fmt.format(n) + ' €' }
function anciennete(iso: string | null): number {
  if (!iso) return 0
  return Math.floor((_today.getTime() - new Date(iso).getTime()) / 86_400_000)
}
function badgeAnc(j: number) {
  if (j <= 60) return 'bg-gray-100 text-gray-500'
  if (j <= 90) return 'bg-amber-100 text-amber-700'
  return 'bg-red-100 text-red-700'
}

// Les icônes de statut vivent dans Icones.tsx, via BadgeStatutFacture. Elles
// étaient définies ici avec les mêmes tracés que les alertes BODACC ci-dessous
// — le même bouclier voulait dire « provisionné » dans une colonne et
// « sauvegarde » dans la suivante.

const BODACC_LABELS: Record<string, string> = { sauvegarde: 'Sauvegarde', liquidation: 'Liquidation', redressement: 'Redressement', cloture: 'Clôture' }
const BODACC_CLS: Record<string, string> = {
  sauvegarde:   'bg-amber-50 border-amber-200 text-amber-700',
  liquidation:  'bg-red-50 border-red-200 text-red-700',
  redressement: 'bg-orange-50 border-orange-200 text-orange-700',
  cloture:      'bg-gray-50 border-gray-200 text-gray-500',
}
const BODACC_ICO: Record<string, () => React.ReactElement> = {
  liquidation:  () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>,
  redressement: () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>,
  sauvegarde:   () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>,
  cloture:      () => <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>,
}

/**
 * Une action applicable à toute la sélection.
 *
 * Deux familles qu'il ne faut pas confondre : 'statut' pose une étiquette
 * comptable, 'relance' change le comportement du robot. Les regrouper sous un
 * même type permet de n'écrire qu'un seul mécanisme de confirmation.
 */
type ActionMasse =
  | { type: 'statut'; valeur: StatutFacture | null }
  | { type: 'relance'; valeur: boolean }

type SortDir = 'asc' | 'desc'

function sortRows<T extends Record<string, unknown>>(data: T[], col: keyof T, dir: SortDir): T[] {
  return [...data].sort((a, b) => {
    const av = a[col] ?? '', bv = b[col] ?? ''
    const cmp = typeof av === 'number' && typeof bv === 'number'
      ? av - bv
      : String(av).localeCompare(String(bv), 'fr-FR', { numeric: true })
    return dir === 'asc' ? cmp : -cmp
  })
}

function ColTh({ label, col, sort, dir, onSort, align = 'left' }: {
  label: string; col: string
  sort: string; dir: SortDir
  onSort: (col: string) => void
  align?: 'left' | 'right' | 'center'
}) {
  const active = sort === col
  const alignCls = align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start'
  return (
    <th
      onClick={() => onSort(col)}
      className={`px-3 py-2.5 text-[10px] font-semibold uppercase tracking-wider cursor-pointer select-none hover:text-gray-600 transition-colors ${active ? 'text-ockham-teal' : 'text-gray-400'}`}
    >
      <span className={`flex items-center gap-1 ${alignCls}`}>
        {label}
        <span className={`text-[9px] ${active ? 'text-ockham-teal' : 'text-gray-300'}`}>
          {active ? (dir === 'asc' ? '▲' : '▼') : '⬍'}
        </span>
      </span>
    </th>
  )
}

export function LignesFactures({ factures, chargement, onStatutChange, onStatutsChange, onNePasRelancerChange, onHistorique, onRelancer, onOuvrirRecap, derniereRelanceParClient, compact, controlSort, commentaires, onOuvrirCommentaire, recherche, statutJuridiqueMap, filtresBodacc, onBodaccToggle, onBodaccSetAll }: Props) {
  const { peutModifier } = useRole()
  const [popupOpen, setPopupOpen] = useState<string | null>(null)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  // Action en attente de confirmation, au-delà du seuil. null = aucune demande.
  const [confirmation, setConfirmation] = useState<ActionMasse | null>(null)
  const [application, setApplication] = useState(false)
  const popupPos = useRef<{ top: number; left: number }>({ top: 0, left: 0 })
  const [bodaccPopupOpen, setBodaccPopupOpen] = useState(false)
  const bodaccPopupPos = useRef<{ top: number; left: number }>({ top: 0, left: 0 })
  const bodaccPopupRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!bodaccPopupOpen) return
    function onClickOutside(e: MouseEvent) {
      if (bodaccPopupRef.current && !bodaccPopupRef.current.contains(e.target as Node)) {
        setBodaccPopupOpen(false)
      }
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [bodaccPopupOpen])
  const [sortColInt, setSortColInt] = useState<string>('date_echeance')
  const [sortDirInt, setSortDirInt] = useState<SortDir>('desc')

  const sortCol = controlSort?.col ?? sortColInt
  const sortDir = controlSort?.dir ?? sortDirInt
  const modeBodacc = statutJuridiqueMap !== undefined

  function handleSort(col: string) {
    if (controlSort) {
      controlSort.onChange(col)
    } else {
      setSortColInt(prev => {
        if (prev === col) { setSortDirInt(d => d === 'asc' ? 'desc' : 'asc'); return col }
        setSortDirInt('desc')
        return col
      })
    }
  }

  function handleStatutClick(e: React.MouseEvent, numero: string) {
    e.stopPropagation()
    if (!peutModifier) return
    const rect = (e.target as HTMLElement).getBoundingClientRect()
    popupPos.current = { top: rect.bottom + 6, left: rect.left }
    setPopupOpen(open => open === numero ? null : numero)
  }

  if (chargement) {
    return <div className="py-6 text-center text-xs text-gray-400">Chargement…</div>
  }
  if (!factures.length && !bodaccPopupOpen) {
    return <div className="py-6 text-center text-xs text-gray-400">Aucune facture trouvée.</div>
  }

  // Pas de tri interne si controlSort fourni (données déjà triées par le parent sur l'ensemble)
  const facturesTries = (compact || controlSort)
    ? factures
    : sortRows(factures as unknown as Record<string, unknown>[], sortColInt, sortDirInt) as unknown as FactureDetail[]

  const thProps = { sort: sortCol, dir: sortDir, onSort: handleSort }

  // Une facture soldée n'a plus de statut à poser, une ligne de compte 411_ n'en
  // a jamais eu : ni l'une ni l'autre n'est sélectionnable.
  const estSelectionnable = (f: FactureDetail) =>
    Math.abs(f.reste_du) > 0.005 && !f.numero_piece.startsWith('411_')

  const selectionActive = !!onStatutsChange && peutModifier
  const selectionnables = selectionActive ? facturesTries.filter(estSelectionnable) : []
  const numerosSelectionnes = selectionnables.filter(f => selection.has(f.numero_piece))
  const nbSelection = numerosSelectionnes.length
  const montantSelection = numerosSelectionnes.reduce((s, f) => s + f.reste_du, 0)
  const toutCoche = selectionnables.length > 0 && nbSelection === selectionnables.length

  function basculerLigne(numero: string) {
    setSelection(prev => {
      const s = new Set(prev)
      if (s.has(numero)) s.delete(numero)
      else s.add(numero)
      return s
    })
    setConfirmation(null)
  }

  function basculerTout() {
    setSelection(toutCoche ? new Set() : new Set(selectionnables.map(f => f.numero_piece)))
    setConfirmation(null)
  }

  // Au-delà de ce nombre, on demande confirmation. Un « tout cocher » suivi d'un
  // clic peut repeindre un compte entier : c'est réversible, mais ça ne doit pas
  // arriver par surprise.
  const SEUIL_CONFIRMATION = 10

  function demander(action: ActionMasse) {
    if (nbSelection > SEUIL_CONFIRMATION) setConfirmation(action)
    else appliquer(action)
  }

  async function appliquer(action: ActionMasse) {
    if (!nbSelection) return
    const numeros = numerosSelectionnes.map(f => f.numero_piece)
    setApplication(true)
    const ok = action.type === 'statut'
      ? await onStatutsChange?.(numeros, action.valeur) ?? false
      : await onNePasRelancerChange?.(numeros, action.valeur) ?? false
    setApplication(false)
    setConfirmation(null)
    if (ok) setSelection(new Set())
  }

  function libelleAction(a: ActionMasse): string {
    const n = `${nbSelection} facture${nbSelection > 1 ? 's' : ''}`
    if (a.type === 'relance') {
      return a.valeur ? `Exclure ${n} des relances ?` : `Réintégrer ${n} dans les relances ?`
    }
    return a.valeur === null
      ? `Retirer le statut de ${n} ?`
      : `Passer ${n} en « ${libelleStatut(a.valeur)} » ?`
  }

  return (
    <>
      <table className="w-full text-xs">
        <thead>
          <tr className="bg-white border-b border-gray-200">
            {selectionActive && (
              <th className="px-3 py-2 w-8">
                <input
                  type="checkbox"
                  checked={toutCoche}
                  onChange={basculerTout}
                  title="Tout sélectionner — uniquement les factures affichées"
                  className="accent-ockham-teal w-3.5 h-3.5 cursor-pointer align-middle"
                />
              </th>
            )}
            {!compact && <ColTh label="Code" col="code_client" {...thProps} align="left" />}
            {!compact && <ColTh label="Nom" col="nom_client" {...thProps} align="left" />}
            {compact
              ? <th className="text-left px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">N° Facture</th>
              : <ColTh label="N° Facture" col="numero_piece" {...thProps} align="left" />
            }
            {!modeBodacc && (compact
              ? <th className="text-right px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Montant TTC</th>
              : <ColTh label="Montant TTC" col="montant_ttc" {...thProps} align="right" />
            )}
            {compact
              ? <th className="text-right px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Restant Dû</th>
              : <ColTh label="Restant Dû" col="reste_du" {...thProps} align="right" />
            }
            {compact
              ? <th className="text-center px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Ancienneté</th>
              : <ColTh label="Ancienneté" col="date_emission" {...thProps} align="center" />
            }
            {compact
              ? <th className="px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Statut</th>
              : <ColTh label="Statut" col="statut_facture" {...thProps} align="left" />
            }
            {modeBodacc && (
              <th
                onMouseDown={e => e.stopPropagation()}
                onClick={onBodaccToggle ? e => {
                  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  bodaccPopupPos.current = { top: rect.bottom + 4, left: rect.left }
                  setBodaccPopupOpen(o => !o)
                } : undefined}
                className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-wider select-none transition-colors ${onBodaccToggle ? 'cursor-pointer hover:text-gray-600' : ''} ${filtresBodacc && filtresBodacc.size < 5 ? 'text-ockham-teal' : 'text-gray-400'}`}
              >
                <span className="flex items-center gap-1">
                  BODACC
                  {onBodaccToggle && <span className={`text-[9px] ${filtresBodacc && filtresBodacc.size < 5 ? 'text-ockham-teal' : 'text-gray-300'}`}>{filtresBodacc && filtresBodacc.size < 5 ? '▼' : '⬍'}</span>}
                </span>
              </th>
            )}
            <th className="px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wider text-center">
              {onRelancer ? 'Relancer' : 'Historique'}
            </th>
            {onOuvrirCommentaire && (
              <th className="px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wider text-center">Commentaire</th>
            )}
          </tr>
        </thead>
        <tbody>
          {facturesTries.map(f => {
            const estCompte = f.numero_piece.startsWith('411_')
            const estSolde     = Math.abs(f.reste_du) <= 0.005
            const estNegatif   = f.reste_du < -0.005
            const estImpayeTotal = !f.est_avoir && !estCompte && !estNegatif && !estSolde && f.montant_ttc > 0.005 && (f.reste_du / f.montant_ttc) >= 0.995
            const restantCls = estSolde ? 'text-gray-300' : estNegatif ? 'text-ockham-teal font-bold' : estImpayeTotal ? 'text-red-600' : 'text-amber-600'
            const isAvoir = f.est_avoir || f.montant_ttc < 0
            const estSurligne = !!recherche && f.numero_piece.toLowerCase().includes(recherche.toLowerCase())
            const sj = statutJuridiqueMap?.get(f.code_client) ?? null
            return (
              <tr key={f.numero_piece} className={`border-b transition-colors ${
                estSurligne
                  ? 'bg-[#FEFCE8] border-[#CA8A04]/20 border-l-2 border-l-[#CA8A04]'
                  : estCompte
                  ? 'bg-ockham-teal-muted/40 hover:bg-ockham-teal-muted/70 border-gray-50'
                  : 'bg-white hover:bg-slate-50 border-gray-50'
              }`}>
                {selectionActive && (
                  <td className="px-3 py-2" onClick={e => e.stopPropagation()}>
                    {estSelectionnable(f) ? (
                      <input
                        type="checkbox"
                        checked={selection.has(f.numero_piece)}
                        onChange={() => basculerLigne(f.numero_piece)}
                        className="accent-ockham-teal w-3.5 h-3.5 cursor-pointer align-middle"
                      />
                    ) : (
                      <span className="inline-block w-3.5" />
                    )}
                  </td>
                )}
                {!compact && (
                  <td className="px-3 py-2">
                    {/* La capsule partagee remplace un balisage ecrit a la
                        main qui lui ressemblait sans etre elle : meme teal,
                        meme fond, mais ni survol, ni clic, ni focus clavier.
                        Un code client doit se comporter pareil partout.

                        ICI IL N'OUVRE PAS LA FICHE : on y est deja. Il ouvre
                        le recap d'encours, qui se referme et rend la liste
                        intacte — c'est ce qui permet d'enchainer piece apres
                        piece sans jamais perdre sa place. */}
                    <CodeClient
                      code={f.code_client}
                      onOuvrir={onOuvrirRecap ? () => onOuvrirRecap(f.code_client) : undefined}
                    />
                  </td>
                )}
                {!compact && (
                  <td className="px-3 py-2">
                    {f.nom_client && <span className="text-xs text-gray-600">{f.nom_client}</span>}
                  </td>
                )}
                <td className="px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <NumeroPiece numero={f.numero_piece} className="font-mono font-semibold text-ockham-teal-dark" />
                    {estCompte ? (
                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-ockham-teal-dark text-white">COMPTE</span>
                    ) : (
                      <span className={`text-[9px] font-bold px-1 py-0.5 rounded ${isAvoir ? 'bg-orange-100 text-orange-700' : 'bg-ockham-teal-muted text-ockham-teal'}`}>
                        {isAvoir ? 'A' : 'F'}
                      </span>
                    )}
                    {/* Ouvrir la piece sans passer par le modal de relance, qui
                        ne montre que les impayees. Une facture soldee n'y entre
                        jamais, elle etait donc invisible depuis l'application. */}
                    {f.axonaut_pdf_url && (
                      <a
                        href={f.axonaut_pdf_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={e => e.stopPropagation()}
                        title="Ouvrir la facture dans un nouvel onglet"
                        className="text-gray-300 hover:text-ockham-teal-dark transition-colors leading-none"
                      >
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M7 17L17 7"/><path d="M8 7h9v9"/></svg>
                      </a>
                    )}
                  </div>
                </td>
                {!modeBodacc && <td className="px-3 py-2 text-right font-mono text-gray-700">{fmt(f.montant_ttc)}</td>}
                <td className="px-3 py-2 text-right font-mono font-bold">
                  <span className={restantCls}>{fmt(f.reste_du)}</span>
                </td>
                <td className="px-3 py-2 text-center">
                  {f.date_emission
                    ? <span className={`text-[10px] font-semibold px-2 py-0.5 rounded ${badgeAnc(anciennete(f.date_emission))}`}>{anciennete(f.date_emission)}j</span>
                    : <span className="text-gray-300">—</span>
                  }
                </td>
                <td className="px-3 py-2">
                  <BadgeStatutFacture statut={f.statut_facture} estSolde={estSolde} onClick={e => handleStatutClick(e, f.numero_piece)} />
                </td>
                {modeBodacc && (
                  <td className="px-3 py-2">
                    {sj ? (
                      <span className={`inline-flex items-center gap-1.5 text-[10px] font-medium px-2 py-0.5 rounded border ${BODACC_CLS[sj]}`}>
                        {BODACC_ICO[sj]?.()}
                        {BODACC_LABELS[sj]}
                      </span>
                    ) : (
                      <span className="text-[10px] text-gray-300">—</span>
                    )}
                  </td>
                )}
                <td className="px-3 py-2 text-center">
                  {onRelancer && peutModifier ? (() => {
                    const derniere = derniereRelanceParClient?.get(f.code_client)
                    const jours = derniere
                      ? Math.floor((Date.now() - new Date(derniere).getTime()) / 86_400_000)
                      : null
                    const recente = jours !== null && jours < SEUIL_RERELANCE_JOURS
                    return (
                      <button
                        onClick={e => { e.stopPropagation(); onRelancer(f.code_client) }}
                        title={recente
                          ? (jours === 0 ? 'Déjà relancé aujourd\'hui' : `Relancé il y a ${jours} jours`)
                          : undefined}
                        className={`text-[10px] font-semibold px-2.5 py-1 rounded-md border transition-colors whitespace-nowrap ${
                          recente
                            ? 'text-amber-700 border-amber-300 bg-amber-50 hover:bg-amber-100'
                            : 'bg-ockham-teal text-white border-ockham-teal hover:bg-ockham-teal-dark'
                        }`}
                      >
                        ✉ Relancer
                      </button>
                    )
                  })() : onHistorique ? (
                    <button
                      onClick={e => { e.stopPropagation(); onHistorique(f) }}
                      className="flex items-center gap-1 text-[10px] font-semibold text-ockham-teal bg-ockham-teal-muted border border-ockham-teal/40 px-2 py-0.5 rounded hover:bg-ockham-teal/10 transition-colors whitespace-nowrap"
                    >
                      <IcInfo size={10} /> Historique
                    </button>
                  ) : null}
                </td>
                {onOuvrirCommentaire && (
                  <td className="px-3 py-2 text-center">
                    {!estCompte && (
                      <button
                        onClick={e => { e.stopPropagation(); onOuvrirCommentaire(f) }}
                        className={`flex items-center gap-1 text-[10px] font-semibold border px-2 py-0.5 rounded transition-colors whitespace-nowrap ${
                          commentaires?.get(f.numero_piece)?.ne_pas_relancer
                            ? 'bg-amber-50 text-amber-700 border-amber-300 hover:bg-amber-100'
                            : (commentaires?.get(f.numero_piece)?.commentaire ?? '').trim().length > 0
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100'
                              : 'bg-ockham-teal-muted text-ockham-teal-dark border-ockham-teal/40 hover:bg-ockham-teal/10'
                        }`}
                      >
                        <IcFileText size={10} /> Commentaire
                      </button>
                    )}
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>

      {/* Barre d'action de masse — n'existe que s'il y a une sélection */}
      {selectionActive && nbSelection > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-ockham-navy text-white rounded-2xl shadow-2xl px-5 py-3 flex items-center gap-4 text-xs">
          <div className="flex items-baseline gap-2 pr-2 border-r border-white/15">
            <span className="font-bold">{nbSelection} facture{nbSelection > 1 ? 's' : ''}</span>
            <span className="text-slate-400 font-mono tabular-nums">{fmt(montantSelection)}</span>
          </div>

          {confirmation ? (
            <>
              <span className="text-amber-200">{libelleAction(confirmation)}</span>
              <button
                onClick={() => appliquer(confirmation)}
                disabled={application}
                className="font-semibold px-3 py-1.5 rounded-lg bg-ockham-teal hover:bg-ockham-teal-dark disabled:opacity-40 transition-colors cursor-pointer"
              >
                {application ? 'En cours…' : 'Oui, appliquer'}
              </button>
              <button
                onClick={() => setConfirmation(null)}
                className="font-medium px-3 py-1.5 rounded-lg border border-white/20 hover:bg-white/10 transition-colors cursor-pointer"
              >
                Non
              </button>
            </>
          ) : (
            <>
              {STATUTS_FACTURE.map(s => (
                <button
                  key={s.valeur}
                  onClick={() => demander({ type: 'statut', valeur: s.valeur })}
                  disabled={application}
                  className="inline-flex items-center gap-1.5 font-semibold px-3 py-1.5 rounded-lg border border-white/20 hover:bg-white/10 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <s.Icone size={12} className="flex-shrink-0" />
                  {s.libelle}
                </button>
              ))}
              {/* Sans ce bouton, on pourrait marquer en masse mais pas démarquer :
                  corriger une erreur de masse se ferait une facture à la fois. */}
              <button
                onClick={() => demander({ type: 'statut', valeur: null })}
                disabled={application}
                className="font-medium px-3 py-1.5 rounded-lg border border-white/20 text-slate-300 hover:bg-white/10 disabled:opacity-40 transition-colors cursor-pointer"
              >
                Retirer le statut
              </button>

              {/* Exclure des relances est une famille d'action différente du
                  statut : elle change le comportement du robot, pas une
                  étiquette. Le séparateur évite de cliquer l'un pour l'autre. */}
              {onNePasRelancerChange && (
                <span className="flex items-center gap-2 pl-2 border-l border-white/15">
                  <button
                    onClick={() => demander({ type: 'relance', valeur: true })}
                    disabled={application}
                    className="font-semibold px-3 py-1.5 rounded-lg border border-amber-300/40 text-amber-200 hover:bg-amber-300/10 disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    Ne pas relancer
                  </button>
                  <button
                    onClick={() => demander({ type: 'relance', valeur: false })}
                    disabled={application}
                    className="font-medium px-3 py-1.5 rounded-lg border border-white/20 text-slate-300 hover:bg-white/10 disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    Réactiver
                  </button>
                </span>
              )}
              <button
                onClick={() => setSelection(new Set())}
                className="text-slate-400 hover:text-white transition-colors pl-2 border-l border-white/15 cursor-pointer"
              >
                Annuler
              </button>
            </>
          )}
        </div>
      )}

      {/* Popup statut facture */}
      {popupOpen && (
        <div
          className="fixed z-50 bg-white border border-gray-200 rounded-xl shadow-lg py-1.5 min-w-[160px]"
          style={{ top: popupPos.current.top, left: popupPos.current.left }}
          onMouseLeave={() => setPopupOpen(null)}
        >
          <OptionsStatutFacture onChoisir={v => { onStatutChange(popupOpen, v); setPopupOpen(null) }} />
        </div>
      )}

      {/* Popup filtre BODACC — multi-sélection */}
      {bodaccPopupOpen && onBodaccToggle && filtresBodacc && (
        <div
          ref={bodaccPopupRef}
          className="fixed z-50 bg-white border border-gray-200 rounded-xl shadow-lg py-2 min-w-[190px]"
          style={{ top: bodaccPopupPos.current.top, left: bodaccPopupPos.current.left }}
        >
          <div className="px-4 pb-1.5 border-b border-gray-100 mb-1">
            <button
              onClick={() => onBodaccSetAll?.(filtresBodacc.size < 5)}
              className="text-[10px] font-semibold text-ockham-teal hover:text-ockham-teal-dark transition-colors cursor-pointer"
            >
              {filtresBodacc.size === 5 ? 'Tout décocher' : 'Tout cocher'}
            </button>
          </div>
          <label className="flex items-center gap-2.5 px-4 py-1.5 hover:bg-gray-50 transition-colors cursor-pointer">
            <input
              type="checkbox"
              checked={filtresBodacc.has(null)}
              onChange={() => onBodaccToggle(null)}
              className="accent-ockham-teal w-3.5 h-3.5"
            />
            <span className="text-[11px] text-gray-500 font-medium">— (aucune alerte)</span>
          </label>
          {(['liquidation', 'redressement', 'sauvegarde', 'cloture'] as StatutJuridique[]).map(sj => (
            <label key={sj} className="flex items-center gap-2.5 px-4 py-1.5 hover:bg-gray-50 transition-colors cursor-pointer">
              <input
                type="checkbox"
                checked={filtresBodacc.has(sj)}
                onChange={() => onBodaccToggle(sj)}
                className="accent-ockham-teal w-3.5 h-3.5"
              />
              <span className={`inline-flex items-center gap-1.5 text-[10px] font-medium px-2 py-0.5 rounded border ${BODACC_CLS[sj]}`}>
                {BODACC_ICO[sj]?.()}
                {BODACC_LABELS[sj]}
              </span>
            </label>
          ))}
        </div>
      )}
    </>
  )
}
