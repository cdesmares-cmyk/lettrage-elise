-- Migration 205 : une compensation et une correction doivent s'équilibrer
--
-- ─── CE QUI A ÉTÉ CONSTATÉ LE 2026-12-12 ───────────────────────────────────
--
-- Pendant un test métier mené par l'API, deux écritures sont passées sans la
-- moindre résistance :
--
--     compensation   -100 € puis +250 €   ->  150 € créés de rien
--     correction     -100 € puis +400 €   ->  300 € créés de rien
--
-- Les deux écrans posent pourtant le contrôle. ModalCompensation vérifie que
-- la somme est nulle, et ModalCorrection va plus loin : il contrôle l'écart
-- sur les ÉCRITURES construites, pas sur la saisie, parce que c'est la
-- répartition au prorata qui fabrique les lignes réellement insérées.
--
-- Mais la base, elle, acceptait tout. L'invariant le plus fondamental de
-- l'outil — on ne crée ni ne détruit d'argent en déplaçant une imputation —
-- ne vivait que dans deux composants React.
--
-- ─── POURQUOI LE DESCENDRE EN BASE ─────────────────────────────────────────
--
-- Ce n'est pas une faille : il faut être authentifié pour écrire. C'est une
-- asymétrie. Un garde-fou écrit à deux endroits finit par diverger : il suffit
-- d'un troisième écran, d'une Edge Function, d'un import ou d'un correctif
-- appliqué d'un seul côté.
--
-- Et le modèle existe déjà ici : fn_valider_date_lettrage (migration 103)
-- refuse en base un lettrage dont la date ne correspond pas à l'opération
-- bancaire. Cette migration applique le même principe à la somme.
--
-- ─── POURQUOI UN CONSTRAINT TRIGGER DIFFÉRÉ, ET PAS UN TRIGGER ORDINAIRE ───
--
-- Une compensation s'écrit en DEUX lignes, dans un seul INSERT :
--
--     ligne 1   TST-AV1   -300      <- un trigger ordinaire verrait -300
--     ligne 2   TST-F8    +300         et refuserait immédiatement
--
-- Un trigger ordinaire se déclenche après chaque ligne et verrait toujours un
-- déséquilibre transitoire. Un CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY
-- DEFERRED attend la fin de la transaction, quand le groupe est complet.
--
-- VÉRIFIÉ AVANT D'ÉCRIRE : les deux écrans insèrent bien leurs lignes en un
-- seul appel — `supabase.from('lettrages').insert(rows)` avec le tableau
-- entier. Un jour où l'un d'eux les écrirait une par une, le contrôle
-- refuserait à juste titre : deux appels séparés, ce sont deux transactions,
-- et la première laisserait la comptabilité fausse entre les deux.
--
-- ─── LES DONNÉES EXISTANTES LA RESPECTENT-ELLES ? ──────────────────────────
--
-- Oui, mesuré sur l'ensemble de la base avant application, toutes
-- organisations confondues : zéro compensation et zéro correction
-- déséquilibrée. La règle ne bloque donc aucun historique.
--
-- Le trigger ne revalide pas le passé — il ne se déclenche qu'à l'écriture.
-- Mais ANNULER une ligne est un UPDATE : si quelqu'un annulait une seule
-- ligne d'un groupe, le reste ne s'équilibrerait plus et le refus tomberait.
-- C'est voulu, et c'est même le cœur du sujet : on annule une compensation
-- entière, jamais la moitié. Les deux écrans le font déjà, en filtrant sur
-- compensation_id ou correction_id.
--
-- ─── CE QUE CETTE MIGRATION NE FAIT PAS ────────────────────────────────────
--
-- Elle n'interdit pas d'affecter plus que le crédit d'une ligne bancaire.
-- Les deux portes réelles sont déjà fermées : l'écran de lettrage grise son
-- bouton (peutValider), et l'encaissement de remise refuse depuis la
-- migration 202. Poser une troisième règle supposerait d'exempter les modes
-- 'correction' et 'dispatch', qui écrivent des montants négatifs et des lignes
-- en -C pointant vers des opérations inexistantes — une exemption mal posée
-- bloquerait un parcours légitime, et cela se découvrirait en production.
--
-- Décision prise avec Clément : le lot 1 a rendu ces anomalies visibles, ce
-- qui était l'urgence. Le verrouillage attendra d'en avoir besoin.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP TRIGGER IF EXISTS tr_equilibre_groupe_lettrage ON lettrages;
--   DROP FUNCTION IF EXISTS fn_equilibre_groupe_lettrage();

BEGIN;

CREATE OR REPLACE FUNCTION fn_equilibre_groupe_lettrage()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_groupe uuid;
  v_type   text;
  v_somme  numeric;
  v_nb     integer;
BEGIN
  -- Le trigger est différé : NEW porte la dernière ligne touchée du groupe,
  -- et l'on recalcule la somme de tout le groupe, pas seulement d'elle.
  IF TG_OP = 'DELETE' THEN
    v_groupe := COALESCE(OLD.compensation_id, OLD.correction_id);
    v_type   := CASE WHEN OLD.compensation_id IS NOT NULL THEN 'compensation' ELSE 'correction' END;
  ELSE
    v_groupe := COALESCE(NEW.compensation_id, NEW.correction_id);
    v_type   := CASE WHEN NEW.compensation_id IS NOT NULL THEN 'compensation' ELSE 'correction' END;
  END IF;

  -- Les lettrages ordinaires n'appartiennent à aucun groupe : rien à vérifier.
  IF v_groupe IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(SUM(montant), 0), COUNT(*)
    INTO v_somme, v_nb
  FROM   lettrages
  WHERE  (compensation_id = v_groupe OR correction_id = v_groupe)
    AND  annule = false;

  -- Groupe entièrement annulé ou supprimé : plus rien à équilibrer. C'est le
  -- cas normal d'une annulation, et aussi celui d'un groupe historiquement
  -- déséquilibré qu'on défait en entier — on ne veut pas l'empêcher.
  IF v_nb = 0 THEN
    RETURN NULL;
  END IF;

  IF ABS(v_somme) > 0.005 THEN
    RAISE EXCEPTION
      'Cette % ne s''équilibre pas : la somme de ses % lignes actives vaut % € au lieu de zéro. Déplacer une imputation ne doit ni créer ni détruire d''argent.',
      v_type, v_nb, TO_CHAR(v_somme, 'FM999999990.00');
  END IF;

  RETURN NULL;
END;
$$;

-- CONSTRAINT TRIGGER : le seul type de trigger qui sache être différé.
-- INITIALLY DEFERRED le repousse à la validation de la transaction, quand
-- toutes les lignes du groupe sont écrites.
DROP TRIGGER IF EXISTS tr_equilibre_groupe_lettrage ON lettrages;

CREATE CONSTRAINT TRIGGER tr_equilibre_groupe_lettrage
  AFTER INSERT OR UPDATE OR DELETE ON lettrages
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION fn_equilibre_groupe_lettrage();

COMMENT ON FUNCTION fn_equilibre_groupe_lettrage() IS
  'Refuse une compensation ou une correction dont la somme des lignes actives '
  'n''est pas nulle. Differe a la fin de la transaction, car un groupe s''ecrit '
  'en plusieurs lignes. Voir migration 205.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Audit par l'API, avec un vrai compte.
--
--   1. Une compensation équilibrée (-300 / +300) PASSE.
--   2. Une compensation déséquilibrée (-100 / +250) est REFUSÉE, avec un
--      message nommant l'écart.
--   3. Annuler une compensation ENTIÈRE passe — toutes ses lignes deviennent
--      inactives, il n'y a plus rien à équilibrer.
--   4. Annuler UNE SEULE ligne d'une compensation est REFUSÉ.
--   5. Non-régression : un lettrage ordinaire, sans compensation_id ni
--      correction_id, n'est pas affecté.
--
-- Le point 5 est le plus important : ce trigger se déclenche sur TOUTES les
-- écritures de la table. S'il ralentissait ou refusait un lettrage simple,
-- il bloquerait le travail quotidien.
