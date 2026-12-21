-- Migration 221 : desactiver un utilisateur au lieu de l'effacer
--
-- POURQUOI. Jusqu'ici, retirer quelqu'un de l'organisation voulait dire
-- SUPPRIMER sa ligne, puis son compte Auth. Trois consequences, toutes
-- mauvaises, et deux d'entre elles sont deja en production :
--
--   1. ON NE POUVAIT PROBABLEMENT PAS SUPPRIMER. clients.commercial_id est
--      declare REFERENCES utilisateurs(id) SANS clause ON DELETE, donc en
--      NO ACTION : effacer un utilisateur affecte comme commercial a au moins
--      un client echoue sur une violation de cle etrangere. L'Edge Function
--      reattribue bien relances.operateur_id avant d'effacer -- son commentaire
--      le dit explicitement -- mais ne fait rien pour clients. Le message
--      « Erreur suppression profil » que voyait l'admin ne nommait pas la cause.
--
--   2. L'HISTORIQUE PERDAIT SON AUTEUR. Les relances etaient reattribuees a
--      l'admin qui supprimait : le journal disait alors que c'est lui qui avait
--      relance, ce qui est faux.
--
--   3. AUCUN RETOUR EN ARRIERE. Un depart se revele parfois temporaire.
--
-- CE QUE CETTE MIGRATION POSE : un drapeau, une date, un auteur. La ligne
-- reste, donc toutes les cles etrangeres tiennent, tout l'historique garde son
-- auteur, et une reactivation est un simple UPDATE.
--
-- CE QU'ELLE NE FAIT PAS, ET C'EST VOLONTAIRE : elle n'empeche pas la
-- connexion. Un drapeau en base ne vaut rien tant que le jeton Auth reste
-- valide. Le blocage reel est le bannissement du compte Auth, cote Edge
-- Function, double d'une fermeture de session cote front des que actif est lu
-- a false. La base ENREGISTRE la decision, elle ne l'APPLIQUE pas.
--
-- RETOUR ARRIERE :
--   DROP TRIGGER IF EXISTS tr_journal_utilisateur_actif ON utilisateurs;
--   DROP FUNCTION IF EXISTS fn_journal_utilisateur_actif();
--   DROP INDEX IF EXISTS idx_utilisateurs_actifs;
--   ALTER TABLE utilisateurs DROP COLUMN actif, DROP COLUMN desactive_le,
--                            DROP COLUMN desactive_par;
--   Puis rejouer la contrainte audit_log_action_check de la migration 206.

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. Les trois colonnes
-- ═══════════════════════════════════════════════════════════════════════════
--
-- NOT NULL DEFAULT true : les comptes existants restent actifs sans backfill,
-- et aucune requete existante ne peut lire NULL par surprise.
--
-- desactive_par se vide si son auteur disparait, mais n'emporte pas la ligne :
-- la trace du QUAND survit a la perte du QUI.
ALTER TABLE utilisateurs
  ADD COLUMN IF NOT EXISTS actif         boolean     NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS desactive_le  timestamptz,
  ADD COLUMN IF NOT EXISTS desactive_par uuid REFERENCES utilisateurs(id) ON DELETE SET NULL;

COMMENT ON COLUMN utilisateurs.actif IS
  'false = compte desactive : il ne doit apparaitre dans AUCUNE liste de choix '
  'ni de destinataire, et son compte Auth est banni. Sa ligne reste pour que '
  'l''historique garde son auteur et que les affectations clients tiennent. '
  'Voir migration 221.';

COMMENT ON COLUMN utilisateurs.desactive_le IS
  'Horodatage de la desactivation en cours. Vide pour un compte actif, y '
  'compris apres une reactivation : la trace durable est dans audit_log.';

COMMENT ON COLUMN utilisateurs.desactive_par IS
  'Qui a desactive ce compte. Se vide si cette personne est elle-meme effacee, '
  'sans emporter la date.';

-- Toutes les listes de choix filtrent desormais sur actif. L'index partiel
-- sert ces listes-la, qui sont les plus frequentes ; les comptes desactives se
-- lisent rarement et n'ont pas besoin du leur.
CREATE INDEX IF NOT EXISTS idx_utilisateurs_actifs
  ON utilisateurs (organisation_id, nom)
  WHERE actif;


-- ═══════════════════════════════════════════════════════════════════════════
--  2. Le vocabulaire du journal
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Reprise integrale de la liste de la migration 206, plus les deux gestes
-- nouveaux : une contrainte CHECK ne s'etend pas, elle se remplace. Retirer
-- une seule des valeurs d'origine ferait echouer la migration sur les lignes
-- deja ecrites.
ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_action_check;
ALTER TABLE audit_log ADD  CONSTRAINT audit_log_action_check
  CHECK (action IN (
    'INSERT', 'UPDATE', 'DELETE',
    'import_annule',
    'lettrage_annule',
    'export_comptable',
    'remise_supprimee',
    'relance_bloquee',
    'relance_debloquee',
    'reinitialisation',
    'structure_basculee',
    'acces_structure',
    'utilisateur_desactive',   -- migration 221
    'utilisateur_reactive'
  ));


-- ═══════════════════════════════════════════════════════════════════════════
--  3. Le declencheur
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Un declencheur et non un appel dans l'Edge Function, pour la raison deja
-- retenue en 207 : il ecrit le journal quel que soit le chemin emprunte --
-- la fonction, un UPDATE direct en console, ou un futur ecran. Un journal
-- qu'on contourne en changeant de porte ne vaut rien.
--
-- La clause WHEN filtre AVANT l'appel : les mises a jour de profil, de role ou
-- de jetons Outlook ne paient rien.
--
-- L'identite journalisee est celle de auth.uid(), posee par journaliser_geste.
-- Elle est nulle si la desactivation vient d'un script sans session : la ligne
-- s'ecrit quand meme, avec sa cible. C'est le comportement voulu — mieux vaut
-- un auteur inconnu qu'aucune trace.
CREATE OR REPLACE FUNCTION fn_journal_utilisateur_actif()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM journaliser_geste(
    CASE WHEN NEW.actif THEN 'utilisateur_reactive' ELSE 'utilisateur_desactive' END,
    'utilisateurs',
    jsonb_build_object(
      'utilisateur_id', NEW.id,
      'email',          NEW.email,
      'nom',            NEW.nom,
      'prenom',         NEW.prenom,
      'role',           NEW.role,
      'desactive_le',   NEW.desactive_le
    )
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_journal_utilisateur_actif ON utilisateurs;
CREATE TRIGGER tr_journal_utilisateur_actif
  AFTER UPDATE ON utilisateurs
  FOR EACH ROW
  WHEN (OLD.actif IS DISTINCT FROM NEW.actif)
  EXECUTE FUNCTION fn_journal_utilisateur_actif();

COMMIT;


-- ═══════════════════════════════════════════════════════════════════════════
--  CONTROLES APRES EXECUTION
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 1. Les trois colonnes existent, et personne n'est desactive.
--
--    SELECT actif, count(*) FROM utilisateurs GROUP BY actif;
--    -- attendu : une seule ligne, true
--
--
-- 2. LE CONTROLE QUI COMPTE : le declencheur ecrit, et il ecrit le bon geste.
--    A jouer sur un COMPTE DE TEST, jamais sur un compte reel.
--
--    UPDATE utilisateurs SET actif = false WHERE email = '<compte de test>';
--    SELECT action, payload_json->>'email'
--    FROM   audit_log ORDER BY "timestamp" DESC LIMIT 1;
--    -- attendu : utilisateur_desactive, et l'email du compte de test
--
--    UPDATE utilisateurs SET actif = true WHERE email = '<compte de test>';
--    SELECT action FROM audit_log ORDER BY "timestamp" DESC LIMIT 1;
--    -- attendu : utilisateur_reactive
--
--
-- 3. Le declencheur ne part QUE sur un changement de actif.
--
--    SELECT count(*) FROM audit_log
--    WHERE  action IN ('utilisateur_desactive','utilisateur_reactive');
--    -- relever le chiffre, puis :
--    UPDATE utilisateurs SET prenom = prenom WHERE email = '<compte de test>';
--    -- rejouer le comptage : il ne doit PAS avoir bouge
--
--
-- 4. L'ancienne contrainte n'a rien perdu.
--
--    SELECT pg_get_constraintdef(oid) FROM pg_constraint
--    WHERE  conname = 'audit_log_action_check';
--    -- attendu : les 10 valeurs de la 206, plus les 2 de la 221
