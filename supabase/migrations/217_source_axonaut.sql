-- Migration 217 : une facture peut venir d'Axonaut
--
-- ─── CE QUI S'EST PASSÉ ────────────────────────────────────────────────────
--
-- La première écriture réelle de la synchro Axonaut a été refusée :
--
--     new row for relation "factures" violates check constraint
--     "factures_source_check"
--
-- `factures.source` est contrainte depuis la migration 154 :
--
--     CHECK (source IN ('excel', 'odoo'))
--
-- La migration 216 écrit `source = 'axonaut'`, valeur que cette contrainte ne
-- connaît pas. J'avais relevé que les factures existantes portaient 'excel'
-- sans chercher la contrainte elle-même.
--
-- La base a fait son travail : transaction annulée, zéro facture écrite,
-- marque-page intact, message explicite. C'est exactement ce qu'on attend
-- d'un échec sur une table comptable.
--
-- ─── POURQUOI UNE VALEUR DE PLUS, ET PAS 'excel' ───────────────────────────
--
-- Il aurait été plus rapide d'écrire 'excel' pour passer la contrainte. Ce
-- serait un mensonge : une facture arrivée par la synchro n'a pas été importée
-- à la main depuis un tableur.
--
-- La colonne `source` sert à savoir d'où vient une pièce quand un chiffre
-- devient douteux. La fausser pour gagner cinq minutes rendrait ce diagnostic
-- impossible — et dans six mois, personne ne se souviendrait du raccourci.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   ALTER TABLE factures DROP CONSTRAINT factures_source_check;
--   ALTER TABLE factures ADD CONSTRAINT factures_source_check
--     CHECK (source IN ('excel', 'odoo'));
--
--   Ce retour échouera dès qu'une facture 'axonaut' existera, et c'est bien :
--   il faudrait d'abord décider quoi faire de ces pièces.

BEGIN;

ALTER TABLE factures DROP CONSTRAINT IF EXISTS factures_source_check;

ALTER TABLE factures
  ADD CONSTRAINT factures_source_check
  CHECK (source IN ('excel', 'odoo', 'axonaut'));

COMMENT ON COLUMN factures.source IS
  'D''ou vient la piece : excel (import manuel), odoo ou axonaut (synchro '
  'automatique). Sert au diagnostic quand un montant devient douteux. '
  'Voir migrations 154 et 217.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① La contrainte accepte les trois valeurs et rien d'autre. Le premier INSERT
--    doit REUSSIR, le second ECHOUER. ROLLBACK a la fin, rien n'est conserve.
--
--   BEGIN;
--   INSERT INTO factures (organisation_id, numero_piece, code_client, montant_ttc, source)
--   SELECT id, 'ZZ-TEST-SRC', 'ZZ00000', 1, 'axonaut'
--   FROM   organisations WHERE code_org = 'C-000003';
--
--   INSERT INTO factures (organisation_id, numero_piece, code_client, montant_ttc, source)
--   SELECT id, 'ZZ-TEST-SRC2', 'ZZ00000', 1, 'nimporte_quoi'
--   FROM   organisations WHERE code_org = 'C-000003';
--   ROLLBACK;
--
--    Le second doit dire « violates check constraint factures_source_check ».
--
-- ② Rien n'a bouge sur l'existant : la repartition des sources est inchangee.
--
--   SELECT source, count(*) FROM factures f
--   JOIN   organisations o ON o.id = f.organisation_id
--   WHERE  o.code_org = 'C-000003'
--   GROUP  BY source ORDER BY count(*) DESC;
