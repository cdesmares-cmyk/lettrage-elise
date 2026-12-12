// La photo du « avant », côté front : trois gestes, partagés par tous les imports.
//
// ─── POURQUOI CE MODULE EXISTE ─────────────────────────────────────────────
//
// Le 7 décembre 2026, l'annulation d'un import de clients a supprimé les
// factures et les lettrages de 34 clients — des années d'historique. La cause
// de fond n'était pas le code de l'annulation : c'est qu'un import peut
// écraser une valeur sans que personne n'ait noté l'ancienne.
//
// Les migrations 197 et 198 ont posé la réponse en base. Ce module est la
// moitié front : il appelle la photocopieuse AVANT que l'import écrive, et
// il ferme proprement l'import, qu'il réussisse ou non.
//
// ─── LES TROIS GESTES, DANS CET ORDRE ──────────────────────────────────────
//
//   1. créer la ligne `imports` en statut 'en_cours'   (dans le hook)
//   2. photographier()  AVANT la première écriture
//   3. cloturerImport() si tout passe, echouerImport() sinon
//
// L'ordre n'est pas négociable. Photographier après avoir écrit ne donnerait
// pas l'état d'avant mais l'état d'après : une photo qui ne sert à rien, et
// pire, qui donnerait l'illusion d'un filet.
//
// ─── CE QU'ON NE PHOTOGRAPHIE PAS ──────────────────────────────────────────
//
// Les lignes que l'import CRÉE. Leur état d'avant est l'absence, et le
// marqueur import_id suffit à les désigner au moment de défaire. Décision de
// Clément du 2026-12-09 : « si besoin uniquement ».
//
// En pratique, on passe à photographier() toutes les clés du fichier : la
// fonction SQL ne retient que celles qui existent déjà et ignore les autres.
// Le tri se fait en base, là où la vérité est.

import { supabase } from './supabase'

/** Les cinq tables que la migration 197 autorise à archiver. */
export type TableArchivable =
  | 'clients'
  | 'contacts_client'
  | 'factures'
  | 'lignes_bancaires'
  | 'lettrages'

/**
 * Une clé désigne une ligne dans sa table, sous sa forme réelle :
 *
 *   clients          { code_dso: 'C001' }
 *   contacts_client  { email: 'a@b.fr', code_client: 'C001' }
 *   factures         { numero_piece: 'F2026-001' }
 *
 * `organisation_id` ne s'y met JAMAIS : la fonction SQL l'ajoute elle-même
 * depuis l'utilisateur connecté. Le laisser passer par le navigateur
 * reviendrait à laisser l'appelant désigner une autre organisation.
 */
export type CleArchive = Record<string, string>

// Les clés partent dans le corps de la requête, pas dans l'URL : la limite
// des 24 Ko d'URL qui casse les filtres .in() ne s'applique pas ici. On lotit
// quand même, pour ne pas envoyer un corps de plusieurs mégaoctets d'un coup
// et pour que l'échec éventuel porte sur 500 lignes et non sur 10 000.
const TAILLE_LOT = 500

/**
 * Refuse un lot dont les objets n'ont pas tous les mêmes clés.
 *
 * POURQUOI CE CONTRÔLE EXISTE. PostgREST exige que tous les objets d'un même
 * INSERT ou UPSERT portent EXACTEMENT les mêmes clés. Sinon il répond :
 *
 *     400  PGRST102 — All object keys must match
 *
 * Le message ne nomme ni la colonne fautive, ni la ligne, ni le fichier.
 * L'utilisateur le reçoit tel quel et ne peut rien en faire.
 *
 * Le cas s'est produit le 2026-12-12 sur l'import de clients : un
 * `if (!r['siret']) delete r['siret']` retirait la clé des lignes sans SIRET,
 * et tout un lot de 500 clients échouait dès qu'un fichier mélangeait les deux.
 *
 * Ce contrôle ne corrige rien — la bonne réponse est toujours de reposer la
 * valeur plutôt que de retirer la clé. Il transforme une panne incompréhensible
 * en message qui nomme la colonne, pour que la prochaine se diagnostique en
 * dix secondes au lieu d'une heure.
 */
export function verifierClesHomogenes(lot: Record<string, unknown>[], contexte: string): void {
  if (lot.length < 2) return

  const reference = Object.keys(lot[0]).sort()
  const refTexte = reference.join('|')

  for (let i = 1; i < lot.length; i++) {
    const cles = Object.keys(lot[i]).sort()
    if (cles.join('|') === refTexte) continue

    const manquantes = reference.filter(k => !cles.includes(k))
    const en_trop    = cles.filter(k => !reference.includes(k))
    const ecart = [
      manquantes.length ? `absente(s) : ${manquantes.join(', ')}` : '',
      en_trop.length    ? `en trop : ${en_trop.join(', ')}`       : '',
    ].filter(Boolean).join(' · ')

    throw new Error(
      `${contexte} — la ligne ${i + 1} du lot n'a pas les mêmes colonnes que la première (${ecart}). `
      + 'Toutes les lignes d\'un même envoi doivent porter les mêmes colonnes, '
      + 'quitte à les laisser vides.'
    )
  }
}

/**
 * Photographie les lignes existantes qu'un import va écraser ou supprimer.
 *
 * À appeler AVANT la première écriture. Retourne le nombre de lignes
 * réellement archivées — zéro est une réponse normale et fréquente : un
 * import qui ne fait qu'ajouter n'écrase rien.
 *
 * Une erreur ici FAIT ÉCHOUER L'IMPORT, volontairement. Un import qui
 * s'exécute sans filet est précisément ce qu'on vient de corriger : mieux
 * vaut refuser d'importer que d'importer sans pouvoir revenir en arrière.
 */
export async function photographier(
  importId: string,
  table: TableArchivable,
  cles: CleArchive[],
  action: 'ecrasee' | 'supprimee' = 'ecrasee',
): Promise<number> {
  if (cles.length === 0) return 0

  let total = 0
  for (let i = 0; i < cles.length; i += TAILLE_LOT) {
    const { data, error } = await supabase.rpc('archiver_avant_import' as never, {
      p_import_id:   importId,
      p_table_cible: table,
      p_cles:        cles.slice(i, i + TAILLE_LOT),
      p_action:      action,
    } as never)
    if (error) {
      throw new Error(
        `Archivage impossible avant l'import (${table}) : ${error.message}. `
        + 'L\'import a été interrompu avant d\'écrire quoi que ce soit.'
      )
    }
    total += Number(data ?? 0)
  }
  return total
}

/**
 * L'import est allé au bout.
 *
 * Marque la ligne 'termine' et purge les photos au-delà des 20 derniers
 * imports. La purge n'est pas critique : si elle échoue, on garde quelques
 * photos de trop, ce qui ne casse rien. On ne fait donc pas échouer un import
 * réussi pour ça.
 */
export async function cloturerImport(importId: string): Promise<void> {
  // `photo_prise` n'est posé QU'ICI, et seulement si l'import est allé au
  // bout. C'est le verrou d'antériorité de la migration 199 : un import qui
  // n'a pas tourné avec la photocopieuse — tous ceux d'avant ce chantier, et
  // tous ceux interrompus en route — reste à false, et l'annulation le refuse
  // dès lors que son type écrase des lignes.
  //
  // Une photo partielle vaut une absence de photo : c'est pourquoi un import
  // interrompu ne la pose pas, même s'il a archivé quelque chose.
  // L'ÉCHEC DE CETTE MISE À JOUR NE PEUT PAS ÊTRE SILENCIEUX.
  //
  // Si elle rate, l'import reste à photo_prise = false. Il devient alors non
  // annulable — le verrou d'antériorité le refuse — alors que sa photo est
  // bien là. L'opérateur ne verrait qu'un import réussi, et découvrirait le
  // problème le jour où il voudrait le défaire, c'est-à-dire au pire moment.
  const { error: errCloture } = await supabase
    .from('imports')
    .update({ statut: 'termine', photo_prise: true } as never)
    .eq('id', importId)

  if (errCloture) {
    throw new Error(
      `L'import a bien écrit ses données, mais sa clôture a échoué : ${errCloture.message}. `
      + 'Il n\'est pas annulable en l\'état. Signalez-le avant de poursuivre.'
    )
  }

  // La purge, elle, n'est pas critique : quelques photos de trop ne cassent
  // rien. On ne fait pas échouer un import réussi pour ça.
  const { error } = await supabase.rpc('purge_imports_archive' as never, {} as never)
  if (error) console.warn('Purge des photos d\'import ignorée :', error.message)
}

/**
 * L'import s'est interrompu en cours de route.
 *
 * AVANT, chaque hook faisait `DELETE FROM imports WHERE id = ...` dans son
 * catch. Il effaçait la trace de l'import, mais pas les lignes déjà écrites.
 * Comme `import_id` est en ON DELETE SET NULL, les lignes touchées perdaient
 * au passage leur seul lien vers leur origine : invisibles, et définitivement
 * irrécupérables. C'était le cas le plus grave, et le seul sans filet.
 *
 * MAINTENANT, on garde la ligne, on la marque 'echoue', et on demande à
 * l'annulation de défaire ce qui a été écrit. L'annulation est atomique :
 * elle remet le classeur exactement dans l'état d'avant, ou elle ne fait
 * rien.
 *
 * Le rollback peut lui-même échouer — un lettrage du périmètre déjà
 * verrouillé comptablement, par exemple. Dans ce cas l'import reste en
 * 'echoue' et l'écran d'historique l'affiche comme tel, avec son bouton
 * Annuler : c'est à l'opérateur de trancher, pas à un code silencieux.
 *
 * Retourne true si le rollback a réussi.
 */
export async function echouerImport(importId: string): Promise<boolean> {
  await supabase.from('imports').update({ statut: 'echoue' } as never).eq('id', importId)

  const { error } = await supabase.rpc('annuler_import_atomique' as never, {
    p_import_id: importId,
  } as never)

  if (error) {
    console.warn('Rollback automatique impossible :', error.message)
    return false
  }
  return true
}

/**
 * Enveloppe les écritures d'un import.
 *
 * Tout ce qui est écrit dans `ecritures` est couvert : si quoi que ce soit
 * lève, l'import est marqué échoué et le rollback est tenté. Le hook n'a
 * plus à se souvenir de le faire dans chaque catch — c'est exactement le
 * genre d'oubli qui a produit le sinistre.
 */
export async function executerSousFilet<T>(
  importId: string,
  ecritures: () => Promise<T>,
): Promise<T> {
  let resultat: T

  // SEULES LES ÉCRITURES SONT SOUS FILET, PAS LA CLÔTURE.
  //
  // La séparation n'est pas cosmétique. Si la clôture était dans ce try, son
  // échec déclencherait le rollback d'un import qui a parfaitement réussi :
  // on détruirait un travail valide à cause d'une mise à jour de statut.
  //
  // Les deux pannes n'appellent pas la même réponse. Une écriture qui rate
  // laisse les données à moitié faites — il faut défaire. Une clôture qui
  // rate laisse les données complètes et justes — il faut le signaler, pas
  // y toucher.
  try {
    resultat = await ecritures()
  } catch (err) {
    const rollbackOk = await echouerImport(importId)
    const cause = err instanceof Error ? err.message : 'Erreur inconnue'
    throw new Error(
      rollbackOk
        ? `${cause} — rien n'a été modifié, l'import a été entièrement défait.`
        : `${cause} — ATTENTION : l'import n'a pas pu être défait automatiquement. `
          + 'Ouvrez Admin › Historique d\'import pour l\'annuler à la main.',
    )
  }

  await cloturerImport(importId)
  return resultat
}
