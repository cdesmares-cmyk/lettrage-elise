-- Migration 210 : retirer le nom d'un client des modèles d'une autre organisation
--
-- ─── CE QUE LA 209 A RÉVÉLÉ ────────────────────────────────────────────────
--
-- La migration 209 a posé les quatre modèles par défaut sur les organisations
-- qui n'en avaient aucun. Le contrôle qui a suivi a montré que TROIS objets
-- déjà en base portent « Elise Lyon » dans une organisation qui n'est pas la
-- sienne :
--
--   C-000003  SAS MELEZE    Relance Standard  « [ Important ] - Elise Lyon Relance - … »
--   C-000003  SAS MELEZE    Relance MED       « [ Urgent ] ELISE Lyon - Mise en demeure… »
--   C-000004  OCKHAM Démo   Relance Standard  « [ Important ] - Elise Lyon Relance - … »
--
-- L'origine est connue : le socle de Melèze a été copié depuis celui d'Elise
-- Lyon sans être adapté, et celui de la démo depuis Melèze.
--
-- Ce que ça produit concrètement : une mise en demeure part chez un débiteur de
-- Melèze avec le nom d'un autre client d'Ockham dans la ligne objet. Et un
-- prospect à qui l'on fait une démonstration lit ce nom dans les modèles.
--
-- ─── POURQUOI LA 209 NE L'A PAS CORRIGÉ ────────────────────────────────────
--
-- installer_scenarios_par_defaut() saute toute organisation possédant déjà au
-- moins un scénario. C'est voulu : réécrire les modèles de quelqu'un qui a
-- commencé à les travailler lui ferait relancer avec un texte qu'il n'a pas
-- écrit. La règle reste la bonne par défaut — elle demandait juste cette
-- exception, ciblée et nominative.
--
-- ─── DEUX GESTES, ET RIEN D'AUTRE ──────────────────────────────────────────
--
--   A. Les trois objets sont réécrits avec la balise [Nom organisation], qui
--      vaut le nom de la structure active à l'envoi. Les CORPS ne sont pas
--      touchés : le contrôle ne les a pas trouvés porteurs du nom.
--
--   B. OCKHAM Démo, qui n'avait que ce seul modèle, reçoit les trois autres du
--      socle. C'est l'organisation qui sert à montrer le produit : sans niveau
--      2, sans mise en demeure et sans notification interne, elle ne montre
--      pas l'escalade, qui est l'argument de vente.
--
-- Melèze, elle, garde ses quatre modèles. Seuls ses deux objets sont corrigés.
--
-- ─── CE QUI N'EST PAS FAIT ─────────────────────────────────────────────────
--
-- Elise Lyon n'est pas touchée. Ses objets portent son propre nom, ce qui est
-- légitime. Deux sujets la concernent et relèvent de son arbitrage, pas d'une
-- migration : « Scénario Test » et « Relance douce » ont le même objet et le
-- même niveau — deux entrées indiscernables, dont une nommée « Test » — et elle
-- n'a aucun modèle de niveau 3, donc pas de mise en demeure.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   UPDATE scenarios_relance s SET objet = '[ Important ] - Elise Lyon Relance - [Nom client] - [Montant dû]'
--   FROM organisations o WHERE o.id = s.organisation_id
--     AND o.code_org IN ('C-000003','C-000004') AND s.nom = 'Relance Standard';
--
--   UPDATE scenarios_relance s SET objet = '[ Urgent ] ELISE Lyon - Mise en demeure de paiement - [Nom client] - [Date du jour]'
--   FROM organisations o WHERE o.id = s.organisation_id
--     AND o.code_org = 'C-000003' AND s.nom = 'Relance MED';
--
--   DELETE FROM scenarios_relance s USING organisations o
--   WHERE o.id = s.organisation_id AND o.code_org = 'C-000004'
--     AND s.nom IN ('Notification Commercial','Relance Blocage','Relance MED');

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  A. LES TROIS OBJETS
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Le ciblage ne repose PAS sur le nom du scénario, qu'un admin peut renommer,
-- mais sur ce qu'on veut réellement corriger : un objet qui contient « elise »
-- dans une organisation qui n'est pas Elise Lyon. Si l'un des trois a été
-- corrigé à la main entre-temps, il n'est simplement pas repris.
--
-- La valeur cible est écrite en clair plutôt que calculée par replace() : un
-- audit lit le texte exact qui part en production, sans avoir à dérouler une
-- substitution dans sa tête.

UPDATE scenarios_relance s
SET    objet = '[ Important ] - [Nom organisation] - Relance - [Nom client] - [Montant dû]'
FROM   organisations o
WHERE  o.id = s.organisation_id
  AND  o.slug IS DISTINCT FROM 'elise-lyon'
  AND  s.objet ILIKE '%elise%'
  AND  s.niveau = 1
  AND  s.type   = 'externe';

UPDATE scenarios_relance s
SET    objet = '[ Urgent ] [Nom organisation] - Mise en demeure de paiement - [Nom client] - [Date du jour]'
FROM   organisations o
WHERE  o.id = s.organisation_id
  AND  o.slug IS DISTINCT FROM 'elise-lyon'
  AND  s.objet ILIKE '%elise%'
  AND  s.niveau = 3
  AND  s.type   = 'externe';

-- ═══════════════════════════════════════════════════════════════════════════
--  B. COMPLÉTER OCKHAM DÉMO
-- ═══════════════════════════════════════════════════════════════════════════
--
-- installer_scenarios_par_defaut() refuse une organisation qui a déjà un
-- scénario, et c'est très bien ainsi. On n'insère donc que les TROIS modèles
-- manquants, sans toucher au premier — qui vient d'être corrigé juste au-dessus
-- et devient identique à celui du socle.
--
-- Le NOT EXISTS sur le nom rend ce bloc rejouable : relancé, il n'ajoute rien.

INSERT INTO scenarios_relance (organisation_id, nom, niveau, type, objet, corps_texte)
SELECT o.id, v.nom, v.niveau, v.type, v.objet, v.corps
FROM   organisations o
CROSS  JOIN (VALUES
  ('Notification Commercial',
   1,
   'interne',
   '[ We Need You ] [Nom client] - [Montant dû]',
   'Hello, <br><br>Ton client, [Nom client], a un encours de [Montant dû]. <br><br>Peux-tu prendre le lead et organiser un point de suivi avec lui pour discuter des impayés et valider la mise en paiement ? <br><br>[Tableau Factures]<br><br>Merci pour ton aide, n''hésite pas à nous mettre dans la boucle si besoin.'),

  ('Relance Blocage',
   2,
   'externe',
   '[ Alerte ] - Relance Impayés - [Nom client] - [Code client]',
   'Bonjour, <br><br>Malgré plusieurs relances demeurées sans effet de votre part, nous vous prions de bien vouloir procéder au règlement des factures concernées par la présente relance dans un délai de huit jours.<br><br>À défaut de paiement dans ce délai, nous nous réservons le droit de suspendre nos interventions jusqu''à régularisation complète de votre situation.<br><br>Les factures sont disponibles en cliquant sur les numéros ci-dessous. <br><br>[Tableau Factures]<br><br>En vous remerciant pour votre compréhension.'),

  ('Relance MED',
   3,
   'externe',
   '[ Urgent ] [Nom organisation] - Mise en demeure de paiement - [Nom client] - [Date du jour]',
   'Madame, Monsieur,<br><br>Sauf erreur de notre part, votre compte présente à ce jour un solde impayé de [Montant dû] correspondant à la/aux facture(s) suivante(s) :<br><br>Les factures sont disponibles en cliquant sur les numéros ci-dessous. <br><br>[Tableau Factures]<br><br>Malgré nos relances, nous n''avons reçu ni règlement ni retour de votre part.<br><br>Nous vous mettons en demeure de procéder au règlement intégral de cette somme dans un délai de 8 jours calendaires à compter de la date du présent mail.<br>Passé ce délai, et sans accord préalable de votre part, nous nous verrons contraints d''engager une procédure de recouvrement. <br><br>Nous restons disponibles pour échanger sur une modalité de règlement avant cette échéance.<br><br>Cordialement,')
) AS v(nom, niveau, type, objet, corps)
WHERE  o.code_org = 'C-000004'
  AND  NOT EXISTS (
         SELECT 1 FROM scenarios_relance x
         WHERE  x.organisation_id = o.id AND x.nom = v.nom
       );

-- ═══════════════════════════════════════════════════════════════════════════
--  C. LE NOM D'ORGANISATION AVEC UN RETOUR À LA LIGNE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- « Ockham Desmares\n » est en base depuis longtemps. C'était un défaut
-- cosmétique tant que le nom restait à l'écran ; il ne l'est plus, puisque les
-- objets corrigés ci-dessus l'insèrent dans la LIGNE OBJET de chaque mail.
--
-- btrim retire espaces et retours à la ligne aux deux extrémités, sans rien
-- changer à l'intérieur du nom. Aucune ligne propre n'est réécrite.
--
-- Pas de risque d'injection d'en-tête par ailleurs : l'envoi Gmail encode
-- l'objet en base64 et Resend passe par du JSON. C'est bien l'apparence qui
-- était en jeu, pas la sécurité.

UPDATE organisations
SET    nom = btrim(nom)
WHERE  nom <> btrim(nom);

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① Plus aucun nom étranger dans un objet — doit renvoyer zéro ligne.
--
--   SELECT o.code_org, o.nom, s.nom, s.objet
--   FROM   scenarios_relance s
--   JOIN   organisations o ON o.id = s.organisation_id
--   WHERE  s.objet ILIKE '%elise%' AND o.slug IS DISTINCT FROM 'elise-lyon';
--
-- ② Et pas davantage dans les CORPS, que cette migration n'a pas touchés.
--    Si cette requête renvoie quelque chose, il reste un geste à faire.
--
--   SELECT o.code_org, s.nom, s.niveau
--   FROM   scenarios_relance s
--   JOIN   organisations o ON o.id = s.organisation_id
--   WHERE  s.corps_texte ILIKE '%elise%' AND o.slug IS DISTINCT FROM 'elise-lyon';
--
-- ③ Chaque organisation a son socle complet. Attendu : 4 partout, sauf Elise
--    Lyon qui garde ses 4 modèles historiques.
--
--   SELECT o.code_org, btrim(o.nom) AS nom, count(s.id) AS nb,
--          count(*) FILTER (WHERE s.type = 'interne') AS internes,
--          max(s.niveau) FILTER (WHERE s.type = 'externe') AS niveau_max
--   FROM   organisations o
--   LEFT   JOIN scenarios_relance s ON s.organisation_id = o.id
--   GROUP  BY o.code_org, o.nom
--   ORDER  BY nom;
--
-- ④ Aucun nom d'organisation ne traîne d'espace ni de retour à la ligne.
--
--   SELECT code_org, nom FROM organisations WHERE nom <> btrim(nom);
--
-- ⑤ À L'ÉCRAN. Ouvrir l'écran de relance sur OCKHAM Démo, dérouler les quatre
--    scénarios et LIRE l'aperçu de chacun. C'est le seul contrôle qui prouve la
--    mise en service — et il suppose le patch front qui alimente
--    [Nom organisation], sans lequel l'objet affiche un blanc à sa place.
