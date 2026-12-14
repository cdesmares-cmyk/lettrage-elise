-- Migration 220 : la synchro récupère aussi le lien du PDF
--
-- ─── CE QU'ON JETAIT ───────────────────────────────────────────────────────
--
-- Chaque facture renvoyée par l'API Axonaut porte son `public_path` — le lien
-- vers le PDF. Vérifié : 500 sur 500, il est toujours là.
--
-- La synchro le lisait à chaque passage et le jetait. Résultat, mesuré après
-- la première écriture réelle :
--
--     52 factures entrées par la synchro  ->  0 avec lien PDF
--
-- Clément l'a vu le soir même : « on importe les factures mais quid du public
-- path ? ». C'est une évidence manquée — le lien était dans la réponse, à
-- portée de main, pour zéro appel supplémentaire.
--
-- ─── CE QUE ÇA CHANGE POUR axonaut-pdf-import ──────────────────────────────
--
--     avant   toute nouvelle facture attendait un passage de pdf-import
--     apres   elle arrive avec son lien, des la synchro
--
-- axonaut-pdf-import garde un rôle, mais un seul : rattraper l'historique.
-- Melèze compte 12 940 factures sans lien PDF, presque toutes anciennes —
-- depuis octobre 2026, 3 360 sur 3 473 en ont un.
--
-- ─── POURQUOI ON N'ÉCRASE JAMAIS PAR DU VIDE ───────────────────────────────
--
-- `coalesce(nouveau, ancien)` : si Axonaut ne renvoie pas de lien pour une
-- facture — cas jamais observé, mais rien ne le garantit — on garde celui
-- qu'on a. Perdre un lien existant parce qu'une réponse est incomplète serait
-- une régression silencieuse, et personne ne s'en apercevrait avant d'essayer
-- d'ouvrir le PDF depuis une relance.
--
-- ─── LES 52 DÉJÀ ENTRÉES NE SERONT PAS RATTRAPÉES PAR CETTE MIGRATION ──────
--
-- Le marque-page a avancé au 14/12 18:37 : ces factures ne repasseront dans la
-- synchro que si elles bougent à nouveau chez Axonaut. Leur lien viendra du
-- prochain passage d'axonaut-pdf-import, prévu le 19/12.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Réexécuter la migration 219, qui ne cite pas axonaut_pdf_url. Les liens
--   déjà écrits restent — ce sont des données justes.

BEGIN;

CREATE OR REPLACE FUNCTION appliquer_sync_factures_axonaut(
  p_factures jsonb,
  p_org_id   uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clients_crees  int := 0;
  v_creees         int := 0;
  v_modifiees      int := 0;
BEGIN
  CREATE TEMP TABLE _entrantes ON COMMIT DROP AS
  SELECT  btrim(e->>'numero')                      AS numero_piece,
          btrim(e->>'code_dso')                    AS code_client,
          nullif(btrim(coalesce(e->>'nom_client','')), '') AS nom_client,
          (e->>'date')::date                       AS date_emission,
          (e->>'date_echeance')::date              AS date_echeance,
          (e->>'montant_ht')::numeric              AS montant_ht,
          (e->>'montant_ttc')::numeric             AS montant_ttc,
          (e->>'est_avoir')::boolean               AS est_avoir,
          nullif(btrim(coalesce(e->>'pdf_url','')), '') AS pdf_url,
          CASE WHEN btrim(coalesce(e->>'siret','')) IN ('', '11111111111111')
               THEN NULL ELSE btrim(e->>'siret') END AS siret
  FROM    jsonb_array_elements(p_factures) AS e
  WHERE   btrim(coalesce(e->>'numero','')) <> ''
    AND   btrim(coalesce(e->>'code_dso','')) <> '';

  -- ── 1. Les clients qui n'existent pas encore ────────────────────────────
  WITH nouveaux AS (
    INSERT INTO clients (organisation_id, code_dso, nom, siret)
    SELECT DISTINCT ON (t.code_client)
           p_org_id, t.code_client,
           coalesce(t.nom_client, t.code_client),
           t.siret
    FROM   _entrantes t
    WHERE  NOT EXISTS (SELECT 1 FROM clients c
                       WHERE c.organisation_id = p_org_id AND c.code_dso = t.code_client)
    ORDER  BY t.code_client, t.nom_client NULLS LAST
    ON CONFLICT (organisation_id, code_dso) DO NOTHING
    RETURNING code_dso, nom, siret
  ), trace AS (
    INSERT INTO axonaut_sync_journal (organisation_id, action, code_client, apres)
    SELECT p_org_id, 'client_cree', n.code_dso,
           jsonb_build_object('nom', n.nom, 'siret', n.siret)
    FROM   nouveaux n
    RETURNING 1
  )
  SELECT count(*) INTO v_clients_crees FROM trace;

  -- ── 2. Photo de l'existant, AVANT d'ecrire ──────────────────────────────
  CREATE TEMP TABLE _avant ON COMMIT DROP AS
  SELECT f.numero_piece, f.montant_ht, f.montant_ttc, f.reste_du, f.axonaut_pdf_url,
         f.date_emission, f.date_echeance, f.code_client, f.nom_client, f.est_avoir
  FROM   factures f
  JOIN   _entrantes t ON t.numero_piece = f.numero_piece
  WHERE  f.organisation_id = p_org_id;

  -- ── 3. Les creations ────────────────────────────────────────────────────
  WITH ajoutees AS (
    INSERT INTO factures (organisation_id, numero_piece, code_client, nom_client,
                          date_emission, date_echeance, montant_ht, montant_ttc,
                          est_avoir, axonaut_pdf_url, source)
    SELECT p_org_id, t.numero_piece, t.code_client, t.nom_client,
           t.date_emission, t.date_echeance, t.montant_ht, t.montant_ttc,
           t.est_avoir, t.pdf_url, 'axonaut'
    FROM   _entrantes t
    WHERE  NOT EXISTS (SELECT 1 FROM _avant a WHERE a.numero_piece = t.numero_piece)
    ON CONFLICT (organisation_id, numero_piece) DO NOTHING
    RETURNING numero_piece, code_client, montant_ttc, montant_ht, date_emission, axonaut_pdf_url
  ), trace AS (
    INSERT INTO axonaut_sync_journal (organisation_id, action, numero_piece, code_client, apres)
    SELECT p_org_id, 'facture_creee', a.numero_piece, a.code_client,
           jsonb_build_object('montant_ttc', a.montant_ttc, 'montant_ht', a.montant_ht,
                              'date_emission', a.date_emission,
                              'pdf', a.axonaut_pdf_url IS NOT NULL)
    FROM   ajoutees a
    RETURNING 1
  )
  SELECT count(*) INTO v_creees FROM trace;

  -- ── 4. Les mises a jour ─────────────────────────────────────────────────
  --
  -- NOUVEAU : axonaut_pdf_url, avec coalesce pour ne JAMAIS effacer un lien
  -- existant si Axonaut n'en renvoie pas.
  --
  -- Le lien entre aussi dans le test de changement : une facture dont seul le
  -- PDF apparait sera donc mise a jour, ce qui rattrape les pieces entrees
  -- avant cette migration si elles repassent un jour.
  --
  -- reste_du suit toujours le DELTA du montant. statut_facture et commentaire
  -- ne figurent nulle part.
  WITH majs AS (
    UPDATE factures f
    SET    montant_ht      = t.montant_ht,
           montant_ttc     = t.montant_ttc,
           reste_du        = coalesce(f.reste_du, 0)
                             + (coalesce(t.montant_ttc, 0) - coalesce(a.montant_ttc, 0)),
           date_emission   = t.date_emission,
           date_echeance   = t.date_echeance,
           code_client     = t.code_client,
           nom_client      = coalesce(t.nom_client, f.nom_client),
           est_avoir       = t.est_avoir,
           axonaut_pdf_url = coalesce(t.pdf_url, f.axonaut_pdf_url),
           updated_at      = now()
    FROM   _entrantes t, _avant a
    WHERE  f.organisation_id = p_org_id
      AND  f.numero_piece    = t.numero_piece
      AND  a.numero_piece    = t.numero_piece
      AND  ( a.montant_ht      IS DISTINCT FROM t.montant_ht
          OR a.montant_ttc     IS DISTINCT FROM t.montant_ttc
          OR a.date_emission   IS DISTINCT FROM t.date_emission
          OR a.date_echeance   IS DISTINCT FROM t.date_echeance
          OR a.code_client     IS DISTINCT FROM t.code_client
          OR a.est_avoir       IS DISTINCT FROM t.est_avoir
          OR (t.pdf_url IS NOT NULL AND a.axonaut_pdf_url IS DISTINCT FROM t.pdf_url) )
    RETURNING f.numero_piece, f.code_client, f.reste_du, f.axonaut_pdf_url
  ), trace AS (
    INSERT INTO axonaut_sync_journal (organisation_id, action, numero_piece, code_client, avant, apres)
    SELECT p_org_id, 'facture_modifiee', m.numero_piece, m.code_client,
           jsonb_build_object('montant_ht', a.montant_ht, 'montant_ttc', a.montant_ttc,
                              'reste_du', a.reste_du,
                              'date_emission', a.date_emission, 'date_echeance', a.date_echeance,
                              'code_client', a.code_client, 'est_avoir', a.est_avoir,
                              'pdf', a.axonaut_pdf_url IS NOT NULL),
           jsonb_build_object('montant_ht', t.montant_ht, 'montant_ttc', t.montant_ttc,
                              'reste_du', m.reste_du,
                              'date_emission', t.date_emission, 'date_echeance', t.date_echeance,
                              'code_client', t.code_client, 'est_avoir', t.est_avoir,
                              'pdf', m.axonaut_pdf_url IS NOT NULL)
    FROM   majs m
    JOIN   _avant a     ON a.numero_piece = m.numero_piece
    JOIN   _entrantes t ON t.numero_piece = m.numero_piece
    RETURNING 1
  )
  SELECT count(*) INTO v_modifiees FROM trace;

  RETURN jsonb_build_object(
    'clients_crees',     v_clients_crees,
    'factures_creees',   v_creees,
    'factures_modifiees',v_modifiees
  );
END;
$$;

COMMENT ON FUNCTION appliquer_sync_factures_axonaut(jsonb, uuid) IS
  'Ecrit un lot de factures Axonaut dans Ockham, en une transaction, et '
  'journalise chaque geste. Recupere le lien PDF au passage, sans jamais '
  'effacer un lien existant. reste_du SUIT la variation du montant (delta). '
  'Ne touche jamais a statut_facture ni commentaire. '
  'Voir migrations 216, 219 et 220.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① CREATION : le lien arrive avec la facture.
--
--   BEGIN;
--   SELECT appliquer_sync_factures_axonaut(jsonb_build_array(jsonb_build_object(
--     'numero','ZZ-P1','code_dso','ZZ00000','montant_ttc',100,'montant_ht',80,
--     'est_avoir',false,'date','2026-01-01','date_echeance','2026-02-01',
--     'pdf_url','https://axonaut.com/public/invoice/pdf/TEST')),
--     (SELECT id FROM organisations WHERE code_org='C-000003'));
--   SELECT numero_piece, axonaut_pdf_url FROM factures WHERE numero_piece='ZZ-P1';
--   ROLLBACK;
--
-- ② MISE A JOUR : un lien absent chez Axonaut n'efface PAS celui qu'on a.
--    C'est le controle qui compte.
--
--   BEGIN;
--   INSERT INTO factures (organisation_id, numero_piece, code_client, montant_ttc,
--                         montant_ht, date_emission, axonaut_pdf_url, source)
--   SELECT id, 'ZZ-P2', 'ZZ00000', 100, 80, '2026-01-01',
--          'https://axonaut.com/public/invoice/pdf/EXISTANT', 'axonaut'
--   FROM   organisations WHERE code_org='C-000003';
--
--   SELECT appliquer_sync_factures_axonaut(jsonb_build_array(jsonb_build_object(
--     'numero','ZZ-P2','code_dso','ZZ00000','montant_ttc',150,'montant_ht',125,
--     'est_avoir',false,'date','2026-01-01','date_echeance','2026-02-01')),
--     (SELECT id FROM organisations WHERE code_org='C-000003'));
--
--   SELECT numero_piece, montant_ttc, axonaut_pdf_url AS doit_finir_par_EXISTANT
--   FROM   factures WHERE numero_piece='ZZ-P2';
--   ROLLBACK;
--
-- ③ APRES UN VRAI PASSAGE : les nouvelles factures arrivent avec leur lien.
--
--   SELECT count(*) AS creees_ce_jour,
--          count(axonaut_pdf_url) AS avec_lien
--   FROM   factures f JOIN organisations o ON o.id = f.organisation_id
--   WHERE  o.code_org = 'C-000003' AND f.source = 'axonaut'
--     AND  f.created_at >= current_date;
