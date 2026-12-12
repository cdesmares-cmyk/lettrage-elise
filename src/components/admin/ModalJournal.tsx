// Journal des gestes sensibles — qui a fait quoi, et quand.
//
// ─── POURQUOI CET ÉCRAN EXISTE ─────────────────────────────────────────────
//
// La table `audit_log` existe depuis la première migration du projet. Elle
// contenait zéro ligne le 2026-12-12 : personne ne pouvait dire qui avait
// annulé l'import du 7 décembre, ni qui avait débloqué les relances d'un
// compte.
//
// Les migrations 206 et 207 l'alimentent enfin. Sans cet écran, elle resterait
// invisible — une table qu'il faut une requête SQL pour lire n'est pas un
// journal, c'est un entrepôt.
//
// ─── CE QU'ON Y TROUVE, ET CE QU'ON N'Y TROUVE PAS ─────────────────────────
//
// Des GESTES, pas des écritures. Un import de 1 725 factures produit UNE
// entrée, pas 1 725. C'est ce qui le rend relisible.
//
// La lecture est réservée aux admins : une ligne qui dit « Marie a débloqué le
// compte Dupont » n'a pas à être lue par toute l'équipe.

import { useEffect, useState, useCallback } from 'react'
import { supabase } from '../../lib/supabase'
import { ModalBase } from './ModalBase'
import { IcClock } from '../Icones'

interface Entree {
  id: string
  action: string
  table_concernee: string
  payload_json: Record<string, unknown> | null
  user_id: string | null
  timestamp: string
}

const LIBELLE: Record<string, string> = {
  import_annule:      'Import annulé',
  lettrage_annule:    'Lettrage annulé',
  export_comptable:   'Export comptable',
  remise_supprimee:   'Remise supprimée',
  relance_bloquee:    'Relances bloquées',
  relance_debloquee:  'Relances débloquées',
  reinitialisation:   'Réinitialisation',
  structure_basculee: 'Changement de structure',
  acces_structure:    'Accès à une structure',
}

// Le rouge est réservé à ce qui détruit ou suspend. Le reste est neutre :
// un journal où tout clignote ne se lit plus.
const TON: Record<string, string> = {
  import_annule:      'bg-red-50 text-red-700 border-red-200',
  reinitialisation:   'bg-red-50 text-red-700 border-red-200',
  remise_supprimee:   'bg-red-50 text-red-700 border-red-200',
  lettrage_annule:    'bg-amber-50 text-amber-700 border-amber-200',
  relance_bloquee:    'bg-amber-50 text-amber-700 border-amber-200',
  relance_debloquee:  'bg-emerald-50 text-emerald-700 border-emerald-200',
  export_comptable:   'bg-sky-50 text-sky-700 border-sky-200',
  structure_basculee: 'bg-violet-50 text-violet-700 border-violet-200',
  acces_structure:    'bg-violet-50 text-violet-700 border-violet-200',
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('fr-FR', {
    day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

function fmtMontant(v: unknown) {
  const n = Number(v)
  return isNaN(n) ? String(v) : n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
}

/**
 * Une phrase par geste, plutôt qu'un objet JSON brut.
 *
 * Le détail technique reste disponible au survol : ce qu'on veut lire d'abord,
 * c'est « Import annulé — modele_factures (5).xlsx, 1 725 lignes », pas une
 * accolade suivie de six clés.
 */
function resume(e: Entree): string {
  const p = e.payload_json ?? {}
  switch (e.action) {
    case 'import_annule':
      return `${p.nom_fichier ?? 'fichier inconnu'} · ${p.nb_lignes ?? '?'} ligne(s)`
    case 'lettrage_annule':
      return `${p.numero_facture ?? '—'} · ${fmtMontant(p.montant)}`
        + (p.etait_exporte ? ' · écriture déjà exportée' : '')
    case 'export_comptable':
      return `${p.date_debut} au ${p.date_fin} · ${p.nb_lettrages} lettrage(s) · ${fmtMontant(p.montant_total)}`
    case 'remise_supprimee':
      return `${String(p.type ?? '').toUpperCase()} n°${p.numero ?? '?'} · ${fmtMontant(p.montant_total)}`
    case 'relance_bloquee':
    case 'relance_debloquee':
      return `${p.code_client ?? '—'} ${p.nom ? `· ${p.nom}` : ''}${p.motif ? ` · ${p.motif}` : ''}`
    case 'reinitialisation':
      return `${p.entites ?? '—'}`
    case 'structure_basculee':
      return 'changement de structure active'
    default:
      return JSON.stringify(p).slice(0, 120)
  }
}

export function ModalJournal({ onClose }: { onClose: () => void }) {
  const [entrees, setEntrees] = useState<Entree[]>([])
  const [auteurs, setAuteurs] = useState<Record<string, string>>({})
  const [chargement, setChargement] = useState(true)
  const [filtre, setFiltre] = useState<string>('')

  const charger = useCallback(async () => {
    setChargement(true)
    let q = supabase
      .from('audit_log')
      .select('id, action, table_concernee, payload_json, user_id, timestamp')
      .order('timestamp', { ascending: false })
      .limit(200)
    if (filtre) q = q.eq('action', filtre)
    const { data } = await q
    const rows = (data as unknown as Entree[]) ?? []
    setEntrees(rows)

    // Les identifiants d'auteur ne disent rien à personne : on les remplace
    // par un nom. Une seule requête pour tout le lot.
    const ids = [...new Set(rows.map(r => r.user_id).filter(Boolean))] as string[]
    if (ids.length) {
      const { data: u } = await supabase.from('utilisateurs').select('id, nom, prenom').in('id', ids)
      const map: Record<string, string> = {}
      ;((u as unknown as { id: string; nom: string; prenom: string | null }[]) ?? [])
        .forEach(x => { map[x.id] = x.prenom ? `${x.prenom} ${x.nom}` : x.nom })
      setAuteurs(map)
    }
    setChargement(false)
  }, [filtre])

  useEffect(() => { charger() }, [charger])

  const actionsPresentes = [...new Set(entrees.map(e => e.action))]

  return (
    <ModalBase titre="Journal des actions" onClose={onClose} largeur="max-w-3xl" icon={<IcClock size={14} />}>
      <div className="px-6 py-5">
        <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
          <p className="text-xs text-gray-400">
            200 derniers gestes sensibles — annulations, exports, blocages, changements de structure
          </p>
          <div className="flex items-center gap-2">
            <select
              value={filtre}
              onChange={e => setFiltre(e.target.value)}
              className="border border-gray-200 rounded-lg px-2.5 py-1 text-xs text-gray-700 bg-white outline-none focus:border-ockham-teal"
            >
              <option value="">Tous les gestes</option>
              {Object.entries(LIBELLE)
                .filter(([k]) => !filtre || actionsPresentes.includes(k) || k === filtre)
                .map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <button onClick={charger} className="text-xs text-gray-400 hover:text-gray-600 border border-gray-200 px-2.5 py-1 rounded transition-colors">
              ↺ Actualiser
            </button>
          </div>
        </div>

        {chargement ? (
          <p className="text-sm text-gray-400 text-center py-8">Chargement…</p>
        ) : entrees.length === 0 ? (
          <div className="text-center py-10">
            <p className="text-sm text-gray-500">Aucun geste enregistré.</p>
            <p className="text-xs text-gray-400 mt-1">
              Le journal se remplit au fur et à mesure : annulations, exports comptables,
              blocages de relance, changements de structure.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {entrees.map(e => (
              <div key={e.id} className="flex items-start gap-3 py-2.5">
                <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border flex-shrink-0 mt-0.5 ${
                  TON[e.action] ?? 'bg-gray-50 text-gray-600 border-gray-200'
                }`}>
                  {LIBELLE[e.action] ?? e.action}
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-gray-700 truncate" title={JSON.stringify(e.payload_json)}>
                    {resume(e)}
                  </p>
                  <p className="text-[11px] text-gray-400 mt-0.5">
                    {fmtDate(e.timestamp)}
                    {' · '}
                    {e.user_id ? (auteurs[e.user_id] ?? 'utilisateur supprimé') : 'automatique'}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </ModalBase>
  )
}
