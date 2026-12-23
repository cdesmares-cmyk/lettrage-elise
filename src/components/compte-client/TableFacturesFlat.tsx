// Vue factures : liste plate avec filtres date, préfiltres années, tri global, pagination 50/50
import { useState, useMemo, useEffect } from 'react'
import toast from 'react-hot-toast'
import type { CompteClient, FactureDetail, StatutFacture, CommentaireFacture, StatutJuridique } from '../../types/client'
import { LignesFactures } from './LignesFactures'
import { exporterXls } from '../../lib/exportXls'
import { Pagination } from '../Pagination'

type SortDir = 'asc' | 'desc'

function sortRows(data: FactureDetail[], col: string, dir: SortDir): FactureDetail[] {
  return [...data].sort((a, b) => {
    const av = (a as unknown as Record<string, unknown>)[col] ?? ''
    const bv = (b as unknown as Record<string, unknown>)[col] ?? ''
    const cmp = typeof av === 'number' && typeof bv === 'number'
      ? av - bv
      : String(av).localeCompare(String(bv), 'fr-FR', { numeric: true })
    return dir === 'asc' ? cmp : -cmp
  })
}

const ITEMS_PER_PAGE = 50
const BODACC_TOUTES = new Set<StatutJuridique | null>([null, 'liquidation', 'redressement', 'sauvegarde', 'cloture'])

interface Props {
  clients: CompteClient[]
  getFactures: (codes: string[]) => FactureDetail[]
  estChargement: (codes: string[]) => boolean
  onExpand: (codes: string[]) => void
  onStatutChange: (numero: string, statut: StatutFacture | null) => void
  onStatutsChange?: (numeros: string[], statut: StatutFacture | null) => Promise<boolean>
  onNePasRelancerChange?: (numeros: string[], valeur: boolean) => Promise<boolean>
  onHistorique?: (fac: FactureDetail) => void
  onRelancer?: (codeClient: string) => void
  onOuvrirRecap?: (codeClient: string) => void
  derniereRelanceParClient?: Map<string, string>
  commentaires?: Map<string, CommentaireFacture>
  onOuvrirCommentaire?: (fac: FactureDetail) => void
  dateDebut: string
  dateFin: string
  onDateDebutChange: (v: string) => void
  onDateFinChange: (v: string) => void
  recherche?: string
}

export function TableFacturesFlat({ clients, getFactures, estChargement, onExpand, onStatutChange, onStatutsChange, onNePasRelancerChange, onHistorique, onRelancer, onOuvrirRecap, derniereRelanceParClient, commentaires, onOuvrirCommentaire, dateDebut, dateFin, onDateDebutChange, onDateFinChange, recherche }: Props) {
  const codes = clients.map(c => c.code_dso)
  const [page, setPage] = useState(0)

  const statutJuridiqueMap = useMemo(
    () => new Map<string, StatutJuridique | null>(clients.map(c => [c.code_dso, c.statut_juridique])),
    [clients]
  )
  const [filtresBodacc, setFiltresBodacc] = useState<Set<StatutJuridique | null>>(new Set(BODACC_TOUTES))
  const [sortCol, setSortCol] = useState('date_emission')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [montantMin, setMontantMin] = useState('')
  const [montantMax, setMontantMax] = useState('')
  const [filtreMonantOuvert, setFiltreMonantOuvert] = useState(false)

  const montantActif = montantMin !== '' || montantMax !== ''

  function effacerMontant() {
    setMontantMin(''); setMontantMax(''); setFiltreMonantOuvert(false); setPage(0)
  }

  function handleSort(col: string) {
    if (sortCol === col) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    } else {
      setSortCol(col)
      setSortDir('desc')
    }
    setPage(0)
  }

  useEffect(() => {
    if (codes.length > 0) onExpand(codes)
  }, [clients.map(c => c.code_dso).join(',')])

  const factures = getFactures(codes)
  const chargement = estChargement(codes)

  // Années uniques présentes dans les factures (ordre décroissant)
  const annees = useMemo(() => {
    const set = new Set<string>()
    for (const f of factures) {
      if (f.date_emission) set.add(f.date_emission.slice(0, 4))
    }
    return [...set].sort((a, b) => b.localeCompare(a))
  }, [factures])

  // Année active = quand dateDebut/dateFin couvre exactement une année entière
  const anneeActive = useMemo(() => {
    if (!dateDebut || !dateFin) return null
    const y = dateDebut.slice(0, 4)
    return dateDebut === `${y}-01-01` && dateFin === `${y}-12-31` ? y : null
  }, [dateDebut, dateFin])

  function toggleAnnee(y: string) {
    if (anneeActive === y) {
      onDateDebutChange(''); onDateFinChange('')
    } else {
      onDateDebutChange(`${y}-01-01`); onDateFinChange(`${y}-12-31`)
    }
    setPage(0)
  }

  // Reset page à chaque changement de filtre
  useEffect(() => { setPage(0) }, [dateDebut, dateFin])

  const facturesFiltrees = useMemo(() => {
    let result = factures
    if (dateDebut) result = result.filter(f => (f.date_emission ?? '') >= dateDebut)
    if (dateFin) result = result.filter(f => (f.date_emission ?? '') <= dateFin)
    if (filtresBodacc.size < 5) result = result.filter(f => filtresBodacc.has(statutJuridiqueMap.get(f.code_client) ?? null))
    const vMin = montantMin !== '' ? parseFloat(montantMin) : null
    const vMax = montantMax !== '' ? parseFloat(montantMax) : null
    if (vMin !== null && !isNaN(vMin)) result = result.filter(f => (f.montant_ttc ?? 0) >= vMin)
    if (vMax !== null && !isNaN(vMax)) result = result.filter(f => (f.montant_ttc ?? 0) <= vMax)
    return result
  }, [factures, dateDebut, dateFin, filtresBodacc, statutJuridiqueMap, montantMin, montantMax])

  const facturesTries = useMemo(
    () => sortRows(facturesFiltrees, sortCol, sortDir),
    [facturesFiltrees, sortCol, sortDir]
  )

  const nbPages = Math.ceil(facturesTries.length / ITEMS_PER_PAGE)
  const facturesPage = facturesTries.slice(page * ITEMS_PER_PAGE, (page + 1) * ITEMS_PER_PAGE)

  async function handleExport() {
    if (!facturesFiltrees.length) return
    const debut = dateDebut || 'tout'
    const fin = dateFin || 'tout'
    try {
      await exporterXls(facturesFiltrees, `extraction_factures_${debut}_${fin}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erreur lors de l'export.")
    }
  }

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
      <div className="flex items-end gap-3 px-4 py-3 border-b border-gray-100 flex-wrap">

        {/* Filtre année — menu déroulant */}
        {annees.length > 0 && (
          <div className="flex-shrink-0 self-end">
            <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide block mb-1">Année</label>
            <select
              value={anneeActive ?? ''}
              onChange={e => {
                const y = e.target.value
                if (!y) { onDateDebutChange(''); onDateFinChange(''); setPage(0) }
                else toggleAnnee(y)
              }}
              className={`border rounded-lg px-3 py-1.5 text-xs outline-none focus:border-ockham-teal bg-white transition-colors ${
                anneeActive ? 'border-ockham-teal text-ockham-teal font-semibold' : 'border-gray-200 text-gray-600'
              }`}
            >
              <option value="">Toutes les années</option>
              {annees.map(y => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
        )}

        <div className="w-px h-6 bg-gray-200 flex-shrink-0 self-end mb-0.5" />

        {/* Filtres date */}
        <div>
          <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide block mb-1">Du</label>
          <input
            type="date"
            value={dateDebut}
            onChange={e => { onDateDebutChange(e.target.value); setPage(0) }}
            className="border border-gray-200 rounded-lg px-3 py-1.5 text-xs outline-none focus:border-ockham-teal bg-white transition-colors"
          />
        </div>
        <div>
          <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide block mb-1">Au</label>
          <input
            type="date"
            value={dateFin}
            onChange={e => { onDateFinChange(e.target.value); setPage(0) }}
            className="border border-gray-200 rounded-lg px-3 py-1.5 text-xs outline-none focus:border-ockham-teal bg-white transition-colors"
          />
        </div>
        {(dateDebut || dateFin) && (
          <button
            onClick={() => { onDateDebutChange(''); onDateFinChange(''); setPage(0) }}
            className="text-xs text-gray-400 hover:text-gray-600 border border-gray-200 px-2.5 py-1.5 rounded-lg transition-colors self-end"
          >
            ✕ Effacer
          </button>
        )}

        <div className="w-px h-6 bg-gray-200 flex-shrink-0 self-end mb-0.5" />

        {/* Filtre montant — capsule toggle */}
        <div className="flex items-end gap-2 self-end">
          <button
            onClick={() => { setFiltreMonantOuvert(o => !o); if (filtreMonantOuvert && montantActif) effacerMontant() }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
              montantActif
                ? 'bg-ockham-teal/10 border-ockham-teal/40 text-ockham-teal'
                : 'bg-white border-gray-200 text-gray-500 hover:border-gray-300 hover:text-gray-700'
            }`}
          >
            {montantActif && <span className="w-1.5 h-1.5 rounded-full bg-ockham-teal flex-shrink-0" />}
            Montant
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="4" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="11" y1="18" x2="13" y2="18"/>
            </svg>
          </button>

          {filtreMonantOuvert && (
            <>
              <div>
                <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide block mb-1">≥</label>
                <input
                  type="number"
                  min="0"
                  placeholder="0 €"
                  value={montantMin}
                  onChange={e => { setMontantMin(e.target.value); setPage(0) }}
                  className="border border-gray-200 rounded-lg px-3 py-1.5 text-xs outline-none focus:border-ockham-teal bg-white transition-colors w-24"
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide block mb-1">≤</label>
                <input
                  type="number"
                  min="0"
                  placeholder="∞"
                  value={montantMax}
                  onChange={e => { setMontantMax(e.target.value); setPage(0) }}
                  className="border border-gray-200 rounded-lg px-3 py-1.5 text-xs outline-none focus:border-ockham-teal bg-white transition-colors w-24"
                />
              </div>
              {montantActif && (
                <button
                  onClick={effacerMontant}
                  className="text-xs text-gray-400 hover:text-gray-600 border border-gray-200 px-2.5 py-1.5 rounded-lg transition-colors"
                >
                  ✕
                </button>
              )}
            </>
          )}
        </div>

        <div className="flex-1" />
        <span className="text-[11px] text-gray-400 self-end pb-0.5">
          {facturesFiltrees.length} facture{facturesFiltrees.length !== 1 ? 's' : ''}
          {(dateDebut || dateFin || montantActif) ? ' (filtrées)' : ''}
        </span>
        <button
          onClick={handleExport}
          disabled={!facturesFiltrees.length || chargement}
          className="flex items-center gap-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 px-3 py-1.5 rounded-lg disabled:opacity-40 transition-colors whitespace-nowrap self-end"
        >
          ⬇ Export XLS
        </button>
      </div>

      <LignesFactures
        factures={facturesPage}
        chargement={chargement}
        onStatutChange={onStatutChange}
        onStatutsChange={onStatutsChange}
        onNePasRelancerChange={onNePasRelancerChange}
        onHistorique={onHistorique}
        onRelancer={onRelancer}
        onOuvrirRecap={onOuvrirRecap}
        derniereRelanceParClient={derniereRelanceParClient}
        commentaires={commentaires}
        onOuvrirCommentaire={onOuvrirCommentaire}
        recherche={recherche}
        statutJuridiqueMap={statutJuridiqueMap}
        filtresBodacc={filtresBodacc}
        onBodaccToggle={v => {
          setFiltresBodacc(prev => { const next = new Set(prev); if (next.has(v)) next.delete(v); else next.add(v); return next })
          setPage(0)
        }}
        onBodaccSetAll={selectAll => { setFiltresBodacc(selectAll ? new Set(BODACC_TOUTES) : new Set()); setPage(0) }}
        controlSort={{ col: sortCol, dir: sortDir, onChange: handleSort }}
      />

      <Pagination page={page} total={nbPages} onChange={setPage} />
    </div>
  )
}
