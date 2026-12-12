// Panneau gauche : liste des lignes bancaires avec statut de lettrage
import type { LigneBancaireAvecStatut, StatutLettrage } from '../../types/lettrage'
import { IcX, IcFlash, IcLoader, IcWarning } from '../Icones'
import { Pagination } from '../Pagination'

interface Props {
  lignes: LigneBancaireAvecStatut[]
  chargement: boolean
  ligneActiveId: string | null
  page: number
  totalPages: number
  onPage: (p: number) => void
  onSelectLigne: (l: LigneBancaireAvecStatut) => void
  onAnnulerLettrage: (l: LigneBancaireAvecStatut) => void
  onAffecterRemboursement: (l: LigneBancaireAvecStatut) => void
  lignesExportees: Map<string, string>
  readOnly?: boolean
  lignes411ClientMap?: Map<string, string>
  onSelect411Client?: (l: LigneBancaireAvecStatut, compte411: string) => void
  detectionsAuto?: Set<string>
  detectionsApprox?: Set<string>
  detectionsDoublePaiement?: Set<string>
  chargementDetection?: boolean
}

function fmt(n: number | null) {
  if (n === null) return '—'
  return n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function formatDate(iso: string) {
  const d = new Date(iso)
  return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })
}

function DotStatut({ statut }: { statut: StatutLettrage }) {
  if (statut === 'lettre')          return <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.2)]" />
  if (statut === 'partiel')         return <span className="inline-block w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_0_3px_rgba(245,158,11,0.2)]" />
  if (statut === 'non_lettre')      return <span className="inline-block w-2 h-2 rounded-full bg-red-500 shadow-[0_0_0_3px_rgba(239,68,68,0.2)]" />
  if (statut === 'en_attente_411')  return <span className="inline-block w-2 h-2 rounded-full bg-orange-400 shadow-[0_0_0_3px_rgba(251,146,60,0.2)]" />
  // Sur-affectée : plus distribué que reçu. Un carré plutôt qu'un rond, pour
  // qu'on la repère sans lire la couleur — le rouge sert déjà à « non lettré ».
  if (statut === 'sur_affecte')     return <span className="inline-block w-2 h-2 rotate-45 bg-red-700 shadow-[0_0_0_3px_rgba(185,28,28,0.25)]" />
  return <span className="inline-block w-2 h-2 rounded-full bg-gray-300" />
}


export function TableLignesBancaires({
  lignes, chargement, ligneActiveId,
  page, totalPages,
  onPage, onSelectLigne,
  onAnnulerLettrage, onAffecterRemboursement, lignesExportees,
  readOnly = false,
  lignes411ClientMap,
  onSelect411Client,
  detectionsAuto,
  detectionsApprox,
  detectionsDoublePaiement,
  chargementDetection,
}: Props) {
  const hasActive = ligneActiveId !== null

  return (
    <>
      {chargement ? (
        <div className="flex items-center justify-center py-16 text-gray-400 text-sm">
          Chargement…
        </div>
      ) : lignes.length === 0 ? (
        <div className="flex items-center justify-center py-16 text-gray-400 text-sm">
          Aucune ligne bancaire trouvée.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-100">
                <th className="w-8 px-3 py-2" />
                <th className="text-left px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wide whitespace-nowrap">Date</th>
                <th className="text-left px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Libellé</th>
                <th className="text-right px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wide whitespace-nowrap">Débit</th>
                <th className="text-right px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wide whitespace-nowrap">Crédit</th>
                <th className="text-right px-3 py-2 text-[10px] font-semibold text-gray-400 uppercase tracking-wide whitespace-nowrap">Restant</th>
                <th className="w-9 px-2 py-2 text-center">
                  {chargementDetection && <IcLoader size={11} className="text-gray-300 inline-block" />}
                </th>
                <th className="w-8 px-2 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {lignes.map(ligne => {
                const isDebit = ligne.statut_lettrage === 'debit'
                const is471 = ligne.statut_lettrage === 'en_attente_411'
                const isActive = ligne.id_operation === ligneActiveId
                const isDimmed = hasActive && !isActive && !isDebit
                const isBankDebit = (ligne.debit !== null && ligne.debit > 0) || (ligne.credit === null || ligne.credit <= 0)
                const compte411 = lignes411ClientMap?.get(ligne.id_operation)
                const has411Client = !!compte411

                return (
                  <tr
                    key={ligne.id_operation}
                    onClick={() => {
                      if (readOnly) return
                      if (isDebit) { onAffecterRemboursement(ligne); return }
                      if (has411Client && compte411 && onSelect411Client) { onSelect411Client(ligne, compte411); return }
                      onSelectLigne(ligne)
                    }}
                    className={`transition-all ${readOnly ? 'cursor-default' : 'cursor-pointer'} ${
                      isDebit ? 'bg-blue-50/40 hover:bg-blue-50' :
                      isActive && has411Client ? 'bg-indigo-50 border-l-[3px] border-indigo-400' :
                      isActive && is471 ? 'bg-orange-50 border-l-[3px] border-orange-400' :
                      isActive ? 'bg-ockham-teal-muted border-l-[3px] border-ockham-teal' :
                      isDimmed ? 'opacity-30' :
                      has411Client ? 'bg-indigo-50/40 hover:bg-indigo-50/70' :
                      'hover:bg-ockham-teal/5'
                    }`}
                  >

                    <td className="px-3 py-3 text-center">
                      <DotStatut statut={ligne.statut_lettrage} />
                    </td>
                    <td className="px-3 py-3 text-xs text-gray-400 whitespace-nowrap font-mono">
                      {formatDate(ligne.date_operation)}
                    </td>
                    <td className="px-3 py-3">
                      <p className={`text-sm font-medium truncate max-w-[280px] ${isDebit ? 'text-gray-400' : 'text-gray-800'}`}>
                        {ligne.libelle}
                      </p>
                      {(ligne.infos_complementaires || ligne.detail) && (
                        <p className="text-[11px] text-gray-400 truncate max-w-[280px] mt-0.5">
                          {ligne.infos_complementaires ?? ligne.detail}
                        </p>
                      )}
                      {isDebit && (
                        <span className="inline-flex items-center bg-blue-100 text-blue-600 text-[10px] font-semibold px-1.5 py-0.5 rounded mt-0.5">
                          Débit — cliquer pour affecter un remboursement
                        </span>
                      )}
                      {ligne.statut_lettrage === 'en_attente_411' && (
                        <span className="inline-flex items-center bg-orange-50 text-orange-500 text-[10px] font-semibold px-1.5 py-0.5 rounded mt-0.5">
                          411 Attente
                        </span>
                      )}
                      {has411Client && (
                        <span className="inline-flex items-center bg-indigo-100 text-indigo-600 text-[10px] font-semibold px-1.5 py-0.5 rounded mt-0.5">
                          Compte 411 — cliquer pour dispatcher
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right text-sm text-red-500 font-mono whitespace-nowrap">
                      {ligne.debit !== null ? fmt(ligne.debit) : '—'}
                    </td>
                    <td className="px-3 py-3 text-right text-sm font-medium text-gray-700 font-mono whitespace-nowrap">
                      {ligne.credit !== null ? fmt(ligne.credit) : '—'}
                    </td>
                    <td className="px-3 py-3 text-right text-sm font-semibold font-mono whitespace-nowrap">
                      {/* L'ORDRE DE CES TESTS EST LE CORRECTIF.
                          Avant, « restant <= 0.005 » attrapait aussi les
                          restants NÉGATIFS : une ligne à laquelle on avait
                          affecté 500 € de trop affichait « 0,00 » en vert.
                          Le cas négatif passe donc en premier, et en rouge. */}
                      {isDebit ? (
                        <span className="text-gray-300">—</span>
                      ) : ligne.restant < -0.005 ? (
                        <span className="text-red-600" title="Montant affecté supérieur au crédit reçu">
                          {fmt(ligne.restant)}
                        </span>
                      ) : ligne.restant <= 0.005 ? (
                        <span className="text-emerald-600">0,00</span>
                      ) : (
                        <span className={ligne.statut_lettrage === 'partiel' ? 'text-amber-600' : 'text-blue-600'}>
                          {fmt(ligne.restant)}
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-3 text-center w-9">
                      {detectionsAuto?.has(ligne.id_operation) ? (
                        <div
                          title="Ockham a détecté une correspondance — cliquez pour pré-remplir"
                          className="inline-flex items-center justify-center w-[22px] h-[22px] rounded-md bg-teal-50 border border-teal-200 text-teal-600"
                        >
                          <IcFlash size={11} />
                        </div>
                      ) : detectionsApprox?.has(ligne.id_operation) ? (
                        <div
                          title="Correspondance approximative — vérification recommandée"
                          className="inline-flex items-center justify-center w-[22px] h-[22px] rounded-md bg-amber-50 border border-amber-200 text-amber-500"
                        >
                          <IcFlash size={11} />
                        </div>
                      ) : detectionsDoublePaiement?.has(ligne.id_operation) ? (
                        <div
                          title="Vérification requise — lettrage à valider manuellement"
                          className="inline-flex items-center justify-center w-[22px] h-[22px] rounded-md bg-orange-50 border border-orange-300 text-orange-500"
                        >
                          <IcWarning size={11} />
                        </div>
                      ) : null}
                    </td>
                    <td className="px-2 py-3 text-center" onClick={e => e.stopPropagation()}>
                      {!readOnly && (ligne.statut_lettrage === 'lettre' || ligne.statut_lettrage === 'partiel' || ligne.statut_lettrage === 'en_attente_411') && !isBankDebit && (
                        lignesExportees.has(ligne.id_operation) ? (
                          <span
                            title="Export comptable effectué — correction via le module Correction"
                            className="inline-flex items-center text-[9px] font-semibold text-gray-400 bg-gray-100 px-1.5 py-0.5 rounded whitespace-nowrap cursor-not-allowed"
                          >
                            Exporté
                          </span>
                        ) : (
                          <button
                            onClick={() => onAnnulerLettrage(ligne)}
                            title="Annuler ce lettrage"
                            className="inline-flex items-center justify-center w-8 h-8 rounded hover:bg-red-50 text-gray-300 hover:text-red-500 transition-colors cursor-pointer"
                          >
                            <IcX size={13} />
                          </button>
                        )
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination */}
      {!chargement && <Pagination page={page} total={totalPages} onChange={onPage} />}
    </>
  )
}
