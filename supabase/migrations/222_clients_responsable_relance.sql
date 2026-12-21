-- Migration 222 : un responsable relance par compte client
--
-- POURQUOI. Un client avait jusqu'ici un seul titulaire : son commercial. Mais
-- celui qui vend n'est pas celui qui recouvre. Le recouvrement etait donc une
-- charge sans titulaire : visible dans les listes, assumee par personne en
-- particulier.
--
-- CE QUE CA DEBLOQUE VRAIMENT, et c'est l'argument qui a emporte la decision :
-- le tableau de bord ouvre par defaut sur LE PORTEFEUILLE DE LA PERSONNE
-- CONNECTEE, et ce portefeuille se calcule sur commercial_id. Un Credit
-- Manager se connectait donc sans aucun portefeuille, et retombait sur la vue
-- globale. Cette colonne lui en donne un.
--
-- ─── POURQUOI UN LIEN SEUL, SANS JUMEAU TEXTE ──────────────────────────────
--
-- Le champ commercial est un COUPLE : commercial (texte) + commercial_id
-- (lien). Ce doublon est un heritage de la migration 117, pas un choix, et il
-- a deja coute un defaut en production le 29 septembre : un client correctement
-- rattache a quelqu'un mais portant « Palucci » au lieu de « Palucci Sarah »
-- s'affichait « — Aucun — », alors que le lien etait juste. Le commentaire qui
-- l'explique est toujours dans PanneauOptions.
--
-- On ne reproduit pas ce montage. Une seule verite : le lien. Le prix a payer
-- est a l'import, ou un nom qui ne correspond a aucun utilisateur ne peut plus
-- etre conserve en texte libre -- il est signale au lieu d'etre stocke, ce qui
-- rend le defaut visible au lieu de l'enterrer.
--
-- ─── ON DELETE SET NULL, MEME AVEC LE SOFT DELETE ──────────────────────────
--
-- Depuis la migration 221, un utilisateur se desactive au lieu de s'effacer :
-- la clause ne devrait donc jamais servir. Elle est la pour le jour ou
-- quelqu'un effacera une ligne a la main en console. Sans elle, cette
-- suppression echouerait en NO ACTION -- exactement le defaut que portait
-- clients.commercial_id et que la 221 a documente.
--
-- Un responsable efface laisse donc un poste vacant, visible comme tel, plutot
-- qu'un blocage incomprehensible. Le journal garde qui c'etait.
--
-- ─── UN SEUL RESPONSABLE PAR CLIENT ────────────────────────────────────────
--
-- Arbitrage de Clement le 2026-12-18. Un lien simple ne tient qu'une personne,
-- et c'est voulu : deux titulaires sur un meme compte supposeraient une table
-- de liaison, et surtout une regle pour dire lequel des deux est relance quand
-- le robot cherche un destinataire.
--
-- RETOUR ARRIERE :
--   Rejouer la vue de la migration 189 telle quelle, PUIS
--   DROP INDEX IF EXISTS idx_clients_responsable_relance;
--   ALTER TABLE clients DROP COLUMN responsable_relance_id;
--   Dans cet ordre : la vue reference la colonne.

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. La colonne
-- ═══════════════════════════════════════════════════════════════════════════
ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS responsable_relance_id uuid
    REFERENCES utilisateurs(id) ON DELETE SET NULL;

COMMENT ON COLUMN clients.responsable_relance_id IS
  'Qui pilote le recouvrement de ce compte : un admin ou un Credit Manager. '
  'Distinct du commercial, qui porte la relation. Lien seul, sans jumeau '
  'texte, contrairement a commercial/commercial_id — voir migration 222.';

-- Sert le filtre « mes clients en tant que responsable relance » et le calcul
-- des portefeuilles. Partiel : la grande majorite des lignes sera nulle au
-- debut, et un index plein les porterait pour rien.
CREATE INDEX IF NOT EXISTS idx_clients_responsable_relance
  ON clients (organisation_id, responsable_relance_id)
  WHERE responsable_relance_id IS NOT NULL;


-- ═══════════════════════════════════════════════════════════════════════════
--  2. La vue
-- ═══════════════════════════════════════════════════════════════════════════
--
-- CREATE OR REPLACE et non DROP CASCADE, pour la raison ecrite en 189 : un
-- DROP CASCADE emporte silencieusement tout objet dependant. Le prix a payer
-- est que la nouvelle colonne ne peut etre ajoutee QU'A LA FIN, l'ordre des
-- colonnes existantes etant fige. D'ou sa place apres relance_bloquee_par.
--
-- Le corps est repris MOT POUR MOT de la migration 189, une seule ligne
-- ajoutee. Toute reecriture de l'agregation ici ferait bouger des chiffres
-- sans que rien ne le signale.
CREATE OR REPLACE VIEW v_comptes_clients
WITH (security_invoker = true)
AS
SELECT
  c.code_dso,
  c.nom,
  c.statut_juridique,
  c.commercial,
  c.commercial_id,
  c.operateur,
  c.plateforme,
  c.code_groupement,
  c.organisation_id,
  c.siret,
  c.relance_auto_alerte,
  c.note_client,
  c.a_suivre,
  COUNT(f.numero_piece)::int                                                    AS nb_factures_total,
  COUNT(CASE WHEN f.reste_du > 0.005 AND f.est_avoir = false THEN 1 END)::int  AS nb_impayees,
  COALESCE(
    SUM(CASE WHEN f.reste_du > 0.005 AND f.est_avoir = false THEN f.reste_du ELSE 0 END),
    0
  )::numeric(12,2)                                                              AS encours_total,
  COALESCE(
    SUM(CASE WHEN ABS(f.reste_du) > 0.005 THEN f.reste_du ELSE 0 END),
    0
  )::numeric(12,2)                                                              AS encours_net,
  MAX(f.date_emission)                                                          AS derniere_emission,
  MAX(a.score_risque)::int                                                      AS score_risque,
  c.relance_bloquee,
  c.relance_bloquee_motif,
  c.relance_bloquee_le,
  c.relance_bloquee_par,
  -- Migration 222. Obligatoirement en fin de liste.
  c.responsable_relance_id
FROM clients c
LEFT JOIN factures f ON f.code_client = c.code_dso
                     AND f.organisation_id = c.organisation_id
LEFT JOIN alertes_score a ON a.organisation_id = c.organisation_id
                          AND a.code_client = c.code_dso
                          AND a.date_calcul = CURRENT_DATE
GROUP BY
  c.code_dso, c.nom, c.statut_juridique, c.commercial, c.commercial_id,
  c.operateur, c.plateforme, c.code_groupement, c.organisation_id, c.siret,
  c.relance_auto_alerte, c.note_client, c.a_suivre,
  c.relance_bloquee, c.relance_bloquee_motif, c.relance_bloquee_le,
  c.relance_bloquee_par, c.responsable_relance_id;

COMMIT;


-- ═══════════════════════════════════════════════════════════════════════════
--  CONTROLES APRES EXECUTION
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 1. La colonne existe, et personne n'est encore affecte.
--
--    SELECT count(*) AS total,
--           count(responsable_relance_id) AS affectes
--    FROM   clients;
--    -- attendu : affectes = 0
--
--
-- 2. LE CONTROLE QUI COMPTE : la vue n'a RIEN perdu. Elle est lue au demarrage
--    de l'application ; une colonne disparue casse l'ecran Compte client.
--
--    SELECT count(*) AS nb_colonnes
--    FROM   information_schema.columns
--    WHERE  table_name = 'v_comptes_clients';
--    -- attendu : 24 (les 23 de la 189, plus responsable_relance_id)
--
--    SELECT column_name, ordinal_position
--    FROM   information_schema.columns
--    WHERE  table_name = 'v_comptes_clients'
--    ORDER  BY ordinal_position;
--    -- attendu : les 23 premieres inchangees ET dans le meme ordre,
--    --           puis responsable_relance_id en 24e
--
--
-- 3. Les totaux n'ont pas bouge. Le GROUP BY s'est elargi d'une colonne ;
--    elle vient de clients, pas de factures, donc elle ne peut pas multiplier
--    les lignes. A verifier quand meme, c'est le genre d'erreur qui ne se voit
--    qu'au bilan.
--
--    SELECT count(*)                  AS nb_clients,
--           ROUND(SUM(encours_total))  AS encours,
--           ROUND(SUM(encours_net))    AS encours_net
--    FROM   v_comptes_clients;
--    -- a comparer avec le meme releve pris AVANT execution
--
--
-- 4. L'affectation tient, et seuls les roles attendus sont proposes a l'ecran.
--    A jouer dans une transaction annulee : rien ne persiste.
--
--    BEGIN;
--    UPDATE clients SET responsable_relance_id = (
--      SELECT id FROM utilisateurs
--      WHERE  role IN ('admin','responsable_poste_client') AND actif LIMIT 1
--    ) WHERE code_dso = (SELECT code_dso FROM clients LIMIT 1);
--    SELECT c.code_dso, u.nom, u.role
--    FROM   v_comptes_clients c
--    JOIN   utilisateurs u ON u.id = c.responsable_relance_id;
--    -- attendu : une ligne, et un role admin ou responsable_poste_client
--    ROLLBACK;
