-- Migration 198 : l'annulation d'import, atomique et bornée
--
-- Remplace le code d'annulation qui vivait dans ModalHistoriqueImport.tsx :
-- cinq requêtes HTTP successives, chacune validée immédiatement, dont une
-- `DELETE FROM factures WHERE code_client IN (...)` qui effaçait tout ce qui
-- appartenait aux clients touchés. Désarmé le 7 décembre 2026 par
-- src/lib/annulationImport.ts, après avoir détruit des années d'historique.
--
-- Prérequis : migration 197 (imports_archive, imports.statut).
--
-- ─── LES TROIS DÉFAUTS, ET CE QUI LES CORRIGE ──────────────────────────────
--
--   ① PAS ATOMIQUE. Une erreur au milieu laissait les données à moitié
--      détruites pendant que l'écran annonçait un échec.
--      -> Une seule fonction plpgsql, donc une seule transaction. Une
--         exception annule tout. Il n'y a plus d'état intermédiaire possible.
--
--   ② SUPPRIMAIT AU-DELÀ DE L'IMPORT. Les imports étant des UPSERT, ils
--      tamponnent import_id sur des lignes qui préexistaient. Supprimer
--      « tout ce qui porte le tampon » supprimait donc des lignes anciennes.
--      -> La photo (migration 197) tranche enfin les deux cas :
--
--           dans la photo  -> la ligne existait AVANT  -> on la RESTAURE
--           tampon seul    -> la ligne a été CRÉÉE     -> on la SUPPRIME
--
--   ③ AUCUNE TRACE DU AVANT. -> migration 197.
--
-- ─── CONCURRENCE : DÉCISION DE CLÉMENT, 2026-12-09 ─────────────────────────
--
-- Une ligne photographiée a pu être retouchée à la main entre l'import et
-- l'annulation. Trois conduites étaient possibles ; Clément a tranché :
-- l'annulation VA AU BOUT et restaure la photo par-dessus, mais le compte
-- rendu nomme chaque ligne dont le travail récent a été écrasé, et l'écran
-- l'annonce AVANT la confirmation — d'où apercu_annulation_import().
--
-- ─── DÉBORDEMENT : LA RÈGLE QUI N'EST PAS NÉGOCIABLE ───────────────────────
--
-- Une ligne CRÉÉE par l'import n'est supprimée que si rien d'étranger à
-- l'import n'en dépend. Un client créé par l'import mais qui porte depuis une
-- facture réelle est CONSERVÉ et listé, pas supprimé.
--
-- Ce n'est pas de la timidité, c'est le défaut ②. Supprimer une ligne dont
-- dépend une donnée sans rapport avec l'import, c'est précisément ce qui a
-- transformé le bug du 7 décembre en sinistre.
--
-- Les factures tampon `411_<code>` ne comptent pas comme une dépendance :
-- l'import les crée lui-même, à montant nul, comme support du compte client.
-- Une ligne ne se retient pas elle-même.
--
-- EN REVANCHE, un lettrage posé à la main sur une ligne bancaire importée
-- est bien supprimé avec elle — on ne peut pas garder un lettrage qui
-- pointe vers une opération disparue. Le brief relevait que l'ancien code
-- le faisait « sans le dire » : c'est le « sans le dire » qui est corrigé.
-- Le compte rendu porte `lettrages_manuels_supprimes`.
--
-- ─── VERROU COMPTABLE ──────────────────────────────────────────────────────
--
-- Refus total si un lettrage du périmètre porte un export_id. Ce lettrage
-- figure dans un fichier déjà remis à l'expert-comptable ; le supprimer
-- rendrait ce fichier faux. L'ancien code ne vérifiait export_id nulle part.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP FUNCTION IF EXISTS annuler_import_atomique(uuid);
--   DROP FUNCTION IF EXISTS apercu_annulation_import(uuid);
--   DROP FUNCTION IF EXISTS _compter_creations_import(uuid, text);
--   DROP FUNCTION IF EXISTS _lettrages_verrouilles_import(uuid, text);
--   DROP FUNCTION IF EXISTS _ligne_modifiee_depuis(text, jsonb, timestamptz);
--   DROP FUNCTION IF EXISTS _clause_set_restauration(text, jsonb);
--   DROP FUNCTION IF EXISTS _clause_where_cle(jsonb);
--   DROP FUNCTION IF EXISTS _colonne_maj(text);
--   DROP FUNCTION IF EXISTS _table_creations(text);

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  HELPERS
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Préfixés `_` : usage interne à cette migration, jamais appelés par le front.
-- Ils ne sont pas regroupés dans un schéma à part parce que le dépôt n'en a
-- aucun et que l'éditeur SQL de Supabase travaille sur `public` par défaut.

-- ─── Quelle colonne porte la date de dernière modification ? ───────────────
--
-- Le dépôt a deux conventions, posées à six mois d'écart et jamais
-- réconciliées : `updated_at` partout, sauf contacts_client qui date de la
-- migration 017 et porte `mis_a_jour_le`. Les uniformiser toucherait des
-- triggers en production pour un gain nul ; on compose ici, une fois.
CREATE OR REPLACE FUNCTION _colonne_maj(p_table text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_table
           WHEN 'contacts_client' THEN 'mis_a_jour_le'
           ELSE 'updated_at'
         END;
$$;

-- ─── Quelle table porte les lignes créées par ce type d'import ? ───────────
--
-- Relevé par lecture des sept hooks d'import, le 2026-12-09 :
--
--   csv_bancaire       lignes_bancaires   INSERT pur, tamponné
--   xlsx_factures      factures           INSERT pur, tamponné
--   import_lettrage    lettrages          INSERT pur, tamponné
--   import_clients     clients            UPSERT : tampon aussi sur l'existant
--   import_contacts    contacts_client    UPSERT : tampon aussi sur l'existant
--   maj_statut_facture (aucune)           UPDATE seul, ne crée rien
--   import_groupements (aucune)           UPDATE seul, ne crée rien
--
-- Pour les deux UPSERT, le tampon ne suffit pas à désigner une création :
-- c'est la photo qui tranche. Voir _compter_creations_import().
CREATE OR REPLACE FUNCTION _table_creations(p_type text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_type
           WHEN 'csv_bancaire'    THEN 'lignes_bancaires'
           WHEN 'xlsx_factures'   THEN 'factures'
           WHEN 'import_lettrage' THEN 'lettrages'
           WHEN 'import_clients'  THEN 'clients'
           WHEN 'import_contacts' THEN 'contacts_client'
           ELSE NULL
         END;
$$;

-- ─── WHERE sur une clé jsonb ───────────────────────────────────────────────
--
-- `{"code_dso": "C001"}` devient `t."code_dso"::text = (c.cle ->> 'code_dso')`.
-- Les noms repassent par %I et %L ; la valeur reste dans le jsonb et ne
-- touche jamais le texte de la requête.
CREATE OR REPLACE FUNCTION _clause_where_cle(p_cle jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT string_agg(format('t.%I::text = (c.cle ->> %L)', k, k), ' AND ')
  FROM   jsonb_object_keys(p_cle) AS k;
$$;

-- ─── SET pour restaurer une ligne depuis sa photo ──────────────────────────
--
-- « col1 = s.col1, col2 = s.col2, … » pour toutes les colonnes de la table,
-- hors celles de la clé et hors organisation_id — les réécrire ne changerait
-- rien, et laisser l'organisation modifiable serait une porte ouverte.
--
-- Les noms viennent d'information_schema, pas de l'appelant.
CREATE OR REPLACE FUNCTION _clause_set_restauration(p_table text, p_cle jsonb)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT string_agg(format('%I = s.%I', column_name, column_name), ', ')
  FROM   information_schema.columns
  WHERE  table_schema = 'public'
    AND  table_name   = p_table
    AND  column_name  <> 'organisation_id'
    AND  NOT (p_cle ? column_name);
$$;

-- ─── Cette ligne a-t-elle bougé depuis l'import ? ──────────────────────────
--
-- Sert uniquement à AVERTIR : la restauration a lieu de toute façon
-- (décision du 2026-12-09). Une ligne dont la colonne de modification est
-- NULL n'a jamais été touchée depuis sa création : ce n'est pas un
-- changement récent.
CREATE OR REPLACE FUNCTION _ligne_modifiee_depuis(
  p_table  text,
  p_cle    jsonb,
  p_depuis timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_org uuid := get_my_organisation_id();
  v_res boolean;
BEGIN
  IF p_table NOT IN ('clients', 'contacts_client', 'factures',
                     'lignes_bancaires', 'lettrages') THEN
    RETURN false;
  END IF;

  EXECUTE format($f$
    SELECT COALESCE(bool_or(t.%I > $2), false)
    FROM   jsonb_array_elements($3) AS c(cle)
    JOIN   %I t ON t.organisation_id = $1 AND %s
  $f$, _colonne_maj(p_table), p_table, _clause_where_cle(p_cle))
  INTO v_res
  USING v_org, p_depuis, jsonb_build_array(p_cle);

  RETURN COALESCE(v_res, false);
END;
$$;

-- ─── Les lettrages du périmètre déjà partis chez l'expert-comptable ────────
--
-- Trois types seulement peuvent entraîner la suppression d'un lettrage.
-- Les autres ne touchent pas la table : rien à verrouiller.
CREATE OR REPLACE FUNCTION _lettrages_verrouilles_import(p_import_id uuid, p_type text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT COUNT(*)::integer
  FROM   lettrages l
  WHERE  l.organisation_id = get_my_organisation_id()
    AND  l.export_id IS NOT NULL
    AND  (
           -- Les lettrages créés par un import de lettrage.
           (p_type = 'import_lettrage' AND l.import_id = p_import_id)

           -- Ceux posés sur une ligne bancaire de cet import : supprimer la
           -- ligne les emporte.
        OR (p_type = 'csv_bancaire' AND EXISTS (
              SELECT 1 FROM lignes_bancaires lb
              WHERE lb.import_id       = p_import_id
                AND lb.organisation_id = l.organisation_id
                AND lb.id_operation    = l.id_ligne_bancaire))

           -- Ceux posés sur une facture de cet import : idem.
        OR (p_type = 'xlsx_factures' AND EXISTS (
              SELECT 1 FROM factures f
              WHERE f.import_id       = p_import_id
                AND f.organisation_id = l.organisation_id
                AND f.numero_piece    = l.numero_facture))
         );
$$;

-- ─── Combien de lignes cet import a-t-il réellement CRÉÉES ? ───────────────
--
-- Le tampon moins la photo. C'est toute la correction du défaut ② : une
-- ligne tamponnée ET photographiée existait avant, elle ne compte pas comme
-- une création.
--
-- COMMENT ON RECONNAÎT UNE LIGNE DANS SA PHOTO : `a.cle <@ to_jsonb(t.*)`.
-- L'opérateur `<@` demande « toutes les paires clé/valeur de a.cle sont-elles
-- présentes dans la ligne ? ». C'est exactement la question posée, et jsonb
-- compare les valeurs dans leur type d'origine. Une comparaison en ::text
-- aurait marché par hasard sur les textes et faux sur les nombres.
CREATE OR REPLACE FUNCTION _compter_creations_import(p_import_id uuid, p_type text)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_table text := _table_creations(p_type);
  v_nb    integer;
BEGIN
  IF v_table IS NULL THEN
    RETURN 0;
  END IF;

  EXECUTE format($f$
    SELECT COUNT(*)::integer
    FROM   %I t
    WHERE  t.organisation_id = $1
      AND  t.import_id       = $2
      AND  NOT EXISTS (
             SELECT 1 FROM imports_archive a
             WHERE  a.import_id   = $2
               AND  a.table_cible = %L
               AND  a.cle <@ to_jsonb(t.*)
           )
  $f$, v_table, v_table)
  INTO v_nb
  USING get_my_organisation_id(), p_import_id;

  RETURN COALESCE(v_nb, 0);
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════════
--  apercu_annulation_import() — ce qui se passerait, sans rien faire
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Alimente l'avertissement affiché AVANT la confirmation. Lecture seule :
-- aucune écriture, aucun effet de bord. L'écran peut l'appeler librement.
--
-- Retourne `refus` non nul si l'annulation serait refusée, sinon les
-- comptages et la liste des lignes qui ont bougé depuis l'import.
CREATE OR REPLACE FUNCTION apercu_annulation_import(p_import_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_org        uuid := get_my_organisation_id();
  v_import     record;
  v_plus_recents integer;
  v_verrouille integer;
  v_modifiees  jsonb;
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

  -- Rétention : au-delà des 20 derniers imports, la photo a été purgée.
  -- Sans photo, on ne saurait plus distinguer une création d'un écrasement —
  -- c'est-à-dire qu'on serait revenu au bug du 7 décembre.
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

  -- Lignes photographiées qui ont bougé depuis. Elles seront restaurées
  -- quand même, mais l'écran doit le dire avant que l'utilisateur confirme.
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
    'modifiees_depuis', v_modifiees
  );
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════════
--  annuler_import_atomique() — l'annulation
-- ═══════════════════════════════════════════════════════════════════════════
--
-- UNE SEULE FONCTION, DONC UNE SEULE TRANSACTION. C'est la correction du
-- défaut ① : toute exception levée ici annule l'intégralité du travail. Il
-- n'existe plus d'état « à moitié annulé », et l'écran ne peut plus annoncer
-- un échec après une destruction réussie.
--
-- Ordre des opérations, imposé par les clés étrangères et par le sens :
--
--   1. refus éventuels                     (rien n'a encore bougé)
--   2. restaurer les lignes écrasées       UPDATE depuis la photo
--   3. recréer les lignes supprimées       INSERT depuis la photo
--   4. supprimer les lettrages dépendants  avant leurs lignes porteuses
--   5. supprimer les lignes créées         sauf celles dont dépend un tiers
--   6. marquer l'import 'annule'           trace conservée, plus annulable
--
-- Retourne le compte rendu que l'écran affiche.
CREATE OR REPLACE FUNCTION annuler_import_atomique(p_import_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_org          uuid := get_my_organisation_id();
  v_import       record;
  v_apercu       jsonb;
  v_table        text;
  v_photo        record;
  v_restaurees   integer := 0;
  v_recreees     integer := 0;
  v_supprimees   integer := 0;
  v_lettrages    integer := 0;
  v_conservees   jsonb   := '[]'::jsonb;
  v_nb           integer;
BEGIN
  -- ── 1. Refus ─────────────────────────────────────────────────────────────
  -- L'aperçu porte déjà toutes les règles de refus. Le rejouer ici n'est pas
  -- une redondance : c'est le seul contrôle qui compte. L'écran peut être
  -- contourné, la fonction non.
  v_apercu := apercu_annulation_import(p_import_id);

  IF v_apercu ->> 'refus' IS NOT NULL THEN
    RAISE EXCEPTION '%', v_apercu ->> 'refus';
  END IF;

  SELECT * INTO v_import
  FROM   imports
  WHERE  id = p_import_id AND organisation_id = v_org
  FOR    UPDATE;

  -- ── 2. Restaurer les lignes écrasées ─────────────────────────────────────
  FOR v_photo IN
    SELECT * FROM imports_archive
    WHERE  import_id = p_import_id AND organisation_id = v_org AND action = 'ecrasee'
  LOOP
    EXECUTE format($f$
      UPDATE %I t
      SET    %s
      FROM   jsonb_populate_record(NULL::%I, $2) AS s,
             jsonb_array_elements($3) AS c(cle)
      WHERE  t.organisation_id = $1 AND %s
    $f$,
      v_photo.table_cible,
      _clause_set_restauration(v_photo.table_cible, v_photo.cle),
      v_photo.table_cible,
      _clause_where_cle(v_photo.cle))
    USING v_org, v_photo.donnees_avant, jsonb_build_array(v_photo.cle);

    GET DIAGNOSTICS v_nb = ROW_COUNT;
    v_restaurees := v_restaurees + v_nb;
  END LOOP;

  -- ── 3. Recréer les lignes supprimées ─────────────────────────────────────
  -- Aujourd'hui, seul l'import de contacts supprime (colonne « delete »).
  -- La boucle reste générique : le jour où un autre type supprimera, il n'y
  -- aura rien à écrire ici.
  --
  -- ON CONFLICT DO NOTHING : si la ligne a été recréée à la main entre-temps,
  -- on ne l'écrase pas. Recréer n'est pas restaurer — il n'y avait rien à
  -- cet endroit, donc rien à reprendre.
  FOR v_photo IN
    SELECT * FROM imports_archive
    WHERE  import_id = p_import_id AND organisation_id = v_org AND action = 'supprimee'
  LOOP
    EXECUTE format($f$
      INSERT INTO %I
      SELECT (jsonb_populate_record(NULL::%I, $1)).*
      ON CONFLICT DO NOTHING
    $f$, v_photo.table_cible, v_photo.table_cible)
    USING v_photo.donnees_avant;

    GET DIAGNOSTICS v_nb = ROW_COUNT;
    v_recreees := v_recreees + v_nb;
  END LOOP;

  -- ── 4 et 5. Supprimer ce que l'import a créé ─────────────────────────────
  --
  -- UNE BRANCHE PAR TABLE, EN SQL STATIQUE. Un seul DELETE dynamique aurait
  -- été plus court, mais les cinq tables n'ont ni les mêmes dépendances ni
  -- les mêmes précautions : les fondre dans une requête générique aurait
  -- produit exactement le genre de code qu'on ne relit pas en audit. Chaque
  -- branche dit ce qu'elle supprime et ce qu'elle épargne.
  --
  -- Le motif commun aux cinq : tamponné par cet import, et ABSENT de la
  -- photo. Absent de la photo = la ligne n'existait pas avant = l'import
  -- l'a créée. C'est la correction du défaut ②, et elle tient dans ce
  -- `NOT EXISTS`.
  v_table := _table_creations(v_import.type);

  IF v_table = 'lignes_bancaires' THEN
    -- Les lettrages posés sur ces opérations partent avec elles : on ne peut
    -- pas garder un lettrage qui désigne une opération disparue. Le verrou
    -- comptable a été vérifié en 1, aucun n'est exporté. Le compte rendu les
    -- annonce — c'est le « sans le dire » que relevait le brief.
    DELETE FROM lettrages l
    WHERE  l.organisation_id = v_org
      AND  EXISTS (SELECT 1 FROM lignes_bancaires lb
                   WHERE lb.import_id       = p_import_id
                     AND lb.organisation_id = v_org
                     AND lb.id_operation    = l.id_ligne_bancaire);
    GET DIAGNOSTICS v_lettrages = ROW_COUNT;

    DELETE FROM lignes_bancaires t
    WHERE  t.organisation_id = v_org
      AND  t.import_id       = p_import_id
      AND  NOT EXISTS (SELECT 1 FROM imports_archive a
                       WHERE a.import_id   = p_import_id
                         AND a.table_cible = 'lignes_bancaires'
                         AND a.cle <@ to_jsonb(t.*));
    GET DIAGNOSTICS v_supprimees = ROW_COUNT;

  ELSIF v_table = 'factures' THEN
    DELETE FROM lettrages l
    WHERE  l.organisation_id = v_org
      AND  EXISTS (SELECT 1 FROM factures f
                   WHERE f.import_id       = p_import_id
                     AND f.organisation_id = v_org
                     AND f.numero_piece    = l.numero_facture);
    GET DIAGNOSTICS v_lettrages = ROW_COUNT;

    DELETE FROM factures t
    WHERE  t.organisation_id = v_org
      AND  t.import_id       = p_import_id
      AND  NOT EXISTS (SELECT 1 FROM imports_archive a
                       WHERE a.import_id   = p_import_id
                         AND a.table_cible = 'factures'
                         AND a.cle <@ to_jsonb(t.*));
    GET DIAGNOSTICS v_supprimees = ROW_COUNT;

  ELSIF v_table = 'lettrages' THEN
    -- Rien ne dépend d'un lettrage. Le verrou comptable est le seul garde-fou,
    -- et il a déjà parlé en 1.
    DELETE FROM lettrages t
    WHERE  t.organisation_id = v_org
      AND  t.import_id       = p_import_id
      AND  NOT EXISTS (SELECT 1 FROM imports_archive a
                       WHERE a.import_id   = p_import_id
                         AND a.table_cible = 'lettrages'
                         AND a.cle <@ to_jsonb(t.*));
    GET DIAGNOSTICS v_supprimees = ROW_COUNT;

  ELSIF v_table = 'clients' THEN
    -- RÈGLE DE NON-DÉBORDEMENT. Un client créé par l'import mais qui porte
    -- depuis une facture réelle est CONSERVÉ : le supprimer laisserait cette
    -- facture orpheline sans même lever d'erreur, la clé étrangère
    -- factures -> clients ayant été retirée en migration 044.
    --
    -- La facture tampon `411_<code>` est exclue du test : l'import la crée
    -- lui-même, à montant nul. Une ligne ne se retient pas elle-même.
    SELECT COALESCE(jsonb_agg(c.code_dso), '[]'::jsonb)
      INTO v_conservees
      FROM clients c
     WHERE c.organisation_id = v_org
       AND c.import_id       = p_import_id
       AND EXISTS (SELECT 1 FROM factures f
                   WHERE f.organisation_id = v_org
                     AND f.code_client     = c.code_dso
                     AND f.numero_piece   <> '411_' || c.code_dso);

    -- Les factures tampon des clients qu'on s'apprête à supprimer partent
    -- avec eux : laissées seules, elles feraient apparaître des comptes
    -- clients fantômes dans les écrans d'encours.
    DELETE FROM factures f
    WHERE  f.organisation_id = v_org
      AND  f.numero_piece LIKE '411\_%'
      AND  EXISTS (SELECT 1 FROM clients c
                   WHERE c.organisation_id = v_org
                     AND c.import_id       = p_import_id
                     AND c.code_dso        = f.code_client
                     AND f.numero_piece    = '411_' || c.code_dso
                     AND NOT (to_jsonb(c.code_dso) <@ v_conservees)
                     AND NOT EXISTS (SELECT 1 FROM imports_archive a
                                     WHERE a.import_id   = p_import_id
                                       AND a.table_cible = 'clients'
                                       AND a.cle <@ to_jsonb(c.*)));

    DELETE FROM clients t
    WHERE  t.organisation_id = v_org
      AND  t.import_id       = p_import_id
      AND  NOT (to_jsonb(t.code_dso) <@ v_conservees)
      AND  NOT EXISTS (SELECT 1 FROM imports_archive a
                       WHERE a.import_id   = p_import_id
                         AND a.table_cible = 'clients'
                         AND a.cle <@ to_jsonb(t.*));
    GET DIAGNOSTICS v_supprimees = ROW_COUNT;

  ELSIF v_table = 'contacts_client' THEN
    -- echanges_clients.contact_id est en ON DELETE SET NULL : supprimer un
    -- contact ne détruit aucun échange, il en débranche seulement le lien.
    -- Le champ contact_libre garde la trace de qui a été joint.
    DELETE FROM contacts_client t
    WHERE  t.organisation_id = v_org
      AND  t.import_id       = p_import_id
      AND  NOT EXISTS (SELECT 1 FROM imports_archive a
                       WHERE a.import_id   = p_import_id
                         AND a.table_cible = 'contacts_client'
                         AND a.cle <@ to_jsonb(t.*));
    GET DIAGNOSTICS v_supprimees = ROW_COUNT;

  END IF;
  -- maj_statut_facture et import_groupements ne créent rien : ils n'ont
  -- aucune branche ici, et se défont entièrement par la restauration en 2.

  -- ── 6. Marquer, ne pas effacer ───────────────────────────────────────────
  -- L'ancien code supprimait la ligne d'historique. Comme import_id est en
  -- ON DELETE SET NULL, cela débranchait au passage toutes les lignes qui y
  -- pointaient encore : plus rien ne les reliait à leur origine. On marque.
  UPDATE imports SET statut = 'annule' WHERE id = p_import_id AND organisation_id = v_org;

  RETURN jsonb_build_object(
    'import_id',                    p_import_id,
    'type',                         v_import.type,
    'restaurees',                   v_restaurees,
    'recreees',                     v_recreees,
    'supprimees',                   v_supprimees,
    'lettrages_manuels_supprimes',  v_lettrages,
    'conservees_car_dependantes',   v_conservees,
    'modifiees_depuis_ecrasees',    v_apercu -> 'modifiees_depuis'
  );
END;
$$;

COMMENT ON FUNCTION annuler_import_atomique(uuid) IS
  'Annule un import : une seule transaction, bornee a ce que l''import a ecrit. '
  'Restaure les lignes ecrasees depuis imports_archive, supprime les lignes '
  'creees, refuse si un lettrage du perimetre est verrouille comptablement. '
  'Voir migration 198.';

COMMENT ON FUNCTION apercu_annulation_import(uuid) IS
  'Ce que annuler_import_atomique ferait, sans rien ecrire. Alimente '
  'l''avertissement affiche avant la confirmation. Voir migration 198.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 1. L'aperçu ne touche à rien. Les deux comptes doivent être identiques.
--
--      SELECT COUNT(*) FROM clients;
--      SELECT apercu_annulation_import(
--               (SELECT id FROM imports ORDER BY cree_le DESC LIMIT 1));
--      SELECT COUNT(*) FROM clients;
--
-- 2. Un import sans photo ne restaure rien et ne supprime que ses créations.
--    Sur un relevé bancaire, attendu : a_restaurer = 0, a_recreer = 0,
--    a_supprimer = nb_lignes_inserees.
--
--      SELECT apercu_annulation_import(
--               (SELECT id FROM imports WHERE type = 'csv_bancaire'
--                ORDER BY cree_le DESC LIMIT 1));
--
-- 3. LE TEST QUI COMPTE — celui que le 7 décembre aurait dû passer.
--    Sur un import de clients, le nombre de lignes à supprimer doit être
--    STRICTEMENT INFÉRIEUR au nombre de clients tamponnés dès lors que
--    l'import a mis à jour des clients existants.
--
--      SELECT i.nb_lignes_inserees                            AS lignes_fichier,
--             (SELECT COUNT(*) FROM clients WHERE import_id = i.id) AS tamponnes,
--             (SELECT COUNT(*) FROM imports_archive
--               WHERE import_id = i.id AND action = 'ecrasee')      AS photographies,
--             apercu_annulation_import(i.id) -> 'a_supprimer'       AS a_supprimer
--      FROM   imports i
--      WHERE  i.type = 'import_clients'
--      ORDER  BY i.cree_le DESC LIMIT 1;
--
--    Attendu : a_supprimer = tamponnes - photographies.
--    Si a_supprimer = tamponnes alors que photographies > 0, la photo n'est
--    pas prise au bon moment et l'annulation détruirait à nouveau.
