import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import toast from 'react-hot-toast'

export interface ImportRecord {
  id: string
  // Six types existent réellement. Le type ne listait que les deux premiers,
  // hérités de la version initiale : l'écran d'historique affichait donc
  // « Factures » pour un import de contacts.
  type:
    | 'csv_bancaire'
    | 'xlsx_factures'
    | 'import_lettrage'
    | 'import_clients'
    | 'import_contacts'
    | 'maj_statut_facture'
    | 'import_groupements'
  nom_fichier: string | null
  nb_lignes_inserees: number | null
  nb_lignes_doublons: number | null
  cree_le: string
  // Voir migration 197. Un import qui échoue garde désormais sa ligne au lieu
  // de l'effacer, et reste annulable — c'est même son usage principal.
  statut: 'en_cours' | 'termine' | 'echoue' | 'annule'
}

export function useAdmin() {
  const [imports, setImports] = useState<ImportRecord[]>([])
  const [chargement, setChargement] = useState(false)

  const chargerImports = useCallback(async () => {
    const { data } = await supabase
      .from('imports')
      .select('id, type, nom_fichier, nb_lignes_inserees, nb_lignes_doublons, cree_le, statut')
      .order('cree_le', { ascending: false })
      .limit(20)
    setImports((data as unknown as ImportRecord[]) ?? [])
  }, [])

  useEffect(() => { chargerImports() }, [chargerImports])

  // annulerImport a ete supprime le 2026-12-07.
  //
  // Cette fonction etait DU CODE MORT — declaree, exportee, jamais appelee —
  // et portait une version encore plus dangereuse que celle de la modale :
  // elle ne reconnaissait que deux types d import et traitait tous les autres
  // comme des factures. Pour un import de clients, elle supprimait zero ligne
  // puis effacait la ligne d historique en annoncant « Import annule ».
  //
  // L annulation vit desormais au seul endroit ou elle est visible, dans
  // ModalHistoriqueImport, et passe par le garde-fou de src/lib/annulationImport.ts.

  async function supprimerLettrages(debut: string, fin: string): Promise<number> {
    setChargement(true)
    try {
      const { data: avant } = await supabase
        .from('lettrages')
        .select('id', { count: 'exact', head: false })
        .gte('date_lettrage', debut)
        .lte('date_lettrage', fin)
      const nb = (avant ?? []).length

      const { error } = await supabase
        .from('lettrages')
        .delete()
        .gte('date_lettrage', debut)
        .lte('date_lettrage', fin)
      if (error) throw error
      toast.success(`${nb} lettrage${nb > 1 ? 's' : ''} supprimé${nb > 1 ? 's' : ''}.`)
      return nb
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur.')
      return 0
    } finally {
      setChargement(false)
    }
  }

  // resetComplet a ete supprime le 2026-12-12.
  //
  // Cinq DELETE successifs qui vidaient lettrages, factures, lignes bancaires,
  // imports et clients — et PERSONNE NE L'APPELAIT. Defini, exporte, jamais
  // utilise : la reinitialisation reelle vit dans ModalReinitialisation, qui a
  // sa propre implementation.
  //
  // C'est exactement la situation d'annulerImport avant le 7 decembre : une
  // fonction destructrice qui dort dans un hook, prete a etre rebranchee par
  // distraction parce que son nom donne envie. On l'avait supprimee pour cette
  // raison, celle-ci part pour la meme.
  //
  // Le besoin, lui, est couvert deux fois : par ModalReinitialisation — reserve
  // au superadmin depuis ce jour — et surtout par l'annulation d'import, qui
  // defait un import precis avec photo du « avant » plutot que de tout raser.

  return { imports, chargement, chargerImports, supprimerLettrages }
}
