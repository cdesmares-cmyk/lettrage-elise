-- Migration 213 : le pont entre un client Ockham et son entreprise Axonaut
--
-- ─── LOT 1 DU PROJET DE SYNCHRO AXONAUT ────────────────────────────────────
--
-- Objectif du projet : qu'une facture créée ou modifiée dans Axonaut se
-- retrouve dans Ockham. Ce lot pose la seule chose qui manque pour ça — le
-- moyen de savoir À QUEL CLIENT une facture Axonaut appartient.
--
-- ─── POURQUOI UN PONT EST NÉCESSAIRE ───────────────────────────────────────
--
-- Une facture Axonaut ne porte pas le code client. Elle porte l'identifiant
-- interne de l'entreprise chez Axonaut :
--
--     facture     company.id = 24224969          <- inexploitable tel quel
--     entreprise  id = 54071566, internal_id = "93004"   <- le code Ockham
--
-- Le code client ne vit donc que sur la FICHE ENTREPRISE, pas sur la facture.
-- Sans table de passage, chaque facture obligerait à un appel supplémentaire
-- pour aller chercher son entreprise. Sur 1 500 factures, c'est 1 500 appels —
-- exactement l'erreur qu'on vient de corriger sur l'import des PDF.
--
-- ─── POURQUOI UNE COLONNE ET PAS UNE TABLE ─────────────────────────────────
--
-- Le premier réflexe serait une table `correspondance_axonaut`. Mais cette
-- correspondance est un ATTRIBUT du client, pas une entité : un client a un
-- identifiant Axonaut comme il a un SIRET. Une table séparée exigerait une
-- jointure de plus partout, et une RLS de plus à écrire et à tester.
--
-- `clients` porte déjà `siret`. Elle porte maintenant `axonaut_company_id`.
--
-- ─── CE QUI A ÉTÉ VÉRIFIÉ AVANT D'ÉCRIRE, le 2026-12-14 ─────────────────────
--
-- La correspondance a été PROUVÉE, pas supposée. Deux appels en lecture seule
-- à l'API Axonaut, puis recoupement avec les clients en base :
--
--     87238   Ockham: GRAND HOTEL DES TERREAUX   Axonaut: GRAND HOTEL DES TERREAUX
--     86874   Ockham: KEOLIS PORTE DE L'ISERE     Axonaut: KEOLIS PORTE DE L'ISERE
--     90085   Ockham: TECNYX                      Axonaut: TECNYX
--
-- 59 codes retrouvés sur la seule page 1 d'Axonaut (500 entreprises), noms
-- identiques des deux côtés.
--
-- Et le champ retenu n'est PAS celui qu'on cherchait au départ :
--
--     internal_id                   500/500 renseigné, toujours 5 chiffres
--     custom_fields["N° Client"]    473/500, jamais en désaccord
--
-- Le champ personnalisé est une copie incomplète du champ natif. On se fie
-- donc à `internal_id`.
--
-- ─── CE QUE CETTE MIGRATION NE FAIT PAS ────────────────────────────────────
--
-- Elle ne remplit rien. Poser la colonne est un geste de schéma, instantané et
-- sans risque ; la remplir demande de parcourir les pages d'entreprises
-- d'Axonaut, donc une Edge Function, livrée à part et dotée d'un mode
-- simulation.
--
-- Elle ne touche à aucune donnée existante. Aucun client n'est modifié.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP INDEX IF EXISTS idx_clients_axonaut_company;
--   ALTER TABLE clients DROP COLUMN IF EXISTS axonaut_company_id;
--
--   Sans effet sur les factures, les lettrages ou les relances : aucun code ne
--   lit encore cette colonne au moment où elle est posée.

BEGIN;

-- bigint, et pas integer : les identifiants observés tournent autour de
-- 54 000 000, ce qui tient dans un integer, mais rien ne garantit qu'Axonaut
-- s'y tienne. Quatre octets de plus par ligne contre un plafond imprévisible.
ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS axonaut_company_id bigint;

COMMENT ON COLUMN clients.axonaut_company_id IS
  'Identifiant interne de l''entreprise chez Axonaut (companies.id), qui est ce '
  'que porte une facture Axonaut. Le code client, lui, vit dans '
  'companies.internal_id. Cette colonne est le pont entre les deux. '
  'Voir migration 213.';

-- ═══════════════════════════════════════════════════════════════════════════
--  UNICITÉ, PAR ORGANISATION
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Une entreprise Axonaut ne peut pointer que vers UN client Ockham : sans
-- cette garantie, une facture pourrait se rattacher à deux clients et
-- dédoubler un encours.
--
-- L'index est PARTIEL — `WHERE ... IS NOT NULL`. Sans cette clause, une
-- contrainte d'unicité ordinaire s'appliquerait aussi aux lignes non
-- renseignées, et comme la colonne naît vide sur tous les clients, elle les
-- refuserait toutes sauf une. C'est le même motif qu'en migration 208.
--
-- `organisation_id` en tête parce que deux organisations peuvent légitimement
-- travailler avec la même entreprise chez Axonaut — et parce que c'est la
-- règle d'isolation de toute cette base.
CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_axonaut_company
  ON clients (organisation_id, axonaut_company_id)
  WHERE axonaut_company_id IS NOT NULL;

-- ═══════════════════════════════════════════════════════════════════════════
--  L'ÉCRITURE EN LOT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Même motif que bulk_update_axonaut_pdf (migration 021) : l'Edge Function
-- envoie un tableau, Postgres écrit en une seule passe. Sur 500 entreprises
-- par page, l'alternative serait 500 requêtes.
--
-- SECURITY DEFINER parce que la fonction est appelée par une Edge Function qui
-- travaille pour une organisation donnée, hors de tout contexte utilisateur.
-- `org_id` est donc le seul périmètre, et il est imposé dans le WHERE : la
-- fonction ne peut rattacher un client que dans l'organisation qu'on lui
-- nomme, jamais ailleurs.
--
-- Elle renvoie le nombre de clients réellement rattachés. Un code qui ne
-- correspond à aucun client ne produit rien et n'est pas une erreur : c'est
-- une entreprise Axonaut qui n'existe pas encore dans Ockham.

CREATE OR REPLACE FUNCTION bulk_map_axonaut_companies(mappings jsonb, org_id uuid)
RETURNS int
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH upd AS (
    UPDATE clients c
    SET    axonaut_company_id = (m->>'company_id')::bigint
    FROM   jsonb_array_elements(mappings) AS m
    WHERE  c.code_dso        = m->>'code_dso'
      AND  c.organisation_id = org_id
      -- Ne reecrit que ce qui change : un rattachement deja juste ne compte
      -- pas comme un geste, et la fonction reste rejouable sans gonfler ses
      -- compteurs.
      AND  c.axonaut_company_id IS DISTINCT FROM (m->>'company_id')::bigint
    RETURNING 1
  )
  SELECT count(*)::int FROM upd;
$$;

COMMENT ON FUNCTION bulk_map_axonaut_companies(jsonb, uuid) IS
  'Rattache des clients a leur entreprise Axonaut, en lot. Attend un tableau '
  'de {code_dso, company_id}. Ne touche qu''une organisation, celle passee en '
  'parametre. Renvoie le nombre de rattachements reellement modifies. '
  'Voir migration 213.';

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ① La colonne existe et elle est vide. Attendu : nb_total = tous les clients,
--    nb_rattaches = 0. C'est l'état normal : le remplissage vient après.
--
--   SELECT o.code_org, btrim(o.nom) AS organisation,
--          count(*) AS nb_total,
--          count(c.axonaut_company_id) AS nb_rattaches
--   FROM   clients c JOIN organisations o ON o.id = c.organisation_id
--   GROUP  BY o.code_org, o.nom ORDER BY organisation;
--
-- ② L'index est bien partiel. `indexdef` doit se terminer par
--    « WHERE (axonaut_company_id IS NOT NULL) ». Sans cette clause, le
--    remplissage échouerait dès le deuxième client.
--
--   SELECT indexname, indexdef FROM pg_indexes
--   WHERE  tablename = 'clients' AND indexname = 'idx_clients_axonaut_company';
--
-- ③ Rien n'a bougé côté données. À comparer avec un comptage fait avant :
--
--   SELECT count(*) FROM clients;
--
-- ④ Le format des codes clients, à garder sous la main pour le remplissage.
--    Les codes hors 5 chiffres n'auront pas d'équivalent chez Axonaut : ils
--    resteront non rattachés, et c'est normal.
--
--   SELECT o.code_org, length(c.code_dso) AS nb_caracteres, count(*)
--   FROM   clients c JOIN organisations o ON o.id = c.organisation_id
--   GROUP  BY o.code_org, length(c.code_dso)
--   ORDER  BY o.code_org, nb_caracteres;
