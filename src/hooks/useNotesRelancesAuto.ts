// Notes de suivi des envois du robot de relance — migration 227.
//
// UNE SEULE DEFINITION, lue par les deux ecrans qui ouvrent un envoi : la
// frise d'un compte client et l'onglet Relances > Auto. Recopier l'upsert
// aux deux endroits, c'est se preparer a ce que l'un des deux oublie la cle
// de conflit ou l'operateur — la famille de defaut qui a produit les trois
// definitions de l'encours.
import { useState, useEffect, useCallback } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'

/**
 * @param codeClient restreint le chargement a un client. Omis, charge les
 *   notes de toute l'organisation — ce que fait l'onglet Auto, qui liste les
 *   envois de tous les clients. La table ne porte qu'une ligne par envoi
 *   COMMENTE, pas par envoi : elle reste petite.
 */
export function useNotesRelancesAuto(codeClient?: string) {
  const { profil, utilisateur } = useAuth()
  const [notes, setNotes] = useState<Map<string, string>>(new Map())

  useEffect(() => {
    let actif = true
    const requete = codeClient
      ? supabase.from('notes_relances_auto').select('cle_envoi,note').eq('code_client', codeClient)
      : supabase.from('notes_relances_auto').select('cle_envoi,note')
    requete.then(({ data }) => {
      if (!actif) return
      const m = new Map<string, string>()
      for (const r of (data ?? []) as { cle_envoi: string; note: string | null }[]) {
        // Une note vidée ne compte pas : la pastille de la liste doit dire ce
        // qu'il y a à lire, pas qu'une ligne existe en base.
        if (r.note?.trim()) m.set(r.cle_envoi, r.note)
      }
      setNotes(m)
    })
    return () => { actif = false }
  }, [codeClient])

  /** Rend `false` sur echec, APRES avoir prevenu. Les deux modals annoncent
   *  « Note enregistree » des que l'appel rend la main ; sans ce toast, une
   *  ecriture refusee par RLS passerait pour un succes. */
  const sauvegarder = useCallback(async (cle: string, codeClientLigne: string, note: string): Promise<boolean> => {
    const payload = {
      organisation_id: profil?.organisation_id,
      cle_envoi:       cle,
      code_client:     codeClientLigne,
      note,
      operateur_id:    utilisateur?.id ?? null,
      mis_a_jour_le:   new Date().toISOString(),
    }
    const { error } = await supabase
      .from('notes_relances_auto')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .upsert(payload as any, { onConflict: 'organisation_id,cle_envoi' })
    if (error) {
      toast.error(`Note non enregistrée : ${error.message}`)
      return false
    }
    setNotes(prev => {
      const n = new Map(prev)
      if (note.trim()) n.set(cle, note)
      else n.delete(cle)
      return n
    })
    return true
  }, [profil?.organisation_id, utilisateur?.id])

  return { notes, sauvegarder }
}
