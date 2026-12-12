-- Migration 202 : une remise doit valoir exactement la ligne bancaire
--
-- Prérequis : migration 201 (statut 'sur_affecte').
--
-- ─── LE TROU, TROUVÉ LE 2026-12-12 ─────────────────────────────────────────
--
-- Question de Clément en voyant une ligne sur-affectée : « on a un crédit de
-- 1 000 €, comment on a pu affecter 1 500 € ? »
--
-- L'écran de lettrage, lui, refuse : peutValider() grise le bouton dès que la
-- somme dépasse le crédit disponible. Mais il existe une seconde porte, et
-- elle était grande ouverte : L'ENCAISSEMENT D'UNE REMISE.
--
--     remise de chèques      900 €   (500 + 400)
--     ligne bancaire         400 €
--     encaissement           -> ACCEPTÉ
--     résultat               900 € affectés sur 400 € reçus
--
-- Reproduit par le parcours normal, sans API, en deux clics.
--
-- ─── POURQUOI ÇA ARRIVE POUR DE VRAI ───────────────────────────────────────
--
-- Une remise de 900 € part à la banque. La banque n'en encaisse que 400 : un
-- chèque rejeté, ou un encaissement étalé sur deux jours. L'opérateur voit
-- arriver la ligne de 400 €, la rapproche de sa remise, valide. Rien ne
-- l'arrête, et jusqu'à la migration 201 la ligne s'affichait « 0,00 » en vert.
--
-- Variante plus banale encore : il se trompe de ligne bancaire.
--
-- ─── LA RÈGLE, FIXÉE PAR CLÉMENT LE 2026-12-12 ─────────────────────────────
--
-- « Pour une remise de chèque ou LCR, on doit avoir un montant identique. »
--
-- Une remise déposée en banque produit UNE ligne du montant exact de la
-- remise. Si la banque a encaissé moins, c'est que la remise réelle était
-- moindre : il faut retirer le chèque rejeté AVANT d'encaisser, pas constater
-- l'écart après.
--
-- CE QUI EST COMPARÉ. Non pas le crédit brut de la ligne, mais son crédit
-- DISPONIBLE — crédit moins ce qui y est déjà affecté par ailleurs. Deux
-- remises de 500 € sur une même ligne de 1 000 € restent donc possibles :
-- chacune égale le disponible au moment où on l'encaisse. L'égalité stricte
-- sur le crédit brut aurait interdit la seconde sans raison.
--
-- CE QUI N'EST PAS BLOQUÉ. Le lettrage partiel ordinaire : verser 600 € sur
-- une ligne de 1 000 € et laisser 400 € à affecter reste normal, c'est même
-- l'objet de l'onglet « Partielles ». La règle ne vaut que pour les remises,
-- où l'écart n'est jamais une intention.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Rejouer 147_encaisser_remise_v2.sql.

BEGIN;

CREATE OR REPLACE FUNCTION encaisser_remise_atomique(
  p_remise_id         uuid,
  p_id_ligne_bancaire text
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_statut     text;
  v_org        uuid := get_my_organisation_id();
  v_montant    numeric;   -- total de la remise
  v_credit     numeric;   -- crédit de la ligne bancaire
  v_deja       numeric;   -- déjà affecté sur cette ligne, hors remise en cours
  v_dispo      numeric;   -- ce qui reste réellement à affecter
  v_ecart      numeric;
BEGIN
  -- 1. Garde-fou statut
  SELECT statut INTO v_statut FROM remises WHERE id = p_remise_id;
  IF v_statut IS NULL THEN
    RAISE EXCEPTION 'Remise introuvable';
  END IF;
  IF v_statut = 'encaisse' THEN
    RAISE EXCEPTION 'Cette remise a déjà été encaissée';
  END IF;

  -- 2. NOUVEAU — le montant de la remise doit égaler le crédit disponible.
  --
  -- On somme les lettrages de la remise, et non remises.montant_total : c'est
  -- cette somme qui sera réellement portée sur la ligne bancaire à l'étape 4.
  -- Pour une LCR, les deux peuvent diverger ; c'est ce qui est écrit qui
  -- compte, pas ce qui est déclaré.
  SELECT COALESCE(SUM(montant), 0) INTO v_montant
  FROM   lettrages
  WHERE  remise_id = p_remise_id AND annule = false;

  SELECT COALESCE(credit, 0) INTO v_credit
  FROM   lignes_bancaires
  WHERE  id_operation = p_id_ligne_bancaire AND organisation_id = v_org;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ligne bancaire introuvable dans cette organisation.';
  END IF;

  SELECT COALESCE(SUM(montant), 0) INTO v_deja
  FROM   lettrages
  WHERE  id_ligne_bancaire = p_id_ligne_bancaire
    AND  organisation_id   = v_org
    AND  annule            = false
    AND  (remise_id IS NULL OR remise_id <> p_remise_id);

  v_dispo := ROUND(v_credit - v_deja, 2);
  v_ecart := ROUND(v_montant - v_dispo, 2);

  -- Le message nomme l'écart et dit quoi faire. « Montants différents » aurait
  -- laissé l'opérateur chercher lequel des deux est faux.
  IF ABS(v_ecart) > 0.005 THEN
    RAISE EXCEPTION
      'La remise (% €) ne correspond pas au crédit disponible sur cette opération (% €) — écart de % €. Ajustez les pièces ou le montant de la remise avant de l''encaisser.',
      TO_CHAR(v_montant, 'FM999999990.00'),
      TO_CHAR(v_dispo,   'FM999999990.00'),
      TO_CHAR(v_ecart,   'FM999999990.00');
  END IF;

  -- 3. Conflit avec un lettrage normal sur la même ligne + même facture
  IF EXISTS (
    SELECT 1
    FROM   lettrages conflit
    JOIN   lettrages rl ON rl.remise_id = p_remise_id
    WHERE  conflit.id_ligne_bancaire = p_id_ligne_bancaire
      AND  conflit.numero_facture    = rl.numero_facture
      AND  conflit.annule            = false
      AND  conflit.remise_id         IS NULL
      AND  conflit.mode NOT IN ('correction', 'dispatch')
      AND  conflit.numero_facture IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'doublon_lettrage';
  END IF;

  -- 4. Mise à jour atomique lettrages + remise
  UPDATE lettrages
  SET    id_ligne_bancaire = p_id_ligne_bancaire
  WHERE  remise_id = p_remise_id;

  UPDATE remises
  SET    statut            = 'encaisse',
         id_ligne_bancaire = p_id_ligne_bancaire,
         date_encaissement = current_date
  WHERE  id = p_remise_id;
END;
$$;

COMMENT ON FUNCTION encaisser_remise_atomique(uuid, text) IS
  'Encaisse une remise sur une ligne bancaire. Refuse si le total de la remise '
  'ne correspond pas au credit disponible de la ligne : une remise vaut '
  'exactement ce que la banque a encaisse. Voir migration 202.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Joué par l'API sur l'organisation de démo, pas depuis l'éditeur SQL : y
-- emprunter une identité avec `FROM utilisateurs LIMIT 1` tire n'importe quel
-- utilisateur, y compris celui d'une autre organisation. L'erreur a été faite
-- le 2026-12-12 sur le contrôle de la migration 201.
--
--   1. Une remise de 900 € sur une ligne de 400 € doit être REFUSÉE, avec un
--      message nommant l'écart de 500 €.
--   2. La même remise ramenée à 400 € doit passer, et solder la ligne.
--   3. Une remise de 500 € sur une ligne de 1 000 € déjà lettrée à 500 € doit
--      passer : le disponible vaut 500, l'égalité tient.
--   4. Le nombre de lignes 'sur_affecte' ne doit plus augmenter après un
--      encaissement.
