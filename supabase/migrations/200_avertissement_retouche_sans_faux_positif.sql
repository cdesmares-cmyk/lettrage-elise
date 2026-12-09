-- Migration 200 : l'avertissement de retouche cesse de crier au loup
--
-- Prérequis : migrations 197 à 199.
--
-- ─── LE DÉFAUT, VU À L'ÉCRAN LE 2026-12-09 ─────────────────────────────────
--
-- L'aperçu d'annulation avertit quand une ligne photographiée a été retouchée
-- à la main depuis l'import : l'annulation va restaurer l'état d'avant
-- par-dessus ce travail, et il faut le dire avant de confirmer.
--
-- Il se déclenchait sur TOUTES les lignes restaurées, systématiquement.
--
-- La référence était `imports.cree_le`, le DÉBUT de l'import. Or :
--
--     T0   la ligne imports est créée          <- la référence
--     T1   la photo est prise
--     T2   l'import écrase la ligne            <- pose updated_at = T2
--
-- T2 est toujours postérieur à T0. Toute ligne écrasée par l'import lui-même
-- était donc signalée comme « retouchée depuis l'import ».
--
-- ─── POURQUOI C'EST PIRE QU'INUTILE ────────────────────────────────────────
--
-- Un avertissement qui apparaît à chaque fois n'avertit plus de rien.
-- L'opérateur apprend à le sauter, et le jour où une vraie perte de travail
-- se prépare, personne ne le lit. Un garde-fou qu'on ignore est un garde-fou
-- qui n'existe pas.
--
-- ─── LA CORRECTION ─────────────────────────────────────────────────────────
--
-- La bonne référence est la FIN de l'import, pas son début : `imports.updated_at`,
-- posé par cloturerImport (src/lib/photoImport.ts) quand les écritures sont
-- terminées. Ce qui bouge après, c'est du travail humain — le seul cas qui
-- mérite un avertissement.
--
-- COALESCE sur cree_le pour les imports antérieurs à ce chantier, dont
-- updated_at est NULL. Ils gardent l'ancien comportement, trop bavard ; mais
-- ils sont de toute façon refusés par le verrou d'antériorité dès lors que
-- leur type écrase, donc l'avertissement ne les concerne jamais en pratique.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Rejouer la migration 199.

BEGIN;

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

  -- Le verrou d'antériorité — voir migration 199.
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

  -- ── SEULE LIGNE MODIFIÉE PAR CETTE MIGRATION ─────────────────────────────
  -- La fin de l'import, et non son début. Voir l'en-tête.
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
-- Rejouer le test des deux fichiers de clients, depuis la preview. Au moment
-- d'annuler le second import, l'aperçu doit afficher :
--
--     restaurer 1 ligne(s) dans leur état d'avant
--     supprimer 1 ligne(s) créée(s) par l'import
--
-- et PLUS de bandeau jaune « 1 ligne(s) ont été retouchées depuis l'import ».
--
-- Pour vérifier que l'avertissement fonctionne encore quand il doit :
-- entre les deux imports, modifier la fiche à la main dans l'application,
-- puis annuler. Le bandeau doit réapparaître — là, il dit la vérité.
--
-- Contrôle direct des deux horodatages, qui explique tout :
--
--   SELECT i.nom_fichier,
--          i.cree_le    AT TIME ZONE 'Europe/Paris' AS debut_import,
--          i.updated_at AT TIME ZONE 'Europe/Paris' AS fin_import,
--          c.updated_at AT TIME ZONE 'Europe/Paris' AS maj_ligne
--   FROM   imports i
--   JOIN   imports_archive a ON a.import_id = i.id
--   JOIN   clients c ON c.organisation_id = i.organisation_id
--                   AND c.code_dso = a.cle ->> 'code_dso'
--   WHERE  i.nom_fichier = '4-ecrasement.csv';
--
-- maj_ligne tombe entre debut_import et fin_import : c'est l'import qui a
-- écrit, pas un opérateur. L'ancienne version ne savait pas faire la
-- différence.
