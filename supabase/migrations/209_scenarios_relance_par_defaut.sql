-- Migration 209 : des modèles de relance prêts à l'emploi dans toute organisation
--
-- ─── LE PROBLÈME ───────────────────────────────────────────────────────────
--
-- Une organisation qui vient d'être créée n'a AUCUN scénario de relance. Les
-- seuls INSERT de modèles jamais écrits ciblaient `slug = 'elise-lyon'`
-- (migrations 042 et 152) : ils ne servent personne d'autre.
--
-- Conséquence concrète : un nouveau client ouvre l'écran de relance, la liste
-- des scénarios est vide, il ne peut rien envoyer avant d'avoir rédigé lui-même
-- trois ou quatre modèles de mail. C'est le premier geste du produit, et il
-- commence par une page blanche. C'est ce qui tient la note de mise en service
-- à 4/10.
--
-- ─── CE QUE FAIT CETTE MIGRATION ───────────────────────────────────────────
--
--   A. RATTRAPAGE    toute organisation existante SANS aucun scénario reçoit
--                    les quatre modèles
--   B. À LA CRÉATION un déclencheur les pose sur chaque organisation créée
--                    désormais — personne ne retombe sur une page blanche
--
-- Les deux appellent LA MÊME fonction. Les textes n'existent donc qu'à un seul
-- endroit : corriger une formulation un jour se fera en un seul geste, et un
-- audit n'a qu'une version à lire.
--
-- ─── D'OÙ VIENNENT LES TEXTES, et ce que j'y ai changé ─────────────────────
--
-- Clément les a repris des quatre scénarios réellement utilisés sur le compte
-- Melèze (C-000003) : trois externes (client) et un interne (commercial). Ils
-- sont éprouvés en production, ce qu'un modèle rédigé de zéro ne serait pas.
--
-- Trois corrections, et uniquement celles-là :
--
--   1. LE NOM D'UN AUTRE CLIENT EN DUR. Deux objets portaient « Elise Lyon » —
--      le socle de Melèze a été copié de celui d'Elise Lyon sans être adapté.
--      Laissé tel quel, CHAQUE nouveau client aurait découvert le nom d'un
--      autre dans ses propres modèles de mail, et l'aurait envoyé à ses
--      débiteurs. Remplacé par la balise [Nom organisation], qui vaut le nom de
--      la structure active à l'envoi.
--
--   2. « solde impayé de [Montant dû] € » DONNAIT DEUX FOIS L'EURO.
--      resolveBalises() remplace [Montant dû] par un montant déjà formaté en
--      euros : « un solde impayé de 1 200,00 € € ». Dans une mise en demeure,
--      c'est-à-dire la pièce la plus formelle de la chaîne. Le « € » en trop
--      est retiré.
--
--   3. Deux fautes : « votre compréhensions » et une double espace.
--
-- Rien d'autre n'est touché : ni le ton, ni la structure, ni les délais
-- annoncés. Clément a validé les textes par ailleurs.
--
-- ─── CE QUI N'EST DÉLIBÉRÉMENT PAS FAIT ────────────────────────────────────
--
-- Une organisation qui possède DÉJÀ au moins un scénario n'est pas touchée,
-- même si elle n'en a qu'un. Quelqu'un qui a commencé à rédiger ses modèles a
-- fait un choix ; lui ajouter quatre modèles qu'il n'a pas demandés le ferait
-- relancer avec un texte qu'il n'a pas écrit. Elise Lyon et Melèze gardent donc
-- les leurs, intacts.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP TRIGGER IF EXISTS trg_organisations_scenarios_defaut ON organisations;
--   DROP FUNCTION IF EXISTS pose_scenarios_par_defaut();
--   DROP FUNCTION IF EXISTS installer_scenarios_par_defaut(uuid);
--
--   Les scénarios déjà posés restent : ce sont des modèles de mail, un admin
--   les supprime depuis l'écran Scénarios s'il n'en veut pas.

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  LA SOURCE UNIQUE DES TEXTES
-- ═══════════════════════════════════════════════════════════════════════════
--
-- SECURITY DEFINER : la fonction écrit pour une organisation qui n'est pas
-- forcément celle de l'appelant (le rattrapage en traite plusieurs, le
-- déclencheur en traite une qui vient de naître et dont personne n'est encore
-- membre). La policy RLS de scenarios_relance la refuserait sinon.
--
-- Elle renvoie le nombre de scénarios posés : 0 signifie « l'organisation en
-- avait déjà », ce qui est un résultat normal, pas une erreur.

CREATE OR REPLACE FUNCTION installer_scenarios_par_defaut(p_organisation_id uuid)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_poses int;
BEGIN
  IF p_organisation_id IS NULL THEN
    RETURN 0;
  END IF;

  -- Le garde-fou qui rend la fonction rejouable sans degat. Il n'existe aucune
  -- contrainte d'unicite sur scenarios_relance : sans ce test, un second
  -- passage doublerait les quatre modeles.
  IF EXISTS (SELECT 1 FROM scenarios_relance WHERE organisation_id = p_organisation_id) THEN
    RETURN 0;
  END IF;

  INSERT INTO scenarios_relance (organisation_id, nom, niveau, type, objet, corps_texte)
  VALUES
    -- ── Niveau 1, interne : on alerte le commercial avant le client ────────
    (p_organisation_id,
     'Notification Commercial',
     1,
     'interne',
     '[ We Need You ] [Nom client] - [Montant dû]',
     'Hello, <br><br>Ton client, [Nom client], a un encours de [Montant dû]. <br><br>Peux-tu prendre le lead et organiser un point de suivi avec lui pour discuter des impayés et valider la mise en paiement ? <br><br>[Tableau Factures]<br><br>Merci pour ton aide, n''hésite pas à nous mettre dans la boucle si besoin.'),

    -- ── Niveau 1, externe : premier contact, ton neutre ────────────────────
    (p_organisation_id,
     'Relance Standard',
     1,
     'externe',
     '[ Important ] - [Nom organisation] - Relance - [Nom client] - [Montant dû]',
     'Bonjour,<br><br>Sauf erreur de ma part, les factures jointes à ce message représentent un solde de [Montant dû] toujours en attente de règlement.<br><br>Les factures sont disponibles en cliquant sur les numéros ci-dessous. <br><br>[Tableau Factures]<br><br>Pourriez-vous m''indiquer une date prévisionnelle de paiement ?<br><br><br>En vous remerciant par avance,'),

    -- ── Niveau 2, externe : on annonce la suspension ───────────────────────
    (p_organisation_id,
     'Relance Blocage',
     2,
     'externe',
     '[ Alerte ] - Relance Impayés - [Nom client] - [Code client]',
     'Bonjour, <br><br>Malgré plusieurs relances demeurées sans effet de votre part, nous vous prions de bien vouloir procéder au règlement des factures concernées par la présente relance dans un délai de huit jours.<br><br>À défaut de paiement dans ce délai, nous nous réservons le droit de suspendre nos interventions jusqu''à régularisation complète de votre situation.<br><br>Les factures sont disponibles en cliquant sur les numéros ci-dessous. <br><br>[Tableau Factures]<br><br>En vous remerciant pour votre compréhension.'),

    -- ── Niveau 3, externe : mise en demeure ────────────────────────────────
    (p_organisation_id,
     'Relance MED',
     3,
     'externe',
     '[ Urgent ] [Nom organisation] - Mise en demeure de paiement - [Nom client] - [Date du jour]',
     'Madame, Monsieur,<br><br>Sauf erreur de notre part, votre compte présente à ce jour un solde impayé de [Montant dû] correspondant à la/aux facture(s) suivante(s) :<br><br>Les factures sont disponibles en cliquant sur les numéros ci-dessous. <br><br>[Tableau Factures]<br><br>Malgré nos relances, nous n''avons reçu ni règlement ni retour de votre part.<br><br>Nous vous mettons en demeure de procéder au règlement intégral de cette somme dans un délai de 8 jours calendaires à compter de la date du présent mail.<br>Passé ce délai, et sans accord préalable de votre part, nous nous verrons contraints d''engager une procédure de recouvrement. <br><br>Nous restons disponibles pour échanger sur une modalité de règlement avant cette échéance.<br><br>Cordialement,');

  GET DIAGNOSTICS v_poses = ROW_COUNT;
  RETURN v_poses;
END;
$$;

COMMENT ON FUNCTION installer_scenarios_par_defaut(uuid) IS
  'Pose les quatre modeles de relance par defaut sur une organisation qui n''en '
  'a aucun. Ne touche jamais une organisation qui en possede deja, meme un '
  'seul. Renvoie le nombre pose, 0 si rien a faire. Voir migration 209.';

-- ═══════════════════════════════════════════════════════════════════════════
--  B. À LA CRÉATION D'UNE ORGANISATION
-- ═══════════════════════════════════════════════════════════════════════════
--
-- POURQUOI LE BLOC EXCEPTION. Créer une organisation est le tout premier geste
-- d'un client. S'il échouait parce que des modèles de mail n'ont pas pu
-- s'écrire, l'inscription serait bloquée par un détail de confort. Le
-- déclencheur signale et laisse passer : au pire le client retrouve une liste
-- vide, c'est-à-dire exactement la situation d'aujourd'hui.
--
-- Même parti que journaliser_geste() en migration 206 : un accessoire ne fait
-- jamais tomber le geste principal.

CREATE OR REPLACE FUNCTION pose_scenarios_par_defaut()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    PERFORM installer_scenarios_par_defaut(NEW.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Scenarios par defaut non poses sur l''organisation % : %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_organisations_scenarios_defaut ON organisations;
CREATE TRIGGER trg_organisations_scenarios_defaut
  AFTER INSERT ON organisations
  FOR EACH ROW EXECUTE FUNCTION pose_scenarios_par_defaut();

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  A. RATTRAPAGE DES ORGANISATIONS DÉJÀ EN BASE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Le test « aucun scenario » est dans la fonction, pas ici : une organisation
-- servie est donc forcement une organisation qui n'avait rien.
--
-- POURQUOI APRÈS LE COMMIT, et non dedans. L'éditeur SQL de Supabase n'affiche
-- que le résultat de la DERNIÈRE instruction : placé avant un COMMIT, ce SELECT
-- rendait « Success. No rows returned » et le rattrapage se faisait en aveugle.
-- Il est donc la dernière instruction du script, et son tableau EST le compte
-- rendu : une ligne par organisation, le nombre de scénarios posés en face.
--
-- Le sortir de la transaction ne coûte rien : chaque appel écrit ses quatre
-- lignes d'un seul INSERT, donc reste atomique, et la fonction est rejouable.

SELECT o.code_org, o.nom, installer_scenarios_par_defaut(o.id) AS scenarios_poses
FROM   organisations o
ORDER  BY o.nom;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① Plus aucune organisation sans scénario — doit renvoyer zéro ligne.
--
--   SELECT o.code_org, o.nom
--   FROM   organisations o
--   WHERE  NOT EXISTS (SELECT 1 FROM scenarios_relance s
--                      WHERE s.organisation_id = o.id);
--
-- ② Aucun doublon : la fonction est rejouable. Relancer le rattrapage une
--    seconde fois doit afficher 0 partout.
--
--   SELECT o.nom, installer_scenarios_par_defaut(o.id) FROM organisations o;
--
-- ③ Plus aucun nom de client en dur dans un objet. Seule Elise Lyon a le droit
--    de porter le sien — remplacer C-000001 par son vrai code si besoin.
--
--   SELECT o.code_org, s.niveau, s.objet
--   FROM   scenarios_relance s
--   JOIN   organisations o ON o.id = s.organisation_id
--   WHERE  s.objet ILIKE '%elise%' AND o.slug <> 'elise-lyon';
--
-- ④ Elise Lyon et Melèze n'ont pas bougé : leur compte de scénarios doit être
--    celui d'avant la migration (3 pour Elise Lyon, 4 pour Melèze).
--
--   SELECT o.code_org, o.nom, count(s.id) AS nb
--   FROM   organisations o
--   LEFT   JOIN scenarios_relance s ON s.organisation_id = o.id
--   GROUP  BY o.code_org, o.nom
--   ORDER  BY o.nom;
--
-- ⑤ À L'ÉCRAN, et c'est le seul contrôle qui prouve la mise en service :
--    ouvrir l'écran de relance sur une organisation servie, choisir chaque
--    scénario, et LIRE l'aperçu. Vérifier que l'objet affiche bien le nom de
--    la structure — et non un blanc. C'est ce que le patch front conditionne.
