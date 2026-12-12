-- Migration 204 : le multi-structures cesse de tourner en rond
--
-- Prérequis : migrations 170 (appartenance) et 175 (délégation).
--
-- ─── DEUX PANNES, TROUVÉES LE 2026-12-12 ───────────────────────────────────
--
-- ① TOUTE LECTURE DE membres_organisations RENVOIE 500.
--
--      42P17: infinite recursion detected in policy
--             for relation "membres_organisations"
--
--    La policy `membres_organisations_select_perimetre`, posée en migration
--    175, fait un SELECT sur membres_organisations À L'INTÉRIEUR de la policy
--    de cette même table. Pour décider si une ligne est lisible, Postgres doit
--    lire la table, ce qui redéclenche la policy, et ainsi de suite.
--
--    L'intention était juste — « laisser un admin voir les appartenances des
--    structures dont il est lui-même membre, pas une de plus ». C'est la
--    mécanique qui manquait : une sous-requête dans une policy doit passer par
--    une fonction SECURITY DEFINER, qui lit sans redéclencher le filtre.
--
--    Le motif existait déjà dans la même migration : `equipes_mes_organisations`
--    fait exactement cette sous-requête et ne boucle pas, parce qu'elle est
--    SECURITY DEFINER. La policy n'a pas eu ce traitement.
--
-- ② LA LISTE DES MEMBRES SE VIDE APRÈS UNE BASCULE DE STRUCTURE.
--
--    `get_membres_org` (migration 156) filtre sur
--    `u.organisation_id = get_my_organisation_id()`. Or depuis la migration
--    170, ces deux valeurs ne veulent plus dire la même chose :
--
--        utilisateurs.organisation_id     la structure de RATTACHEMENT
--        get_my_organisation_id()         la structure ACTIVE
--
--    Dès qu'un utilisateur bascule, le filtre ne correspond plus à personne et
--    la fonction renvoie une liste vide. Vérifié sur un compte appartenant à
--    deux organisations : `[]`.
--
--    Conséquence visible : l'autocomplétion des mentions dans les commentaires
--    (InputMention) ne propose plus personne.
--
-- ─── QUI EST « MEMBRE » D'UNE STRUCTURE — décidé par Clément le 2026-12-12 ──
--
-- Quelqu'un rattaché à Lyon mais qui a accès à Bordeaux apparaît dans les
-- DEUX. Il y travaille : on doit pouvoir le mentionner sur un dossier
-- bordelais.
--
-- D'où une union, et non un simple changement de colonne :
--
--   - ceux dont le rattachement est la structure active
--   - PLUS ceux qui y ont une appartenance
--
-- L'union est obligatoire, pas élégante : un utilisateur mono-structure n'a
-- AUCUNE ligne dans membres_organisations — le déclencheur de la migration 175
-- n'en crée que pour ceux qui en ont plusieurs. Ne garder que la seconde
-- population ferait disparaître la majorité des comptes.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   Rejouer 156_rpc_membres_org.sql, puis la section 4 de
--   175_deleguer_acces_structures.sql, puis :
--   DROP FUNCTION IF EXISTS mon_perimetre_organisations();

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. Le périmètre, lisible sans déclencher le filtre qu'il sert à écrire
-- ═══════════════════════════════════════════════════════════════════════════
--
-- SECURITY DEFINER : c'est tout l'objet. La fonction lit
-- membres_organisations avec les droits du propriétaire, donc sans repasser
-- par la policy — ce qui casse la boucle.
--
-- ELLE NE PEUT RIEN DIVULGUER : son WHERE porte sur auth.uid(), donc elle ne
-- rend jamais que les organisations de celui qui l'appelle. Un utilisateur ne
-- peut pas la détourner pour lire le périmètre d'un autre, faute de paramètre.
--
-- Le contrôle du rôle n'est PAS ici, volontairement : la fonction dit « quel
-- est mon périmètre », la policy dit « qui a le droit de s'en servir ». Les
-- mêler rendrait la fonction inutilisable ailleurs.
CREATE OR REPLACE FUNCTION mon_perimetre_organisations()
RETURNS TABLE (oid uuid)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT m.organisation_id
  FROM   membres_organisations m
  WHERE  m.utilisateur_id = auth.uid()
$$;

REVOKE ALL     ON FUNCTION mon_perimetre_organisations() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION mon_perimetre_organisations() TO authenticated;

COMMENT ON FUNCTION mon_perimetre_organisations() IS
  'Les organisations dont l''appelant est membre. SECURITY DEFINER pour '
  'pouvoir etre appelee DEPUIS la policy de membres_organisations sans la '
  'redeclencher — voir la recursion corrigee en migration 204.';

-- ═══════════════════════════════════════════════════════════════════════════
--  2. get_membres_org suit la structure active
-- ═══════════════════════════════════════════════════════════════════════════
--
-- SECURITY DEFINER, donc elle contourne le RLS : c'est exactement le profil de
-- fonction qui fabrique une fuite si une jointure dérape. Le filtre
-- d'organisation est donc posé deux fois, une par branche de l'union, et
-- jamais sur une colonne héritée d'une jointure.
--
-- DISTINCT : un utilisateur peut satisfaire les deux branches — rattaché à la
-- structure active ET y ayant une appartenance, ce que le déclencheur de la
-- migration 175 impose dès qu'il en a plusieurs. Sans DISTINCT il
-- apparaîtrait deux fois dans la liste des mentions.
CREATE OR REPLACE FUNCTION get_membres_org()
RETURNS TABLE (id uuid, nom text, prenom text, email text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
STABLE
AS $$
  SELECT DISTINCT u.id, u.nom, u.prenom, a.email
  FROM   utilisateurs u
  JOIN   auth.users a ON a.id = u.id
  WHERE  u.role <> 'externe'
    AND  (
           -- rattachés à la structure active
           u.organisation_id = get_my_organisation_id()
           -- ou y ayant accès
           OR EXISTS (
                SELECT 1 FROM membres_organisations m
                WHERE  m.utilisateur_id  = u.id
                  AND  m.organisation_id = get_my_organisation_id()
              )
         )
  ORDER  BY u.nom, u.prenom
$$;

COMMENT ON FUNCTION get_membres_org() IS
  'Les utilisateurs de la structure ACTIVE : rattaches ou ayant une '
  'appartenance. Comparait auparavant au rattachement d''origine, ce qui '
  'vidait la liste apres une bascule. Voir migration 204.';

-- ═══════════════════════════════════════════════════════════════════════════
--  3. La policy, débarrassée de sa récursion
-- ═══════════════════════════════════════════════════════════════════════════
--
-- EN DERNIER, ET VOLONTAIREMENT — la migration 175 l'expliquait déjà et le
-- raisonnement n'a pas changé : modifier une policy prend un verrou exclusif
-- sur la table. Posée en tête de transaction, elle le tiendrait pendant toute
-- la création des fonctions, et une simple lecture de l'application suffirait
-- à provoquer un interblocage.
--
-- lock_timeout borne l'attente : au-delà de cinq secondes on échoue avec un
-- message clair plutôt que de bloquer les lecteurs. La transaction entière est
-- alors annulée — il suffit de relancer.
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS membres_organisations_select_perimetre ON membres_organisations;
CREATE POLICY membres_organisations_select_perimetre ON membres_organisations
  FOR SELECT USING (
    get_my_role() = 'admin'
    AND organisation_id IN (SELECT oid FROM mon_perimetre_organisations())
  );

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Audit par l'API avec un vrai compte, et non depuis l'éditeur SQL : y
-- emprunter une identité avec `FROM utilisateurs LIMIT 1` tire n'importe quel
-- utilisateur, y compris celui d'une autre organisation.
--
--   1. La lecture de membres_organisations ne renvoie plus 500.
--   2. get_membres_org rend au moins un utilisateur sur la structure active.
--   3. FUITE — aucun membre n'appartient à une organisation hors périmètre.
--      La fonction est SECURITY DEFINER : ce contrôle n'est pas optionnel.
--   4. Après une bascule vers l'autre structure, la liste suit.
--
-- Attendu sur le compte de démo, qui appartient à « Ockham Desmares » et à
-- « SAS Odoo » : aucune erreur 500, une liste non vide dans les deux, et zéro
-- utilisateur étranger aux deux.
