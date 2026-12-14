-- Migration 212 : le référentiel commerciaux / opérateurs devient propre à chaque client
--
-- ─── CE QUE L'AUDIT A TROUVÉ ───────────────────────────────────────────────
--
-- Un audit de la capacité d'Ockham à intégrer un nouveau client, mené le
-- 2026-12-13 par l'API sous un vrai compte, a relevé DEUX défauts sur
-- ref_valeurs. Le second est le plus grave, et il ne se voyait pas.
--
-- ① CINQ LIGNES GLOBALES PORTENT DES NOMS DE PERSONNES.
--
--      commercial   Bouillod, Ducloux
--      operateur    Cdesmares, Charlotte, Clément
--
--    Elles ont organisation_id = NULL, et la policy de lecture (migration 045)
--    laisse passer les NULL à dessein :
--
--      FOR SELECT USING (organisation_id IS NULL OR organisation_id = get_my_organisation_id())
--
--    Un référentiel global était voulu. Mais ces cinq lignes-là ne sont pas des
--    valeurs génériques : ce sont les salariés d'un client réel, et elles
--    apparaissent dans les listes déroulantes de TOUTES les organisations
--    (PanneauOptions.tsx, combobox commercial / opérateur).
--
--    Pire : le client ne peut pas les retirer. Les policies UPDATE et DELETE
--    exigent organisation_id = get_my_organisation_id(), ce qui ne matche jamais
--    une ligne à NULL. Les noms sont visibles et indéboulonnables depuis l'app.
--
--    L'origine est datée : ces lignes sont ANTÉRIEURES au multi-tenant. La
--    migration 019 a rattaché toutes les autres tables à elise-lyon ; ref_valeurs
--    a été oubliée dans le lot.
--
-- ② DEUX CLIENTS NE PEUVENT PAS AVOIR UN HOMONYME.
--
--    La migration 012 a posé UNIQUE(categorie, valeur) — sans organisation_id.
--    La table est donc restée mono-client dans sa contrainte, alors que tout le
--    reste du schéma est passé au multi-tenant.
--
--    Conséquence concrète : si un client a un commercial « Martin », aucun autre
--    client ne pourra créer le sien. L'insertion est refusée par une violation
--    de contrainte unique, sur une donnée qu'il ne voit même pas. C'est un
--    blocage d'intégration, et il se découvrirait chez le deuxième client.
--
-- ─── L'ORDRE DES GESTES, ET POURQUOI IL COMPTE ─────────────────────────────
--
-- La contrainte globale doit tomber EN PREMIER. Tant qu'elle tient, rattacher
-- « Bouillod » à Elise Lyon puis en créer une copie pour une autre organisation
-- échouerait — deux lignes porteraient (commercial, Bouillod).
--
--   1. retirer UNIQUE(categorie, valeur)
--   2. rattacher les lignes globales à Elise Lyon, leur propriétaire d'origine
--   3. redonner sa valeur à toute organisation qui l'utilise réellement
--   4. reposer la contrainte, cette fois avec organisation_id
--
-- ─── L'ÉTAPE 3 NE DEVINE RIEN ──────────────────────────────────────────────
--
-- Rattacher les cinq lignes à Elise Lyon suffirait à régler l'affichage, mais
-- priverait une autre organisation d'une valeur qu'elle utilise peut-être déjà
-- dans ses fiches clients. L'étape 3 ne suppose donc rien : elle regarde ce qui
-- est RÉELLEMENT écrit dans clients.commercial et clients.operateur, et ne
-- recrée la valeur que là où elle sert.
--
-- Mesure faite avant d'écrire : sur C-000002, aucun client ne porte de
-- commercial ni d'opérateur. Cette organisation ne perdra donc rien.
--
-- ─── CE QUI N'EST PAS FAIT ─────────────────────────────────────────────────
--
-- La catégorie 'plateforme', prévue par le CHECK de la migration 012, n'a
-- aucune ligne. Rien à rattacher.
--
-- La policy de lecture n'est pas touchée : laisser passer les NULL reste utile
-- le jour où un vrai référentiel partagé existera. Après cette migration, il
-- n'y a simplement plus aucune ligne à NULL.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   ALTER TABLE ref_valeurs DROP CONSTRAINT ref_valeurs_org_categorie_valeur_key;
--   DELETE FROM ref_valeurs WHERE id NOT IN (SELECT ... );  -- voir ci-dessous
--   UPDATE ref_valeurs SET organisation_id = NULL
--   WHERE categorie || '|' || valeur IN
--     ('commercial|Bouillod','commercial|Ducloux','operateur|Cdesmares',
--      'operateur|Charlotte','operateur|Clément');
--   ALTER TABLE ref_valeurs ADD CONSTRAINT ref_valeurs_categorie_valeur_key
--     UNIQUE (categorie, valeur);
--
--   Attention : ce retour échouera dès qu'une deuxième organisation aura créé
--   un homonyme — c'est-à-dire dès que cette migration aura servi.

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. RETIRER LA CONTRAINTE MONO-CLIENT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Le nom est celui que Postgres génère pour UNIQUE(categorie, valeur) déclaré
-- en ligne dans un CREATE TABLE. IF EXISTS couvre le cas où il aurait déjà été
-- renommé à la main.

ALTER TABLE ref_valeurs DROP CONSTRAINT IF EXISTS ref_valeurs_categorie_valeur_key;

-- ═══════════════════════════════════════════════════════════════════════════
--  2. RENDRE LES LIGNES ORPHELINES À LEUR PROPRIÉTAIRE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Elles datent d'avant la migration 019, donc d'une époque où Elise Lyon était
-- la seule organisation. Le rattachement n'est pas une supposition : c'est la
-- seule origine possible.
--
-- Si Elise Lyon venait à ne plus exister, le UPDATE ne toucherait rien et les
-- lignes resteraient à NULL — l'étape 4 les accepterait encore, puisqu'une
-- contrainte unique ne compare pas les NULL entre eux. Ce serait à reprendre à
-- la main, et le contrôle ① le dirait.

UPDATE ref_valeurs
SET    organisation_id = (SELECT id FROM organisations WHERE slug = 'elise-lyon')
WHERE  organisation_id IS NULL
  AND  EXISTS (SELECT 1 FROM organisations WHERE slug = 'elise-lyon');

-- ═══════════════════════════════════════════════════════════════════════════
--  3. REDONNER SA VALEUR À QUI S'EN SERT VRAIMENT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Pour chaque valeur qui vient d'être rattachée à Elise Lyon, toute AUTRE
-- organisation dont une fiche client porte ce commercial ou cet opérateur en
-- reçoit sa propre copie. Rien n'est recréé là où la valeur ne sert pas.
--
-- Le NOT EXISTS final rend le bloc rejouable : relancé, il n'ajoute rien.

INSERT INTO ref_valeurs (organisation_id, categorie, valeur, actif, ordre)
SELECT DISTINCT u.organisation_id, u.categorie, u.valeur, true, 0
FROM (
  SELECT c.organisation_id, 'commercial'::text AS categorie, c.commercial AS valeur
  FROM   clients c
  WHERE  c.commercial IS NOT NULL AND btrim(c.commercial) <> ''
  UNION
  SELECT c.organisation_id, 'operateur'::text, c.operateur
  FROM   clients c
  WHERE  c.operateur IS NOT NULL AND btrim(c.operateur) <> ''
) AS u
WHERE NOT EXISTS (
  SELECT 1 FROM ref_valeurs r
  WHERE  r.organisation_id = u.organisation_id
    AND  r.categorie       = u.categorie
    AND  r.valeur          = u.valeur
);

-- ═══════════════════════════════════════════════════════════════════════════
--  4. REPOSER LA CONTRAINTE, AVEC L'ORGANISATION CETTE FOIS
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Même garantie qu'avant — pas deux fois le même commercial — mais À L'INTÉRIEUR
-- d'une organisation. Deux clients peuvent enfin avoir un homonyme.

ALTER TABLE ref_valeurs
  ADD CONSTRAINT ref_valeurs_org_categorie_valeur_key
  UNIQUE (organisation_id, categorie, valeur);

COMMENT ON CONSTRAINT ref_valeurs_org_categorie_valeur_key ON ref_valeurs IS
  'Unicite PAR ORGANISATION. La version d''origine (migration 012) portait sur '
  '(categorie, valeur) seulement : deux clients ne pouvaient pas avoir un '
  'commercial homonyme. Voir migration 212.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① Plus aucune valeur globale. Doit renvoyer zéro ligne. Si elle en renvoie,
--    c'est qu'Elise Lyon n'a pas été trouvée à l'étape 2.
--
--   SELECT categorie, valeur FROM ref_valeurs WHERE organisation_id IS NULL;
--
-- ② Qui possède quoi, désormais.
--
--   SELECT o.code_org, btrim(o.nom) AS nom, r.categorie, r.valeur
--   FROM   ref_valeurs r
--   JOIN   organisations o ON o.id = r.organisation_id
--   ORDER  BY nom, r.categorie, r.valeur;
--
--    Attendu : les cinq noms chez Elise Lyon, plus une copie partout où une
--    fiche client les utilise réellement.
--
-- ③ L'homonymie est possible. À jouer en remplaçant les deux codes par deux
--    organisations réelles — doit réussir, puis se nettoyer tout seul.
--
--   BEGIN;
--   INSERT INTO ref_valeurs (organisation_id, categorie, valeur)
--   SELECT id, 'commercial', 'ZZ_TEST_HOMONYME' FROM organisations
--   WHERE  code_org IN ('C-000001','C-000002');
--   SELECT count(*) AS doit_valoir_2 FROM ref_valeurs WHERE valeur = 'ZZ_TEST_HOMONYME';
--   ROLLBACK;
--
-- ④ Aucune fiche client ne référence une valeur absente de SON référentiel.
--    Doit renvoyer zéro ligne.
--
--   SELECT o.code_org, 'commercial' AS cat, c.commercial AS valeur, count(*) AS nb
--   FROM   clients c JOIN organisations o ON o.id = c.organisation_id
--   WHERE  c.commercial IS NOT NULL AND btrim(c.commercial) <> ''
--     AND  NOT EXISTS (SELECT 1 FROM ref_valeurs r
--                      WHERE r.organisation_id = c.organisation_id
--                        AND r.categorie = 'commercial' AND r.valeur = c.commercial)
--   GROUP  BY o.code_org, c.commercial;
--
-- ⑤ À L'ÉCRAN, et c'est le contrôle qui compte : ouvrir une fiche client sur
--    une organisation AUTRE qu'Elise Lyon et dérouler le champ « commercial ».
--    Aucun nom étranger ne doit y figurer.
