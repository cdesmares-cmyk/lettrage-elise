-- Migration 215 : le marque-page de la synchro des factures Axonaut
--
-- ─── LOT 2 DU PROJET DE SYNCHRO AXONAUT ────────────────────────────────────
--
-- Le lot 1 a posé la correspondance entre une fiche entreprise Axonaut et un
-- client Ockham. Ce lot pose la seconde pièce : savoir OÙ ON EN EST, pour ne
-- demander à Axonaut que ce qui a bougé depuis la dernière fois.
--
-- Demande de Clément, mot pour mot : « je voudrais que le branchement de l'API
-- permette de capter les factures créées post branchement, pas antérieur car
-- normalement déjà présentes ».
--
-- ─── CE QUE LE MARQUE-PAGE RÉSOUT ──────────────────────────────────────────
--
--     branchement le 19/12 à 14h00  ->  marque-page = 19/12 14h00
--     passage de 15h00              ->  « quoi de neuf depuis 14h00 ? »
--     passage de 16h00              ->  « quoi de neuf depuis 15h00 ? »
--
-- Tout ce qui est antérieur au branchement reste dehors. C'est le mécanisme
-- qu'odoo-sync emploie déjà, avec `write_date > lastSync`.
--
-- Côté Axonaut, le champ existe : `last_update_date`, vérifié le 2026-12-14 sur
-- des factures réelles, au format « 2026-12-14T10:08:53+01:00 ».
--
-- ─── POURQUOI DE NOUVELLES COLONNES ET PAS verifie_le ──────────────────────
--
-- odoo-sync se sert de `integrations.verifie_le` comme curseur. On ne peut pas
-- faire pareil pour Axonaut : cette colonne y est déjà écrite à TROIS endroits,
-- dont le bouton « tester la connexion » de l'écran Intégrations.
--
--     axonaut-sync      ligne 76   apres un test de connexion
--     axonaut-sync      ligne 141  en fin de parcours des PDF
--     superadmin-data   ligne 412  apres un test d'integration
--
-- Un clic sur « tester la connexion » ferait donc sauter le marque-page, et la
-- synchro croirait avoir tout traité jusqu'à cet instant. Des factures
-- passeraient à la trappe sans que rien ne le signale.
--
-- Les colonnes `sync_*` existantes sont tout aussi occupées : elles pilotent la
-- récupération des PDF (sync_actif, sync_page_courante, sync_stats…). D'où un
-- préfixe distinct, `sync_factures_*`.
--
-- ─── CE QUI N'EST PAS POSÉ ICI, VOLONTAIREMENT ─────────────────────────────
--
-- Pas de colonne de verrou anti-concurrence : le lot 2 ne fait que LIRE, deux
-- lectures simultanées ne se gênent pas. Elle viendra avec l'écriture, au lot
-- 3, là où elle a un sens. Une colonne posée « au cas où » finit en colonne
-- morte — ce schéma en traîne déjà (code_client_propose, jamais écrite depuis
-- la migration 001).
--
-- Pas de colonne de rapport non plus : `cron_runs` enregistre déjà chaque
-- passage, et l'écran de supervision le lit.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP FUNCTION IF EXISTS armer_sync_factures_axonaut(uuid, timestamptz);
--   DROP FUNCTION IF EXISTS avancer_sync_factures_axonaut(uuid, timestamptz);
--   ALTER TABLE integrations DROP COLUMN IF EXISTS sync_factures_depuis;
--   ALTER TABLE integrations DROP COLUMN IF EXISTS sync_factures_active;
--
--   Sans effet : rien ne lit encore ces colonnes au moment où elles sont
--   posées, et l'interrupteur naît éteint.

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  LES DEUX COLONNES
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE integrations
  -- Le marque-page. On ne retient d'Axonaut que les factures dont
  -- last_update_date est POSTERIEURE a cette date.
  --
  -- NULL signifie « jamais arme », et c'est un etat sur : une synchro qui
  -- trouve NULL doit refuser de tourner plutot que de tout aspirer depuis
  -- l'origine. L'inverse — traiter NULL comme « depuis toujours » — ferait
  -- entrer 62 000 factures au premier passage.
  ADD COLUMN IF NOT EXISTS sync_factures_depuis timestamptz,

  -- L'interrupteur, ETEINT PAR DEFAUT. Rien ne demarre tout seul : ni un
  -- deploiement, ni l'ajout d'une cle API, ni un cron. Il faut un geste.
  ADD COLUMN IF NOT EXISTS sync_factures_active boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN integrations.sync_factures_depuis IS
  'Marque-page de la synchro des factures : on ne prend que ce dont '
  'last_update_date est posterieure. NULL = jamais arme, la synchro refuse de '
  'tourner. Distinct de verifie_le, ecrit par le bouton « tester la '
  'connexion ». Voir migration 215.';

COMMENT ON COLUMN integrations.sync_factures_active IS
  'Interrupteur de la synchro des factures, eteint par defaut. Distinct de '
  'sync_actif, qui pilote la recuperation des PDF. Voir migration 215.';

-- ═══════════════════════════════════════════════════════════════════════════
--  ARMER — le geste de branchement
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Pose le marque-page et allume l'interrupteur. C'est LE moment qui decide de
-- ce qui entrera dans Ockham : tout ce qui a bouge avant reste dehors.
--
-- POURQUOI UNE FONCTION ET PAS UN UPDATE. Elle porte un garde-fou qu'un UPDATE
-- a la main n'aurait pas : REARMER UNE SYNCHRO DEJA ACTIVE EST REFUSE. Sans ce
-- refus, un second appel repousserait le marque-page a maintenant, et tout ce
-- qui a bouge entre-temps serait perdu — silencieusement, sans erreur, sans
-- trace. C'est le genre de geste qu'on ne fait qu'une fois et qu'on regrette
-- longtemps.
--
-- Pour reprendre la main volontairement, il faut d'abord desarmer. Deux gestes
-- au lieu d'un, et c'est exactement l'intention.
--
-- `p_depuis` permet de poser une date choisie plutot que maintenant — utile
-- pour rattraper une periode connue. Par defaut, c'est l'instant du
-- branchement.

CREATE OR REPLACE FUNCTION armer_sync_factures_axonaut(
  p_organisation_id uuid,
  p_depuis          timestamptz DEFAULT now()
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_active boolean;
  v_existe boolean;
BEGIN
  SELECT true, sync_factures_active
  INTO   v_existe, v_active
  FROM   integrations
  WHERE  organisation_id = p_organisation_id AND provider = 'axonaut';

  IF NOT coalesce(v_existe, false) THEN
    RAISE EXCEPTION 'Aucune integration Axonaut pour cette organisation.';
  END IF;

  IF coalesce(v_active, false) THEN
    RAISE EXCEPTION 'La synchro des factures est deja armee. Desarmez-la d''abord si vous voulez vraiment repositionner le marque-page — vous perdriez tout ce qui a bouge depuis.';
  END IF;

  -- Un marque-page dans le futur ne capterait jamais rien : on refuse plutot
  -- que de laisser une synchro muette qu'on croirait active.
  IF p_depuis > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'Le marque-page ne peut pas etre dans le futur (% > maintenant).', p_depuis;
  END IF;

  UPDATE integrations
  SET    sync_factures_depuis = p_depuis,
         sync_factures_active = true
  WHERE  organisation_id = p_organisation_id AND provider = 'axonaut';

  RETURN p_depuis;
END;
$$;

COMMENT ON FUNCTION armer_sync_factures_axonaut(uuid, timestamptz) IS
  'Pose le marque-page et allume la synchro des factures. Refuse si deja '
  'armee : repositionner le marque-page ferait perdre ce qui a bouge depuis. '
  'Voir migration 215.';

-- ═══════════════════════════════════════════════════════════════════════════
--  AVANCER — apres un passage reussi
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Appelee par la synchro, une fois le passage termine SANS erreur.
--
-- POURQUOI ON N'AVANCE JAMAIS EN ARRIERE. Le GREATEST garantit que le
-- marque-page ne recule pas, meme si deux passages se chevauchent ou si un
-- appel arrive en retard. Reculer rouvrirait une fenetre deja traitee — sans
-- danger pour les donnees, mais le compte rendu deviendrait illisible.
--
-- POURQUOI UN RECOUVREMENT. L'appelant doit passer l'instant du DEBUT de son
-- passage, pas la fin : une facture modifiee pendant la lecture tomberait
-- sinon dans l'intervalle aveugle entre les deux. Quelques secondes relues ne
-- coutent rien, une facture perdue coute une relance fausse.

CREATE OR REPLACE FUNCTION avancer_sync_factures_axonaut(
  p_organisation_id uuid,
  p_jusqu_a         timestamptz
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_nouveau timestamptz;
BEGIN
  UPDATE integrations
  SET    sync_factures_depuis = GREATEST(coalesce(sync_factures_depuis, p_jusqu_a), p_jusqu_a)
  WHERE  organisation_id = p_organisation_id
    AND  provider = 'axonaut'
    AND  sync_factures_active
  RETURNING sync_factures_depuis INTO v_nouveau;

  -- Pas de ligne touchee : synchro desarmee ou integration absente. On ne
  -- leve pas d'exception — un passage qui s'acheve ne doit pas echouer parce
  -- que quelqu'un a coupe l'interrupteur entre-temps.
  RETURN v_nouveau;
END;
$$;

COMMENT ON FUNCTION avancer_sync_factures_axonaut(uuid, timestamptz) IS
  'Avance le marque-page apres un passage reussi. Ne recule jamais (GREATEST). '
  'Sans effet si la synchro est desarmee. Voir migration 215.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① Les colonnes existent, et TOUT EST ETEINT. C'est l'etat attendu : rien ne
--    demarre a l'execution de cette migration.
--
--   SELECT o.code_org, btrim(o.nom) AS organisation,
--          i.sync_factures_active, i.sync_factures_depuis
--   FROM   integrations i JOIN organisations o ON o.id = i.organisation_id
--   WHERE  i.provider = 'axonaut' ORDER BY o.code_org;
--
--    Attendu : sync_factures_active = false partout, sync_factures_depuis NULL.
--
-- ② Le garde-fou du double armement. À jouer d'une traite : le premier appel
--    doit REUSSIR, le second ECHOUER. ROLLBACK a la fin, rien n'est conserve.
--
--   BEGIN;
--   SELECT armer_sync_factures_axonaut(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003'));
--   SELECT armer_sync_factures_axonaut(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003'));
--   ROLLBACK;
--
--    Le second appel doit dire « La synchro des factures est deja armee ».
--    Si les DEUX passent, le garde-fou ne marche pas : ne pas aller plus loin.
--
-- ③ Le refus d'un marque-page dans le futur. Doit ECHOUER.
--
--   BEGIN;
--   SELECT armer_sync_factures_axonaut(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003'),
--     now() + interval '2 days');
--   ROLLBACK;
--
-- ④ Le marque-page ne recule pas. Le second appel doit renvoyer la MEME date
--    que le premier, pas la date passee en parametre.
--
--   BEGIN;
--   SELECT armer_sync_factures_axonaut(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003'));
--   SELECT avancer_sync_factures_axonaut(
--     (SELECT id FROM organisations WHERE code_org = 'C-000003'),
--     now() - interval '10 days') AS doit_rester_a_aujourdhui;
--   ROLLBACK;
--
-- ⑤ Rien n'a bouge ailleurs : verifie_le est intact, les reglages des PDF
--    aussi.
--
--   SELECT o.code_org, i.verifie_le, i.sync_actif, i.sync_page_courante
--   FROM   integrations i JOIN organisations o ON o.id = i.organisation_id
--   WHERE  i.provider = 'axonaut' ORDER BY o.code_org;
