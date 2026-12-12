// Étape 2 : dépôt du fichier par glisser-déposer ou sélection
import { useRef, useState } from 'react'
import { IcDownload, IcFileText, IcLoader } from '../Icones'
import toast from 'react-hot-toast'
import * as XLSX from 'xlsx'
import type { TypeFichier } from '../../types/import'
import { CHAMPS_BANCAIRES, CHAMPS_FACTURES, CHAMPS_LETTRAGES, CHAMPS_CLIENTS, CHAMPS_CONTACTS, CHAMPS_STATUT_FACTURE } from '../../lib/champsImport'

interface Props {
  typeFichier: TypeFichier
  onFichierSelectionne: (fichier: File) => Promise<void>
  onRetour: () => void
  chargement: boolean
}

const ACCEPT_TOUS = '.csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const EXT_TOUS = ['.csv', '.xlsx', '.xls']

const CONFIG: Record<TypeFichier, { accept: string; extensions: string[]; label: string; nomModele: string; modeleXlsx: boolean }> = {
  csv_bancaire: {
    accept: ACCEPT_TOUS,
    extensions: EXT_TOUS,
    label: 'Relevé bancaire',
    nomModele: 'modele_releve_bancaire.csv',
    modeleXlsx: false,
  },
  xlsx_factures: {
    accept: ACCEPT_TOUS,
    extensions: EXT_TOUS,
    label: 'Factures',
    nomModele: 'modele_factures.xlsx',
    modeleXlsx: true,
  },
  import_lettrage: {
    accept: ACCEPT_TOUS,
    extensions: EXT_TOUS,
    label: 'Lettrage',
    nomModele: 'modele_lettrage.xlsx',
    modeleXlsx: true,
  },
  import_clients: {
    accept: ACCEPT_TOUS,
    extensions: EXT_TOUS,
    label: 'Comptes clients',
    nomModele: 'modele_comptes_clients.csv',
    modeleXlsx: false,
  },
  maj_statut_facture: {
    accept: ACCEPT_TOUS,
    extensions: EXT_TOUS,
    label: 'Mise à jour de statut',
    nomModele: 'modele_statut_factures.xlsx',
    modeleXlsx: true,
  },
  import_contacts: {
    accept: ACCEPT_TOUS,
    extensions: EXT_TOUS,
    label: 'Contacts',
    nomModele: 'modele_contacts.xlsx',
    modeleXlsx: true,
  },
}

// Exemples indicatifs par clé de champ
const EXEMPLES: Record<string, string> = {
  id_operation:           'OP-2024-00123',
  date_operation:         '15/03/2025',
  libelle:                'VIR SEPA CLIENT MARTIN',
  detail:                 'REF-CLIENT-456',
  infos_complementaires:  '',
  debit:                  '',
  credit:                 '1250,00',
  numero_piece:           'FAC-2025-0456',
  code_client:            'CLI-001',
  nom_client:             'SARL Martin',
  date_emission:          '01/03/2025',
  date_echeance:          '31/03/2025',
  montant_ht:             '1041,67',
  montant_ttc:            '1250,00',
  est_avoir:              'F',
  numero_facture:         'FAC-2025-0456',
  montant:                '1250,00',
  date_lettrage:          '15/03/2025',
  id_ligne_bancaire:      'OP-2024-00123',
  commentaire:            '',
  code_dso:               'CLI-001',
  nom:                    'SARL Martin',
  commercial:             'Jean Dupont',
  operateur:              'cdesmares',
  plateforme:             'Chorus',
  code_groupement:        'GRP-01',
  id_contact:             '',
  prenom:                 'Marie',
  email:                  'marie.martin@example.com',
  telephone:              '06 12 34 56 78',
  role_contact:           'Comptabilité',
  delete:                 '',
  statut_facture:         'Litige',
}

const CHAMPS_PAR_TYPE: Record<TypeFichier, typeof CHAMPS_BANCAIRES> = {
  csv_bancaire:    CHAMPS_BANCAIRES,
  xlsx_factures:   CHAMPS_FACTURES,
  import_lettrage: CHAMPS_LETTRAGES,
  import_clients:  CHAMPS_CLIENTS,
  import_contacts: CHAMPS_CONTACTS,
  maj_statut_facture: CHAMPS_STATUT_FACTURE,
}

// Valeurs numériques réelles pour le template XLSX (stockées comme numbers, pas strings)
const EXEMPLES_XLSX_NOMBRES = new Set(['montant_ht', 'montant_ttc', 'credit', 'debit', 'montant'])

function telechargerModele(typeFichier: TypeFichier) {
  const config = CONFIG[typeFichier]
  const champs = CHAMPS_PAR_TYPE[typeFichier]

  if (config.modeleXlsx) {
    // Template XLSX : en-têtes = premier alias du champ (correspond exactement aux alias de détection)
    // On évite ainsi les collisions de mapping (ex. "Date d'émission" et "Date d'échéance"
    // normalisées identiquement matchaient toutes deux sur date_emission via l'alias "date").
    const enTetesAlias = champs.map(c => c.aliases[0])
    const exemples = champs.map(c => {
      const raw = EXEMPLES[c.cle] ?? ''
      if (EXEMPLES_XLSX_NOMBRES.has(c.cle) && raw) {
        const n = parseFloat(raw.replace(',', '.'))
        return isNaN(n) ? raw : n
      }
      return raw
    })
    const ws = XLSX.utils.aoa_to_sheet([enTetesAlias, exemples])
    // Largeur des colonnes
    ws['!cols'] = enTetesAlias.map(() => ({ wch: 20 }))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Factures')
    XLSX.writeFile(wb, config.nomModele)
  } else {
    // Template CSV : en-têtes = premier alias (fiable pour l'auto-détection)
    const enTetesAlias = champs.map(c => c.aliases[0])
    const exemples = champs.map(c => EXEMPLES[c.cle] ?? '')
    const csv = [enTetesAlias, exemples].map(row => row.map(v => `"${v}"`).join(';')).join('\r\n')
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = config.nomModele
    a.click()
    URL.revokeObjectURL(url)
  }
}

export function EtapeUpload({ typeFichier, onFichierSelectionne, onRetour, chargement }: Props) {
  const [survol, setSurvol] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const config = CONFIG[typeFichier]

  function valider(fichier: File): boolean {
    const ext = '.' + (fichier.name.split('.').pop() ?? '').toLowerCase()
    if (!config.extensions.includes(ext)) {
      toast.error(`Format invalide. Formats acceptés : ${config.extensions.join(', ')}`)
      return false
    }
    if (fichier.size > 10 * 1024 * 1024) {
      toast.error('Fichier trop volumineux (max 10 Mo).')
      return false
    }
    return true
  }

  async function gererFichier(fichier: File) {
    if (!valider(fichier)) return
    await onFichierSelectionne(fichier)
  }

  function gererDrop(e: React.DragEvent) {
    e.preventDefault()
    setSurvol(false)
    const fichier = e.dataTransfer.files[0]
    if (fichier) gererFichier(fichier)
  }

  function gererInput(e: React.ChangeEvent<HTMLInputElement>) {
    const fichier = e.target.files?.[0]
    if (fichier) gererFichier(fichier)
    e.target.value = ''
  }

  return (
    <div>
      <div
        onDragOver={e => { e.preventDefault(); setSurvol(true) }}
        onDragLeave={() => setSurvol(false)}
        onDrop={gererDrop}
        onClick={() => !chargement && inputRef.current?.click()}
        className={`border-2 border-dashed rounded-xl p-12 text-center transition-all cursor-pointer select-none ${
          chargement
            ? 'border-ockham-teal/40 bg-ockham-teal-muted cursor-wait'
            : survol
              ? 'border-ockham-teal bg-ockham-teal-muted'
              : 'border-gray-200 hover:border-ockham-teal hover:bg-ockham-teal-muted/40'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept={config.accept}
          onChange={gererInput}
          className="hidden"
          disabled={chargement}
        />

        {chargement ? (
          <>
            <div className="mb-3 flex justify-center text-ockham-teal"><IcLoader size={28} /></div>
            <p className="font-semibold text-gray-700 text-sm">Analyse du fichier en cours…</p>
            <p className="text-gray-400 text-xs mt-1">Détection des colonnes et calcul du hash</p>
          </>
        ) : (
          <>
            <div className="mb-3 flex justify-center text-gray-300"><IcFileText size={30} /></div>
            <p className="font-semibold text-gray-800 text-sm mb-1">
              Glissez votre fichier {config.label} ici
            </p>
            <p className="text-gray-500 text-sm">
              ou <span className="text-ockham-teal font-semibold">parcourir vos fichiers</span>
            </p>
            <p className="text-gray-400 text-[11px] font-mono mt-3">
              Formats acceptés : .csv · .xlsx · .xls · Taille max : 10 Mo
            </p>
          </>
        )}
      </div>

      <div className="flex justify-between items-center mt-5">
        <button
          onClick={onRetour}
          disabled={chargement}
          className="text-sm font-medium text-gray-500 hover:text-gray-800 disabled:opacity-40 px-4 py-2 rounded-lg border border-gray-200 hover:border-gray-300 transition-colors"
        >
          Retour
        </button>
        <button
          onClick={() => telechargerModele(typeFichier)}
          className="flex items-center gap-1.5 text-xs font-medium text-ockham-teal hover:text-ockham-teal-dark border border-ockham-teal/40 hover:border-ockham-teal bg-ockham-teal-muted hover:bg-ockham-teal/10 px-3 py-2 rounded-lg transition-colors"
        >
          <IcDownload size={12} className="inline-block mr-1" /> Modèle {config.modeleXlsx ? 'XLSX' : 'CSV'}
        </button>
      </div>
    </div>
  )
}
