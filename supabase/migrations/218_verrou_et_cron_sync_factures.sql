-- Migration 218 : le verrou de la synchro, et son déclenchement nocturne
--
-- ─── LOT 4 DU PROJET DE SYNCHRO AXONAUT ────────────────────────────────────
--
-- Les lots 1 à 3 ont posé le pont, le marque-page et l'écriture. Celui-ci rend
-- l'ensemble automatique — et c'est précisément pour ça qu'il faut d'abord
-- empêcher deux passages de se marcher dessus.
--
-- ─── POURQUOI UNE PRISE ATOMIQUE, ET PAS CELLE D'axonaut-sync ──────────────
--
-- Le verrou des PDF, posé par la migration 073, fonctionne ainsi :
--
--     le cron SELECTionne les organisations dont le verrou est libre
--     puis la fonction pose le verrou par un UPDATE
--
-- Entre le SELECT et l'UPDATE, il y a un trou. Deux passages lancés en même
-- temps franchissent tous deux le filtre, puis posent le verrou l'un après
-- l'autre — et travaillent en parallèle sans le savoir.
--
-- Ça n'a jamais posé de problème là-bas : la synchro des PDF ne fait
-- qu'écraser des URL par les mêmes URL. Ici, deux passages simultanés
-- journaliseraient deux fois la même facture et avanceraient le marque-page de
-- travers.
--
-- D'où une prise qui TESTE ET POSE EN UN SEUL GESTE. L'UPDATE conditionnel
-- ci-dessous verrouille la ligne le temps de s'exécuter : si deux appels
-- arrivent ensemble, le second trouve le verrou déjà pris et repart.
--
-- ─── POURQUOI UNE EXPIRATION, ET PAS UN BOOLÉEN ────────────────────────────
--
-- Un passage qui plante — timeout, Edge Function tuée, coupure réseau — ne
-- relâche rien. Avec un booléen, la synchro resterait bloquée jusqu'à ce que
-- quelqu'un s'en aperçoive, c'est-à-dire des jours plus tard. Avec une date
-- d'expiration, elle repart seule au passage suivant.
--
-- ─── LE CRON N'EST PAS ACTIVÉ PAR CETTE MIGRATION ──────────────────────────
--
-- La fonction de déclenchement est créée, la planification est fournie en
-- commentaire, et c'est tout. Brancher un automate qui écrit dans les factures
-- d'un client payant est une décision, pas un effet de bord d'une migration.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   SELECT cron.unschedule('sync-factures-axonaut');
--   DROP FUNCTION IF EXISTS declencher_sync_factures_axonaut();
--   DROP FUNCTION IF EXISTS relacher_verrou_sync_factures(uuid);
--   DROP FUNCTION IF EXISTS prendre_verrou_sync_factures(uuid, interval);

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  PRENDRE LE VERROU
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Renvoie true si le verrou a ete pris, false s'il appartenait deja a
-- quelqu'un. L'appelant qui recoit false doit RENONCER, pas insister.

CREATE OR REPLACE FUNCTION prendre_verrou_sync_factures(
  p_organisation_id uuid,
  p_duree           interval DEFAULT interval '15 minutes'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pris boolean;
BEGIN
  -- Le test ET la pose, dans la meme instruction. Postgres verrouille la ligne
  -- pendant l'UPDATE : un second appel simultane attend, puis trouve la
  -- condition fausse et ne touche rien.
  UPDATE integrations
  SET    sync_factures_verrou_expire_le = now() + p_duree
  WHERE  organisation_id = p_organisation_id
    AND  provider = 'axonaut'
    AND  ( sync_factures_verrou_expire_le IS NULL
        OR sync_factures_verrou_expire_le < now() )
  RETURNING true INTO v_pris;

  RETURN coalesce(v_pris, false);
END;
$$;

COMMENT ON FUNCTION prendre_verrou_sync_factures(uuid, interval) IS
  'Prend le verrou de la synchro des factures, de maniere atomique. Renvoie '
  'false si quelqu''un le detient deja — l''appelant doit alors renoncer. '
  'Le verrou expire seul. Voir migration 218.';

-- ═══════════════════════════════════════════════════════════════════════════
--  RELÂCHER
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION relacher_verrou_sync_factures(p_organisation_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE integrations
  SET    sync_factures_verrou_expire_le = NULL
  WHERE  organisation_id = p_organisation_id AND provider = 'axonaut';
$$;

COMMENT ON FUNCTION relacher_verrou_sync_factures(uuid) IS
  'Relache le verrou de la synchro des factures. Sans effet s''il n''est pas '
  'pris. Voir migration 218.';

-- ═══════════════════════════════════════════════════════════════════════════
--  LE DÉCLENCHEMENT NOCTURNE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Une organisation n'est appelee que si TOUT est vrai : integration active,
-- synchro armee, marque-page pose, verrou libre. Quatre conditions, et c'est
-- voulu — un automate qui ecrit dans des factures doit avoir toutes ses
-- autorisations en main.
--
-- POURQUOI PAS LA SERVICE_ROLE_KEY. declencher_axonaut_sync_step(), ecrite en
-- migration 073b, embarque la cle de service en clair dans le corps d'une
-- fonction SQL, lisible par quiconque peut lire pg_proc. Ici, l'en-tete
-- Authorization porte la cle ANON — publique par conception, elle ne sert qu'a
-- franchir le portail Supabase — et l'autorisation reelle vient du
-- x-cron-secret, qui est deja ce qui protege sept autres fonctions.
--
-- `simulation: false` est passe EXPLICITEMENT. La fonction simule par defaut :
-- sans cette ligne, le cron tournerait toutes les nuits sans jamais rien
-- ecrire, et personne ne s'en apercevrait avant longtemps.

CREATE OR REPLACE FUNCTION declencher_sync_factures_axonaut()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r      RECORD;
  v_url  text := 'https://aqxsqmgtmenjpfrblqoe.supabase.co';
  v_anon text := 'REMPLACER_PAR_LA_CLE_ANON';
  v_cron text := 'REMPLACER_PAR_LE_CRON_SECRET';
BEGIN
  FOR r IN
    SELECT organisation_id
    FROM   integrations
    WHERE  provider             = 'axonaut'
      AND  actif                = true
      AND  sync_factures_active = true
      AND  sync_factures_depuis IS NOT NULL
      AND  ( sync_factures_verrou_expire_le IS NULL
          OR sync_factures_verrou_expire_le < now() )
  LOOP
    PERFORM net.http_post(
      url     := v_url || '/functions/v1/axonaut-factures-sync',
      headers := jsonb_build_object(
        'Content-Type',   'application/json',
        'apikey',         v_anon,
        'Authorization',  'Bearer ' || v_anon,
        'x-cron-secret',  v_cron
      ),
      body    := jsonb_build_object(
        'organisation_id', r.organisation_id,
        'simulation',      false
      ),
      timeout_milliseconds := 120000
    );
  END LOOP;
END;
$$;

COMMENT ON FUNCTION declencher_sync_factures_axonaut() IS
  'Appelle la synchro des factures pour chaque organisation armee et non '
  'verrouillee. A planifier par pg_cron. Voir migration 218.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  À FAIRE À LA MAIN, APRÈS AVOIR VU LA SYNCHRO TOURNER
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① Remplacer les deux valeurs dans declencher_sync_factures_axonaut() :
--    v_anon  -> la cle anon (Settings > API > anon public)
--    v_cron  -> le CRON_SECRET, lisible dans les commandes cron existantes :
--
--      SELECT (regexp_match(command, '"x-cron-secret"\s*:\s*"([^"]+)"'))[1]
--      FROM cron.job WHERE command ILIKE '%x-cron-secret%' LIMIT 1;
--
-- ② Planifier — 5 h du matin, puis deux rattrapages pour les periodes de
--    facturation a 700/800 pieces. Le second et le troisieme ne font rien si
--    le premier a tout traite, puisque le marque-page aura avance.
--
--      SELECT cron.schedule('sync-factures-axonaut', '0 5 * * *',
--                           $$SELECT declencher_sync_factures_axonaut()$$);
--      SELECT cron.schedule('sync-factures-axonaut-2', '30 5 * * *',
--                           $$SELECT declencher_sync_factures_axonaut()$$);
--      SELECT cron.schedule('sync-factures-axonaut-3', '0 6 * * *',
--                           $$SELECT declencher_sync_factures_axonaut()$$);
--
-- ③ Verifier le lendemain matin :
--
--      SELECT created_at, statut, nb_traite, message FROM cron_runs
--      WHERE  fonction = 'axonaut-factures-sync'
--      ORDER  BY created_at DESC LIMIT 5;
--
-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① Le verrou est exclusif. Le premier appel doit rendre true, le second
--    false. ROLLBACK a la fin.
--
--   BEGIN;
--   SELECT prendre_verrou_sync_factures(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003')) AS doit_etre_true;
--   SELECT prendre_verrou_sync_factures(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003')) AS doit_etre_false;
--   ROLLBACK;
--
-- ② Un verrou expire ne bloque personne.
--
--   BEGIN;
--   UPDATE integrations i SET sync_factures_verrou_expire_le = now() - interval '1 hour'
--   FROM organisations o WHERE o.id = i.organisation_id
--     AND o.code_org = 'C-000003' AND i.provider = 'axonaut';
--   SELECT prendre_verrou_sync_factures(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003')) AS doit_etre_true;
--   ROLLBACK;
--
-- ③ Relacher rend la main.
--
--   BEGIN;
--   SELECT prendre_verrou_sync_factures(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003'));
--   SELECT relacher_verrou_sync_factures(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003'));
--   SELECT prendre_verrou_sync_factures(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003')) AS doit_etre_true;
--   ROLLBACK;
--
-- ④ Qui le cron appellerait-il, maintenant ? Doit lister Meleze seule.
--
--   SELECT o.code_org, btrim(o.nom) AS organisation
--   FROM   integrations i JOIN organisations o ON o.id = i.organisation_id
--   WHERE  i.provider = 'axonaut' AND i.actif AND i.sync_factures_active
--     AND  i.sync_factures_depuis IS NOT NULL;
