// Types pour le module Compte Client (Sprint 3)

export type StatutJuridique = 'sauvegarde' | 'liquidation' | 'redressement' | 'cloture'
export type StatutFacture = 'litige' | 'provisionne'
export type VueMode = 'clients' | 'nebuleuse' | 'factures' | 'fil_du_jour'

export interface CompteClient {
  code_dso: string
  nom: string
  statut_juridique: StatutJuridique | null
  commercial: string | null
  commercial_id: string | null
  /** Qui pilote le recouvrement : un admin ou un Credit Manager. Lien seul,
   *  sans jumeau texte — contrairement a commercial/commercial_id, dont le
   *  doublon a deja coute un defaut en production. Voir migration 222. */
  responsable_relance_id: string | null
  operateur: string | null
  plateforme: string | null
  code_groupement: string | null
  nb_factures_total: number
  nb_impayees: number
  encours_total: number
  derniere_emission: string | null
  note_risque: number
  siret: string | null
  relance_auto_alerte: boolean
  /** Le compte est inscrit au robot de relance. Servi par la vue depuis la
   *  migration 226 : tant qu'elle n'est pas jouee, le champ vaut false
   *  partout et le filtre « Auto » ne retient personne. */
  relance_auto_active: boolean
  note_client: string | null
  a_suivre: boolean
  /** STOP : aucune relance possible depuis Ockham. Decision humaine, a
   *  distinguer du gel, qui est calcule et seulement consultatif. */
  relance_bloquee: boolean
  relance_bloquee_motif: string | null
  relance_bloquee_le: string | null
  relance_bloquee_par: string | null
}

export interface RefValeur {
  id: string
  categorie: 'commercial' | 'operateur' | 'plateforme'
  valeur: string
  actif: boolean
  ordre: number
}

export interface FactureDetail {
  numero_piece: string
  code_client: string
  nom_client: string | null
  date_emission: string
  date_echeance: string | null
  montant_ht: number | null
  montant_ttc: number
  reste_du: number
  statut_paiement: string
  statut_facture: StatutFacture | null
  est_avoir: boolean
  axonaut_pdf_url?: string | null
  /** Jour où le reste dû a atteint zéro — migration 224.
   *
   *  FACULTATIF À DESSEIN. La colonne peut être absente d'une requête, et la
   *  migration peut ne pas encore être passée : l'écran doit tenir dans les
   *  deux cas. `null` a un sens propre et différent de « pas encore
   *  chargé » : la pièce est soldée mais on ignore QUAND, parce qu'elle a été
   *  réglée hors Ockham. On n'affiche alors aucun âge plutôt qu'un nombre
   *  inventé. */
  date_reglement?: string | null
}

export interface CommentaireFacture {
  id: string
  numero_piece: string
  contact: string | null
  date_contact: string | null
  commentaire: string | null
  operateur: string | null
  updated_at: string
  ne_pas_relancer?: boolean
}

export interface HistoriqueLettrage {
  id: string
  id_ligne_bancaire: string | null
  montant: number
  date_lettrage: string
  mode: string
  commentaire: string | null
  ligne_bancaire?: {
    date_operation: string
    libelle: string
    detail: string | null
    infos_complementaires: string | null
    debit: number | null
    credit: number | null
  }
}

export interface GroupeNebuleuse {
  groupe_key: string
  nom_groupe: string
  codes_clients: string[]
  nb_clients: number
  nb_factures: number
  nb_impayees: number
  encours_total: number
  note_risque: number
  clients: CompteClient[]
}

export interface KpisCompteClient {
  nbClientsActifs: number
  encoursSommeNette: number
  encoursTotalTtc: number
  encoursTotalAvoirs: number
  nbFacturesAttente: number
  nbAvoirsCredits: number
}
