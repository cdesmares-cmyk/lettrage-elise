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

  async function resetComplet(): Promise<boolean> {
    setChargement(true)
    try {
      // Ordre strict : lettrages → factures → lignes_bancaires → imports → clients
      for (const { table, col } of [
        { table: 'lettrages', col: 'created_at' },
        { table: 'factures', col: 'created_at' },
        { table: 'lignes_bancaires', col: 'created_at' },
        { table: 'imports', col: 'created_at' },
        { table: 'clients', col: 'created_at' },
      ]) {
        const { error } = await supabase.from(table).delete().gte(col, '2000-01-01')
        if (error) throw error
      }
      toast.success('Réinitialisation complète effectuée.')
      await chargerImports()
      return true
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur lors du reset.')
      return false
    } finally {
      setChargement(false)
    }
  }

  return { imports, chargement, chargerImports, supprimerLettrages, resetComplet }
}
