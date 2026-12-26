-- Migration 227 : une note de suivi sur une relance automatique
--
-- ─── POURQUOI ──────────────────────────────────────────────────────────────
--
-- Une relance manuelle s'ouvre, montre ses pièces et son contact, et porte
-- une note de suivi — c'est là qu'on consigne ce que le client a répondu.
-- Une relance automatique n'avait rien de tout ça : sa cartouche dans
-- l'historique n'était même pas cliquable. Or depuis que le bouton
-- « Répondre » renvoie au responsable relance du compte (26/12/2026), les
-- réponses aux relances du robot arrivent chez une personne identifiée, qui
-- doit pouvoir les consigner au même endroit que le reste.
--
-- ─── POURQUOI UNE TABLE À PART ET NON UNE COLONNE SUR relances_auto_log ────
--
-- Parce que les grains ne sont pas les mêmes. UN ENVOI DU ROBOT PRODUIT UNE
-- LIGNE DE LOG PAR FACTURE : trois factures relancées dans le même mail font
-- trois lignes, qui partagent leur `resend_id`. Une colonne `note` sur ce
-- log obligerait à écrire le même texte sur les trois, et le jour où une
-- écriture n'en touche que deux, deux notes différentes coexistent pour un
-- seul mail sans qu'aucune ne soit fausse. C'est exactement la panne des
-- trois définitions de l'encours, en plus petit.
--
-- La note porte donc sur l'ENVOI, et sa clé est celle qui identifie un envoi.
--
-- ─── LA CLÉ EST CELLE QUI GROUPE DÉJÀ L'HISTORIQUE ─────────────────────────
--
-- `cle_envoi` = le `resend_id` du lot, et à défaut l'`id` de la première
-- ligne de log. C'est mot pour mot la clé de regroupement de la frise
-- (SectionTimelineRelances : `l.resend_id ?? l.id`). Deux règles de
-- regroupement différentes rattacheraient les notes à des envois que l'écran
-- ne découpe pas pareil.
--
-- Pas de clé étrangère vers relances_auto_log : `resend_id` n'y est pas
-- unique — c'est justement ce qui en fait une clé d'envoi et non de ligne.
--
-- ─── CE QUE CETTE TABLE NE FAIT PAS ────────────────────────────────────────
--
-- Elle ne porte pas les commentaires d'équipe. Ceux-là passent déjà par la
-- table générique `commentaires`, dont `contexte_id` est un TEXT sans clé
-- étrangère : le fil d'une relance auto s'y range sous le même `contexte`
-- « relance » avec la clé d'envoi, sans une ligne de SQL de plus.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP TABLE IF EXISTS notes_relances_auto;
--   Aucune autre table ne la référence.

BEGIN;

CREATE TABLE IF NOT EXISTS notes_relances_auto (
  organisation_id uuid        NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  -- resend_id du lot, ou id de la premiere ligne de log a defaut.
  cle_envoi       text        NOT NULL,
  -- Denormalise a dessein : sert a charger d'un coup les notes d'un client
  -- quand on ouvre sa frise, sans passer par relances_auto_log.
  code_client     text        NOT NULL,
  note            text,
  operateur_id    uuid        REFERENCES utilisateurs(id) ON DELETE SET NULL,
  mis_a_jour_le   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, cle_envoi)
);

COMMENT ON TABLE notes_relances_auto IS
  'Note de suivi d''un envoi du robot de relance, saisie depuis la frise du '
  'compte client. Un envoi = une ligne, quelle que soit le nombre de '
  'factures relancees. Voir migration 227.';

COMMENT ON COLUMN notes_relances_auto.cle_envoi IS
  'resend_id du lot, ou id de la premiere ligne de relances_auto_log quand '
  'le resend_id manque. Meme regle de regroupement que la frise.';

-- Chargement de toutes les notes d'un client en une requete, au moment ou sa
-- frise s'ouvre.
CREATE INDEX IF NOT EXISTS idx_notes_relances_auto_client
  ON notes_relances_auto (organisation_id, code_client);

-- ═══════════════════════════════════════════════════════════════════════════
--  RLS
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Meme forme que echanges_clients (migration 182) : une seule politique FOR
-- ALL, USING et WITH CHECK. Sans WITH CHECK, un utilisateur pourrait ECRIRE
-- une note dans une autre organisation tout en etant incapable de la relire.
ALTER TABLE notes_relances_auto ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "notes_relances_auto_org_isolation" ON notes_relances_auto;
CREATE POLICY "notes_relances_auto_org_isolation" ON notes_relances_auto
  FOR ALL
  USING      (organisation_id = get_my_organisation_id())
  WITH CHECK (organisation_id = get_my_organisation_id());

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 1. La table repond et elle est vide.
--
--   SELECT count(*) FROM notes_relances_auto;   -- 0
--
-- 2. L'ISOLATION TIENT. A faire depuis l'application, connecte, et non dans
--    l'editeur SQL : le role `postgres` contourne RLS, et
--    get_my_organisation_id() y vaut NULL, donc le test y est toujours vert
--    pour de mauvaises raisons.
--
--    Saisir une note sur une relance auto depuis la frise d'un compte, puis
--    verifier qu'elle se relit apres rechargement de la page.
--
-- 3. UN ENVOI, UNE NOTE. Apres quelques saisies, aucune cle d'envoi ne doit
--    porter deux lignes — la cle primaire l'interdit, mais le controle vaut
--    pour verifier que le front envoie bien la cle de regroupement et non
--    l'id d'une ligne de log au hasard.
--
--   SELECT n.cle_envoi, count(DISTINCT l.numero_facture) AS factures
--   FROM   notes_relances_auto n
--   JOIN   relances_auto_log  l ON l.resend_id = n.cle_envoi
--   GROUP  BY 1 ORDER BY 2 DESC LIMIT 10;
--
--   Une note couvrant plusieurs factures est NORMALE : c'est un mail qui en
--   relancait plusieurs. Une cle d'envoi qui ne joint AUCUNE ligne de log
--   signale en revanche un mauvais rattachement.
