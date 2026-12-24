-- Migration 224 : l'âge d'une facture réglée cesse de grandir
--
-- ─── CE QU'ON VOIT AUJOURD'HUI ─────────────────────────────────────────────
--
-- Dans le compte client, la colonne Ancienneté affiche
-- `aujourd'hui − date_emission`. Pour une facture encore due, c'est juste :
-- elle vieillit vraiment. Pour une facture RÉGLÉE, le nombre continue de
-- monter année après année — une pièce soldée en 2024 affiche 785 jours, et
-- en affichera 1 150 dans un an.
--
-- Ce n'est pas seulement faux, c'est trompeur dans le mauvais sens : le badge
-- passe au rouge au-delà de 90 jours, donc des factures payées depuis
-- longtemps crient à l'écran au milieu de celles qui attendent vraiment.
--
-- ─── POURQUOI UNE COLONNE ET PAS UN CALCUL À L'AFFICHAGE ───────────────────
--
-- Parce que DEUX écrans chargent déjà les factures réglées par des requêtes
-- séparées — `useFacturesClient` pour le dépliage d'un client,
-- `RecapCompteClient` pour sa fenêtre flottante — et l'export comptable en
-- aura besoin aussi. Un calcul recopié à trois endroits est exactement le
-- motif qui a produit les trois définitions de l'encours.
--
-- Le délai de règlement n'est d'ailleurs pas un détail d'affichage : c'est un
-- chiffre de gestion. « Combien de temps ce client met-il à payer » se
-- totalise, se trie et s'exporte.
--
-- ─── LE DÉCLENCHEUR SURVEILLE LA COLONNE, PAS LES ÉCRITURES ────────────────
--
-- Il est posé sur `factures.reste_du` et non dans `sync_reste_du`. C'est
-- volontaire : `reste_du` est écrit par au moins QUATRE chemins — le trigger
-- de lettrage, le trigger de remboursement, la synchro Axonaut et l'import de
-- factures. Se brancher sur l'un d'eux laisserait les trois autres dehors.
--
-- En surveillant la colonne elle-même, on attrape le franchissement du zéro
-- quelle que soit sa cause, y compris celles qui n'existent pas encore.
--
-- ─── CE QU'IL NE PEUT PAS SAVOIR ───────────────────────────────────────────
--
-- Une facture déjà soldée AVANT la mise en service d'Ockham n'a jamais
-- franchi le zéro ici : elle est née à zéro. Le rattrapage ci-dessous lui
-- cherche une date dans ses lettrages ; s'il n'en trouve aucune,
-- `date_reglement` reste NULL et l'écran n'affiche PAS d'âge plutôt qu'un
-- nombre inventé. Mesuré sur SAS MELEZE le 2026-12-23 : environ 3 500
-- factures sont dans ce cas, réglées dans Axonaut avant la bascule.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP TRIGGER IF EXISTS tr_date_reglement ON factures;
--   DROP FUNCTION IF EXISTS fn_date_reglement();
--   ALTER TABLE factures DROP COLUMN IF EXISTS date_reglement;

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. La colonne
-- ═══════════════════════════════════════════════════════════════════════════
ALTER TABLE factures
  ADD COLUMN IF NOT EXISTS date_reglement date;

COMMENT ON COLUMN factures.date_reglement IS
  'Jour ou le reste du a atteint zero. NULL tant que la facture est due, et '
  'NULL aussi pour les pieces soldees hors Ockham dont on ignore la date. '
  'Pose par le trigger tr_date_reglement. Voir migration 224.';

-- ═══════════════════════════════════════════════════════════════════════════
--  2. Le déclencheur
-- ═══════════════════════════════════════════════════════════════════════════
--
-- LE SEUIL EST LE MÊME QU'AILLEURS : 0,005 €. C'est celui de la vue, du
-- lettrage et de `creer_compensation_atomique`. Un quatrième seuil ici
-- ferait qu'une facture serait « soldée » pour l'un et pas pour l'autre.
--
-- UN AVOIR EST TRAITÉ COMME LE RESTE. Son reste dû part négatif et remonte
-- vers zéro : le jour où il l'atteint, il est consommé. C'est bien une date
-- de règlement au sens de « cette pièce ne bouge plus ».
--
-- LA RÉOUVERTURE EFFACE LA DATE. Une correction qui ramène du restant dû
-- remet la facture en vie ; garder l'ancienne date afficherait un délai de
-- règlement sur une pièce de nouveau due.
CREATE OR REPLACE FUNCTION fn_date_reglement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF abs(COALESCE(NEW.reste_du, 0)) <= 0.005 THEN
    -- Déjà datée : on n'écrase pas. Un second passage à zéro le même jour
    -- n'a pas à repousser la date du premier.
    IF NEW.date_reglement IS NULL THEN
      NEW.date_reglement := current_date;
    END IF;
  ELSE
    NEW.date_reglement := NULL;
  END IF;
  RETURN NEW;
END;
$$;

-- BEFORE et non AFTER : on modifie NEW, donc l'écriture se fait dans la même
-- passe, sans second UPDATE qui relancerait le trigger.
--
-- 🔴 SUR UPDATE SEULEMENT, JAMAIS SUR INSERT, et ce n'est pas un détail.
--
-- Une première version portait `BEFORE INSERT OR UPDATE`. Elle aurait marqué
-- CHAQUE FACTURE NEUVE comme réglée le jour de sa création. Deux raisons qui
-- se cumulent :
--
--   • une facture naît souvent avec `reste_du` à NULL, et la colonne n'est
--     remplie qu'ensuite par `trg_init_reste_du_facture`, qui la pose à
--     `montant_ttc` ;
--   • entre deux triggers BEFORE sur la même table, Postgres respecte
--     l'ordre ALPHABÉTIQUE des noms. `tr_date_reglement` passe avant
--     `trg_init_reste_du_facture` — il verrait donc le NULL, le lirait comme
--     un zéro, et daterait le règlement d'une facture qui vient d'être émise.
--
-- Sur UPDATE seul, le problème disparaît et rien n'est perdu : les quatre
-- chemins qui modifient `reste_du` — lettrage, remboursement, synchro
-- Axonaut, import de factures — font tous un UPDATE qui cite la colonne, donc
-- le trigger les voit tous. Une facture réellement née soldée reste à NULL,
-- ce qui est le bon état : on ignore quand elle a été réglée.
DROP TRIGGER IF EXISTS tr_date_reglement ON factures;
CREATE TRIGGER tr_date_reglement
  BEFORE UPDATE OF reste_du ON factures
  FOR EACH ROW EXECUTE FUNCTION fn_date_reglement();

-- ═══════════════════════════════════════════════════════════════════════════
--  3. Le rattrapage de l'existant
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Pour les factures déjà soldées, la date est celle du DERNIER lettrage non
-- annulé : c'est lui qui a fini de les éteindre.
--
-- CE RATTRAPAGE NE DÉCLENCHE PAS LE TRIGGER, et c'est voulu. `UPDATE OF
-- reste_du` ne se déclenche que si la colonne figure dans le SET ; ici on
-- n'écrit que `date_reglement`. La date du dernier lettrage est donc posée
-- telle quelle, sans être remplacée par la date du jour.
--
-- Le `date_reglement IS NULL` final le rend rejouable sans effet.
UPDATE factures f
SET    date_reglement = l.dernier
FROM  (SELECT numero_facture, organisation_id, max(date_lettrage) AS dernier
       FROM   lettrages
       WHERE  annule = false AND numero_facture IS NOT NULL
       GROUP  BY 1, 2) l
WHERE  f.numero_piece    = l.numero_facture
  AND  f.organisation_id = l.organisation_id
  AND  abs(COALESCE(f.reste_du, 0)) <= 0.005
  AND  f.date_reglement IS NULL;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 1. Combien de factures soldées ont désormais une date, et combien n'en
--    auront jamais — celles réglées hors Ockham.
--
--   SELECT o.nom,
--          count(*) FILTER (WHERE abs(f.reste_du) <= 0.005)                               AS soldees,
--          count(*) FILTER (WHERE abs(f.reste_du) <= 0.005 AND f.date_reglement IS NOT NULL) AS datees,
--          count(*) FILTER (WHERE abs(f.reste_du) <= 0.005 AND f.date_reglement IS NULL)     AS sans_date,
--          count(*) FILTER (WHERE abs(f.reste_du) >  0.005 AND f.date_reglement IS NOT NULL) AS incoherentes
--   FROM   factures f JOIN organisations o ON o.id = f.organisation_id
--   GROUP  BY 1 ORDER BY 2 DESC;
--
--   ATTENDU : `incoherentes` a ZERO partout — une facture due ne peut pas
--   porter de date de reglement. Sur SAS MELEZE, `sans_date` doit tourner
--   autour de 3 500 : les pieces reglees dans Axonaut avant la bascule.
--
-- 2. Le delai de reglement est-il plausible ? Une date ANTERIEURE a
--    l'emission signalerait un lettrage antidate.
--
--   SELECT count(*) AS delais_negatifs
--   FROM   factures
--   WHERE  date_reglement IS NOT NULL AND date_reglement < date_emission;
--
--   ATTENDU : zero, ou un petit nombre explicable par des imports historiques.
--
-- 3. NON-REGRESSION, a faire depuis l'APPLICATION et non ici : lettrer une
--    facture jusqu'a la solder, verifier que son age se fige ; puis la
--    rouvrir par une correction, verifier que l'age repart.
