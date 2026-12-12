-- Migration 207 : le journal se branche sur les quatre derniers gestes
--
-- Prérequis : migration 206 (journaliser_geste, vocabulaire, policies).
--
-- ─── POURQUOI DES DÉCLENCHEURS ET NON UN APPEL DANS CHAQUE FONCTION ────────
--
-- Les quatre gestes qui restent à tracer sont portés par des fonctions SQL
-- existantes : annuler_import_atomique, creer_export_comptable,
-- supprimer_remise_atomique, basculer_organisation.
--
-- Y ajouter un PERFORM journaliser_geste() supposerait de REPRENDRE CHAQUE
-- CORPS EN ENTIER — Postgres ne sait pas modifier une fonction par morceaux.
-- Quatre fonctions qui marchent, dont deux portent des règles comptables
-- écrites sur plusieurs semaines, recopiées pour ajouter une ligne : le risque
-- de les abîmer dépasse de loin le bénéfice.
--
-- Les déclencheurs ne touchent à rien. Et ils sont plus robustes : ils
-- écrivent le journal quel que soit le chemin emprunté — la fonction, une
-- écriture directe, ou un futur écran. Un journal qu'on peut contourner en
-- changeant de porte ne vaut rien, et j'ai passé la journée à démontrer que
-- ces portes existent.
--
-- ─── UN CAS RESTE HORS D'ATTEINTE ──────────────────────────────────────────
--
-- La réinitialisation n'a pas de fonction SQL : elle vit dans
-- ModalReinitialisation, qui enchaîne des DELETE. Un déclencheur par ligne
-- supprimée produirait des milliers d'entrées. Le front appelle donc
-- journaliser_geste() lui-même, avant de supprimer.
--
-- C'est contournable, et c'est assumé : ce bouton est réservé au superadmin
-- OCKHAM depuis la veille. Le risque est pour nous, pas pour le client.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP TRIGGER IF EXISTS tr_journal_import_annule   ON imports;
--   DROP TRIGGER IF EXISTS tr_journal_export          ON exports_comptables;
--   DROP TRIGGER IF EXISTS tr_journal_remise_supprimee ON remises;
--   DROP TRIGGER IF EXISTS tr_journal_bascule         ON utilisateurs;
--   et les quatre fonctions fn_journal_* correspondantes.

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. Annulation d'import — le geste du 7 décembre
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION fn_journal_import_annule()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM journaliser_geste('import_annule', 'imports', jsonb_build_object(
    'import_id',   NEW.id,
    'type',        NEW.type,
    'nom_fichier', NEW.nom_fichier,
    'nb_lignes',   NEW.nb_lignes_inserees,
    'importe_le',  NEW.cree_le,
    'photo_prise', NEW.photo_prise
  ));
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_journal_import_annule ON imports;
CREATE TRIGGER tr_journal_import_annule
  AFTER UPDATE ON imports
  FOR EACH ROW
  WHEN (OLD.statut IS DISTINCT FROM NEW.statut AND NEW.statut = 'annule')
  EXECUTE FUNCTION fn_journal_import_annule();

-- ═══════════════════════════════════════════════════════════════════════════
--  2. Export comptable — des écritures partent chez l'expert
-- ═══════════════════════════════════════════════════════════════════════════
--
-- SUR L'UPDATE, PAS SUR L'INSERT. creer_export_comptable insère d'abord une
-- ligne à zéro, compte ensuite, puis repose nb_lettrages — et SUPPRIME la
-- ligne si rien n'était à exporter. Journaliser à l'insertion tracerait donc
-- des exports vides qui n'ont jamais existé.
--
-- La condition « passe de 0 à plus de 0 » attrape le moment où l'export
-- devient réel, et une seule fois.
CREATE OR REPLACE FUNCTION fn_journal_export()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM journaliser_geste('export_comptable', 'exports_comptables', jsonb_build_object(
    'export_id',     NEW.id,
    'date_debut',    NEW.date_debut,
    'date_fin',      NEW.date_fin,
    'nb_lettrages',  NEW.nb_lettrages,
    'montant_total', NEW.montant_total
  ));
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_journal_export ON exports_comptables;
CREATE TRIGGER tr_journal_export
  AFTER UPDATE ON exports_comptables
  FOR EACH ROW
  WHEN (COALESCE(OLD.nb_lettrages, 0) = 0 AND COALESCE(NEW.nb_lettrages, 0) > 0)
  EXECUTE FUNCTION fn_journal_export();

-- ═══════════════════════════════════════════════════════════════════════════
--  3. Suppression d'une remise — des lettrages disparaissent avec elle
-- ═══════════════════════════════════════════════════════════════════════════
--
-- AFTER DELETE : on ne journalise que ce qui a réellement eu lieu. Les
-- lettrages de la remise sont déjà archivés dans lettrages_archive par
-- supprimer_remise_atomique (migration 142) ; le journal dit QUI, l'archive
-- dit QUOI.
CREATE OR REPLACE FUNCTION fn_journal_remise_supprimee()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM journaliser_geste('remise_supprimee', 'remises', jsonb_build_object(
    'remise_id',     OLD.id,
    'type',          OLD.type,
    'numero',        OLD.numero,
    'montant_total', OLD.montant_total,
    'statut',        OLD.statut
  ));
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_journal_remise_supprimee ON remises;
CREATE TRIGGER tr_journal_remise_supprimee
  AFTER DELETE ON remises
  FOR EACH ROW
  EXECUTE FUNCTION fn_journal_remise_supprimee();

-- ═══════════════════════════════════════════════════════════════════════════
--  4. Bascule de structure — qui est allé voir quelle organisation
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Celui-ci n'est pas comptable, il est de sécurité. Le périmètre des
-- structures est accordé par OCKHAM et se facture ; savoir qui a consulté
-- quoi, et quand, fait partie du dossier.
--
-- L'ENTRÉE EST ÉCRITE DANS L'ORGANISATION D'ARRIVÉE, puisque
-- get_my_organisation_id() lit déjà la nouvelle valeur quand le déclencheur
-- s'exécute. C'est le bon choix : la trace doit rester lisible là où la
-- consultation a eu lieu.
CREATE OR REPLACE FUNCTION fn_journal_bascule()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM journaliser_geste('structure_basculee', 'utilisateurs', jsonb_build_object(
    'depuis', OLD.organisation_active_id,
    'vers',   NEW.organisation_active_id
  ));
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_journal_bascule ON utilisateurs;
CREATE TRIGGER tr_journal_bascule
  AFTER UPDATE ON utilisateurs
  FOR EACH ROW
  WHEN (OLD.organisation_active_id IS DISTINCT FROM NEW.organisation_active_id)
  EXECUTE FUNCTION fn_journal_bascule();

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Audit par l'API. Le point 5 est le plus important : ces quatre déclencheurs
-- s'ajoutent à des tables écrites tous les jours.
--
--   1. Annuler un import écrit 'import_annule' avec son nom de fichier.
--   2. Créer un export comptable écrit 'export_comptable' avec son montant,
--      et un export vide n'écrit RIEN.
--   3. Supprimer une remise écrit 'remise_supprimee'.
--   4. Basculer de structure écrit 'structure_basculee' avec les deux
--      organisations.
--   5. NON-RÉGRESSION — un import normal, un lettrage ordinaire, une mise à
--      jour de client quelconque n'écrivent AUCUNE entrée. Les clauses WHEN
--      doivent filtrer avant d'appeler quoi que ce soit.
