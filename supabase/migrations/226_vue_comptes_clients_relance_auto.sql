-- Migration 226 : la vue des comptes clients expose relance_auto_active
--
-- ─── POURQUOI ──────────────────────────────────────────────────────────────
--
-- Le filtre « Mode de relance » de l'onglet Compte client gagne un état
-- « Auto » : voir d'un coup d'œil quels comptes sont réellement inscrits au
-- robot de relance. La colonne existe sur `clients` depuis la migration 077,
-- mais `v_comptes_clients` ne l'a jamais servie, et c'est cette vue que
-- l'application charge au démarrage.
--
-- ─── PAS DE RISQUE DE L'INCIDENT DU 24/12 ──────────────────────────────────
--
-- La migration 225 avait cassé trois écrans parce que l'application demandait
-- une colonne absente d'une vue à liste explicite, et que PostgREST rejetait
-- la requête entière. Ici le front fait `select('*')` : tant que cette
-- migration n'est pas passée, le champ arrive simplement `undefined` et le
-- filtre « Auto » ne retient personne. Rien ne casse, mais le filtre ne sert
-- à rien — c'est donc bien à jouer AVANT de déployer le front.
--
-- ─── LA DÉFINITION EST RELEVÉE DANS LA BASE, PAS RECOPIÉE ──────────────────
--
-- Comme pour la 225 : ce projet modifie parfois les vues directement dans
-- l'éditeur SQL, et une vue recréée depuis un fichier périmé effacerait ces
-- retouches sans prévenir. Avant de jouer ce script, vérifier que la
-- définition ci-dessous correspond bien à :
--
--   SELECT pg_get_viewdef('v_comptes_clients'::regclass, true);
--
-- Elle est reprise de la migration 222, la dernière à avoir recréé la vue.
--
-- ─── LA COLONNE VA EN FIN DE LISTE, ET C'EST OBLIGATOIRE ───────────────────
--
-- `CREATE OR REPLACE VIEW` accepte d'ajouter des colonnes à la fin. Il refuse
-- d'en retirer, d'en renommer, d'en changer le type ou l'ordre. Les dix-neuf
-- colonnes existantes sont donc reprises dans leur ordre exact, et
-- `relance_auto_active` arrive après `responsable_relance_id`.
--
-- `security_invoker` est redéclaré : une vue recréée ne conserve pas
-- forcément ses options, et sans lui l'isolation par organisation sauterait.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Rejouer la définition de la migration 222 telle quelle.
--   Un DROP serait à éviter : une quinzaine d'écrans lisent cette vue.

BEGIN;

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
  c.responsable_relance_id,
  -- Migration 226. Obligatoirement en fin de liste.
  c.relance_auto_active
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
  c.relance_bloquee_par, c.responsable_relance_id, c.relance_auto_active;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 1. La colonne est servie, et elle compte le bon monde.
--
--   SELECT count(*)                                        AS clients,
--          count(*) FILTER (WHERE relance_auto_active)     AS en_auto,
--          count(*) FILTER (WHERE relance_auto_active
--                             AND relance_bloquee)         AS auto_mais_suspendus
--   FROM   v_comptes_clients;
--
--   `auto_mais_suspendus` doit rester petit : ce sont les comptes inscrits au
--   robot que la suspension empeche de partir. Ils apparaitront sous « Auto »
--   dans le filtre — la suspension est un veto, pas un debranchement — et
--   aussi sous « Suspendus ». Un nombre eleve signale des suspensions posees
--   sans couper l'auto.
--
-- 2. RIEN N'A BOUGE AILLEURS. Les dix-neuf colonnes d'avant doivent repondre
--    exactement comme avant — c'est le vrai risque d'une vue recreee.
--
--   SELECT count(*) AS clients, sum(encours_total) AS encours
--   FROM   v_comptes_clients;
--
--   A comparer au meme compte avant la migration.
--
-- 3. L'isolation tient toujours : depuis l'application, un utilisateur ne doit
--    voir que les clients de son organisation. C'est `security_invoker` qui le
--    garantit, et c'est l'option qu'une recreation perd le plus facilement.
