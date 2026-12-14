-- Migration 211 : nettoyer vraiment le nom des organisations
--
-- ─── CE QUE LA 210 N'A PAS FAIT ────────────────────────────────────────────
--
-- Le bloc C de la migration 210 était censé retirer le retour à la ligne de
-- « Ockham Desmares\n ». Il n'a rien retiré du tout :
--
--     UPDATE organisations SET nom = btrim(nom) WHERE nom <> btrim(nom);
--
-- btrim(texte) SANS SECOND ARGUMENT ne retire QUE L'ESPACE. C'est la valeur par
-- défaut du paramètre `characters`, et elle ne couvre ni \n, ni \r, ni la
-- tabulation. La condition WHERE était donc fausse pour la seule ligne
-- concernée, et l'UPDATE a porté sur zéro ligne — sans erreur, sans avertissement.
--
-- Pire : la colonne de contrôle que j'avais écrite reposait sur le même
-- `btrim(nom)`. Elle a donc rendu `nom_sale = false` sur une ligne sale. Un
-- contrôle qui réutilise l'expression qu'il doit vérifier ne vérifie rien.
-- C'est le nom affiché dans la colonne voisine, rendu « Ockham Desmares<br> »
-- par le tableau, qui a trahi la contradiction.
--
-- ─── LA CORRECTION ─────────────────────────────────────────────────────────
--
-- Le jeu de caractères est donné explicitement. E'' est la syntaxe Postgres des
-- chaînes à échappement, celle qui interprète \t \r \n au lieu de les prendre
-- au pied de la lettre.
--
-- Et le contrôle, cette fois, ne passe pas par btrim du tout : il cherche la
-- présence des caractères eux-mêmes.
--
-- ─── LA PORTE RESTE OUVERTE EN AMONT ───────────────────────────────────────
--
-- Cette migration nettoie l'existant, elle n'empêche pas la récidive. L'origine
-- est dans supabase/functions/superadmin-data/index.ts :
--
--     ligne 142   insert({ nom, slug })            <- brut
--     ligne 429   update({ nom: nom.trim() })      <- nettoye
--
-- Deux chemins, deux comportements. Tant que la ligne 142 ne nettoie pas, la
-- prochaine organisation créée avec un espace ou un retour à la ligne collé le
-- gardera. Le correctif front est à poser à part.
--
-- ─── POURQUOI ÇA COMPTE, et pas seulement à l'écran ────────────────────────
--
-- Depuis la 209, les objets de relance contiennent la balise [Nom organisation].
-- Le nom part donc dans la LIGNE OBJET des mails. Un retour à la ligne y est
-- inoffensif pour la sécurité — Gmail encode l'objet en base64, Resend passe par
-- du JSON — mais il se voit.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Aucun. On ne remet pas un retour à la ligne dans un nom propre. Si le nom
--   d'une organisation doit changer, il se modifie depuis l'écran superadmin.

BEGIN;

UPDATE organisations
SET    nom = btrim(nom, E' \t\r\n')
WHERE  nom <> btrim(nom, E' \t\r\n');

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① Plus aucun nom porteur d'un blanc en bord. Doit renvoyer zéro ligne.
--    Noter que le test ne réutilise PAS btrim : il cherche les caractères.
--
--   SELECT code_org, nom, length(nom) AS n
--   FROM   organisations
--   WHERE  nom ~ '^[[:space:]]' OR nom ~ '[[:space:]]$';
--
-- ② Et la lecture directe, qui ne dépend d'aucune expression : la longueur du
--    nom doit valoir exactement le nombre de caractères visibles.
--
--   SELECT code_org, nom, length(nom) AS n
--   FROM   organisations ORDER BY code_org;
--
--    « Ockham Desmares » fait 15 caractères. S'il en compte 16, le retour à la
--    ligne est toujours là.
