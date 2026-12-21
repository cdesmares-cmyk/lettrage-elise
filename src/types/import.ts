// Types partagés pour le flux d'import (onglet Dépôt, section 5.1 du CDC)

import type { StatutFacture } from './client'

export type TypeFichier = 'csv_bancaire' | 'xlsx_factures' | 'import_lettrage' | 'import_clients' | 'import_contacts' | 'maj_statut_facture'

// Définition d'un champ cible en base de données
export interface ChampCible {
  cle: string
  label: string
  est_pivot: boolean      // clé d'unicité anti-doublon
  requis: boolean
  est_lettrable: boolean  // utilisé dans la logique de lettrage
  aliases: string[]       // noms de colonnes reconnus automatiquement
  hint?: string           // affiché dans l'interface de mapping (ex: format attendu)
  type?: 'boolean'        // si présent, la valeur est parsée en booléen
}

// Correspondance entre une colonne du fichier et un champ cible
export interface LigneMapping {
  colonne_source: string
  champ_cible: string | null  // null = ignorer cette colonne
  exemple: string
  auto: boolean               // true = détecté automatiquement
}

// Résultat de l'analyse d'un fichier (étape upload → mapping)
export interface ResultatAnalyse {
  colonnes: string[]
  apercu: Record<string, string>[]
  mapping: LigneMapping[]
  hash: string
}

// Une ligne dans l'aperçu de validation
export interface LigneApercu {
  donnees: Record<string, string>
  statut: 'nouveau' | 'doublon' | 'sur_paiement' | 'invalide' | 'modification'
  message?: string
  cle_pivot: string
}

// Résultat de la préparation (étape mapping → validation)
export interface ResultatValidation {
  lignes_a_inserer: Record<string, unknown>[]
  lignes_a_mettre_a_jour?: { numero_piece: string; reste_du: number }[]  // xlsx_factures : doublons avec reste_du → UPDATE uniquement
  apercu: LigneApercu[]
  nb_total: number
  nb_nouvelles: number
  nb_mises_a_jour?: number            // xlsx_factures : nombre de factures dont seul reste_du sera écrasé
  nb_doublons: number
  nb_avertissements?: number  // lettrages sur factures déjà soldées (sur-paiement)
  nb_invalides?: number       // factures introuvables en base
  lignes_invalides?: { donnees_brutes: Record<string, string>; raison: string }[]
  lignes_doublons?: Record<string, string>[]  // csv_bancaire : lignes ignorées (déjà en base ou intra-fichier)
  total_credit_fichier?: number   // csv_bancaire : somme des crédits du fichier
  total_ttc_fichier?: number      // xlsx_factures : somme des montants TTC du fichier
  noms_differents?: { code_client: string; nom_fichier: string; nom_base: string }[]
  // maj_statut_facture : le statut à poser sur chaque facture. null = retrait.
  // Les factures absentes de cette liste ne sont pas touchées.
  statuts_a_appliquer?: { numero_piece: string; statut: StatutFacture | null }[]
  // maj_statut_facture : combien de factures par statut cible, affiché AVANT
  // l'écriture. Sans ce décompte, l'opérateur valide un import de masse sur des
  // données comptables sans savoir ce qu'il engage.
  recap_statuts?: { libelle: string; nb: number }[]
  hash: string
  nom_fichier: string
  codes_existants?: string[]          // codes_dso déjà en base
  noms_existants?: Record<string, string>  // nom actuel en base par code_dso — évite d'écraser lors d'un import sans colonne nom
  sirets_existants?: Record<string, string | null>  // idem pour le SIRET : la cle doit rester presente sur tous les rangs du lot (PGRST102)
  // Commercial actuel en base par code_dso — permet de le RÉÉCRIRE tel quel quand
  // le fichier ne le reconnaît pas, au lieu de l'effacer.
  commerciaux_existants?: Record<string, { commercial: string | null; commercial_id: string | null }>
  // Valeurs de la colonne Commercial qu'aucun utilisateur ne permet d'identifier,
  // avec le nombre de lignes concernées. Affiché avant l'écriture.
  commerciaux_non_reconnus?: { valeur: string; nb: number }[]
  /** Valeurs de la colonne Responsable relance qui n'ont resolu vers personne,
   *  ou vers quelqu'un qui n'est ni admin ni Credit Manager. */
  responsables_non_reconnus?: { valeur: string; nb: number }[]
  // Valeurs de la colonne Rôle hors de la liste fermée de l'application, avec
  // le nombre de lignes concernées. Affiché avant l'écriture : elles seront
  // enregistrées en « autre », rien ne doit se perdre en silence.
  roles_non_reconnus?: { valeur: string; nb: number }[]
}

// Résultat final après insertion en base
export interface ResultatImport {
  import_id: string
  nb_inserees: number
  nb_pdfs?: number
}
