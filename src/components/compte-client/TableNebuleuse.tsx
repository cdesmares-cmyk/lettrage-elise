// Vue nébuleuse : regroupement par code_groupement avec expand factures consolidées
import React, { useState, useMemo, useTransition } from 'react'
import type { GroupeNebuleuse, FactureDetail, StatutFacture, CommentaireFacture } from '../../types/client'
import type { AlerteScore } from '../../hooks/useAlertesScore'
import { LignesFactures } from './LignesFactures'
import { RisqueCell } from './RelanceRisqueCell'
import { Pagination } from '../Pagination'
import { IcNetwork } from '../Icones'

interface Props {
  groupes: GroupeNebuleuse[]
  chargement: boolean
  getFactures: (codes: string[]) => FactureDetail[]
  estChargement: (codes: string[]) => boolean
  onExpand: (codes: string[]) => void
  onStatutChange: (numero: string, statut: StatutFacture | null) => void
  onStatutsChange?: (numeros: string[], statut: StatutFacture | null) => Promise<boolean>
  onNePasRelancerChange?: (numeros: string[], valeur: boolean) => Promise<boolean>
  onHistorique: (fac: FactureDetail) => void
  commentaires?: Map<string, CommentaireFacture>
  onOuvrirCommentaire?: (fac: FactureDetail) => void
  recherche?: string
  /** Scores recalculés chaque nuit, la MÊME source que l'onglet Compte client.
   *  Avant, la nébuleuse lisait `clients.score_risque`, un champ figé sur la
   *  ligne client, pendant que Compte client lisait `alertes_score` : deux
   *  chiffres différents pour le même client, et un `?? 0` qui transformait
   *  « pas de score » en « score 0 ». */
  alertesSignal?: Map<string, AlerteScore>
  /** Pièces actives par client, recalculées depuis le cache des factures —
   *  même carte que celle passée à TableComptesClients. */
  nbPiecesParClient?: Map<string, number>
}

function fmt(n: number) {
  return n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
}

const PAGE_SIZE = 25

// Deux colonnes n'affichent plus le champ dont elles portent le nom : Risque
// vient de `alertes_score`, Pièces actives du cache des factures. Elles
// passent donc par un accesseur — trier sur le nom de champ classerait sur un
// chiffre que personne ne voit, le défaut déjà corrigé dans
// TableComptesClients.
const COL_RISQUE = 'note_risque'
const COL_PIECES = 'nb_impayees'

type SortDir = 'asc' | 'desc'

/** `videEnBas` : un groupe sans score n'a pas un petit score, il n'en a pas.
 *  Il reste en bas dans les deux sens, sinon inverser le tri remonterait en
 *  tête d'une liste de risque des groupes qu'on ne sait pas noter. */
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

export function TableNebuleuse({ groupes, chargement, getFactures, estChargement, onExpand, onStatutChange, onStatutsChange, onNePasRelancerChange, onHistorique, commentaires, onOuvrirCommentaire, recherche, alertesSignal, nbPiecesParClient }: Props) {
  const [ouvert, setOuvert] = useState<string | null>(null)
  const [zerosVisibles, setZerosVisibles] = useState<Set<string>>(new Set())
  const [page, setPage] = useState(0)
  const [, startTransition] = useTransition()
  const [sortCol, setSortCol] = useState<string>('encours_total')
  const [sortDir, setSortDir] = useState<SortDir>('desc')

  // LES DEUX COLONNES CALCULÉES, UNE SEULE FOIS.
  //
  // TableComptesClients impose de reproduire à l'identique l'expression du
  // <tbody> dans la fonction de tri. La règle tient tant qu'on y pense ; ici
  // on calcule une fois et le tri comme l'affichage lisent cet objet, donc
  // ils ne peuvent plus diverger.
  const derives = useMemo(() => {
    const m = new Map<string, { score: number | null; gele: boolean; nbPieces: number }>()
    for (const g of groupes) {
      // LE SCORE DU GROUPE EST CELUI DE SON CLIENT LE PLUS RISQUÉ, et un
      // client gelé ne tient ce rôle que si aucun client actif n'a de score :
      // le gel veut dire « hors cycle de relance », pas « sans risque », mais
      // il ne doit pas teinter en rouge un groupe dont les comptes vivants
      // vont bien.
      let score: number | null = null
      let gele = false
      for (const code of g.codes_clients) {
        const a = alertesSignal?.get(code)
        if (!a || a.est_gele) continue
        if (score === null || a.score_risque > score) score = a.score_risque
      }
      if (score === null) {
        for (const code of g.codes_clients) {
          const a = alertesSignal?.get(code)
          if (!a) continue
          if (score === null || a.score_risque > score) { score = a.score_risque; gele = true }
        }
      }
      // Même repli que dans Compte client : quand le cache des factures ne
      // connaît pas un client, on retombe sur la statistique SQL de sa ligne.
      const nbPieces = g.clients.reduce(
        (s, c) => s + (nbPiecesParClient?.get(c.code_dso) ?? c.nb_impayees), 0
      )
      m.set(g.groupe_key, { score, gele, nbPieces })
    }
    return m
  }, [groupes, alertesSignal, nbPiecesParClient])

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

  function valeurTri(g: GroupeNebuleuse): unknown {
    const d = derives.get(g.groupe_key)
    if (sortCol === COL_RISQUE) return d?.score ?? null
    if (sortCol === COL_PIECES) return d?.nbPieces ?? 0
    return (g as unknown as Record<string, unknown>)[sortCol]
  }
  const groupesTries = sortRows(groupes, valeurTri, sortDir, sortCol === COL_RISQUE)
  const totalPages = Math.ceil(groupesTries.length / PAGE_SIZE)
  const groupesPage = groupesTries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)

  function toggle(key: string, codes: string[]) {
    startTransition(() => {
      setOuvert(prev => {
        if (prev === key) return null
        onExpand(codes)
        return key
      })
    })
  }

  function changerPage(p: number) {
    setPage(p)
    setOuvert(null)
    setZerosVisibles(new Set())
  }

  function toggleZeros(key: string) {
    setZerosVisibles(prev => {
      const next = new Set(prev)
      next.has(key) ? next.delete(key) : next.add(key)
      return next
    })
  }

  if (chargement) return <div className="bg-white border border-gray-200 rounded-xl shadow-sm flex items-center justify-center py-16 text-sm text-gray-400">Chargement…</div>
  if (!groupes.length) return <div className="bg-white border border-gray-200 rounded-xl shadow-sm flex items-center justify-center py-16 text-sm text-gray-400">Aucun groupe avec référence de regroupement trouvé.</div>

  const thProps = { sort: sortCol, dir: sortDir, onSort: handleSort }

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
      <table className="w-full">
        <thead>
          <tr className="bg-gray-50 border-b border-gray-100">
            <th className="w-10 px-3 py-2" />
            <ColTh label="Code" col="groupe_key" {...thProps} align="left" />
            <ColTh label="Nom" col="nom_groupe" {...thProps} align="left" />
            <ColTh label="Encours consolidé" col="encours_total" {...thProps} align="right" />
            <ColTh label="Clients" col="nb_clients" {...thProps} align="center" />
            <ColTh label="Pièces actives" col={COL_PIECES} {...thProps} align="center" />
            <ColTh label="Risque" col={COL_RISQUE} {...thProps} align="left" />
          </tr>
        </thead>
        <tbody>
          {groupesPage.map(g => {
            const estOuvert = ouvert === g.groupe_key
            const d = derives.get(g.groupe_key)
            const estGroupe = g.nb_clients > 1
            const factures = estOuvert ? getFactures(g.codes_clients) : []
            return (
              <React.Fragment key={g.groupe_key}>
                <tr
                  onClick={() => toggle(g.groupe_key, g.codes_clients)}
                  className={`cursor-pointer transition-colors border-b border-gray-50 ${estOuvert ? 'bg-ockham-teal-muted border-b-0' : 'hover:bg-gray-50'}`}
                >
                  <td className="px-3 py-2 text-center">
                    {/* Un tracé plutôt que le caractère ▶ : il se rendait à
                        une taille différente selon la police disponible, et
                        se décentrait dans sa pastille de 20 px. */}
                    <span className={`inline-flex items-center justify-center w-5 h-5 rounded-full transition-transform ${estOuvert ? 'bg-ockham-teal-dark text-white rotate-90' : 'bg-gray-100 text-gray-500'}`}>
                      <svg width="8" height="8" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <path d="M8 5l11 7-11 7z" />
                      </svg>
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {/* `inline-flex` ET `whitespace-nowrap` sur la capsule :
                        l'émoji 🌐 que cette icône remplace était un caractère,
                        il coulait dans la ligne de texte. Un SVG ne coule pas
                        — sans flex il se posait au-dessus du libellé, et la
                        capsule arrondie s'étirait sur deux lignes.

                        Le commentaire est ICI et non dans la branche du
                        ternaire : `? (` n'accepte qu'une expression, et un
                        commentaire JSX en est une. */}
                    {estGroupe ? (
                      <span className="inline-flex items-center gap-1 whitespace-nowrap text-[10px] font-bold px-2 py-0.5 rounded-full bg-ockham-teal/10 border border-ockham-teal/40 text-ockham-teal-dark">
                        <IcNetwork size={10} className="flex-shrink-0" />
                        {g.groupe_key}
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 border border-gray-300 text-gray-500">CLIENT</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <span className="text-sm font-semibold text-gray-800">{g.nom_groupe}</span>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <span className="font-mono font-bold text-sm tabular-nums text-gray-900">{fmt(g.encours_total)}</span>
                  </td>
                  <td className="px-3 py-2 text-center">
                    <span className="text-sm font-bold text-ockham-teal tabular-nums">{g.nb_clients}</span>
                  </td>
                  {/* Le dénominateur « / 699 » comptait TOUTES les pièces
                      jamais émises au groupe, soldées comprises. Mis en face
                      d'un nombre de pièces encore ouvertes, il se lisait comme
                      un taux d'impayé — qu'il n'était pas. */}
                  <td className="px-3 py-2 text-center">
                    <span className={`text-sm font-bold tabular-nums ${(d?.nbPieces ?? 0) > 0 ? 'text-gray-800' : 'text-gray-300'}`}>{d?.nbPieces ?? 0}</span>
                  </td>
                  {/* La même cellule que dans Compte client, pas une seconde
                      échelle : celle d'ici virait au vert dès 40 quand l'autre
                      restait neutre jusqu'à 56. */}
                  <td className="px-3 py-2">
                    <RisqueCell score={d?.score ?? null} frozen={d?.gele ?? false} />
                  </td>
                </tr>

                {estOuvert && (
                  <tr>
                    <td colSpan={7} className="px-0 py-0 border-b-2 border-ockham-teal/20">
                      {estChargement(g.codes_clients) ? (
                        <div className="py-6 text-center text-xs text-gray-400">Chargement…</div>
                      ) : (() => {
                        const sorted = [...g.clients].sort((a, b) => b.encours_total - a.encours_total)
                        const actifs = sorted.filter(c => c.encours_total > 0.005)
                        const zeros = sorted.filter(c => c.encours_total <= 0.005)
                        const zerosOuverts = zerosVisibles.has(g.groupe_key)
                        const clientsAffiches = zerosOuverts ? sorted : actifs
                        return (
                          <>
                            {clientsAffiches.map(client => {
                              const facsCli = factures.filter(f => f.code_client === client.code_dso)
                              return (
                                <div key={client.code_dso}>
                                  <div className="flex items-center gap-2 px-4 py-2 bg-ockham-teal-muted border-b border-ockham-teal/20 sticky top-0">
                                    <span className="font-mono text-xs font-bold text-ockham-teal bg-ockham-teal-muted px-2 py-0.5 rounded">{client.code_dso}</span>
                                    <span className="text-xs font-semibold text-gray-700">{client.nom}</span>
                                    <span className="text-[10px] text-gray-400 ml-1">{facsCli.length} facture{facsCli.length > 1 ? 's' : ''}</span>
                                  </div>
                                  <div className="px-4 py-2 bg-ockham-teal-muted/20">
                                    <LignesFactures
                                      factures={facsCli}
                                      chargement={false}
                                      onStatutChange={onStatutChange}
                                      onStatutsChange={onStatutsChange}
                                      onNePasRelancerChange={onNePasRelancerChange}
                                      onHistorique={onHistorique}
                                      commentaires={commentaires}
                                      onOuvrirCommentaire={onOuvrirCommentaire}
                                      recherche={recherche}
                                      compact
                                    />
                                  </div>
                                </div>
                              )
                            })}
                            {zeros.length > 0 && (
                              <button
                                onClick={() => toggleZeros(g.groupe_key)}
                                className="w-full py-2 text-[11px] text-gray-400 hover:text-ockham-teal hover:bg-ockham-teal-muted/40 transition-colors border-t border-gray-100"
                              >
                                {zerosOuverts
                                  ? `↑ Masquer les ${zeros.length} client${zeros.length > 1 ? 's' : ''} sans encours`
                                  : `↓ Afficher ${zeros.length} client${zeros.length > 1 ? 's' : ''} associé${zeros.length > 1 ? 's' : ''} — aucun encours`
                                }
                              </button>
                            )}
                          </>
                        )
                      })()}
                    </td>
                  </tr>
                )}
              </React.Fragment>
            )
          })}
        </tbody>
      </table>

      <Pagination page={page} total={totalPages} onChange={changerPage} />
    </div>
  )
}
