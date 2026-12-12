-- Migration 203 : l'import de groupements entre enfin dans l'historique
--
-- Prérequis : migrations 197 à 200.
--
-- ─── LE SEPTIÈME CHEMIN ────────────────────────────────────────────────────
--
-- Le chantier d'annulation d'import de décembre 2026 a traité six types. Il y
-- en avait sept.
--
-- `useImportGroupements` fait `UPDATE clients SET code_groupement` et n'écrit
-- RIEN dans la table `imports`. Conséquences, toutes vérifiées le 2026-12-12 :
--
--   - il n'apparaît pas dans l'écran Historique d'import ;
--   - il ne peut donc pas être annulé ;
--   - il n'archive rien, donc même l'annulation ne pourrait rien restaurer ;
--   - sa fonction `executerImport` ne regarde même pas si ses UPDATE ont
--     réussi — un échec passe pour un succès.
--
-- C'est un écrasement de masse sur la table clients, sans trace. De tous les
-- défauts relevés, c'est celui qui ressemble le plus au sinistre du
-- 7 décembre : la même absence de photo, le même périmètre invisible.
--
-- ─── CE QUE FAIT CETTE MIGRATION ───────────────────────────────────────────
--
--   1. le type 'import_groupements' devient une valeur licite
--   2. il rejoint la liste des types qui ÉCRASENT, donc soumis au verrou
--      d'antériorité : un import de groupements sans photo n'est pas annulable
--
-- La prise de photo et la clôture sont côté front, dans le hook.
--
-- ─── POURQUOI IL N'A PAS DE BRANCHE DANS _table_creations ──────────────────
--
-- Parce qu'il ne crée rien. Il ne fait que des UPDATE sur des clients qui
-- existent déjà. Tout ce qu'il fait se défait donc par la restauration des
-- photos, sans aucune suppression — comme `maj_statut_facture`.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Rejouer 191_import_statut_facture.sql (la contrainte) puis la migration 200.

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. Le type devient licite
-- ═══════════════════════════════════════════════════════════════════════════
ALTER TABLE imports DROP CONSTRAINT IF EXISTS imports_type_check;
ALTER TABLE imports ADD  CONSTRAINT imports_type_check
  CHECK (type IN (
    'csv_bancaire',
    'xlsx_factures',
    'import_lettrage',
    'import_clients',
    'import_contacts',
    'maj_statut_facture',
    'import_groupements'
  ));

-- ═══════════════════════════════════════════════════════════════════════════
--  2. Il rejoint les types soumis au verrou d'antériorité
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Corps repris de la migration 200, à une valeur près dans la liste du verrou.
-- Un import de groupements écrase `clients.code_groupement` : sans photo, son
-- annulation ne saurait rien restaurer.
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
  v_depuis       timestamptz;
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

  -- SEULE LIGNE MODIFIÉE : 'import_groupements' rejoint la liste.
  IF v_import.type IN ('import_clients', 'import_contacts', 'maj_statut_facture',
                       'xlsx_factures', 'import_groupements')
     AND v_import.photo_prise = false THEN
    RETURN jsonb_build_object(
      'refus',
      'Cet import est antérieur à la mise en service de l''archivage : son état '
      || 'd''avant n''a pas été enregistré. L''annuler supprimerait des lignes '
      || 'qui existaient déjà. Pour revenir dessus, passez par une restauration '
      || 'de sauvegarde.'
    );
  END IF;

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

  v_depuis := COALESCE(v_import.updated_at, v_import.cree_le);

  SELECT COALESCE(
           jsonb_agg(jsonb_build_object('table', a.table_cible, 'cle', a.cle)),
           '[]'::jsonb)
    INTO v_modifiees
    FROM imports_archive a
   WHERE a.import_id       = p_import_id
     AND a.organisation_id = v_org
     AND _ligne_modifiee_depuis(a.table_cible, a.cle, v_depuis);

  RETURN jsonb_build_object(
    'refus',              NULL,
    'type',               v_import.type,
    'a_restaurer',        (SELECT COUNT(*) FROM imports_archive
                            WHERE import_id = p_import_id AND action = 'ecrasee'),
    'a_recreer',          (SELECT COUNT(*) FROM imports_archive
                            WHERE import_id = p_import_id AND action = 'supprimee'),
    'a_supprimer',        _compter_creations_import(p_import_id, v_import.type),
    'lettrages_emportes', _lettrages_emportes_import(p_import_id, v_import.type),
    'modifiees_depuis',   v_modifiees
  );
END;
$$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Audit par l'API sur l'organisation de démo, pas depuis l'éditeur SQL.
--
--   1. Le type est accepté — un INSERT de type 'import_groupements' passe.
--   2. Un import de groupements lancé depuis le front apparaît dans
--      l'historique, avec photo_prise = true.
--   3. Son annulation restaure les code_groupement d'avant, sans rien
--      supprimer : a_restaurer > 0 et a_supprimer = 0.
--   4. Un import de groupements fabriqué avec photo_prise = false est REFUSÉ
--      par le verrou d'antériorité.
