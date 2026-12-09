-- Migration 199 : le verrou d'antériorité, et un aperçu qui dit tout
--
-- Prérequis : migrations 197 et 198.
--
-- ─── POURQUOI CETTE MIGRATION EXISTE ───────────────────────────────────────
--
-- Les migrations 197 et 198 ont donné à Ockham de quoi annuler proprement.
-- La migration 199 répare deux manques apparus en branchant la photo sur les
-- hooks d'import, le 2026-12-09.
--
--   ① LE PIÈGE DE L'ANTÉRIORITÉ. Les imports déjà en base n'ont pas de photo
--      et n'en auront jamais. Rallumer l'annulation pour les types qui
--      écrasent les rendrait annulables EUX AUSSI — et sans photo, leur
--      annulation ne saurait que supprimer les lignes tamponnées, y compris
--      celles qui préexistaient. C'est mot pour mot le 7 décembre.
--
--      Un import de clients fait hier et un fait demain sont indiscernables :
--      tous deux portent statut = 'termine'. Il faut donc un marqueur, et
--      c'est `imports.photo_prise`.
--
--   ② L'APERÇU NE DISAIT PAS TOUT. Annuler un relevé bancaire supprime aussi
--      les lettrages posés dessus depuis. Le compte rendu l'annonçait, mais
--      APRÈS coup. Or le brief du chantier visait précisément le « sans le
--      dire » : l'avertissement doit arriver avant la confirmation.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Rejouer la migration 198 (elle repose apercu_annulation_import), puis :
--   DROP FUNCTION IF EXISTS _lettrages_emportes_import(uuid, text);
--   ALTER TABLE imports DROP COLUMN IF EXISTS photo_prise;

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. imports.photo_prise — « cet import a-t-il eu droit au filet ? »
-- ═══════════════════════════════════════════════════════════════════════════
--
-- DEFAULT false, volontairement. Tout import déjà en base répond non, ce qui
-- est la vérité : la photocopieuse n'existait pas quand il est passé.
--
-- Posé à true par le front en fin d'import (cloturerImport, dans
-- src/lib/photoImport.ts), et seulement là. Un import interrompu avant sa
-- clôture reste à false — c'est encore la vérité : sa photo peut être
-- incomplète, et une photo incomplète vaut une absence de photo.
--
-- ATTENTION : false ne veut pas dire « rien n'a été archivé ». Un relevé
-- bancaire n'écrase rien, donc n'archive rien, et c'est normal. La colonne
-- dit « la photocopieuse a tourné sur cet import », pas « il y a des photos ».
-- C'est pour ça qu'elle ne se déduit pas d'un COUNT sur imports_archive.
ALTER TABLE imports ADD COLUMN IF NOT EXISTS photo_prise boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN imports.photo_prise IS
  'true quand l''import a tourne avec la photocopieuse (migration 197). '
  'false pour tous les imports anterieurs : ils ne sont pas annulables si '
  'leur type ecrase des lignes. Voir migration 199.';

-- ═══════════════════════════════════════════════════════════════════════════
--  2. _lettrages_emportes_import() — ce qui part avec, sans être verrouillé
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Jumelle de _lettrages_verrouilles_import (migration 198), sans le filtre
-- sur export_id. L'une compte ce qui INTERDIT l'annulation, l'autre ce
-- qu'elle EMPORTERA si on la lance.
--
-- La distinction n'est pas cosmétique : un lettrage verrouillé bloque, un
-- lettrage libre passe — mais il faut le dire avant, pas après.
CREATE OR REPLACE FUNCTION _lettrages_emportes_import(p_import_id uuid, p_type text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT COUNT(*)::integer
  FROM   lettrages l
  WHERE  l.organisation_id = get_my_organisation_id()
    AND  (
           (p_type = 'import_lettrage' AND l.import_id = p_import_id)

        OR (p_type = 'csv_bancaire' AND EXISTS (
              SELECT 1 FROM lignes_bancaires lb
              WHERE lb.import_id       = p_import_id
                AND lb.organisation_id = l.organisation_id
                AND lb.id_operation    = l.id_ligne_bancaire))

        OR (p_type = 'xlsx_factures' AND EXISTS (
              SELECT 1 FROM factures f
              WHERE f.import_id       = p_import_id
                AND f.organisation_id = l.organisation_id
                AND f.numero_piece    = l.numero_facture))
         );
$$;

-- ═══════════════════════════════════════════════════════════════════════════
--  3. apercu_annulation_import() — deux ajouts
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Corps identique à la migration 198, à deux choses près :
--   - le refus d'antériorité, pour les types qui écrasent
--   - `lettrages_emportes` dans le retour
CREATE OR REPLACE FUNCTION apercu_annulation_import(p_import_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_org          uuid := get_my_organisation_id();
  v_import       record;
  v_plus_recents integer;
  v_verrouille   integer;
  v_modifiees    jsonb;
BEGIN
  SELECT * INTO v_import
  FROM   imports
  WHERE  id = p_import_id AND organisation_id = v_org;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('refus', 'Import introuvable dans cette organisation.');
  END IF;

  IF v_import.statut = 'annule' THEN
    RETURN jsonb_build_object('refus', 'Cet import a déjà été annulé.');
  END IF;

  -- ── LE VERROU D'ANTÉRIORITÉ ──────────────────────────────────────────────
  --
  -- Trois types écrasent ou suppriment des lignes existantes. Sans photo,
  -- leur annulation ne pourrait que supprimer ce qui porte le tampon — donc
  -- aussi les lignes qui préexistaient, puisque l'UPSERT les tamponne.
  --
  -- C'est exactement le mécanisme du 7 décembre 2026. On refuse.
  --
  -- Les trois autres types n'écrasent rien : leur annulation se borne à
  -- supprimer ce qu'ils ont créé, et le tampon suffit. Ils restent annulables
  -- même sans photo, y compris pour les imports d'avant ce chantier.
  --
  -- NOTE SUR xlsx_factures. Cru « ajout pur » jusqu'au 2026-12-09, il écrit
  -- en réalité `reste_du` sur les factures en doublon dont le fichier fournit
  -- un solde (étape 4 de useImportFactures). Il écrase donc, et il entre dans
  -- cette liste.
  IF v_import.type IN ('import_clients', 'import_contacts', 'maj_statut_facture', 'xlsx_factures')
     AND v_import.photo_prise = false THEN
    RETURN jsonb_build_object(
      'refus',
      'Cet import est antérieur à la mise en service de l''archivage : son état '
      || 'd''avant n''a pas été enregistré. L''annuler supprimerait des lignes '
      || 'qui existaient déjà. Pour revenir dessus, passez par une restauration '
      || 'de sauvegarde.'
    );
  END IF;

  -- Rétention : au-delà des 20 derniers imports, la photo a été purgée.
  SELECT COUNT(*) INTO v_plus_recents
  FROM   imports
  WHERE  organisation_id = v_org AND cree_le > v_import.cree_le;

  IF v_plus_recents >= 20 THEN
    RETURN jsonb_build_object(
      'refus',
      'Cet import date de plus de 20 imports : sa photo a été purgée. '
      || 'Pour revenir dessus, passez par une restauration de sauvegarde.'
    );
  END IF;

  v_verrouille := _lettrages_verrouilles_import(p_import_id, v_import.type);

  IF v_verrouille > 0 THEN
    RETURN jsonb_build_object(
      'refus',
      format(
        '%s lettrage(s) de cet import figurent dans un export comptable déjà '
        || 'transmis. Les supprimer rendrait ce fichier faux. Passez par le '
        || 'module Correction.', v_verrouille)
    );
  END IF;

  SELECT COALESCE(
           jsonb_agg(jsonb_build_object('table', a.table_cible, 'cle', a.cle)),
           '[]'::jsonb)
    INTO v_modifiees
    FROM imports_archive a
   WHERE a.import_id       = p_import_id
     AND a.organisation_id = v_org
     AND _ligne_modifiee_depuis(a.table_cible, a.cle, v_import.cree_le);

  RETURN jsonb_build_object(
    'refus',            NULL,
    'type',             v_import.type,
    'a_restaurer',      (SELECT COUNT(*) FROM imports_archive
                          WHERE import_id = p_import_id AND action = 'ecrasee'),
    'a_recreer',        (SELECT COUNT(*) FROM imports_archive
                          WHERE import_id = p_import_id AND action = 'supprimee'),
    'a_supprimer',      _compter_creations_import(p_import_id, v_import.type),
    -- NOUVEAU : les lettrages posés à la main depuis l'import, qui partiront
    -- avec les lignes qu'ils désignent. Annoncé AVANT la confirmation.
    'lettrages_emportes', _lettrages_emportes_import(p_import_id, v_import.type),
    'modifiees_depuis', v_modifiees
  );
END;
$$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Ces requêtes doivent tourner sous l'identité d'un utilisateur réel : dans
-- l'éditeur SQL vous êtes `postgres`, pour qui get_my_organisation_id() vaut
-- NULL. D'où le set_config ci-dessous.
--
-- 1. TOUS les imports existants sont marqués sans photo. Attendu : une seule
--    ligne, photo_prise = false.
--
--      SELECT photo_prise, COUNT(*) FROM imports GROUP BY photo_prise;
--
-- 2. LE TEST DU VERROU — le plus important de cette migration.
--    Un import de clients déjà en base doit être REFUSÉ.
--
--      BEGIN;
--      SELECT set_config('request.jwt.claims',
--             json_build_object('sub', u.id)::text, true)
--      FROM utilisateurs u LIMIT 1;
--
--      SELECT apercu_annulation_import(id)
--      FROM   imports WHERE type = 'import_clients'
--      ORDER  BY cree_le DESC LIMIT 1;
--      ROLLBACK;
--
--    Attendu : un refus mentionnant « antérieur à la mise en service ».
--    Si l'aperçu renvoie des comptages au lieu d'un refus, LE VERROU NE RETIENT
--    PAS et il ne faut pas rallumer ce type.
--
-- 3. Le relevé bancaire, lui, reste annulable et annonce désormais ses
--    lettrages.
--
--      BEGIN;
--      SELECT set_config('request.jwt.claims',
--             json_build_object('sub', u.id)::text, true)
--      FROM utilisateurs u LIMIT 1;
--
--      SELECT apercu_annulation_import(id)
--      FROM   imports WHERE type = 'csv_bancaire'
--      ORDER  BY cree_le DESC LIMIT 1;
--      ROLLBACK;
--
--    Attendu : refus = null, et une clé `lettrages_emportes` dans le retour.
