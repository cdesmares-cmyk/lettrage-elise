-- Migration 208 : un import annulé libère son fichier
--
-- ─── LE BUG, SIGNALÉ PAR CLÉMENT LE 2026-12-12 ─────────────────────────────
--
-- Il a importé un relevé bancaire, l'a annulé pour regarder le journal, puis a
-- réimporté le même fichier :
--
--     duplicate key value violates unique constraint "imports_org_hash_uniq"
--
-- C'est une régression que j'ai introduite le 9 décembre, et elle vient de ce
-- que le même fichier est refusé à DEUX endroits :
--
--     ① dans le code    preparerImport cherche un import portant ce hash
--     ② dans la base    UNIQUE (organisation_id, hash_fichier), migration 044
--
-- AVANT le 9 décembre, annuler un import SUPPRIMAIT sa ligne. Le hash partait
-- avec elle et les deux verrous se libéraient d'un coup.
--
-- La migration 197 a changé ça, volontairement : un import qui échoue doit
-- garder sa trace, sinon les lignes déjà écrites perdent leur seul lien vers
-- leur origine. L'annulation MARQUE désormais `statut = 'annule'`.
--
-- Le 12 décembre, j'ai corrigé le contrôle côté code — il ignore maintenant
-- les imports annulés et échoués. Mais je me suis arrêté là. La contrainte en
-- base, elle, ne regarde pas le statut : elle voit un hash, elle refuse.
--
--     front   « cet import est annulé, on peut rejouer le fichier »  -> passe
--     base    « ce hash existe déjà »                                -> refuse
--
-- ─── POURQUOI MES TESTS NE L'ONT PAS VU ────────────────────────────────────
--
-- J'ai vérifié le filtre côté code — il fonctionne. Je n'ai jamais rejoué le
-- CYCLE COMPLET : importer, annuler, réimporter le même fichier. C'est
-- exactement ce que Clément a fait en deux minutes, et c'est la limite que
-- j'avais signalée en poussant le lot 2 — le parcours physique n'était pas
-- vérifié.
--
-- ─── LA CORRECTION ─────────────────────────────────────────────────────────
--
-- Une contrainte UNIQUE ne sait pas être conditionnelle. Il faut un INDEX
-- unique partiel : même garantie, mais seulement là où elle a du sens.
--
-- CE QUI EST CONSERVÉ : deux imports ACTIFS du même fichier restent
-- impossibles. Le garde-fou anti-doublon fait toujours son travail, et c'est
-- lui qui évite d'importer deux fois le relevé du mois.
--
-- CE QUI EST LIBÉRÉ : un import annulé ou échoué n'immobilise plus son
-- fichier. C'est le cas d'usage normal — on annule POUR pouvoir recommencer.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP INDEX IF EXISTS imports_org_hash_actif_uniq;
--   ALTER TABLE imports ADD CONSTRAINT imports_org_hash_uniq
--     UNIQUE (organisation_id, hash_fichier);
--
--   Attention : ce retour échouera s'il existe déjà un import annulé et un
--   import actif portant le même hash — c'est-à-dire dès que quelqu'un aura
--   utilisé ce que cette migration débloque.

BEGIN;

ALTER TABLE imports DROP CONSTRAINT IF EXISTS imports_org_hash_uniq;

DROP INDEX IF EXISTS imports_org_hash_actif_uniq;
CREATE UNIQUE INDEX imports_org_hash_actif_uniq
  ON imports (organisation_id, hash_fichier)
  WHERE hash_fichier IS NOT NULL
    AND statut NOT IN ('annule', 'echoue');

COMMENT ON INDEX imports_org_hash_actif_uniq IS
  'Un meme fichier ne peut etre importe deux fois SIMULTANEMENT, mais un '
  'import annule ou echoue libere son hash : on annule pour pouvoir '
  'recommencer. Voir migration 208.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
--   1. Le cycle complet : importer un fichier, l'annuler, le réimporter.
--      Le second import doit passer, avec sa propre ligne d'historique et sa
--      propre photo.
--   2. Le garde-fou tient toujours : importer deux fois le même fichier sans
--      annuler le premier doit être refusé, côté code comme côté base.
--   3. Les deux imports coexistent : l'annulé garde sa trace et son journal,
--      le nouveau vit sa vie.
