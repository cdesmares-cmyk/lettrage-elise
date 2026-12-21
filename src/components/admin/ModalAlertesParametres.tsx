import { useState, useEffect } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../contexts/AuthContext'
import toast from 'react-hot-toast'
import { IcBell, IcLoader } from '../Icones'

interface Props {
  onClose: () => void
}

interface UserRow {
  id: string
  email: string
  role: string
  recoit_digest_alertes: boolean
  notif_bodacc: boolean
  notif_import: boolean
}

export function ModalAlertesParametres({ onClose }: Props) {
  const { profil, utilisateur } = useAuth()
  const [delai, setDelai]   = useState(25)
  const [snooze, setSnooze] = useState(20)
  const [users, setUsers]   = useState<UserRow[]>([])
  const [sauvegarde, setSauvegarde] = useState(false)
  const [calcul, setCalcul]       = useState(false)

  useEffect(() => {
    if (!profil?.organisation_id) return
    supabase
      .from('organisations')
      .select('delai_alerte_jours, alerte_snooze_jours')
      .eq('id', profil.organisation_id)
      .single()
      .then(({ data }) => {
        if (data) {
          const row = data as { delai_alerte_jours: number | null; alerte_snooze_jours: number | null }
          setDelai(row.delai_alerte_jours ?? 25)
          setSnooze(row.alerte_snooze_jours ?? 20)
        }
      })

    supabase
      .from('utilisateurs')
      .select('id, email, role, recoit_digest_alertes, notif_bodacc, notif_import')
      .eq('organisation_id', profil.organisation_id)
      // Comptes desactives exclus : ils ne recoivent plus rien, les proposer
      // ici laisserait croire le contraire (migration 221).
      .eq('actif', true)
      .then(({ data }) => { if (data) setUsers(data as UserRow[]) })
  }, [profil?.organisation_id])

  const moiMeme = users.find(u => u.id === utilisateur?.id)

  // ─── TEMPORAIRE — synchro Axonaut en rodage, voir le bloc plus bas ───────
  const [syncArmee, setSyncArmee]       = useState(false)
  const [sync, setSync]                 = useState<'simulation' | 'ecriture' | null>(null)
  const [resultatSync, setResultatSync] = useState<string | null>(null)

  useEffect(() => {
    if (!profil?.organisation_id) return
    supabase
      .from('integrations')
      .select('sync_factures_active')
      .eq('organisation_id', profil.organisation_id)
      .eq('provider', 'axonaut')
      .maybeSingle()
      .then(({ data }) => setSyncArmee(Boolean((data as { sync_factures_active?: boolean } | null)?.sync_factures_active)))
  }, [profil?.organisation_id])

  async function lancerSync(simulation: boolean) {
    if (!profil?.organisation_id) return
    setSync(simulation ? 'simulation' : 'ecriture')
    setResultatSync(null)
    try {
      // Le jeton de l'utilisateur voyage avec l'appel : la fonction lit
      // l'integration sous SON perimetre, donc personne ne peut declencher la
      // synchro d'une organisation qui n'est pas la sienne.
      const { data, error } = await supabase.functions.invoke('axonaut-factures-sync', {
        body: { organisation_id: profil.organisation_id, simulation },
      })
      if (error) throw error
      const r = data as Record<string, unknown>
      if (r?.error) throw new Error(String(r.error))

      const lignes = [
        `Depuis le ${String(r.marque_page ?? '?').slice(0, 16).replace('T', ' ')}`,
        `${r.nb_candidates} facture(s) vue(s) sur ${r.nb_pages_lues} page(s)`,
        `${r.nb_a_creer} à créer · ${r.nb_a_mettre_a_jour} à mettre à jour · ${r.nb_inchangees} inchangée(s)`,
      ]
      if (Number(r.nb_sans_pont) > 0)  lignes.push(`${r.nb_sans_pont} sans correspondance client`)
      if (Number(r.nb_erreurs) > 0 || Number(r.nb_rate_limit) > 0)
        lignes.push(`${r.nb_erreurs} erreur(s) · ${r.nb_rate_limit} refus Axonaut`)

      if (simulation) {
        lignes.unshift('SIMULATION — rien n’a été écrit')
        toast.success('Simulation terminée')
      } else if (r.refus_ecriture) {
        lignes.push(`ÉCRITURE REFUSÉE : ${r.refus_ecriture}`)
        toast.error('Écriture refusée — rien n’a été écrit')
      } else {
        const e = (r.ecrit ?? {}) as Record<string, number>
        lignes.push(`Écrit : ${e.factures_creees ?? 0} créée(s), ${e.factures_modifiees ?? 0} modifiée(s), ${e.clients_crees ?? 0} client(s)`)
        lignes.push(r.marque_page_avance ? 'Marque-page avancé' : 'Marque-page NON avancé — la fenêtre sera rejouée')
        toast.success(`${e.factures_creees ?? 0} créée(s), ${e.factures_modifiees ?? 0} modifiée(s)`)
      }
      setResultatSync(lignes.join('\n'))
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur inconnue'
      setResultatSync(`Échec : ${msg}`)
      toast.error('La synchro a échoué')
    } finally {
      setSync(null)
    }
  }
  // ─── FIN DU TEMPORAIRE ──────────────────────────────────────────────────

  async function sauvegarder() {
    if (!profil?.organisation_id) return
    setSauvegarde(true)
    try {
      const { error } = await supabase
        .from('organisations')
        .update({ delai_alerte_jours: delai, alerte_snooze_jours: snooze } as never)
        .eq('id', profil.organisation_id)
      if (error) throw error
      toast.success('Paramètres alertes enregistrés.')
      onClose()
    } catch {
      toast.error('Erreur lors de la sauvegarde.')
    } finally {
      setSauvegarde(false)
    }
  }

  async function toggleDigest(userId: string, valeur: boolean) {
    await supabase
      .from('utilisateurs')
      .update({ recoit_digest_alertes: valeur } as never)
      .eq('id', userId)
    setUsers(prev => prev.map(u => u.id === userId ? { ...u, recoit_digest_alertes: valeur } : u))
  }

  async function toggleNotif(userId: string, champ: 'notif_bodacc' | 'notif_import', valeur: boolean) {
    await supabase
      .from('utilisateurs')
      .update({ [champ]: valeur } as never)
      .eq('id', userId)
    setUsers(prev => prev.map(u => u.id === userId ? { ...u, [champ]: valeur } : u))
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md flex flex-col overflow-hidden max-h-[90vh]">

        <div className="flex items-center justify-between px-6 py-4 flex-shrink-0 rounded-t-2xl" style={{ background: '#0E1A2B' }}>
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: 'rgba(76,197,187,0.12)' }}>
              <span className="text-ockham-teal"><IcBell size={14} /></span>
            </div>
            <h2 className="text-sm font-bold text-white">Alertes &amp; Scoring</h2>
          </div>
          <button onClick={onClose} className="w-7 h-7 flex items-center justify-center rounded-lg text-lg leading-none" style={{ background: 'rgba(255,255,255,0.07)', color: 'rgba(255,255,255,0.4)' }}>×</button>
        </div>
        <div className="p-6 flex flex-col gap-5 overflow-y-auto">

        {/* Abonnement personnel */}
        {moiMeme && (
          <div>
            <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">
              Mes notifications
            </label>
            <div className="space-y-2">
              <div className="flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                <div>
                  <p className="text-sm text-gray-700">Digest alertes quotidien</p>
                  <p className="text-[11px] text-gray-400 mt-0.5">Récapitulatif des alertes envoyé chaque matin à 7h30</p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer flex-shrink-0 ml-3">
                  <input
                    type="checkbox"
                    checked={moiMeme.recoit_digest_alertes}
                    onChange={e => toggleDigest(moiMeme.id, e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-9 h-5 bg-gray-200 peer-checked:bg-ockham-teal rounded-full transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-4" />
                </label>
              </div>
              <div className="flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                <div>
                  <p className="text-sm text-gray-700">Alertes BODACC</p>
                  <p className="text-[11px] text-gray-400 mt-0.5">Email immédiat lors d'une procédure collective sur un client</p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer flex-shrink-0 ml-3">
                  <input
                    type="checkbox"
                    checked={moiMeme.notif_bodacc}
                    onChange={e => toggleNotif(moiMeme.id, 'notif_bodacc', e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-9 h-5 bg-gray-200 peer-checked:bg-ockham-teal rounded-full transition-colors after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-4" />
                </label>
              </div>
              <div className="flex items-center justify-between bg-gray-50 border border-gray-100 rounded-lg px-3 py-2 opacity-50">
                <div>
                  <p className="text-sm text-gray-500">Confirmations de sync ERP</p>
                  <p className="text-[11px] text-gray-400 mt-0.5">Axonaut, Pennylane… — disponible prochainement</p>
                </div>
                <div className="w-9 h-5 bg-gray-200 rounded-full flex-shrink-0 ml-3" />
              </div>
            </div>
          </div>
        )}

        {/* Seuil alerte scoring */}
        <div>
          <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">
            Seuil d'alerte scoring
          </label>
          <div className="flex items-center gap-3">
            <input
              type="number"
              min={1}
              max={90}
              value={delai}
              onChange={e => setDelai(Math.max(1, parseInt(e.target.value) || 25))}
              className="w-24 border border-gray-200 rounded-lg px-3 py-2 text-sm font-mono text-gray-700 outline-none focus:border-ockham-teal"
            />
            <span className="text-sm text-gray-500">jours (défaut : 25)</span>
          </div>
          <p className="text-[11px] text-gray-400 mt-1.5">
            Au-delà de ce délai après l'échéance, une facture passe en alerte rouge dans le tableau de bord. N'affecte pas les relances automatiques.
          </p>
        </div>

        {/* Durée snooze */}
        <div>
          <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">
            Durée "Pris en charge"
          </label>
          <div className="flex items-center gap-3">
            <input
              type="number"
              min={1}
              max={60}
              value={snooze}
              onChange={e => setSnooze(Math.max(1, parseInt(e.target.value) || 20))}
              className="w-24 border border-gray-200 rounded-lg px-3 py-2 text-sm font-mono text-gray-700 outline-none focus:border-ockham-teal"
            />
            <span className="text-sm text-gray-500">jours (défaut : 20)</span>
          </div>
          <p className="text-[11px] text-gray-400 mt-1.5">
            Durée pendant laquelle un client "pris en charge" disparaît des alertes.
          </p>
        </div>

        {/* Recalcul des scores */}
        {(profil?.role === 'admin' || profil?.role === 'responsable_poste_client') && (
          <div>
            <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">
              Calcul des scores
            </label>
            <div className="flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5">
              <div>
                <p className="text-sm text-gray-700">Mettre à jour le score client</p>
                <p className="text-[11px] text-gray-400 mt-0.5">Recalcule les scores de risque pour tous vos clients.</p>
              </div>
              <button
                onClick={async () => {
                  setCalcul(true)
                  try {
                    const { data, error } = await supabase.rpc('rafraichir_scores_org')
                    if (error) throw error
                    const row = (data as { clients_traites: number; alertes_inserees: number }[] | null)?.[0]
                    toast.success(`Scores mis à jour — ${row?.alertes_inserees ?? 0} alerte(s) insérée(s)`)
                  } catch {
                    toast.error('Erreur lors du recalcul des scores.')
                  } finally {
                    setCalcul(false)
                  }
                }}
                disabled={calcul}
                className="ml-3 flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-ockham-teal text-ockham-teal hover:bg-ockham-teal/5 disabled:opacity-50 transition-colors cursor-pointer"
              >
                {calcul ? <IcLoader size={11} className="animate-spin" /> : null}
                {calcul ? 'Calcul…' : 'Calculer maintenant'}
              </button>
            </div>
          </div>
        )}

        {/*
          ─── BLOC TEMPORAIRE — À RETIRER ─────────────────────────────────
          Posé le 2026-12-14 pour déclencher la synchro Axonaut à la main
          pendant quelques jours, le temps de voir comment elle se comporte
          sur des journées ordinaires. Une fois le cron nocturne branché
          (migration 218), ce bloc n'a plus de raison d'être et doit partir.

          Il ne s'affiche que si l'organisation a une synchro armée : les
          clients sans Axonaut ne voient rien.
        */}
        {syncArmee && (profil?.role === 'admin' || profil?.role === 'superadmin') && (
          <div>
            <label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">
              Synchro Axonaut <span className="text-amber-500 normal-case font-medium">· en rodage</span>
            </label>
            <div className="bg-amber-50/60 border border-amber-200 rounded-lg px-3 py-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-gray-700">Récupérer les factures d'Axonaut</p>
                  <p className="text-[11px] text-gray-400 mt-0.5">
                    Ne reprend que ce qui a changé depuis le dernier passage.
                  </p>
                </div>
                <div className="flex gap-2 ml-3 flex-shrink-0">
                  <button
                    onClick={() => lancerSync(true)}
                    disabled={sync !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-gray-300 text-gray-600 hover:bg-gray-50 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {sync === 'simulation' ? <IcLoader size={11} /> : null}
                    Voir sans écrire
                  </button>
                  <button
                    onClick={() => lancerSync(false)}
                    disabled={sync !== null}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-ockham-teal text-ockham-teal hover:bg-ockham-teal/5 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {sync === 'ecriture' ? <IcLoader size={11} /> : null}
                    Récupérer
                  </button>
                </div>
              </div>

              {resultatSync && (
                <pre className="mt-2.5 pt-2.5 border-t border-amber-200 text-[11px] leading-relaxed text-gray-600 whitespace-pre-wrap font-mono">
                  {resultatSync}
                </pre>
              )}
            </div>
          </div>
        )}
        {/* ─── FIN DU BLOC TEMPORAIRE ─────────────────────────────────── */}

        <div className="flex gap-2 justify-end pt-1">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-500 hover:text-gray-700 transition-colors">
            Annuler
          </button>
          <button
            onClick={sauvegarder}
            disabled={sauvegarde}
            className="px-4 py-2 text-sm font-medium bg-ockham-teal text-white rounded-lg hover:bg-ockham-teal/90 disabled:opacity-50 transition-colors"
          >
            {sauvegarde ? '…' : 'Enregistrer'}
          </button>
        </div>
        </div>
      </div>
    </div>
  )
}
