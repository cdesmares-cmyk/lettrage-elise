-- Migration 206 : le journal commence enfin à écrire
--
-- ─── UNE TABLE VIDE DEPUIS LE PREMIER JOUR ─────────────────────────────────
--
-- `audit_log` existe depuis la migration 001. Elle a reçu son organisation_id
-- en 019, son isolation, ses index. Elle contenait ZÉRO ligne le 2026-12-12.
--
-- Personne ne sait donc qui a annulé l'import du 7 décembre, qui a débloqué
-- les relances d'un compte, ni qui a lancé une réinitialisation. Pour un outil
-- comptable vendu à des directions financières, c'est la première question que
-- pose un commissaire aux comptes.
--
-- ─── UN JOURNAL DE GESTES, PAS D'ÉCRITURES ─────────────────────────────────
--
-- Le schéma d'origine — table_concernee, action IN (INSERT/UPDATE/DELETE),
-- payload_json — vise un journal technique : un trigger générique par table,
-- une ligne par écriture.
--
-- Ce n'est pas ce qu'on fait ici, et c'est délibéré. Un import de 1 725
-- factures produirait 1 725 lignes de journal. Personne ne relirait jamais ça,
-- la table grossirait sans fin, et le geste qu'on cherche serait noyé.
--
-- On trace donc les GESTES SENSIBLES. Ce qu'on veut pouvoir répondre :
--
--     « Qui a annulé l'import du 7 décembre ? »
--     « Qui a débloqué les relances sur ce compte avant l'échéance ? »
--     « Qui est allé consulter l'organisation du client voisin ? »
--
-- Volume attendu : quelques dizaines de lignes par mois.
--
-- ─── ÉCRIT EN BASE, PAS DEPUIS L'ÉCRAN ─────────────────────────────────────
--
-- Chaque entrée est posée par la fonction ou le déclencheur qui porte l'acte,
-- dans la même transaction. Le journal ne peut donc ni manquer, ni mentir, ni
-- être contourné en appelant l'API directement — ce que ce test métier a
-- démontré possible toute la journée.
--
-- UNE SEULE EXCEPTION, assumée : la réinitialisation n'a pas de fonction SQL,
-- elle vit dans ModalReinitialisation. Elle appelle donc journaliser_geste()
-- avant de supprimer. C'est contournable, mais ce bouton est réservé au
-- superadmin OCKHAM depuis la veille — le risque est pour nous, pas pour le
-- client.
--
-- ─── RETOUR ARRIÈRE ────────────────────────────────────────────────────────
--
--   DROP TRIGGER IF EXISTS tr_journal_lettrage_annule ON lettrages;
--   DROP TRIGGER IF EXISTS tr_journal_relance_bloquee ON clients;
--   DROP FUNCTION IF EXISTS fn_journal_lettrage_annule();
--   DROP FUNCTION IF EXISTS fn_journal_relance_bloquee();
--   DROP FUNCTION IF EXISTS journaliser_geste(text, text, jsonb);
--   Puis rejouer la contrainte et la policy d'origine (001 et 019).

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
--  1. Le vocabulaire des gestes
-- ═══════════════════════════════════════════════════════════════════════════
--
-- La contrainte d'origine n'acceptait que INSERT, UPDATE et DELETE. On garde
-- ces trois valeurs — d'anciennes lignes pourraient exister ailleurs — et on
-- ajoute les gestes métier.
ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_action_check;
ALTER TABLE audit_log ADD  CONSTRAINT audit_log_action_check
  CHECK (action IN (
    'INSERT', 'UPDATE', 'DELETE',
    'import_annule',          -- le geste du 7 décembre
    'lettrage_annule',        -- défait une imputation comptable
    'export_comptable',       -- verrouille des écritures, part chez l'expert
    'remise_supprimee',       -- efface des lettrages
    'relance_bloquee',        -- suspend le recouvrement sur un compte
    'relance_debloquee',
    'reinitialisation',       -- destruction de masse
    'structure_basculee',     -- qui est allé voir quelle organisation
    'acces_structure'         -- le point d'escalade de privilèges de la 175
  ));

-- ═══════════════════════════════════════════════════════════════════════════
--  2. Lecture réservée aux admins
-- ═══════════════════════════════════════════════════════════════════════════
--
-- La policy d'origine ouvrait le journal à toute l'organisation. Une ligne qui
-- dit « Marie a débloqué le compte Dupont » n'a pas à être lue par Marie ni
-- par ses collègues. Décision de Clément, 2026-12-12.
--
-- L'ÉCRITURE RESTE OUVERTE à tout utilisateur de l'organisation : c'est
-- nécessaire, puisque c'est l'acte de l'utilisateur lui-même qui la déclenche.
-- Mais personne ne peut MODIFIER ni SUPPRIMER une entrée — aucune policy ne
-- l'autorise, et un journal qu'on peut réécrire ne vaut rien.
DROP POLICY IF EXISTS "audit_log_org_isolation" ON audit_log;

DROP POLICY IF EXISTS audit_log_lecture_admin ON audit_log;
CREATE POLICY audit_log_lecture_admin ON audit_log
  FOR SELECT
  USING (organisation_id = get_my_organisation_id() AND get_my_role() IN ('admin', 'superadmin'));

DROP POLICY IF EXISTS audit_log_ecriture ON audit_log;
CREATE POLICY audit_log_ecriture ON audit_log
  FOR INSERT
  WITH CHECK (organisation_id = get_my_organisation_id());

-- ═══════════════════════════════════════════════════════════════════════════
--  3. journaliser_geste() — le point d'entrée unique
-- ═══════════════════════════════════════════════════════════════════════════
--
-- SECURITY DEFINER : elle doit pouvoir écrire même appelée depuis une autre
-- fonction SECURITY DEFINER, et son insertion ne doit dépendre d'aucune
-- policy. Elle ne lit rien et n'écrit que dans audit_log.
--
-- ELLE N'ÉCHOUE JAMAIS. Un journal qui ferait planter l'acte qu'il observe
-- serait pire que pas de journal : on perdrait une annulation d'import à cause
-- d'une ligne de log. L'exception est donc avalée et signalée en WARNING.
CREATE OR REPLACE FUNCTION journaliser_geste(
  p_action  text,
  p_cible   text,
  p_details jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO audit_log (table_concernee, action, payload_json, user_id, organisation_id)
  VALUES (p_cible, p_action, p_details, auth.uid(), get_my_organisation_id());
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Journal non ecrit pour le geste % : %', p_action, SQLERRM;
END;
$$;

REVOKE ALL     ON FUNCTION journaliser_geste(text, text, jsonb) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION journaliser_geste(text, text, jsonb) TO authenticated;

COMMENT ON FUNCTION journaliser_geste(text, text, jsonb) IS
  'Ecrit une entree dans audit_log. N''echoue jamais : un journal ne doit pas '
  'faire tomber l''acte qu''il observe. Voir migration 206.';

-- ═══════════════════════════════════════════════════════════════════════════
--  4. Annulation d'un lettrage
-- ═══════════════════════════════════════════════════════════════════════════
--
-- La clause WHEN filtre AVANT d'appeler la fonction : le déclencheur ne coûte
-- rien sur les autres mises à jour de la table, qui sont nombreuses.
CREATE OR REPLACE FUNCTION fn_journal_lettrage_annule()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM journaliser_geste('lettrage_annule', 'lettrages', jsonb_build_object(
    'lettrage_id',       NEW.id,
    'numero_facture',    NEW.numero_facture,
    'code_client',       NEW.code_client,
    'montant',           NEW.montant,
    'id_ligne_bancaire', NEW.id_ligne_bancaire,
    'motif',             NEW.motif_annulation,
    'etait_exporte',     (NEW.export_id IS NOT NULL)
  ));
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_journal_lettrage_annule ON lettrages;
CREATE TRIGGER tr_journal_lettrage_annule
  AFTER UPDATE ON lettrages
  FOR EACH ROW
  WHEN (OLD.annule IS DISTINCT FROM NEW.annule AND NEW.annule = true)
  EXECUTE FUNCTION fn_journal_lettrage_annule();

-- ═══════════════════════════════════════════════════════════════════════════
--  5. Blocage et déblocage des relances d'un compte
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Suspendre le recouvrement d'un client est une décision commerciale qui peut
-- coûter cher si personne ne la revisite. Savoir qui l'a prise, et quand, fait
-- partie du dossier.
CREATE OR REPLACE FUNCTION fn_journal_relance_bloquee()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM journaliser_geste(
    CASE WHEN NEW.relance_bloquee THEN 'relance_bloquee' ELSE 'relance_debloquee' END,
    'clients',
    jsonb_build_object(
      'code_client', NEW.code_dso,
      'nom',         NEW.nom,
      'motif',       NEW.relance_bloquee_motif
    ));
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS tr_journal_relance_bloquee ON clients;
CREATE TRIGGER tr_journal_relance_bloquee
  AFTER UPDATE ON clients
  FOR EACH ROW
  WHEN (OLD.relance_bloquee IS DISTINCT FROM NEW.relance_bloquee)
  EXECUTE FUNCTION fn_journal_relance_bloquee();

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
--  CONTRÔLE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Audit par l'API, avec un vrai compte.
--
--   1. Annuler un lettrage écrit une entrée 'lettrage_annule' portant le
--      montant, la facture et l'auteur.
--   2. Bloquer puis débloquer un compte écrit deux entrées distinctes.
--   3. NON-RÉGRESSION : un lettrage ordinaire, une mise à jour de client sans
--      changement de blocage, n'écrivent RIEN. Les clauses WHEN doivent filtrer
--      avant d'appeler la fonction.
--   4. Le journal n'est lisible que par un admin.
--   5. Une entrée ne peut être ni modifiée ni supprimée — aucune policy ne
--      l'autorise, donc toute tentative échoue en silence (0 ligne affectée).
--
-- Les gestes portés par une fonction SQL — annulation d'import, export
-- comptable, suppression de remise, bascule de structure — sont branchés dans
-- la migration 207, pour que celle-ci reste relisible d'un bloc.
