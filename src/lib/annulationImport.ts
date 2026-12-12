// Quand l'annulation d'un import est-elle sûre ?
//
// ─── CE QUI S'EST PASSÉ LE 2026-12-07 ──────────────────────────────────────
//
// Un import de clients a été annulé depuis l'historique. Le bouton a répondu
// « Erreur lors de l'annulation ». En réalité il avait déjà supprimé, et
// définitivement, TOUTES LES FACTURES ET TOUS LES LETTRAGES des clients
// concernés — des années d'historique comptable, sans rapport avec l'import.
//
// Trois défauts s'étaient additionnés :
//
//   1. L'ANNULATION N'ÉTAIT PAS ATOMIQUE. Une suite de requêtes HTTP
//      indépendantes, chacune validée immédiatement. Une erreur au milieu
//      laissait les données à moitié détruites, et l'écran affichait
//      « Erreur » comme si rien ne s'était passé.
//
//   2. ELLE SUPPRIMAIT AU-DELÀ DE L'IMPORT. Pour un import de clients, le
//      code faisait `DELETE FROM factures WHERE code_client IN (...)` : il ne
//      défaisait pas ce que l'import avait écrit, il effaçait tout ce qui
//      appartenait à ces clients. Et comme l'import est un UPSERT, il avait
//      tamponné son import_id sur tous les clients touchés, y compris ceux
//      qui existaient déjà.
//
//   3. IL N'EXISTAIT AUCUNE TRACE DU « AVANT ». Même corrigée, l'annulation
//      n'aurait su que supprimer : elle ne pouvait pas remettre une valeur
//      écrasée, puisque l'ancienne n'était stockée nulle part.
//
// ─── OÙ EN EST LA RÉPARATION ───────────────────────────────────────────────
//
// ÉTAPE A — LIVRÉE (migrations 197 et 198).
//   L'annulation est devenue une fonction SQL unique, `annuler_import_atomique` :
//   une seule transaction, bornée à ce que l'import a écrit, qui refuse en
//   présence d'un lettrage verrouillé comptablement. Les défauts ① et ② sont
//   corrigés pour tous les types.
//
//   Les trois imports qui n'ajoutent que des lignes neuves — relevé bancaire,
//   factures, lettrage — sont donc rallumés. Ils n'écrasent rien : leur état
//   d'avant est l'absence, et le marqueur import_id suffit à désigner ce
//   qu'ils ont créé. Ils n'ont jamais eu besoin de photo.
//
// ÉTAPE B — LIVRÉE (migration 199 + src/lib/photoImport.ts).
//   Les six types d'import photographient désormais les lignes qu'ils
//   s'apprêtent à écraser ou à supprimer, AVANT d'écrire. Les trois types qui
//   écrasent deviennent donc annulables, et un import qui plante en route se
//   défait tout seul.
//
//   LE REFUS A CHANGÉ DE NATURE. Il ne porte plus sur le TYPE d'import mais
//   sur l'IMPORT lui-même : a-t-il tourné avec la photocopieuse ? Les imports
//   antérieurs à ce chantier répondent non et restent refusés — sans photo,
//   les annuler reviendrait à supprimer ce qu'ils ont modifié, c'est-à-dire à
//   rejouer le 7 décembre.
//
//   Ce contrôle-là ne peut pas vivre ici : ce fichier ne connaît que le type,
//   pas l'état de l'import. Il est posé en SQL, dans apercu_annulation_import
//   (migration 199), qui refuse quand `imports.photo_prise` vaut false. Le
//   front se contente de l'afficher.
//
//   CORRECTION DU 2026-12-09 : `xlsx_factures` était classé « ajout pur ». Il
//   écrit en réalité `reste_du` sur les factures en doublon dont le fichier
//   fournit un solde. Il écrase donc, et il est soumis au même verrou.
//
// ÉTAPE C — LIVRÉE (migration 203 + useImportGroupements).
//   L'import de groupements modifiait des fiches clients sans écrire la
//   moindre ligne dans `imports` : invisible dans l'historique, donc hors de
//   portée de l'annulation, et sans photo pour restaurer quoi que ce soit.
//   C'était le septième chemin d'écriture, absent du chantier initial, et
//   celui qui ressemblait le plus au sinistre du 7 décembre.
//
//   Il suit désormais le même parcours que les six autres. Au passage, ses
//   UPDATE étaient lancés sans que personne ne lise leur résultat : un échec
//   passait pour un succès.
//
//   LES SEPT CHEMINS D'ÉCRITURE DE MASSE SONT DONC COUVERTS. Si un huitième
//   apparaît un jour, il doit écrire dans `imports`, photographier avant
//   d'écrire, et passer par executerSousFilet — dans cet ordre.
//
// ─── CE QUE FAIT CE FICHIER ────────────────────────────────────────────────
//
// Il décide, type par type, si l'annulation est sûre EN L'ÉTAT DU CODE. Il
// n'exécute rien : la suppression se passe entièrement en SQL. Son rôle est
// de dire non quand la réparation n'est pas encore là, et de dire pourquoi.

export type TypeImport =
  | 'csv_bancaire'
  | 'xlsx_factures'
  | 'import_lettrage'
  | 'import_clients'
  | 'import_contacts'
  | 'maj_statut_facture'
  | 'import_groupements'

export type VerdictAnnulation =
  | { autorise: true }
  | { autorise: false; titre: string; detail: string }

/**
 * L'annulation de cet import est-elle sûre en l'état du code ?
 *
 * Le refus n'est jamais une précaution de principe : chaque cas correspond à
 * une destruction que le code ne sait pas encore éviter.
 *
 * Le paramètre `nbLignes` n'est plus utilisé. Il l'était pour refuser au-delà
 * de 1 000 lignes, parce que l'ancienne annulation lisait ses clés via
 * PostgREST, qui tronque silencieusement à ce seuil. La fonction SQL ne lit
 * plus de clés depuis le navigateur : le volume n'est plus un facteur. La
 * signature est conservée pour ne pas toucher les appelants.
 */
export function verdictAnnulation(
  type: string,
  _nbLignes?: number | null,
): VerdictAnnulation {
  switch (type as TypeImport) {
    // ── Les six types sont pris en charge ──────────────────────────────────
    //
    // Chacun est défait par la même fonction SQL, dans une seule transaction,
    // bornée à ce que l'import a écrit :
    //
    //   ce qu'il a CRÉÉ    -> supprimé, en suivant son import_id
    //   ce qu'il a ÉCRASÉ  -> remis dans l'état d'avant, depuis la photo
    //   ce qu'il a SUPPRIMÉ -> recréé depuis la photo
    //
    // Ce qui reste refusé ne l'est plus par type mais par import : la photo
    // manque, un lettrage du périmètre est verrouillé comptablement, ou
    // l'import est trop ancien pour que sa photo ait survécu à la purge.
    // Ces trois refus sont posés en SQL — voir l'en-tête de ce fichier.
    case 'csv_bancaire':
    case 'xlsx_factures':
    case 'import_lettrage':
    case 'import_clients':
    case 'import_contacts':
    case 'maj_statut_facture':
    case 'import_groupements':
      return { autorise: true }

    // Un type inconnu n'a pas de branche dans la fonction SQL : elle ne
    // supprimerait rien et marquerait pourtant l'import comme annulé.
    default:
      return {
        autorise: false,
        titre: 'Type d\'import non pris en charge par l\'annulation',
        detail:
          'Ce type n\'est traité par aucune branche de l\'annulation. L\'opération '
          + 'marquerait l\'import comme annulé sans rien défaire.',
      }
  }
}
