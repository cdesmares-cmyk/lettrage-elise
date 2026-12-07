// Quand l'annulation d'un import est-elle sûre ? Aujourd'hui : presque jamais.
//
// ─── CE QUI S'EST PASSÉ LE 2026-12-07 ──────────────────────────────────────
//
// Un import de clients a été annulé depuis l'historique. Le bouton a répondu
// « Erreur lors de l'annulation ». En réalité il avait déjà supprimé, et
// définitivement, TOUTES LES FACTURES ET TOUS LES LETTRAGES des clients
// concernés — des années d'historique comptable, sans rapport avec l'import.
//
// Trois défauts se sont additionnés :
//
//   1. L'ANNULATION N'EST PAS ATOMIQUE. C'est une suite de requêtes HTTP
//      indépendantes, chacune validée immédiatement. Une erreur au milieu
//      laisse les données à moitié détruites, et l'écran affiche « Erreur »
//      comme si rien ne s'était passé. C'est ce défaut qui a transformé un
//      bug en sinistre.
//
//   2. ELLE SUPPRIME AU-DELÀ DE L'IMPORT. Pour un import de clients, le code
//      fait `DELETE FROM factures WHERE code_client IN (...)` : il ne défait
//      pas ce que l'import a écrit, il efface tout ce qui appartient à ces
//      clients. Et comme l'import est un UPSERT, il a tamponné son import_id
//      sur tous les clients touchés, y compris ceux qui existaient déjà.
//
//   3. IL N'EXISTE AUCUNE TRACE DU « AVANT ». Même corrigée, l'annulation ne
//      saurait que supprimer : elle ne peut pas remettre une valeur écrasée,
//      puisque l'ancienne n'est stockée nulle part.
//
// ─── CE QUE FAIT CE FICHIER, ET CE QU'IL NE FAIT PAS ───────────────────────
//
// Il ne répare rien. Il DÉSARME : il refuse l'annulation partout où elle
// détruirait au-delà de son périmètre, ou mentirait sur ce qu'elle a fait.
//
// La vraie réparation est un chantier à part, décidé avec Clément :
//   lot 1  l'annulation devient une fonction SQL atomique et bornée
//   lot 2  une photo des lignes touchées est prise AVANT chaque import,
//          et l'annulation restaure cette photo
//   lot 3  l'écran annonce ce qui va être restauré, supprimé ou refusé
//
// Ce fichier disparaîtra avec le lot 1.

export type TypeImport =
  | 'csv_bancaire'
  | 'xlsx_factures'
  | 'import_lettrage'
  | 'import_clients'
  | 'import_contacts'
  | 'maj_statut_facture'

/**
 * Au-delà de ce nombre de lignes, l'annulation se casse en deux.
 *
 * PostgREST tronque à 1000 lignes toute lecture sans bornes. Le code
 * d'annulation lit les clés des lignes à défaire, puis supprime d'abord les
 * lettrages, ensuite les factures. Au-delà de 1000, il ne récupère que les
 * mille premières clés : il supprime leurs lettrages, puis tente de supprimer
 * TOUTES les factures de l'import — y compris celles dont les lettrages sont
 * encore là. La clé étrangère refuse, la requête échoue, et l'on reste avec
 * mille factures délettrées pour rien.
 *
 * En dessous de ce seuil, et pour les types dont le périmètre est correct, le
 * code actuel fait ce qu'il annonce.
 */
const SEUIL_TRONCATURE = 1000

export type VerdictAnnulation =
  | { autorise: true }
  | { autorise: false; titre: string; detail: string }

/**
 * L'annulation de cet import est-elle sûre en l'état du code ?
 *
 * Le refus n'est pas une précaution de principe : chaque cas correspond à une
 * destruction démontrée ou à un mensonge de l'écran.
 */
export function verdictAnnulation(
  type: string,
  nbLignes: number | null | undefined,
): VerdictAnnulation {
  const n = nbLignes ?? 0

  switch (type as TypeImport) {
    // ── Périmètre faux : la suppression déborde sur des données sans rapport ──
    case 'import_clients':
      return {
        autorise: false,
        titre: 'Annulation désactivée — elle supprimerait vos factures',
        detail:
          'Pour un import de clients, l\'annulation ne défait pas l\'import : elle supprime '
          + 'TOUTES les factures et TOUS les lettrages des clients concernés, quelle que soit '
          + 'leur origine. Et comme l\'import met à jour les clients existants, le périmètre '
          + 'couvre aussi ceux qui étaient déjà en base. C\'est ce qui est arrivé le 7 décembre.',
      }

    case 'import_contacts':
      return {
        autorise: false,
        titre: 'Annulation désactivée — elle supprimerait des contacts antérieurs',
        detail:
          'L\'import met à jour les contacts existants et les marque comme siens. '
          + 'L\'annulation les supprimerait tous, y compris ceux qui existaient avant et que '
          + 'l\'import s\'est contenté de corriger.',
      }

    // ── L'écran mentirait : rien n'est défait, mais il annonce un succès ──
    case 'maj_statut_facture':
      return {
        autorise: false,
        titre: 'Annulation sans effet sur ce type d\'import',
        detail:
          'Cet import modifie le statut de factures existantes. L\'annulation ne sait pas '
          + 'restaurer les statuts d\'avant : elle effacerait seulement la ligne d\'historique, '
          + 'en affichant « Import annulé » alors que rien n\'aurait changé. '
          + 'Pour revenir en arrière, ré-importez les statuts corrects.',
      }

    // ── Périmètre correct, mais l'exécution se brise au-delà du seuil ──
    case 'csv_bancaire':
    case 'xlsx_factures':
      if (n > SEUIL_TRONCATURE) {
        return {
          autorise: false,
          titre: `Annulation désactivée au-delà de ${SEUIL_TRONCATURE} lignes`,
          detail:
            `Cet import compte ${n.toLocaleString('fr-FR')} lignes. L'annulation se déroule en `
            + 'plusieurs étapes non réversibles et se brise à mi-parcours sur ce volume, '
            + 'laissant des lettrages supprimés et les données correspondantes en place. '
            + 'Pour remettre à zéro une mise en service, utilisez la Réinitialisation complète.',
        }
      }
      return { autorise: true }

    // ── Une seule instruction, bornée par import_id : rien à craindre ──
    case 'import_lettrage':
      return { autorise: true }

    // Un type inconnu ne tombe dans aucune branche du code d'annulation :
    // il effacerait la ligne d'historique sans rien défaire.
    default:
      return {
        autorise: false,
        titre: 'Type d\'import non pris en charge par l\'annulation',
        detail:
          'Ce type n\'est traité par aucune branche du code d\'annulation. L\'opération '
          + 'effacerait la ligne d\'historique sans défaire quoi que ce soit.',
      }
  }
}
