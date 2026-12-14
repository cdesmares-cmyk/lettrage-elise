-- Migration 216 : la synchro Axonaut écrit — et garde trace de ce qu'elle fait
--
-- ─── LOT 3 DU PROJET DE SYNCHRO AXONAUT ────────────────────────────────────
--
-- Les lots 1 et 2 ont posé le pont et le marque-page, en lecture seule. Ce lot
-- est le premier qui touche aux factures d'un client payant. Tout ce qui suit
-- est écrit avec ça en tête.
--
-- ─── CE QUE LA SYNCHRO A LE DROIT D'ÉCRIRE ─────────────────────────────────
--
-- Décidé avec Clément le 2026-12-14, et c'est la règle la plus importante du
-- fichier :
--
--     AXONAUT FAIT FOI        montant HT, montant TTC, dates, nom du client,
--                             est_avoir, rattachement au client
--
--     OCKHAM GARDE LA MAIN    reste_du, statut_facture, commentaire,
--                             et tout ce qui touche au lettrage
--
-- `reste_du` vient du lettrage, `statut_facture` d'une décision humaine
-- (« Dépréciée », « litige »). Axonaut n'en sait rien. Un upsert global, comme
-- celui d'odoo-sync, les écraserait au passage : une facture de 1 200 €
-- lettrée repasserait à 1 200 € impayés parce que quelqu'un a corrigé une
-- adresse chez Axonaut.
--
-- La base aide, et il faut le savoir : `trg_init_reste_du_facture` ne se
-- déclenche qu'à l'INSERT. À la création il calcule reste_du = montant_ttc,
-- à la mise à jour il ne fait rien. On lui laisse donc le premier geste, et on
-- ne cite jamais reste_du dans un UPDATE.
--
-- ─── POURQUOI UN JOURNAL ───────────────────────────────────────────────────
--
-- `cron_runs` ne garde qu'une phrase par passage. Pour pouvoir dire le matin
-- « voici les 52 factures entrées cette nuit », il faut l'avoir gardé ligne à
-- ligne. Sans ce journal, le premier mois de synchro ne laisserait aucune
-- trace exploitable — et c'est le genre de chose qu'on ne rattrape pas.
--
-- Il sert aussi à autre chose, moins visible mais plus utile : savoir ce qui a
-- changé la nuit où un chiffre devient faux.
--
-- ─── CE QUI EST CORRIGÉ AU PASSAGE ─────────────────────────────────────────
--
-- `armer_sync_factures_axonaut`, posée par la migration 215, est SECURITY
-- DEFINER sans contrôle d'appartenance. Exposée par PostgREST, n'importe quel
-- compte connecté pouvait armer la synchro de n'importe quelle organisation.
-- Sans effet tant que la synchro ne faisait que lire ; plus maintenant.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP FUNCTION IF EXISTS appliquer_sync_factures_axonaut(jsonb, uuid);
--   DROP TABLE IF EXISTS axonaut_sync_journal;
--   ALTER TABLE integrations DROP COLUMN IF EXISTS sync_factures_verrou_expire_le;
--
--   Les factures créées ou modifiées par la synchro restent : ce sont des
--   données comptables, pas des artefacts. Le journal dit lesquelles, et c'est
--   précisément pour ça qu'il existe.

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. LE JOURNAL
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS axonaut_sync_journal (
  id              bigserial   PRIMARY KEY,
  organisation_id uuid        NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  passage_le      timestamptz NOT NULL DEFAULT now(),

  action          text        NOT NULL
                  CHECK (action IN ('facture_creee', 'facture_modifiee', 'client_cree')),

  numero_piece    text,
  code_client     text,

  -- L'avant et l'apres, champ par champ, uniquement pour ce qui a bouge.
  -- jsonb plutot que des colonnes : les champs suivis peuvent evoluer, et une
  -- modification ne touche presque jamais les memes.
  avant           jsonb,
  apres           jsonb
);

-- Le chemin de lecture du digest matinal : « ce qui s'est passe cette nuit ».
CREATE INDEX IF NOT EXISTS idx_axonaut_journal_org_date
  ON axonaut_sync_journal (organisation_id, passage_le DESC);

-- Et celui de l'enquete : « qu'est-il arrive a cette facture ? »
CREATE INDEX IF NOT EXISTS idx_axonaut_journal_piece
  ON axonaut_sync_journal (organisation_id, numero_piece);

COMMENT ON TABLE axonaut_sync_journal IS
  'Trace ligne a ligne de ce que la synchro Axonaut a ecrit. Alimente le '
  'digest matinal et permet de savoir ce qui a change la nuit ou un chiffre '
  'devient faux. Voir migration 216.';

ALTER TABLE axonaut_sync_journal ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "axonaut_sync_journal_org_isolation" ON axonaut_sync_journal;
CREATE POLICY "axonaut_sync_journal_org_isolation" ON axonaut_sync_journal
  FOR ALL
  USING      (organisation_id = get_my_organisation_id())
  WITH CHECK (organisation_id = get_my_organisation_id());

-- ═══════════════════════════════════════════════════════════════════════════
--  2. LE VERROU ANTI-CONCURRENCE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Annonce au lot 2 : elle arrive maintenant, avec l'ecriture, parce qu'elle a
-- enfin un sens. Deux lectures ne se genent pas ; deux ecritures simultanees
-- journaliseraient deux fois la meme facture et avanceraient le marque-page de
-- travers.
--
-- Une date d'expiration plutot qu'un booleen : un passage qui plante sans
-- relacher le verrou bloquerait la synchro pour toujours. La, il se libere
-- seul.

ALTER TABLE integrations
  ADD COLUMN IF NOT EXISTS sync_factures_verrou_expire_le timestamptz;

COMMENT ON COLUMN integrations.sync_factures_verrou_expire_le IS
  'Verrou de la synchro des factures. Expire seul, pour qu''un passage qui '
  'plante ne bloque pas les suivants. Voir migration 216.';

-- ═══════════════════════════════════════════════════════════════════════════
--  3. LE CORRECTIF DE LA 215
-- ═══════════════════════════════════════════════════════════════════════════
--
-- On n'arme que dans son propre perimetre. `mon_perimetre_organisations()`
-- (migration 204) renvoie les organisations dont l'appelant est membre.
--
-- `auth.uid() IS NULL` laisse passer les appels par la cle de service : une
-- Edge Function n'a pas d'utilisateur derriere elle, et le controle d'acces se
-- fait alors ailleurs — CRON_SECRET ou jeton de l'appelant.

CREATE OR REPLACE FUNCTION armer_sync_factures_axonaut(
  p_organisation_id uuid,
  p_depuis          timestamptz DEFAULT now()
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_active boolean;
  v_existe boolean;
BEGIN
  -- LE CONTROLE QUI MANQUAIT. Sans lui, n'importe quel compte authentifie
  -- pouvait armer la synchro de n'importe quelle organisation.
  -- La fonction renvoie une colonne nommee `oid`, pas `organisation_id`.
  IF auth.uid() IS NOT NULL
     AND p_organisation_id NOT IN (SELECT oid FROM mon_perimetre_organisations())
  THEN
    RAISE EXCEPTION 'Cette organisation n''est pas dans votre perimetre.';
  END IF;

  SELECT true, sync_factures_active
  INTO   v_existe, v_active
  FROM   integrations
  WHERE  organisation_id = p_organisation_id AND provider = 'axonaut';

  IF NOT coalesce(v_existe, false) THEN
    RAISE EXCEPTION 'Aucune integration Axonaut pour cette organisation.';
  END IF;

  IF coalesce(v_active, false) THEN
    RAISE EXCEPTION 'La synchro des factures est deja armee. Desarmez-la d''abord si vous voulez vraiment repositionner le marque-page — vous perdriez tout ce qui a bouge depuis.';
  END IF;

  IF p_depuis > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'Le marque-page ne peut pas etre dans le futur (% > maintenant).', p_depuis;
  END IF;

  UPDATE integrations
  SET    sync_factures_depuis = p_depuis,
         sync_factures_active = true
  WHERE  organisation_id = p_organisation_id AND provider = 'axonaut';

  RETURN p_depuis;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════════
--  4. L'ÉCRITURE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Un seul appel, une seule transaction : soit tout le lot entre, soit rien.
-- Un lot a moitie ecrit avec un journal a moitie rempli serait pire qu'un
-- echec franc.
--
-- Attend un tableau de :
--   { numero, code_dso, nom_client, date, date_echeance, montant_ht,
--     montant_ttc, est_avoir, siret }
--
-- Renvoie les compteurs, en jsonb.
--
-- ─── LE SIRET BIDON ────────────────────────────────────────────────────────
--
-- 1 557 fiches Axonaut sur 5 418 portent « 11111111111111 ». Un SIRET faux en
-- base vaut moins que pas de SIRET du tout : il sert aux procedures et aux
-- declarations de creance, ou une valeur inventee se paie cher. On l'ecarte.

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
  -- ── Les entrantes, mises a plat une fois pour toutes ────────────────────
  CREATE TEMP TABLE _entrantes ON COMMIT DROP AS
  SELECT  btrim(e->>'numero')                      AS numero_piece,
          btrim(e->>'code_dso')                    AS code_client,
          nullif(btrim(coalesce(e->>'nom_client','')), '') AS nom_client,
          (e->>'date')::date                       AS date_emission,
          (e->>'date_echeance')::date              AS date_echeance,
          (e->>'montant_ht')::numeric              AS montant_ht,
          (e->>'montant_ttc')::numeric             AS montant_ttc,
          (e->>'est_avoir')::boolean               AS est_avoir,
          -- Le SIRET bidon ne franchit pas cette ligne.
          CASE WHEN btrim(coalesce(e->>'siret','')) IN ('', '11111111111111')
               THEN NULL ELSE btrim(e->>'siret') END AS siret
  FROM    jsonb_array_elements(p_factures) AS e
  WHERE   btrim(coalesce(e->>'numero','')) <> ''
    AND   btrim(coalesce(e->>'code_dso','')) <> '';

  -- ── 1. Les clients qui n'existent pas encore ────────────────────────────
  --
  -- DISTINCT ON : plusieurs factures du meme client dans le meme lot ne
  -- doivent produire qu'une creation.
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
  SELECT f.numero_piece, f.montant_ht, f.montant_ttc,
         f.date_emission, f.date_echeance, f.code_client, f.nom_client, f.est_avoir
  FROM   factures f
  JOIN   _entrantes t ON t.numero_piece = f.numero_piece
  WHERE  f.organisation_id = p_org_id;

  -- ── 3. Les creations ────────────────────────────────────────────────────
  --
  -- reste_du n'est PAS cite : trg_init_reste_du_facture le posera a
  -- montant_ttc. statut_facture non plus — NULL est la valeur normale, et
  -- c'est une decision humaine, pas une donnee Axonaut.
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

  -- ── 4. Les mises a jour, sur une liste fermee de colonnes ───────────────
  --
  -- reste_du, statut_facture et commentaire ne figurent NULLE PART dans ce SET.
  -- C'est la regle, et elle se lit ici en une seconde.
  --
  -- Le WHERE final evite de reecrire ce qui n'a pas change : sans lui, chaque
  -- passage journaliserait des « modifications » sans modification.
  WITH majs AS (
    UPDATE factures f
    SET    montant_ht    = t.montant_ht,
           montant_ttc   = t.montant_ttc,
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
    RETURNING f.numero_piece, f.code_client
  ), trace AS (
    INSERT INTO axonaut_sync_journal (organisation_id, action, numero_piece, code_client, avant, apres)
    SELECT p_org_id, 'facture_modifiee', m.numero_piece, m.code_client,
           jsonb_build_object('montant_ht', a.montant_ht, 'montant_ttc', a.montant_ttc,
                              'date_emission', a.date_emission, 'date_echeance', a.date_echeance,
                              'code_client', a.code_client, 'est_avoir', a.est_avoir),
           jsonb_build_object('montant_ht', t.montant_ht, 'montant_ttc', t.montant_ttc,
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
  'journalise chaque geste. Ne touche JAMAIS a reste_du, statut_facture ni '
  'commentaire. Ecarte le SIRET 11111111111111. Voir migration 216.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① Le journal existe, vide, isole.
--
--   SELECT count(*) AS doit_valoir_0 FROM axonaut_sync_journal;
--   SELECT policyname, qual, with_check FROM pg_policies
--   WHERE  tablename = 'axonaut_sync_journal';
--
-- ② LE CONTRÔLE QUI COMPTE : reste_du et statut_facture survivent a une mise
--    a jour. On prend une facture lettree, on la fait « modifier » par la
--    synchro, on verifie que seuls les montants bougent. ROLLBACK a la fin.
--
--   BEGIN;
--   CREATE TEMP TABLE _t AS
--   SELECT numero_piece, code_client, reste_du, statut_facture, montant_ttc
--   FROM   factures f JOIN organisations o ON o.id = f.organisation_id
--   WHERE  o.code_org = 'C-000003' AND f.reste_du <> f.montant_ttc
--     AND  f.montant_ttc > 0 LIMIT 1;
--
--   SELECT appliquer_sync_factures_axonaut(
--     jsonb_build_array(jsonb_build_object(
--       'numero', (SELECT numero_piece FROM _t),
--       'code_dso', (SELECT code_client FROM _t),
--       'montant_ttc', (SELECT montant_ttc + 1 FROM _t),
--       'montant_ht', 1, 'est_avoir', false,
--       'date', '2026-01-01', 'date_echeance', '2026-02-01')),
--     (SELECT id FROM organisations WHERE code_org = 'C-000003'));
--
--   SELECT t.reste_du AS avant, f.reste_du AS apres,
--          t.statut_facture AS statut_avant, f.statut_facture AS statut_apres,
--          t.reste_du = f.reste_du AS reste_du_intact
--   FROM   _t t JOIN factures f ON f.numero_piece = t.numero_piece;
--   ROLLBACK;
--
--    `reste_du_intact` DOIT valoir true. Sinon, ne pas deployer le lot 3.
--
-- ③ Le SIRET bidon est ecarte. Doit creer le client AVEC siret NULL.
--
--   BEGIN;
--   SELECT appliquer_sync_factures_axonaut(
--     jsonb_build_array(jsonb_build_object(
--       'numero','ZZ-TEST-SIRET','code_dso','ZZ99999','nom_client','TEST BIDON',
--       'siret','11111111111111','montant_ttc',100,'montant_ht',80,
--       'est_avoir',false,'date','2026-01-01','date_echeance','2026-02-01')),
--     (SELECT id FROM organisations WHERE code_org = 'C-000003'));
--   SELECT code_dso, nom, siret FROM clients WHERE code_dso = 'ZZ99999';
--   ROLLBACK;
--
-- ④ Le perimetre sur l'armement. Depuis un compte qui n'est PAS membre de
--    l'organisation visee, l'appel doit etre refuse.
--
--   SELECT armer_sync_factures_axonaut(
--     (SELECT id FROM organisations WHERE code_org = 'C-000001'));
--
--    Attendu depuis un compte hors perimetre : « Cette organisation n'est pas
--    dans votre perimetre. » Depuis l'editeur SQL en postgres, auth.uid() est
--    NULL et l'appel passe — c'est voulu.
