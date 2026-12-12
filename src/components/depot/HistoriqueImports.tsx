// Historique des imports, et leur annulation.
//
// ─── UN SEUL ENDROIT, DEPUIS LE 2026-12-09 ─────────────────────────────────
//
// Il y avait deux historiques. Celui-ci, sur la page Import / Export, listait
// les huit derniers imports sans rien permettre d'en faire. Et une modale dans
// Admin, qui seule portait le bouton d'annulation. Pour défaire un import
// qu'on venait de lancer, il fallait quitter l'écran et aller le chercher
// ailleurs.
//
// Les deux sont fondus ici. La modale Admin a été supprimée.
//
// ─── L'ANNULATION NE VIT PAS DANS CE FICHIER ───────────────────────────────
//
// Jusqu'au 7 décembre 2026, l'annulation était cinq requêtes HTTP successives
// côté front, chacune validée immédiatement. Une erreur au milieu laissait les
// données à moitié détruites pendant que l'écran affichait « Erreur ». C'est
// ce défaut qui a transformé un bug en sinistre.
//
// Tout est passé en SQL (migration 198) : une seule fonction, une seule
// transaction, bornée à ce que l'import a écrit. Ce composant ne fait plus que
// deux choses — demander ce qui se passerait, puis demander de le faire.
//
// L'APERÇU N'EST PAS DÉCORATIF. Il est appelé AVANT la confirmation et non
// après, pour que l'opérateur voie ce qu'il va écraser pendant qu'il peut
// encore renoncer. L'annulation, elle, va jusqu'au bout — décision de Clément
// du 2026-12-09.

import { useEffect, useState, useCallback } from 'react'
import { IcClock, IcCheck } from '../Icones'
import { supabase } from '../../lib/supabase'
import toast from 'react-hot-toast'
import { verdictAnnulation } from '../../lib/annulationImport'

interface LigneHistorique {
  id: string
  type: string
  nom_fichier: string | null
  nb_lignes_inserees: number | null
  nb_lignes_doublons: number | null
  cree_le: string
  statut: 'en_cours' | 'termine' | 'echoue' | 'annule'
}

interface ApercuAnnulation {
  refus: string | null
  a_restaurer?: number
  a_recreer?: number
  a_supprimer?: number
  lettrages_emportes?: number
  modifiees_depuis?: { table: string; cle: Record<string, unknown> }[]
}

interface RapportAnnulation {
  restaurees: number
  recreees: number
  supprimees: number
  lettrages_manuels_supprimes: number
  conservees_car_dependantes: string[]
}

// Le badge disait « CSV » pour un relevé bancaire et « XLSX » pour tout le
// reste — un fichier .csv de comptes clients s'affichait donc en XLSX. Il
// nomme maintenant le type d'import, qui est l'information utile.
const LIBELLE_TYPE: Record<string, string> = {
  csv_bancaire:       'Bancaire',
  xlsx_factures:      'Factures',
  import_lettrage:    'Lettrage',
  import_clients:     'Clients',
  import_contacts:    'Contacts',
  maj_statut_facture: 'Statuts',
  import_groupements: 'Groupements',
}

const COULEUR_TYPE: Record<string, string> = {
  csv_bancaire:       'bg-sky-100 text-sky-700',
  xlsx_factures:      'bg-emerald-100 text-emerald-700',
  import_lettrage:    'bg-violet-100 text-violet-700',
  import_clients:     'bg-amber-100 text-amber-700',
  import_contacts:    'bg-rose-100 text-rose-700',
  maj_statut_facture: 'bg-slate-100 text-slate-700',
  import_groupements: 'bg-teal-100 text-teal-700',
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('fr-FR', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  })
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
      <div className="text-left bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 max-w-[400px]">
        <p className="text-[11px] font-bold text-amber-800">Annulation refusée</p>
        <p className="text-[11px] text-amber-700 mt-1 leading-relaxed">{apercu.refus}</p>
        <button onClick={onRenoncer} className="mt-2 text-[11px] text-gray-500 border border-gray-200 px-2.5 py-1 rounded">
          Fermer
        </button>
      </div>
    )
  }

  const modifiees = apercu.modifiees_depuis ?? []
  const rienAFaire = (apercu.a_restaurer ?? 0) === 0
    && (apercu.a_recreer ?? 0) === 0
    && (apercu.a_supprimer ?? 0) === 0

  return (
    <div className="text-left bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5 max-w-[400px]">
      <p className="text-[11px] font-bold text-gray-700">Cette annulation va :</p>
      <ul className="mt-1.5 space-y-0.5 text-[11px] text-gray-600">
        {(apercu.a_restaurer ?? 0) > 0 && <li>• restaurer {apercu.a_restaurer} ligne(s) dans leur état d'avant</li>}
        {(apercu.a_recreer ?? 0) > 0 && <li>• recréer {apercu.a_recreer} ligne(s) supprimée(s) par l'import</li>}
        {(apercu.a_supprimer ?? 0) > 0 && <li>• supprimer {apercu.a_supprimer} ligne(s) créée(s) par l'import</li>}
        {rienAFaire && <li className="text-gray-400">• rien — cet import n'a laissé aucune ligne à défaire</li>}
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

export function HistoriqueImports({ rafraichir }: { rafraichir: number }) {
  const [imports, setImports] = useState<LigneHistorique[]>([])
  const [chargement, setChargement] = useState(true)
  const [occupe, setOccupe] = useState(false)
  const [apercu, setApercu] = useState<{ importId: string; data: ApercuAnnulation } | null>(null)
  const [rapport, setRapport] = useState<RapportAnnulation | null>(null)

  const charger = useCallback(async () => {
    setChargement(true)
    const { data } = await supabase
      .from('imports')
      .select('id, type, nom_fichier, nb_lignes_inserees, nb_lignes_doublons, cree_le, statut')
      .order('cree_le', { ascending: false })
      .limit(20)
    setImports((data as unknown as LigneHistorique[]) ?? [])
    setChargement(false)
  }, [])

  useEffect(() => { charger() }, [charger, rafraichir])

  /** Premier temps : demander ce qui se passerait. N'écrit rien. */
  async function demanderApercu(imp: LigneHistorique) {
    // Le garde-fou vit ici aussi, et pas seulement dans l'affichage. La
    // fonction SQL repose elle-même toutes ses règles de refus — celui-ci
    // évite seulement un aller-retour inutile.
    const verdict = verdictAnnulation(imp.type)
    if (!verdict.autorise) {
      toast.error(verdict.titre)
      return
    }

    setOccupe(true)
    try {
      const { data, error } = await supabase.rpc('apercu_annulation_import' as never, {
        p_import_id: imp.id,
      } as never)
      if (error) throw error
      setApercu({ importId: imp.id, data: data as unknown as ApercuAnnulation })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Impossible de préparer l\'annulation.')
    } finally {
      setOccupe(false)
    }
  }

  /** Second temps : la faire. Une seule requête, une seule transaction. */
  async function confirmerAnnulation(importId: string) {
    setOccupe(true)
    try {
      const { data, error } = await supabase.rpc('annuler_import_atomique' as never, {
        p_import_id: importId,
      } as never)
      if (error) throw error

      setRapport(data as unknown as RapportAnnulation)
      setApercu(null)
      await charger()
    } catch (err) {
      // Le message vient de la fonction SQL, qui nomme la règle enfreinte. Il
      // remplace l'ancien « Erreur lors de l'annulation », qui ne disait ni ce
      // qui avait échoué, ni ce qui avait déjà été détruit.
      toast.error(err instanceof Error ? err.message : 'Annulation refusée.')
    } finally {
      setOccupe(false)
    }
  }

  if (chargement) {
    return <div className="py-6 text-center text-sm text-gray-400">Chargement de l'historique…</div>
  }

  if (imports.length === 0) {
    return (
      <div className="py-8 text-center text-sm text-gray-400">
        <div className="mb-2 flex justify-center text-gray-300"><IcClock size={24} /></div>
        Aucun import effectué pour le moment.
      </div>
    )
  }

  return (
    <div>
      {rapport && (
        <div className="mb-3 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3">
          <p className="text-xs font-bold text-emerald-800 flex items-center gap-1.5">
            <IcCheck size={13} /> Import annulé.
          </p>
          <ul className="mt-1 space-y-0.5 text-[11px] text-emerald-700">
            {rapport.restaurees > 0 && <li>• {rapport.restaurees} ligne(s) remises dans leur état d'avant</li>}
            {rapport.recreees > 0 && <li>• {rapport.recreees} ligne(s) recréée(s)</li>}
            {rapport.supprimees > 0 && <li>• {rapport.supprimees} ligne(s) créée(s) par l'import supprimée(s)</li>}
            {rapport.lettrages_manuels_supprimes > 0 && (
              <li className="text-amber-700">
                • {rapport.lettrages_manuels_supprimes} lettrage(s) posés depuis ont été supprimés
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

      <div className="divide-y divide-gray-100">
        {imports.map(imp => (
          // L'aperçu se déplie SOUS la ligne, pas à côté. Dans la colonne du
          // bouton il aurait tenu dans une centaine de pixels : la liste de ce
          // qui va être écrasé doit se lire d'un coup d'œil, c'est tout son
          // intérêt.
          <div key={imp.id} className="px-1 py-3 hover:bg-gray-50 rounded-lg transition-colors">
            <div className="flex items-start gap-3">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium text-gray-800 truncate">
                  {imp.nom_fichier ?? 'Fichier sans nom'}
                </span>
                <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                  COULEUR_TYPE[imp.type] ?? 'bg-gray-100 text-gray-600'
                }`}>
                  {LIBELLE_TYPE[imp.type] ?? imp.type}
                </span>
                {imp.statut === 'annule' && (
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">
                    Annulé
                  </span>
                )}
                {imp.statut === 'echoue' && (
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700">
                    Échoué
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-400 mt-0.5">{formatDate(imp.cree_le)}</p>
            </div>

            <div className="text-right flex-shrink-0">
              <p className="text-sm font-semibold text-gray-800">
                {(imp.nb_lignes_inserees ?? 0).toLocaleString('fr-FR')}
              </p>
              <p className="text-[10px] text-gray-400">
                lignes
                {(imp.nb_lignes_doublons ?? 0) > 0 && (
                  <span className="text-amber-500"> · {imp.nb_lignes_doublons} doublons</span>
                )}
              </p>
            </div>

            <div className="flex-shrink-0 w-[90px] flex justify-end">
              {imp.statut !== 'annule' && apercu?.importId !== imp.id && (
                <button
                  onClick={() => demanderApercu(imp)}
                  disabled={occupe}
                  className="text-[11px] font-semibold text-red-500 border border-red-200 hover:bg-red-50 px-2.5 py-1 rounded transition-colors disabled:opacity-40 whitespace-nowrap"
                >
                  Annuler
                </button>
              )}
            </div>
            </div>

            {apercu?.importId === imp.id && (
              <div className="mt-2.5 flex justify-end">
                <PanneauApercu
                  apercu={apercu.data}
                  chargement={occupe}
                  onConfirmer={() => confirmerAnnulation(imp.id)}
                  onRenoncer={() => setApercu(null)}
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
