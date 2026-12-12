-- Migration 201 : une ligne sur-affectée cesse de se faire passer pour normale
--
-- ─── CE QU'ON A VU LE 2026-12-12 ───────────────────────────────────────────
--
-- Un test métier a affecté 1 500 € sur une ligne bancaire qui n'en porte que
-- 1 000. L'écriture est passée. Et voici ce que l'écran affichait ensuite :
--
--     ●  VIR SEPA …          1 000,00          0,00      <- en vert
--        point ambre « partiel », dans l'onglet « À lettrer »
--
-- Un point qui dit « il reste du travail », un montant qui dit « c'est
-- soldé », et 500 € affectés en trop que rien ne signale.
--
-- TROIS ENDROITS SE CONTREDISAIENT :
--
--   1. la vue rangeait tout ce qui n'était pas pile à zéro dans 'partiel',
--      parce que c'est le ELSE du CASE ;
--   2. le filtre « À lettrer » inclut 'partiel', donc la ligne revenait dans
--      la liste de travail alors qu'il n'y a rien à y ajouter ;
--   3. TableLignesBancaires affiche « 0,00 » en vert dès que
--      `restant <= 0.005` — le cas d'un restant NÉGATIF n'avait jamais été
--      envisagé.
--
-- Cette migration traite les points 1 et 2. Le 3 est côté front.
--
-- ─── CE QU'ELLE NE FAIT PAS ────────────────────────────────────────────────
--
-- Elle n'interdit rien. Sur-affecter reste possible : un client qui paie deux
-- fois, ça existe, et refuser l'écriture empêcherait de refléter la réalité.
-- Le sujet du refus est ouvert et tranché à part (lot 4).
--
-- Ici on se contente de NOMMER l'anomalie pour qu'elle se voie. Un écart qu'on
-- voit le jour même se corrige en deux clics ; le même écart découvert au
-- rapprochement bancaire six semaines plus tard coûte une demi-journée
-- d'enquête.
--
-- ─── POURQUOI UN STATUT ET PAS UN SIMPLE AVERTISSEMENT ─────────────────────
--
-- Parce que le statut gouverne déjà le filtre, les compteurs et la couleur.
-- Poser un drapeau à côté aurait créé un quatrième endroit à tenir d'accord
-- avec les trois autres — c'est exactement ce qui a produit le défaut.
--
-- ATTENTION : 'sur_affecte' sort du filtre « À lettrer ». Une ligne
-- sur-affectée disparaîtrait donc de l'écran si rien ne l'affichait ailleurs.
-- Le compteur d'anomalies du front n'est pas un confort, c'est la contrepartie
-- obligatoire de cette migration.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Rejouer 196_471_lectures_tolerantes.sql puis 114_rpc_kpis_lignes_bancaires.sql,
--   et DROP FUNCTION IF EXISTS fn_anomalies_lettrage();

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. La vue — un restant négatif a enfin son nom
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Corps repris de la migration 196, à une ligne près : le test 'sur_affecte'
-- s'insère AVANT le ELSE. L'ordre compte — c'est parce que le CASE tombait
-- dans le ELSE que le défaut existait.
CREATE OR REPLACE VIEW v_lignes_bancaires_avec_statut
AS
SELECT
  lb.id_operation,
  lb.date_operation,
  lb.libelle,
  lb.detail,
  lb.infos_complementaires,
  lb.debit,
  lb.credit,
  lb.code_client_propose,
  lb.import_id,
  lb.created_at,
  lb.en_attente_411,
  COALESCE(SUM(l.montant), 0)::numeric(12,2)                              AS montant_lettre,
  (COALESCE(lb.credit, 0) - COALESCE(SUM(l.montant), 0))::numeric(12,2)   AS restant,
  CASE
    WHEN lb.credit IS NULL OR lb.credit = 0                               THEN 'debit'
    WHEN lb.en_attente_411 = true                                         THEN 'en_attente_411'
    WHEN COALESCE(SUM(l.montant), 0) <= 0                                 THEN 'non_lettre'
    WHEN ABS(COALESCE(lb.credit, 0) - COALESCE(SUM(l.montant), 0)) < 0.01 THEN 'lettre'
    -- NOUVEAU : plus affecté que reçu. Le seuil d'un centime est le même que
    -- celui de 'lettre' juste au-dessus, pour qu'aucune ligne ne tombe entre
    -- les deux à cause d'un arrondi.
    WHEN (COALESCE(lb.credit, 0) - COALESCE(SUM(l.montant), 0)) <= -0.01  THEN 'sur_affecte'
    ELSE 'partiel'
  END                                                                      AS statut_lettrage,
  MAX(l.date_lettrage)                                                     AS derniere_date_lettrage,
  (COALESCE(SUM(CASE WHEN l.code_client IN ('471', 'AUTRES') THEN l.montant ELSE 0 END), 0) > 0.005) AS est_virement_471,
  COALESCE(SUM(CASE WHEN l.numero_facture = '411_ATTENTE' THEN l.montant ELSE 0 END), 0)::numeric(12,2) AS credit_attente_411,
  lb.organisation_id
FROM lignes_bancaires lb
LEFT JOIN lettrages l
  ON  l.id_ligne_bancaire = lb.id_operation
  AND l.organisation_id   = lb.organisation_id
  AND l.annule            = false
WHERE lb.organisation_id = get_my_organisation_id()
GROUP BY
  lb.id_operation, lb.date_operation, lb.libelle, lb.detail,
  lb.infos_complementaires, lb.debit, lb.credit,
  lb.code_client_propose, lb.import_id, lb.created_at,
  lb.en_attente_411, lb.organisation_id;

ALTER VIEW v_lignes_bancaires_avec_statut SET (security_invoker = true);

-- ═══════════════════════════════════════════════════════════════════════════
--  2. Les compteurs de l'écran de lettrage
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `nb_non_lettres` ne doit plus compter les sur-affectées : ce ne sont pas des
-- lignes à traiter, ce sont des lignes à corriger. Les mélanger donnerait un
-- compteur de travail restant faux.
--
-- `montant_restant` utilisait déjà GREATEST(restant, 0) : les négatifs n'y
-- entraient pas. Ce choix devient explicite plutôt qu'heureux.
--
-- LE DROP EST OBLIGATOIRE, et ce n'est pas une précaution. Postgres refuse
-- `CREATE OR REPLACE` dès qu'on touche au type de retour d'une fonction, et on
-- lui ajoute ici une colonne (`nb_sur_affectees`) :
--
--     42P13: cannot change return type of existing function
--
-- Le DROP vit dans la même transaction que le CREATE : entre les deux, la
-- fonction n'existe pour personne d'autre, et si le CREATE échoue, le DROP est
-- annulé avec lui.
DROP FUNCTION IF EXISTS fn_kpis_lignes_bancaires(date, date);

CREATE OR REPLACE FUNCTION fn_kpis_lignes_bancaires(
  p_date_debut date DEFAULT NULL,
  p_date_fin   date DEFAULT NULL
)
RETURNS TABLE (
  nb_lignes_global  bigint,
  nb_non_lettres    bigint,
  nb_en_attente_411 bigint,
  montant_restant   numeric,
  nb_sur_affectees  bigint
)
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path = public
AS $$
  SELECT
    COUNT(*) FILTER (WHERE statut_lettrage <> 'debit')                      AS nb_lignes_global,
    COUNT(*) FILTER (WHERE statut_lettrage IN ('non_lettre', 'partiel'))    AS nb_non_lettres,
    COUNT(*) FILTER (WHERE statut_lettrage = 'en_attente_411')              AS nb_en_attente_411,
    COALESCE(
      SUM(GREATEST(restant, 0)) FILTER (WHERE statut_lettrage NOT IN ('debit', 'en_attente_411')),
      0
    )::numeric                                                              AS montant_restant,
    COUNT(*) FILTER (WHERE statut_lettrage = 'sur_affecte')                 AS nb_sur_affectees
  FROM v_lignes_bancaires_avec_statut
  WHERE (p_date_debut IS NULL OR date_operation >= p_date_debut)
    AND (p_date_fin   IS NULL OR date_operation <= p_date_fin);
$$;

-- ═══════════════════════════════════════════════════════════════════════════
--  3. fn_anomalies_lettrage() — le voyant qui manquait
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Deux anomalies, deux natures différentes, jamais comptées nulle part :
--
--   lignes sur-affectées  on a distribué plus d'argent qu'il n'en est entré
--   factures en trop-perçu  on a encaissé plus que ce qui était dû
--
-- LE PIÈGE DU TROP-PERÇU. Un avoir a lui aussi un reste_du négatif, et c'est
-- normal : c'est une dette envers le client. Un compte client 411_ aussi,
-- quand il porte un crédit en attente d'affectation. Seul le signe du
-- montant TTC les sépare :
--
--     montant_ttc < 0   avoir            normal
--     montant_ttc = 0   compte client    normal
--     montant_ttc > 0   TROP-PERÇU       anomalie
--
-- Vérifié sur l'organisation de démo : 72 avoirs, 1 compte client, et les
-- seuls trop-perçus étaient ceux créés pendant le test.
CREATE OR REPLACE FUNCTION fn_anomalies_lettrage()
RETURNS TABLE (
  nb_lignes_sur_affectees  bigint,
  montant_sur_affecte      numeric,
  nb_factures_trop_percues bigint,
  montant_trop_percu       numeric
)
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path = public
AS $$
  SELECT
    (SELECT COUNT(*)                        FROM v_lignes_bancaires_avec_statut
      WHERE statut_lettrage = 'sur_affecte'),
    (SELECT COALESCE(ABS(SUM(restant)), 0)::numeric FROM v_lignes_bancaires_avec_statut
      WHERE statut_lettrage = 'sur_affecte'),
    (SELECT COUNT(*)                        FROM factures
      WHERE organisation_id = get_my_organisation_id()
        AND reste_du   < -0.005
        AND montant_ttc >  0),
    (SELECT COALESCE(ABS(SUM(reste_du)), 0)::numeric FROM factures
      WHERE organisation_id = get_my_organisation_id()
        AND reste_du   < -0.005
        AND montant_ttc >  0);
$$;

COMMENT ON FUNCTION fn_anomalies_lettrage() IS
  'Compte les deux anomalies de lettrage invisibles avant le 2026-12-12 : '
  'lignes bancaires sur-affectees et factures en trop-percu. Les avoirs '
  '(montant_ttc < 0) et les comptes clients (= 0) sont exclus. Voir migration 201.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- À jouer sous l'identité d'un utilisateur réel — dans l'éditeur SQL vous êtes
-- `postgres`, pour qui get_my_organisation_id() vaut NULL.
--
--   BEGIN;
--   SELECT set_config('request.jwt.claims', json_build_object('sub', u.id)::text, true)
--   FROM utilisateurs u LIMIT 1;
--
--   -- 1. Les sur-affectées ne se cachent plus dans 'partiel'
--   SELECT statut_lettrage, COUNT(*)
--   FROM   v_lignes_bancaires_avec_statut GROUP BY 1 ORDER BY 2 DESC;
--
--   -- 2. Le voyant
--   SELECT * FROM fn_anomalies_lettrage();
--
--   -- 3. Les compteurs de l'ecran
--   SELECT * FROM fn_kpis_lignes_bancaires();
--   ROLLBACK;
--
-- Attendu sur l'organisation de demo, qui porte une ligne sur-affectee de
-- 500 € et deux factures en trop-percu creees pendant le test du 12/12 :
--
--   statut 'sur_affecte'        1
--   nb_lignes_sur_affectees     1      montant_sur_affecte    500
--   nb_factures_trop_percues    2      montant_trop_percu     900
--
-- Si nb_lignes_sur_affectees vaut 0 alors qu'une ligne porte un restant
-- negatif, le CASE n'a pas ete repris dans le bon ordre.
