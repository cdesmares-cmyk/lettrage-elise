-- Migration 214 : la correspondance Axonaut devient une table
--
-- ─── POURQUOI LA 213 ÉTAIT FAUSSE ──────────────────────────────────────────
--
-- La migration 213 a posé `clients.axonaut_company_id` : une colonne, donc UNE
-- entreprise Axonaut par client. Elle reposait sur une hypothèse que j'avais
-- posée sans la vérifier — un client Ockham correspond à une entreprise
-- Axonaut.
--
-- La simulation du remplissage, lancée le 2026-12-14 sur les 3 871 clients de
-- Melèze, a démenti cette hypothèse avant toute écriture :
--
--     code 87905  VALOREMA               -> 5 fiches Axonaut
--     code 84662  BOULANGER              -> 4 fiches
--     code 84517  GIE GAM - BNPP1CAPP    -> 4 fiches
--     code 88460  SWISSLIFE              -> 2 fiches
--
-- 19 codes sur 460, rien que sur la première page. Même nom, même code
-- client, plusieurs fiches — des doublons créés dans Axonaut, à quelques
-- instants d'intervalle.
--
-- Avec une colonne, on n'en retient qu'une, choisie au hasard parmi les cinq.
-- Une facture émise sous une autre fiche ne retrouve alors plus son client :
-- elle est rejetée, ou pire, en crée un doublon.
--
-- Clément avait proposé une table de correspondance dès le premier échange.
-- Les données lui donnent raison.
--
-- ─── CE QUE LA TABLE CHANGE ────────────────────────────────────────────────
--
--     colonne   1 client  -> 1 fiche Axonaut   (il faut deviner laquelle)
--     table     1 client  -> N fiches Axonaut  (aucune hypothèse)
--
-- Une facture arrivant sous n'importe laquelle des cinq fiches VALOREMA trouve
-- son client. Le doublon chez Axonaut cesse d'être notre problème.
--
-- ─── POURQUOI ON ENREGISTRE AUSSI CE QUI N'A PAS DE CLIENT ─────────────────
--
-- La table garde TOUTE fiche Axonaut portant un code client exploitable, même
-- si aucun client Ockham ne porte ce code. Il n'y a donc pas de clé étrangère
-- vers `clients`, et c'est voulu : ces lignes-là sont précisément la liste des
-- clients à créer lors de la synchro des factures. Les perdre reviendrait à
-- découvrir le problème facture par facture.
--
-- Même raison pour `est_client` : une fiche classée « prospect » chez Axonaut
-- est conservée et signalée, jamais exclue d'office. Deux des écarts relevés
-- par la simulation venaient de prospects — dont un avec le SIRET
-- « 11111111111111 » — et c'est le genre de chose qu'il vaut mieux voir que
-- filtrer en silence.
--
-- ─── CE QUI EST IGNORÉ, ET SEULEMENT ÇA ────────────────────────────────────
--
-- `internal_id = "0"` n'est pas un code client, c'est une valeur par défaut.
-- La contrainte ci-dessous le refuse, pour qu'aucune facture ne se rattache un
-- jour au « client 0 ».
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP FUNCTION IF EXISTS bulk_upsert_axonaut_entreprises(jsonb, uuid);
--   DROP TABLE IF EXISTS axonaut_entreprises;
--   ALTER TABLE clients ADD COLUMN IF NOT EXISTS axonaut_company_id bigint;
--   CREATE UNIQUE INDEX idx_clients_axonaut_company
--     ON clients (organisation_id, axonaut_company_id)
--     WHERE axonaut_company_id IS NOT NULL;
--
--   Sans perte : la colonne de la 213 n'a jamais été remplie, la simulation
--   s'étant arrêtée avant d'écrire.

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  LA TABLE
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS axonaut_entreprises (
  organisation_id    uuid        NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,

  -- L'identifiant interne de la fiche chez Axonaut. C'est la SEULE chose
  -- qu'une facture Axonaut porte de son entreprise. bigint : les valeurs
  -- observees tournent autour de 54 000 000, et rien ne garantit le plafond.
  axonaut_company_id bigint      NOT NULL,

  -- Le code client Ockham, repris de companies.internal_id. Renseigne a
  -- 500/500 sur l'echantillon, toujours 5 chiffres. « 0 » est refuse plus bas.
  code_dso           text        NOT NULL,

  -- Repris pour le controle a l'oeil : un rattachement se verifie en comparant
  -- ce nom a celui du client Ockham, pas en relisant des identifiants.
  nom_axonaut        text,
  siret              text,

  -- Ce que dit Axonaut du statut de la fiche. Conserve pour etre vu, jamais
  -- pour filtrer : voir l'en-tete.
  est_client         boolean,

  vu_le              timestamptz NOT NULL DEFAULT now(),

  -- Une fiche Axonaut ne peut designer qu'UN client. C'est la garantie qui
  -- empeche une facture de se rattacher a deux clients et de dedoubler un
  -- encours. Dans l'autre sens, rien n'est impose : N fiches par client, c'est
  -- tout l'objet de cette migration.
  PRIMARY KEY (organisation_id, axonaut_company_id),

  CONSTRAINT axonaut_entreprises_code_valide
    CHECK (btrim(code_dso) <> '' AND btrim(code_dso) <> '0')
);

-- Le chemin de lecture de la synchro : « quel client pour cette fiche ? ».
-- Volontairement NON unique — c'est la difference avec la 213.
CREATE INDEX IF NOT EXISTS idx_axonaut_entreprises_code
  ON axonaut_entreprises (organisation_id, code_dso);

COMMENT ON TABLE axonaut_entreprises IS
  'Correspondance entre une fiche entreprise Axonaut et un client Ockham. '
  'Un client peut avoir PLUSIEURS fiches : Axonaut en cree des doublons, et '
  'une facture peut arriver sous n''importe laquelle. Voir migration 214.';

COMMENT ON COLUMN axonaut_entreprises.code_dso IS
  'Code client Ockham, repris de companies.internal_id. Aucune cle etrangere '
  'vers clients : une ligne sans client correspondant est la liste des clients '
  'a creer, pas une anomalie.';

-- ═══════════════════════════════════════════════════════════════════════════
--  ISOLATION
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Motif canonique du projet. Cette table dit quels clients travaillent avec
-- quelle entreprise : une fuite reviendrait a livrer le portefeuille d'un
-- client a un autre.

ALTER TABLE axonaut_entreprises ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "axonaut_entreprises_org_isolation" ON axonaut_entreprises;
CREATE POLICY "axonaut_entreprises_org_isolation" ON axonaut_entreprises
  FOR ALL
  USING      (organisation_id = get_my_organisation_id())
  WITH CHECK (organisation_id = get_my_organisation_id());

-- Cohérence avec le reste du schéma : une insertion sans organisation_id prend
-- celle de l'appelant plutot que d'echouer.
DROP TRIGGER IF EXISTS axonaut_entreprises_inject_org ON axonaut_entreprises;
CREATE TRIGGER axonaut_entreprises_inject_org
  BEFORE INSERT ON axonaut_entreprises
  FOR EACH ROW EXECUTE FUNCTION inject_organisation_id();

-- ═══════════════════════════════════════════════════════════════════════════
--  L'ÉCRITURE EN LOT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- L'Edge Function envoie un tableau, Postgres ecrit en une passe. Sur 5 686
-- entreprises, l'alternative serait 5 686 requetes.
--
-- ON CONFLICT : une fiche deja connue voit son nom, son SIRET et son statut
-- rafraichis, et `vu_le` avance. C'est ce qui rend la fonction rejouable —
-- relancer le rattrapage ne cree pas de doublon et met a jour ce qui a change
-- chez Axonaut.
--
-- SECURITY DEFINER : appelee par une Edge Function, hors de tout contexte
-- utilisateur. `org_id` est le seul perimetre, et il est impose a l'insertion :
-- la fonction ne peut rien ecrire dans une autre organisation.

CREATE OR REPLACE FUNCTION bulk_upsert_axonaut_entreprises(entreprises jsonb, org_id uuid)
RETURNS int
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH ins AS (
    INSERT INTO axonaut_entreprises
      (organisation_id, axonaut_company_id, code_dso, nom_axonaut, siret, est_client, vu_le)
    SELECT org_id,
           (e->>'company_id')::bigint,
           btrim(e->>'code_dso'),
           e->>'nom',
           e->>'siret',
           (e->>'est_client')::boolean,
           now()
    FROM   jsonb_array_elements(entreprises) AS e
    WHERE  btrim(coalesce(e->>'code_dso', '')) NOT IN ('', '0')
    ON CONFLICT (organisation_id, axonaut_company_id) DO UPDATE
      SET code_dso    = EXCLUDED.code_dso,
          nom_axonaut = EXCLUDED.nom_axonaut,
          siret       = EXCLUDED.siret,
          est_client  = EXCLUDED.est_client,
          vu_le       = now()
    RETURNING 1
  )
  SELECT count(*)::int FROM ins;
$$;

COMMENT ON FUNCTION bulk_upsert_axonaut_entreprises(jsonb, uuid) IS
  'Enregistre des fiches entreprises Axonaut, en lot. Attend un tableau de '
  '{company_id, code_dso, nom, siret, est_client}. Rejouable : une fiche connue '
  'est rafraichie, pas dupliquee. Voir migration 214.';

-- ═══════════════════════════════════════════════════════════════════════════
--  ON RETIRE CE QUE LA 213 AVAIT POSÉ
-- ═══════════════════════════════════════════════════════════════════════════
--
-- La colonne n'a jamais ete remplie — la simulation s'est arretee avant
-- d'ecrire, et c'est precisement ce qui a permis de voir le probleme a temps.
-- La laisser en place serait trompeur : un lecteur croirait disposer d'un
-- rattachement qui n'existe pas.

DROP FUNCTION IF EXISTS bulk_map_axonaut_companies(jsonb, uuid);
DROP INDEX IF EXISTS idx_clients_axonaut_company;
ALTER TABLE clients DROP COLUMN IF EXISTS axonaut_company_id;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① La table existe et elle est vide. Le remplissage vient apres, par l'Edge
--    Function, en simulation d'abord.
--
--   SELECT count(*) AS doit_valoir_0 FROM axonaut_entreprises;
--
-- ② La colonne de la 213 a bien disparu. Doit renvoyer zero ligne.
--
--   SELECT column_name FROM information_schema.columns
--   WHERE  table_name = 'clients' AND column_name = 'axonaut_company_id';
--
-- ③ L'isolation est posee. Doit renvoyer la policy et montrer
--    get_my_organisation_id() des deux cotes.
--
--   SELECT policyname, qual, with_check FROM pg_policies
--   WHERE  tablename = 'axonaut_entreprises';
--
-- ④ Le code « 0 » est refuse. Doit ECHOUER sur la contrainte, puis se nettoyer
--    tout seul.
--
--   BEGIN;
--   INSERT INTO axonaut_entreprises (organisation_id, axonaut_company_id, code_dso)
--   SELECT id, 999999999, '0' FROM organisations WHERE code_org = 'C-000003';
--   ROLLBACK;
--
-- ⑤ APRÈS LE REMPLISSAGE — les doublons Axonaut, enfin visibles. C'est le
--    benefice secondaire de cette table : la liste a faire corriger chez eux.
--
--   SELECT code_dso, count(*) AS nb_fiches,
--          string_agg(DISTINCT nom_axonaut, ' | ') AS noms
--   FROM   axonaut_entreprises a
--   JOIN   organisations o ON o.id = a.organisation_id
--   WHERE  o.code_org = 'C-000003'
--   GROUP  BY code_dso HAVING count(*) > 1
--   ORDER  BY nb_fiches DESC;
--
-- ⑥ APRÈS LE REMPLISSAGE — les clients a creer : une fiche Axonaut dont le
--    code ne correspond a aucun client Ockham.
--
--   SELECT a.code_dso, a.nom_axonaut, a.siret, a.est_client
--   FROM   axonaut_entreprises a
--   JOIN   organisations o ON o.id = a.organisation_id
--   WHERE  o.code_org = 'C-000003'
--     AND  NOT EXISTS (SELECT 1 FROM clients c
--                      WHERE c.organisation_id = a.organisation_id
--                        AND c.code_dso = a.code_dso)
--   ORDER  BY a.est_client DESC NULLS LAST, a.code_dso;
