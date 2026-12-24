-- Migration 225 : la vue des factures expose enfin date_reglement
--
-- ─── POURQUOI CETTE MIGRATION EXISTE ───────────────────────────────────────
--
-- La 224 a ajouté `date_reglement` à la table `factures`. Je l'ai aussitôt
-- demandée dans trois requêtes de l'application — et j'ai casse le chargement
-- des factures réglées pendant une heure.
--
-- La raison : `v_factures_avec_reste_du` a une LISTE DE COLONNES EXPLICITE.
-- Ajouter un champ à la table sous-jacente ne l'y expose pas. PostgREST
-- renvoyait une erreur, et les trois chargeurs — bouton « Charger N factures
-- réglées », rafraîchissement après compensation, payées du récap flottant —
-- font tous `if (!error)`. Ils sautaient donc tout EN SILENCE : le clic
-- partait, rien ne se passait, aucun message.
--
-- ─── LA DÉFINITION EST REPRISE DE LA BASE, PAS D'UNE MIGRATION ─────────────
--
-- Relevée le 2026-12-24 par `pg_get_viewdef('v_factures_avec_reste_du')`,
-- et non recopiée depuis la migration 020. Les deux se trouvent identiques —
-- aucune retouche manuelle n'avait eu lieu — mais ce projet modifie parfois
-- la base directement dans l'éditeur SQL, et une vue recréée depuis un
-- fichier périmé effacerait ces retouches sans prévenir.
--
-- ─── LA COLONNE EST AJOUTÉE EN FIN DE LISTE, ET C'EST OBLIGATOIRE ──────────
--
-- `CREATE OR REPLACE VIEW` accepte d'AJOUTER des colonnes à la fin. Il refuse
-- d'en retirer, d'en renommer, d'en changer le type ou l'ordre :
--
--     42P16: cannot change name of view column "statut_paiement" to ...
--
-- Les quinze colonnes existantes sont donc reprises dans leur ordre exact, et
-- `date_reglement` arrive après `statut_paiement`.
--
-- `security_invoker` est redéclaré : une vue recréée ne conserve pas
-- forcément ses options, et sans lui la vue s'exécuterait avec les droits de
-- son propriétaire — l'isolation par organisation sauterait.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Rejouer la définition ci-dessous sans la ligne `f.date_reglement`.
--   Un DROP serait a éviter : une quinzaine d'écrans lisent cette vue.

BEGIN;

CREATE OR REPLACE VIEW v_factures_avec_reste_du
WITH (security_invoker = true)
AS
SELECT
  f.numero_piece,
  f.code_client,
  f.nom_client,
  f.date_emission,
  f.date_echeance,
  f.montant_ht,
  f.montant_ttc,
  f.est_avoir,
  f.est_provisionnee,
  f.statut_facture,
  f.commentaire,
  f.organisation_id,
  f.axonaut_pdf_url,
  f.montant_ttc - f.reste_du AS montant_lettre,
  f.reste_du,
  CASE
    WHEN f.est_avoir                                                                  THEN 'avoir'::text
    WHEN (f.montant_ttc - f.reste_du) = 0::numeric                                    THEN 'impaye'::text
    WHEN (f.montant_ttc - f.reste_du) > f.montant_ttc AND f.montant_ttc > 0::numeric  THEN 'sur-lettre'::text
    WHEN (f.montant_ttc - f.reste_du) >= f.montant_ttc AND f.montant_ttc > 0::numeric THEN 'paye'::text
    ELSE 'partiel'::text
  END AS statut_paiement,
  -- LA SEULE NOUVEAUTÉ. Tout ce qui précède est repris à l'identique.
  f.date_reglement
FROM factures f;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 1. La colonne est bien servie par la vue, et elle porte les dates posées
--    par la 224.
--
--   SELECT count(*)                                            AS lignes,
--          count(date_reglement)                               AS avec_date,
--          min(date_reglement)                                 AS plus_ancienne,
--          max(date_reglement)                                 AS plus_recente
--   FROM   v_factures_avec_reste_du;
--
--   ATTENDU sur SAS MELEZE : environ 52 670 dates.
--
-- 2. RIEN N'A BOUGE AILLEURS. Les quinze colonnes d'avant doivent repondre
--    exactement comme avant — c'est le vrai risque d'une vue recreee.
--
--   SELECT count(*) AS factures_actives
--   FROM   v_factures_avec_reste_du
--   WHERE  (reste_du > 0.005 OR reste_du < -0.005)
--     AND  numero_piece <> '411_ATTENTE';
--
--   A comparer au meme compte avant la migration. Tout ecart signale une
--   reprise fautive de la definition.
--
-- 3. L'isolation tient toujours : depuis l'application, un utilisateur ne
--    doit voir que les factures de son organisation. `security_invoker` est
--    ce qui le garantit, et c'est l'option qu'une recreation perd le plus
--    facilement.
