-- Migration 219 : le reste dû suit la variation du montant
--
-- ─── LE CAS QUI A RÉVÉLÉ LE MANQUE ─────────────────────────────────────────
--
-- Chez Melèze, une facture erronée n'est pas supprimée : elle est passée à 0 €
-- chez Axonaut. C'est leur façon d'annuler, et elle est plus sûre qu'une
-- suppression — une mise à zéro remonte par l'API, une suppression disparaît
-- sans trace.
--
-- Mais la migration 216 ne touchait jamais `reste_du`. Une facture annulée
-- serait donc passée à 0 € en gardant son reste dû :
--
--     montant_ttc  500 -> 0
--     reste_du     500 -> 500     la facture ne vaut rien et doit 500 €
--
-- Elle serait restée dans les encours, et une relance aurait pu partir dessus.
--
-- ─── POURQUOI PAS « reste_du = montant_ttc - lettrages » ───────────────────
--
-- C'était la formulation évidente, et la mesure l'a écartée. Sur les 62 756
-- factures de Melèze :
--
--     invariant respecte : 59 183
--     ecart              :  3 573  (5,69 %), TOUTES de source 'excel'
--
--     2026051148   ttc = 1 241,30   lettrages = 0   reste_du = 0
--     2026040574   ttc =   114,41   lettrages = 0   reste_du = 0
--
-- Des factures avec un montant, aucun lettrage, et un reste dû à zéro. Elles
-- viennent de l'import initial, qui écrit `reste_du` directement depuis le
-- solde fourni par l'ERP (useImportFactures). C'est la reprise de
-- l'historique : ces factures ont été réglées avant d'entrer dans Ockham, ou
-- hors du circuit de lettrage.
--
-- Recalculer dans l'absolu aurait rendu ces 3 573 factures impayées d'un coup,
-- donc relançables. C'est exactement le sinistre du 7 décembre, reproduit par
-- une règle qui paraissait saine.
--
-- ─── CE QU'ON FAIT À LA PLACE : LE DELTA ───────────────────────────────────
--
--     nouveau_reste_du = ancien_reste_du + (nouveau_ttc - ancien_ttc)
--
--     non lettree, annulee     ttc 500 -> 0     reste 500 -> 0
--     lettree 300, annulee     ttc 500 -> 0     reste 200 -> -300
--     soldee par import        ttc 1241 -> 1300 reste   0 -> 59
--     lettree 300, rehaussee   ttc 500 -> 600   reste 200 -> 300
--
-- Le delta ne présume pas D'OÙ vient ce qui a été affecté — lettrage Ockham,
-- règlement constaté par l'ERP, acompte. Il ne touche qu'à ce qui change.
--
-- Quand l'invariant est respecté, il donne exactement le même résultat que le
-- recalcul absolu. Il est donc strictement plus sûr, jamais moins juste.
--
-- ─── LE SUR-LETTRAGE DEVIENT VISIBLE, ET C'EST VOULU ───────────────────────
--
-- Une facture annulée alors qu'un règlement y était rattaché donne un reste dû
-- NÉGATIF. Ce n'est pas une anomalie de calcul, c'est le signalement :
-- `fn_anomalies_lettrage` (migration 201) compte déjà les `reste_du < 0` et
-- les remonte dans l'onglet Anomalies.
--
-- On n'invente donc aucun mécanisme d'alerte : le cas se range tout seul là où
-- un comptable va déjà regarder.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Réexécuter le bloc « 4. L'ÉCRITURE » de la migration 216, qui ne cite pas
--   reste_du. Les restes dus déjà ajustés ne reviendront pas en arrière — le
--   journal dit lesquels, avec l'avant et l'après.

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
  --
  -- `reste_du` y entre desormais : il est a la fois la base du calcul du delta
  -- et ce qu'on journalise comme valeur d'avant.
  CREATE TEMP TABLE _avant ON COMMIT DROP AS
  SELECT f.numero_piece, f.montant_ht, f.montant_ttc, f.reste_du,
         f.date_emission, f.date_echeance, f.code_client, f.nom_client, f.est_avoir
  FROM   factures f
  JOIN   _entrantes t ON t.numero_piece = f.numero_piece
  WHERE  f.organisation_id = p_org_id;

  -- ── 3. Les creations ────────────────────────────────────────────────────
  --
  -- reste_du n'est toujours PAS cite : trg_init_reste_du_facture le pose a
  -- montant_ttc. Une facture qui naît a 0 € naît donc soldee, ce qui est juste.
  WITH ajoutees AS (
    INSERT INTO factures (organisation_id, numero_piece, code_client, nom_client,
                          date_emission, date_echeance, montant_ht, montant_ttc,
                          est_avoir, source)
    SELECT p_org_id, t.numero_piece, t.code_client, t.nom_client,
           t.date_emission, t.date_echeance, t.montant_ht, t.montant_ttc,
           t.est_avoir, 'axonaut'
    FROM   _entrantes t
    WHERE  NOT EXISTS (SELECT 1 FROM _avant a WHERE a.numero_piece = t.numero_piece)
    ON CONFLICT (organisation_id, numero_piece) DO NOTHING
    RETURNING numero_piece, code_client, montant_ttc, montant_ht, date_emission
  ), trace AS (
    INSERT INTO axonaut_sync_journal (organisation_id, action, numero_piece, code_client, apres)
    SELECT p_org_id, 'facture_creee', a.numero_piece, a.code_client,
           jsonb_build_object('montant_ttc', a.montant_ttc, 'montant_ht', a.montant_ht,
                              'date_emission', a.date_emission)
    FROM   ajoutees a
    RETURNING 1
  )
  SELECT count(*) INTO v_creees FROM trace;

  -- ── 4. Les mises a jour ─────────────────────────────────────────────────
  --
  -- LA SEULE NOUVEAUTE DE CETTE MIGRATION est la ligne reste_du ci-dessous.
  --
  -- Elle ne recalcule pas : elle REPERCUTE la variation du montant. Si le TTC
  -- ne bouge pas, le delta vaut zero et le reste du ne bouge pas non plus —
  -- une correction de date ou de HT n'a donc aucun effet sur lui.
  --
  -- statut_facture et commentaire ne figurent toujours NULLE PART ici.
  WITH majs AS (
    UPDATE factures f
    SET    montant_ht    = t.montant_ht,
           montant_ttc   = t.montant_ttc,
           reste_du      = coalesce(f.reste_du, 0)
                           + (coalesce(t.montant_ttc, 0) - coalesce(a.montant_ttc, 0)),
           date_emission = t.date_emission,
           date_echeance = t.date_echeance,
           code_client   = t.code_client,
           nom_client    = coalesce(t.nom_client, f.nom_client),
           est_avoir     = t.est_avoir,
           updated_at    = now()
    FROM   _entrantes t, _avant a
    WHERE  f.organisation_id = p_org_id
      AND  f.numero_piece    = t.numero_piece
      AND  a.numero_piece    = t.numero_piece
      AND  ( a.montant_ht    IS DISTINCT FROM t.montant_ht
          OR a.montant_ttc   IS DISTINCT FROM t.montant_ttc
          OR a.date_emission IS DISTINCT FROM t.date_emission
          OR a.date_echeance IS DISTINCT FROM t.date_echeance
          OR a.code_client   IS DISTINCT FROM t.code_client
          OR a.est_avoir     IS DISTINCT FROM t.est_avoir )
    RETURNING f.numero_piece, f.code_client, f.reste_du
  ), trace AS (
    INSERT INTO axonaut_sync_journal (organisation_id, action, numero_piece, code_client, avant, apres)
    SELECT p_org_id, 'facture_modifiee', m.numero_piece, m.code_client,
           jsonb_build_object('montant_ht', a.montant_ht, 'montant_ttc', a.montant_ttc,
                              'reste_du', a.reste_du,
                              'date_emission', a.date_emission, 'date_echeance', a.date_echeance,
                              'code_client', a.code_client, 'est_avoir', a.est_avoir),
           jsonb_build_object('montant_ht', t.montant_ht, 'montant_ttc', t.montant_ttc,
                              'reste_du', m.reste_du,
                              'date_emission', t.date_emission, 'date_echeance', t.date_echeance,
                              'code_client', t.code_client, 'est_avoir', t.est_avoir)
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
  'journalise chaque geste. reste_du SUIT la variation du montant (delta), il '
  'n''est jamais recalcule depuis les lettrages — 3 573 factures de reprise '
  'ont un solde sans lettrage. Ne touche jamais a statut_facture ni '
  'commentaire. Voir migrations 216 et 219.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Les quatre cas du tableau, sur une facture jetable. Chaque bloc se termine
-- par ROLLBACK : rien n'est conserve.
--
-- ① ANNULATION D'UNE FACTURE NON LETTREE -> reste du a 0
--
--   BEGIN;
--   INSERT INTO factures (organisation_id, numero_piece, code_client, montant_ttc, montant_ht, date_emission, source)
--   SELECT id, 'ZZ-D1', 'ZZ00000', 500, 400, '2026-01-01', 'axonaut' FROM organisations WHERE code_org='C-000003';
--   SELECT appliquer_sync_factures_axonaut(jsonb_build_array(jsonb_build_object(
--     'numero','ZZ-D1','code_dso','ZZ00000','montant_ttc',0,'montant_ht',0,
--     'est_avoir',false,'date','2026-01-01','date_echeance','2026-02-01')),
--     (SELECT id FROM organisations WHERE code_org='C-000003'));
--   SELECT numero_piece, montant_ttc, reste_du AS doit_valoir_0 FROM factures WHERE numero_piece='ZZ-D1';
--   ROLLBACK;
--
-- ② ANNULATION D'UNE FACTURE PARTIELLEMENT LETTREE -> sur-lettrage negatif
--
--   BEGIN;
--   INSERT INTO factures (organisation_id, numero_piece, code_client, montant_ttc, montant_ht, reste_du, date_emission, source)
--   SELECT id, 'ZZ-D2', 'ZZ00000', 500, 400, 200, '2026-01-01', 'axonaut' FROM organisations WHERE code_org='C-000003';
--   SELECT appliquer_sync_factures_axonaut(jsonb_build_array(jsonb_build_object(
--     'numero','ZZ-D2','code_dso','ZZ00000','montant_ttc',0,'montant_ht',0,
--     'est_avoir',false,'date','2026-01-01','date_echeance','2026-02-01')),
--     (SELECT id FROM organisations WHERE code_org='C-000003'));
--   SELECT numero_piece, montant_ttc, reste_du AS doit_valoir_moins_300 FROM factures WHERE numero_piece='ZZ-D2';
--   ROLLBACK;
--
-- ③ FACTURE DE REPRISE, SOLDEE SANS LETTRAGE, DONT LE MONTANT MONTE
--    C'est le cas que le recalcul absolu aurait casse : reste du 0 -> 59, et
--    non 0 -> 1300.
--
--   BEGIN;
--   INSERT INTO factures (organisation_id, numero_piece, code_client, montant_ttc, montant_ht, reste_du, date_emission, source)
--   SELECT id, 'ZZ-D3', 'ZZ00000', 1241, 1034, 0, '2026-01-01', 'excel' FROM organisations WHERE code_org='C-000003';
--   SELECT appliquer_sync_factures_axonaut(jsonb_build_array(jsonb_build_object(
--     'numero','ZZ-D3','code_dso','ZZ00000','montant_ttc',1300,'montant_ht',1083,
--     'est_avoir',false,'date','2026-01-01','date_echeance','2026-02-01')),
--     (SELECT id FROM organisations WHERE code_org='C-000003'));
--   SELECT numero_piece, montant_ttc, reste_du AS doit_valoir_59 FROM factures WHERE numero_piece='ZZ-D3';
--   ROLLBACK;
--
-- ④ UNE CORRECTION DE DATE SEULE NE TOUCHE PAS AU RESTE DU
--
--   BEGIN;
--   INSERT INTO factures (organisation_id, numero_piece, code_client, montant_ttc, montant_ht, reste_du, date_emission, source)
--   SELECT id, 'ZZ-D4', 'ZZ00000', 500, 400, 200, '2026-01-01', 'axonaut' FROM organisations WHERE code_org='C-000003';
--   SELECT appliquer_sync_factures_axonaut(jsonb_build_array(jsonb_build_object(
--     'numero','ZZ-D4','code_dso','ZZ00000','montant_ttc',500,'montant_ht',400,
--     'est_avoir',false,'date','2026-03-03','date_echeance','2026-04-03')),
--     (SELECT id FROM organisations WHERE code_org='C-000003'));
--   SELECT numero_piece, date_emission, reste_du AS doit_rester_200 FROM factures WHERE numero_piece='ZZ-D4';
--   ROLLBACK;
