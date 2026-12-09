-- Migration 197 : la photo du « avant » — fondation
--
-- ─── CE QUE CE FICHIER INSTALLE ────────────────────────────────────────────
--
--   1. imports.statut          — un import sait s'il a fini, échoué, ou été annulé
--   2. imports_archive         — la photo des lignes qu'un import va écraser
--   3. archiver_avant_import() — la prend
--   4. purge_imports_archive() — la jette au-delà de 20 imports
--
-- L'annulation elle-même est en migration 198. Ce fichier ne fait que poser
-- la matière dont elle a besoin : il ne modifie aucune donnée existante et
-- ne change le comportement d'aucun écran.
--
-- ─── POURQUOI UNE PHOTO ────────────────────────────────────────────────────
--
-- Le 7 décembre 2026, l'annulation d'un import de clients a supprimé
-- définitivement les factures et les lettrages de 34 clients — des années
-- d'historique sans rapport avec l'import.
--
-- La cause de fond n'est pas le code de l'annulation. C'est qu'un import
-- peut faire trois gestes, et que deux ne laissent aucune trace :
--
--     AJOUTER une ligne      -> défaire = la supprimer.        Possible.
--     ÉCRASER une ligne      -> défaire = remettre l'ancienne
--                               valeur, qui n'existe nulle part. IMPOSSIBLE.
--     SUPPRIMER une ligne    -> défaire = la recréer.           IMPOSSIBLE.
--
-- Faute de pouvoir remettre la valeur d'avant, le code supprimait. C'est la
-- destruction. Cette table est la réponse : avant d'écraser ou de supprimer,
-- on photographie.
--
-- ─── CE QU'ON NE PHOTOGRAPHIE PAS, ET POURQUOI ─────────────────────────────
--
-- Décision de Clément, 2026-12-09 : « si besoin uniquement ».
--
-- Une ligne CRÉÉE par l'import n'a pas d'état d'avant — son état d'avant est
-- l'absence. Défaire sa création, c'est la supprimer, et le marqueur
-- import_id suffit à la désigner. Rien à archiver.
--
-- Conséquence mesurée sur les cinq imports des 7 et 8 décembre 2026 :
-- 2 440 lignes importées, un seul import concerné (34 comptes clients),
-- soit une photo de l'ordre de 14 Ko. Les quatre autres — relevés bancaires
-- et factures — n'écrivent que des lignes neuves et n'archivent rien.
--
-- ─── PLAFOND DE VOLUME ─────────────────────────────────────────────────────
--
-- Rétention : 20 imports, comme l'écran d'historique. Au-delà, la photo est
-- purgée et l'annulation sera refusée — un import vieux de plus de 20 imports
-- ne se défait pas, il se restaure depuis une sauvegarde.
--
-- Ce n'est pas une courbe, c'est un plafond :
--     réaliste            < 2 Mo
--     pire cas théorique  ~80 Mo  (20 imports × 10 000 lignes × 100 % écrasées)
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP FUNCTION IF EXISTS archiver_avant_import(uuid, text, jsonb);
--   DROP FUNCTION IF EXISTS purge_imports_archive();
--   DROP TABLE    IF EXISTS imports_archive;
--   ALTER TABLE imports DROP COLUMN IF EXISTS statut;

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. imports.statut — un import rate maintenant à voix haute
-- ═══════════════════════════════════════════════════════════════════════════
--
-- AUJOURD'HUI, un import qui échoue en cours de route efface sa propre ligne
-- d'historique (`DELETE FROM imports WHERE id = ...` dans le catch de chaque
-- hook). Les lignes déjà écrasées restent écrasées, mais plus rien ne pointe
-- vers elles : ni import_id, ni ligne d'historique. Elles sont invisibles et
-- irrécupérables.
--
-- C'est le cas le plus grave, et c'était le seul sans filet.
--
-- Désormais l'import garde sa ligne et porte son statut. Un import 'echoue'
-- reste annulable — c'est même son usage principal.
--
--   en_cours  écritures en cours, issue inconnue
--   termine   l'import est allé au bout
--   echoue    il s'est interrompu ; des lignes sont peut-être déjà écrites
--   annule    il a été défait ; conservé pour la trace, plus annulable
--
-- Valeur par défaut 'termine' : les imports déjà en base sont allés au bout,
-- sinon leur ligne aurait été supprimée par l'ancien code.
ALTER TABLE imports ADD COLUMN IF NOT EXISTS statut text NOT NULL DEFAULT 'termine';

ALTER TABLE imports DROP CONSTRAINT IF EXISTS imports_statut_check;
ALTER TABLE imports ADD  CONSTRAINT imports_statut_check
  CHECK (statut IN ('en_cours', 'termine', 'echoue', 'annule'));

COMMENT ON COLUMN imports.statut IS
  'en_cours | termine | echoue | annule — un import echoue reste annulable, '
  'c''est le but. Voir migration 197.';

-- ═══════════════════════════════════════════════════════════════════════════
--  2. imports_archive — la photo
-- ═══════════════════════════════════════════════════════════════════════════
--
-- GÉNÉRIQUE PLUTÔT QUE TYPÉE. Le dépôt a déjà une archive, lettrages_archive
-- (migration 142), avec une colonne par champ. Elle couvre une seule table.
-- Ici il en faut cinq — clients, contacts_client, factures, lignes_bancaires,
-- lettrages — et cinq tables jumelles seraient cinq fois le même SQL à tenir
-- à jour à chaque ajout de colonne. Une colonne jsonb capture la ligne
-- entière par `to_jsonb(t.*)` et suit le schéma toute seule.
--
-- Le prix est connu : pas de contrainte de type sur le contenu. Il est
-- acceptable parce que cette table n'est jamais lue par un écran — seulement
-- par la fonction d'annulation, qui la repasse à `jsonb_populate_record` et
-- retombe donc sur le typage réel de la table cible.
CREATE TABLE IF NOT EXISTS imports_archive (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid        NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,

  -- L'import qui a pris la photo. ON DELETE CASCADE : une photo sans son
  -- import ne veut plus rien dire, et la purge s'appuie dessus.
  import_id       uuid        NOT NULL REFERENCES imports(id) ON DELETE CASCADE,

  -- Table visée, en liste blanche. Les fonctions de la migration 198
  -- construisent du SQL dynamique à partir de ce nom : la contrainte CHECK
  -- est ce qui interdit qu'une valeur inattendue y arrive.
  table_cible     text        NOT NULL
                  CHECK (table_cible IN ('clients', 'contacts_client', 'factures',
                                         'lignes_bancaires', 'lettrages')),

  -- Ce que l'import a fait de cette ligne.
  --
  --   'ecrasee'   elle existait, l'import a changé ses valeurs
  --               -> donnees_avant porte la ligne complète d'avant
  --   'supprimee' elle existait, l'import l'a retirée (colonne « delete »
  --               des contacts)
  --               -> donnees_avant porte la ligne complète d'avant
  --
  -- 'creee' n'existe pas volontairement. Une ligne créée se défait par son
  -- import_id, sans photo : archiver son absence coûterait du volume pour
  -- une information qu'on a déjà. Voir « si besoin uniquement » plus haut.
  action          text        NOT NULL CHECK (action IN ('ecrasee', 'supprimee')),

  -- La clé qui désigne la ligne dans sa table, sous sa forme réelle :
  -- {"organisation_id": "...", "code_dso": "C001"} pour clients,
  -- {"id": "..."} pour contacts_client. Elle sert à retrouver la ligne au
  -- moment de restaurer, et reste lisible à l'œil en cas d'audit.
  cle             jsonb       NOT NULL,

  -- La ligne entière avant l'import, telle que `to_jsonb(t.*)` la rend.
  donnees_avant   jsonb       NOT NULL,

  archive_le      timestamptz NOT NULL DEFAULT now()
);

-- Lecture type de l'annulation : toutes les photos d'un import, table par table.
CREATE INDEX IF NOT EXISTS idx_imports_archive_import
  ON imports_archive (import_id, table_cible);

-- Lecture type de la purge.
CREATE INDEX IF NOT EXISTS idx_imports_archive_org_date
  ON imports_archive (organisation_id, archive_le DESC);

-- ─── RLS : le motif canonique, posé du premier coup ────────────────────────
--
-- lettrages_archive (migration 142) avait été créée avec
-- `USING (auth.uid() IS NOT NULL)` — « n'importe qui de connecté », toutes
-- organisations confondues. Il a fallu la migration 162 pour la rattraper.
-- Cette table contient des lignes clients entières : elle part directement
-- avec l'isolation par organisation.
ALTER TABLE imports_archive ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "imports_archive_org_isolation" ON imports_archive;
CREATE POLICY "imports_archive_org_isolation" ON imports_archive
  FOR ALL
  USING      (organisation_id = get_my_organisation_id())
  WITH CHECK (organisation_id = get_my_organisation_id());

COMMENT ON TABLE imports_archive IS
  'Photo des lignes qu''un import va ecraser ou supprimer, prise avant ecriture. '
  'Lue uniquement par annuler_import_atomique (migration 198). '
  'Retention : 20 imports par organisation. Voir migration 197.';

-- ═══════════════════════════════════════════════════════════════════════════
--  3. archiver_avant_import() — la photocopieuse
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Appelée par le front AVANT d'écrire quoi que ce soit, une fois par table
-- touchée. On lui passe les clés que le fichier d'import désigne ; elle
-- archive celles qui existent déjà, et ignore les autres — ce sont des
-- créations, et une création n'a pas d'état d'avant.
--
-- SECURITY INVOKER : le RLS de la table cible s'applique à la lecture, celui
-- d'imports_archive à l'écriture. Une organisation ne peut pas photographier
-- les lignes d'une autre, même en appelant la fonction à la main.
--
-- p_cles est un tableau d'objets, un par ligne visée, chacun portant la clé
-- réelle de sa table :
--
--   clients          [{"code_dso": "C001"}, ...]
--   contacts_client  [{"email": "a@b.fr", "code_client": "C001"}, ...]
--   factures         [{"numero_piece": "F2026-001"}, ...]
--   lignes_bancaires [{"id_operation": "..."}, ...]
--   lettrages        [{"id": "..."}, ...]
--
-- organisation_id n'est jamais à passer : la fonction l'ajoute elle-même
-- depuis get_my_organisation_id(). Laisser l'appelant le fournir serait lui
-- laisser désigner une autre organisation.
--
-- Retourne le nombre de lignes photographiées — zéro est une réponse
-- normale et fréquente : un import qui ne fait qu'ajouter n'écrase rien.
CREATE OR REPLACE FUNCTION archiver_avant_import(
  p_import_id   uuid,
  p_table_cible text,
  p_cles        jsonb,
  p_action      text DEFAULT 'ecrasee'
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_org      uuid    := get_my_organisation_id();
  v_colonnes text[];
  v_where    text;
  v_sql      text;
  v_nb       integer;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'Aucune organisation active : archivage impossible.';
  END IF;

  -- Liste blanche. Le nom de table part dans du SQL dynamique : c'est ici
  -- qu'on s'assure qu'il ne peut valoir que l'une des cinq valeurs prévues.
  -- La contrainte CHECK de la table le garantit aussi au moment de l'INSERT,
  -- mais refuser tôt donne un message clair plutôt qu'une violation.
  IF p_table_cible NOT IN ('clients', 'contacts_client', 'factures',
                           'lignes_bancaires', 'lettrages') THEN
    RAISE EXCEPTION 'Table non archivable : %', p_table_cible;
  END IF;

  IF p_action NOT IN ('ecrasee', 'supprimee') THEN
    RAISE EXCEPTION 'Action inconnue : %', p_action;
  END IF;

  -- L'import doit exister et appartenir à l'organisation. Sans ce contrôle,
  -- une photo pourrait être rattachée à l'import d'un autre client et
  -- ressortir lors de SON annulation.
  IF NOT EXISTS (
    SELECT 1 FROM imports
    WHERE id = p_import_id AND organisation_id = v_org
  ) THEN
    RAISE EXCEPTION 'Import % introuvable dans cette organisation.', p_import_id;
  END IF;

  IF p_cles IS NULL OR jsonb_array_length(p_cles) = 0 THEN
    RETURN 0;
  END IF;

  -- Les colonnes de la clé, déduites du premier élément. Toutes les entrées
  -- de p_cles doivent avoir la même forme : c'est le cas par construction,
  -- un appel ne porte que sur une table.
  SELECT array_agg(k ORDER BY k)
    INTO v_colonnes
    FROM jsonb_object_keys(p_cles -> 0) AS k;

  IF v_colonnes IS NULL OR array_length(v_colonnes, 1) = 0 THEN
    RAISE EXCEPTION 'Clés d''archivage vides pour %.', p_table_cible;
  END IF;

  -- Jointure entre la table cible et les clés reçues, colonne par colonne.
  -- `format(%I)` échappe les identifiants ; les valeurs, elles, restent dans
  -- le jsonb et passent en paramètre — rien de l'appelant n'est concaténé
  -- dans le texte de la requête.
  SELECT string_agg(format('t.%I::text = (c.cle ->> %L)', col, col), ' AND ')
    INTO v_where
    FROM unnest(v_colonnes) AS col;

  v_sql := format($f$
    INSERT INTO imports_archive (
      organisation_id, import_id, table_cible, action, cle, donnees_avant
    )
    SELECT %L::uuid, %L::uuid, %L, %L, c.cle, to_jsonb(t.*)
    FROM   jsonb_array_elements($1) AS c(cle)
    JOIN   %I t
      ON   t.organisation_id = %L::uuid
     AND   %s
  $f$, v_org, p_import_id, p_table_cible, p_action, p_table_cible, v_org, v_where);

  EXECUTE v_sql USING p_cles;
  GET DIAGNOSTICS v_nb = ROW_COUNT;

  RETURN v_nb;
END;
$$;

COMMENT ON FUNCTION archiver_avant_import(uuid, text, jsonb, text) IS
  'Photographie les lignes existantes qu''un import va ecraser ou supprimer. '
  'A appeler AVANT toute ecriture. Ignore les cles absentes : ce sont des '
  'creations, qui se defont par import_id. Voir migration 197.';

-- ═══════════════════════════════════════════════════════════════════════════
--  4. purge_imports_archive() — le plafond
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Garde les photos des 20 imports les plus récents de l'organisation et jette
-- les autres. 20 est le nombre d'imports que l'écran d'historique affiche :
-- au-delà, l'import n'est de toute façon plus visible, donc plus annulable
-- depuis l'interface.
--
-- Appelée en fin d'import par le front. La poser en trigger aurait été plus
-- automatique, mais aussi plus coûteux : elle tournerait à chaque ligne
-- archivée au lieu d'une fois par import.
--
-- Retourne le nombre de lignes de photo supprimées.
CREATE OR REPLACE FUNCTION purge_imports_archive()
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_org uuid := get_my_organisation_id();
  v_nb  integer;
BEGIN
  IF v_org IS NULL THEN
    RETURN 0;
  END IF;

  WITH recents AS (
    SELECT id
    FROM   imports
    WHERE  organisation_id = v_org
    ORDER  BY cree_le DESC
    LIMIT  20
  )
  DELETE FROM imports_archive a
  WHERE  a.organisation_id = v_org
    AND  a.import_id NOT IN (SELECT id FROM recents);

  GET DIAGNOSTICS v_nb = ROW_COUNT;
  RETURN v_nb;
END;
$$;

COMMENT ON FUNCTION purge_imports_archive() IS
  'Ne garde que les photos des 20 imports les plus recents de l''organisation. '
  'Au-dela, l''annulation est refusee : on restaure depuis une sauvegarde. '
  'Voir migration 197.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 1. La table est bien isolée par organisation. Attendu : une policy,
--    'imports_archive_org_isolation', et aucune mention de auth.uid().
--
--      SELECT polname, pg_get_expr(polqual, polrelid) AS using_clause
--      FROM   pg_policy
--      WHERE  polrelid = 'imports_archive'::regclass;
--
-- 2. Tous les imports existants sont bien 'termine'. Attendu : une seule
--    ligne, statut = 'termine'.
--
--      SELECT statut, COUNT(*) FROM imports GROUP BY statut;
--
-- 3. La photo est vide — rien n'a encore été archivé, aucun hook n'appelle
--    encore la fonction. Attendu : 0.
--
--      SELECT COUNT(*) FROM imports_archive;
--
-- Cette migration ne change le comportement d'aucun écran. Si l'un d'eux
-- bouge, quelque chose a échappé.
