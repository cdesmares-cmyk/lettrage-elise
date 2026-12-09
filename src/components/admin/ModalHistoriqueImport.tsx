import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../../lib/supabase'
import { useAppData } from '../../contexts/AppDataContext'
import toast from 'react-hot-toast'
import { ModalBase } from './ModalBase'
import { IcClock } from '../Icones'
import type { ImportRecord } from '../../hooks/useAdmin'
import { verdictAnnulation } from '../../lib/annulationImport'

/**
 * L'ANNULATION NE VIT PLUS ICI.
 *
 * Jusqu'au 7 décembre 2026, ce fichier contenait cinq requêtes HTTP
 * successives qui supprimaient lettrages, factures et clients. Chacune était
 * validée immédiatement : une erreur au milieu laissait les données à moitié
 * détruites pendant que l'écran affichait « Erreur ». C'est ce défaut qui a
 * transformé un bug en sinistre.
 *
 * Tout est passé en SQL (migration 198) : une seule fonction, une seule
 * transaction, bornée à ce que l'import a écrit. Ce composant ne fait plus
 * que deux choses — demander ce qui se passerait, puis demander de le faire.
 *
 * L'APERÇU N'EST PAS DÉCORATIF. Il est appelé AVANT la confirmation et non
 * après, pour que l'utilisateur voie ce qu'il va écraser pendant qu'il peut
 * encore renoncer. L'annulation, elle, va jusqu'au bout — décision de Clément
 * du 2026-12-09.
 */

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
}

const LIBELLE_TYPE: Record<string, string> = {
  csv_bancaire:       'Bancaire',
  xlsx_factures:      'Factures',
  import_lettrage:    'Lettrage',
  import_clients:     'Clients',
  import_contacts:    'Contacts',
  maj_statut_facture: 'Statuts',
}

interface ApercuAnnulation {
  refus: string | null
  type?: string
  a_restaurer?: number
  a_recreer?: number
  a_supprimer?: number
  /** Lettrages posés à la main depuis l'import, qui partiront avec les lignes. */
  lettrages_emportes?: number
  modifiees_depuis?: { table: string; cle: Record<string, unknown> }[]
}

interface RapportAnnulation {
  type: string
  restaurees: number
  recreees: number
  supprimees: number
  lettrages_manuels_supprimes: number
  conservees_car_dependantes: string[]
  modifiees_depuis_ecrasees: { table: string; cle: Record<string, unknown> }[]
}

/**
 * Pourquoi l'annulation est indisponible, dit a l'endroit ou on la cherchait.
 *
 * Un bouton simplement grise laisse croire a une panne, et l'operateur
 * reessaie ou contourne. On explique donc, et on dit quoi faire a la place.
 */
function ExplicationRefus({ imp }: { imp: ImportRecord }) {
  const [ouvert, setOuvert] = useState(false)
  const verdict = verdictAnnulation(imp.type)
  if (verdict.autorise) return null

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        onClick={() => setOuvert(o => !o)}
        className="text-[11px] font-semibold text-gray-400 border border-gray-200 px-2.5 py-1 rounded cursor-help hover:bg-gray-50 transition-colors whitespace-nowrap"
      >
        Annulation indisponible {ouvert ? '▴' : '▾'}
      </button>
      {ouvert && (
        <div className="text-left bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 max-w-[340px]">
          <p className="text-[11px] font-bold text-amber-800">{verdict.titre}</p>
          <p className="text-[11px] text-amber-700 mt-1 leading-relaxed">{verdict.detail}</p>
        </div>
      )}
    </div>
  )
}

/** Ce que l'annulation ferait, montré avant qu'on la lance. */
function PanneauApercu({
  apercu, chargement, onConfirmer, onRenoncer,
}: {
  apercu: ApercuAnnulation
  chargement: boolean
  onConfirmer: () => void
  onRenoncer: () => void
}) {
  if (apercu.refus) {
    return (
      <div className="text-left bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 max-w-[380px]">
        <p className="text-[11px] font-bold text-amber-800">Annulation refusée</p>
        <p className="text-[11px] text-amber-700 mt-1 leading-relaxed">{apercu.refus}</p>
        <button onClick={onRenoncer} className="mt-2 text-[11px] text-gray-500 border border-gray-200 px-2.5 py-1 rounded">
          Fermer
        </button>
      </div>
    )
  }

  const modifiees = apercu.modifiees_depuis ?? []

  return (
    <div className="text-left bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5 max-w-[380px]">
      <p className="text-[11px] font-bold text-gray-700">Cette annulation va :</p>
      <ul className="mt-1.5 space-y-0.5 text-[11px] text-gray-600">
        {(apercu.a_restaurer ?? 0) > 0 && <li>• restaurer {apercu.a_restaurer} ligne(s) dans leur état d'avant</li>}
        {(apercu.a_recreer ?? 0) > 0 && <li>• recréer {apercu.a_recreer} ligne(s) supprimée(s) par l'import</li>}
        {(apercu.a_supprimer ?? 0) > 0 && <li>• supprimer {apercu.a_supprimer} ligne(s) créée(s) par l'import</li>}
        {(apercu.a_restaurer ?? 0) === 0 && (apercu.a_recreer ?? 0) === 0 && (apercu.a_supprimer ?? 0) === 0 && (
          <li className="text-gray-400">• rien — cet import n'a laissé aucune ligne à défaire</li>
        )}
      </ul>

      {(apercu.lettrages_emportes ?? 0) > 0 && (
        <div className="mt-2 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
          <p className="text-[11px] font-bold text-amber-800">
            {apercu.lettrages_emportes} lettrage(s) seront supprimés avec ces lignes
          </p>
          <p className="text-[11px] text-amber-700 mt-0.5 leading-relaxed">
            Ils ont été posés depuis l'import. Un lettrage ne peut pas désigner une
            opération qui n'existe plus, il part donc avec elle.
          </p>
        </div>
      )}

      {modifiees.length > 0 && (
        <div className="mt-2 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
          <p className="text-[11px] font-bold text-amber-800">
            {modifiees.length} ligne(s) ont été retouchées depuis l'import
          </p>
          <p className="text-[11px] text-amber-700 mt-0.5 leading-relaxed">
            L'annulation remettra l'état d'avant par-dessus ces retouches. Le travail fait
            depuis sur ces lignes sera perdu.
          </p>
        </div>
      )}

      <div className="flex items-center gap-2 justify-end mt-2.5">
        <button onClick={onRenoncer} className="text-[11px] text-gray-500 border border-gray-200 px-2.5 py-1 rounded">
          Renoncer
        </button>
        <button
          onClick={onConfirmer}
          disabled={chargement}
          className="text-[11px] font-bold text-white bg-red-500 hover:bg-red-600 px-2.5 py-1 rounded disabled:opacity-50"
        >
          {chargement ? 'Annulation…' : 'Annuler cet import'}
        </button>
      </div>
    </div>
  )
}

export function ModalHistoriqueImport({ onClose }: { onClose: () => void }) {
  const { rafraichir } = useAppData()
  const [imports, setImports] = useState<ImportRecord[]>([])
  const [chargement, setChargement] = useState(false)
  const [apercu, setApercu] = useState<{ importId: string; data: ApercuAnnulation } | null>(null)
  const [rapport, setRapport] = useState<RapportAnnulation | null>(null)

  const charger = useCallback(async () => {
    const { data } = await supabase
      .from('imports')
      .select('id, type, nom_fichier, nb_lignes_inserees, nb_lignes_doublons, cree_le, statut')
      .order('cree_le', { ascending: false })
      .limit(20)
    setImports((data as unknown as ImportRecord[]) ?? [])
  }, [])

  useEffect(() => { charger() }, [charger])

  /** Premier temps : demander ce qui se passerait. N'écrit rien. */
  async function demanderApercu(imp: ImportRecord) {
    // Le garde-fou vit ici aussi, et pas seulement dans l'affichage : c'est le
    // seul endroit par lequel la demande passe. Une protection qui ne tient
    // qu'au rendu n'en est pas une. La fonction SQL repose elle-même toutes
    // ses règles de refus — celui-ci évite un aller-retour inutile.
    const verdict = verdictAnnulation(imp.type)
    if (!verdict.autorise) {
      toast.error(verdict.titre)
      return
    }

    setChargement(true)
    try {
      const { data, error } = await supabase.rpc('apercu_annulation_import' as never, {
        p_import_id: imp.id,
      } as never)
      if (error) throw error
      setApercu({ importId: imp.id, data: data as unknown as ApercuAnnulation })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Impossible de préparer l\'annulation.')
    } finally {
      setChargement(false)
    }
  }

  /** Second temps : la faire. Une seule requête, une seule transaction. */
  async function confirmerAnnulation(importId: string) {
    setChargement(true)
    try {
      const { data, error } = await supabase.rpc('annuler_import_atomique' as never, {
        p_import_id: importId,
      } as never)
      if (error) throw error

      setRapport(data as unknown as RapportAnnulation)
      setApercu(null)
      await charger()
      rafraichir()
    } catch (err) {
      // Le message vient de la fonction SQL, qui nomme la règle enfreinte.
      // Il remplace l'ancien « Erreur lors de l'annulation » qui ne disait
      // ni ce qui avait échoué, ni ce qui avait déjà été détruit.
      toast.error(err instanceof Error ? err.message : 'Annulation refusée.')
    } finally {
      setChargement(false)
    }
  }

  return (
    <ModalBase titre="Historique d'import" onClose={onClose} largeur="max-w-3xl" icon={<IcClock size={14} />}>
      <div className="px-6 py-5">
        <div className="flex items-center justify-between mb-4">
          <p className="text-xs text-gray-400">20 imports les plus récents</p>
          <button onClick={charger} className="text-xs text-gray-400 hover:text-gray-600 border border-gray-200 px-2.5 py-1 rounded transition-colors">↺ Actualiser</button>
        </div>

        {rapport && (
          <div className="mb-4 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3">
            <p className="text-xs font-bold text-emerald-800">Import annulé.</p>
            <ul className="mt-1 space-y-0.5 text-[11px] text-emerald-700">
              {rapport.restaurees > 0 && <li>• {rapport.restaurees} ligne(s) remises dans leur état d'avant</li>}
              {rapport.recreees > 0 && <li>• {rapport.recreees} ligne(s) recréée(s)</li>}
              {rapport.supprimees > 0 && <li>• {rapport.supprimees} ligne(s) créée(s) par l'import supprimée(s)</li>}
              {rapport.lettrages_manuels_supprimes > 0 && (
                <li className="text-amber-700">
                  • {rapport.lettrages_manuels_supprimes} lettrage(s) posés depuis sur ces lignes ont été supprimés
                </li>
              )}
              {rapport.conservees_car_dependantes?.length > 0 && (
                <li className="text-amber-700">
                  • {rapport.conservees_car_dependantes.length} client(s) conservé(s) : des factures en dépendent
                  ({rapport.conservees_car_dependantes.slice(0, 5).join(', ')}
                  {rapport.conservees_car_dependantes.length > 5 ? '…' : ''})
                </li>
              )}
            </ul>
            <button onClick={() => setRapport(null)} className="mt-2 text-[11px] text-emerald-700 border border-emerald-300 px-2.5 py-1 rounded">
              Fermer
            </button>
          </div>
        )}

        {imports.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-8">Aucun import enregistré.</p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-100">
                <th className="text-left px-3 py-2.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Type</th>
                <th className="text-left px-3 py-2.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Fichier</th>
                <th className="text-center px-3 py-2.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Lignes</th>
                <th className="text-left px-3 py-2.5 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Date</th>
                <th className="px-3 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {imports.map(imp => (
                <tr key={imp.id} className="border-b border-gray-50 hover:bg-gray-50">
                  <td className="px-3 py-3">
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded border ${imp.type === 'csv_bancaire' ? 'bg-ockham-teal-muted border-ockham-teal/40 text-ockham-teal-dark' : 'bg-violet-50 border-violet-200 text-violet-700'}`}>
                      {LIBELLE_TYPE[imp.type] ?? imp.type}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-gray-600 truncate max-w-[180px]">{imp.nom_fichier ?? '—'}</td>
                  <td className="px-3 py-3 text-center font-mono text-gray-700">{imp.nb_lignes_inserees ?? 0}</td>
                  <td className="px-3 py-3 text-gray-500 whitespace-nowrap">{fmtDate(imp.cree_le)}</td>
                  <td className="px-3 py-3 text-right">
                    {imp.statut === 'annule' ? (
                      <span className="text-[11px] font-semibold text-gray-400 bg-gray-100 px-2 py-0.5 rounded">Annulé</span>
                    ) : apercu?.importId === imp.id ? (
                      <div className="flex justify-end">
                        <PanneauApercu
                          apercu={apercu.data}
                          chargement={chargement}
                          onConfirmer={() => confirmerAnnulation(imp.id)}
                          onRenoncer={() => setApercu(null)}
                        />
                      </div>
                    ) : !verdictAnnulation(imp.type).autorise ? (
                      <ExplicationRefus imp={imp} />
                    ) : (
                      <div className="flex items-center gap-2 justify-end">
                        {imp.statut === 'echoue' && (
                          <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                            Échoué
                          </span>
                        )}
                        <button
                          onClick={() => demanderApercu(imp)}
                          disabled={chargement}
                          className="text-[11px] font-semibold text-red-500 border border-red-200 hover:bg-red-50 px-2.5 py-1 rounded transition-colors disabled:opacity-40"
                        >
                          Annuler
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </ModalBase>
  )
}
