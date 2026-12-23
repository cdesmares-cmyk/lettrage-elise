// Étape 4 : prévisualisation et confirmation avant insertion en base
import { useState } from 'react'
import { CHAMPS_BANCAIRES, CHAMPS_FACTURES, CHAMPS_LETTRAGES, CHAMPS_CLIENTS, CHAMPS_CONTACTS, CHAMPS_STATUT_FACTURE } from '../../lib/champsImport'
import { parseDate } from '../../lib/parseursImport'
import { IcUpload, IcWarning, IcInfo, IcDownload, IcLoader } from '../Icones'
import type { LigneMapping, ResultatValidation, TypeFichier } from '../../types/import'

interface Props {
  typeFichier: TypeFichier
  resultat: ResultatValidation
  mapping: LigneMapping[]
  onConfirmer: () => void
  onRetour: () => void
  chargement: boolean
}

function fmt(n: number) {
  return n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
}

function fmtValeurApercu(champCible: string | null, val: unknown): string {
  const s = String(val ?? '').trim()
  if (!s) return '—'
  if (champCible === 'date_lettrage') {
    const iso = parseDate(s)
    if (iso) return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
  }
  return s
}

function StatCard({
  valeur, label, couleur,
}: { valeur: number; label: string; couleur: string }) {
  return (
    <div className={`bg-gray-50 border rounded-xl px-5 py-4 ${couleur}`}>
      <p className="text-2xl font-bold tabular-nums">{valeur.toLocaleString('fr-FR')}</p>
      <p className="text-xs font-medium text-gray-500 mt-0.5">{label}</p>
    </div>
  )
}

function StatCardMontant({ valeur, label }: { valeur: number; label: string }) {
  return (
    <div className="bg-ockham-teal-muted border border-ockham-teal/40 rounded-xl px-5 py-4">
      <p className="text-2xl font-bold tabular-nums text-ockham-teal-dark">{fmt(valeur)}</p>
      <p className="text-xs font-medium text-gray-500 mt-0.5">{label}</p>
    </div>
  )
}

function telechargerDoublons(lignes: Record<string, string>[], nomFichier: string) {
  if (!lignes.length) return
  const colonnes = Object.keys(lignes[0])
  const echapper = (v: string) => `"${(v ?? '').replace(/"/g, '""')}"`
  const header = colonnes.map(echapper).join(';')
  const rows = lignes.map(l => colonnes.map(c => echapper(l[c] ?? '')).join(';'))
  const csv = '﻿' + [header, ...rows].join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `doublons_${nomFichier.replace(/\.[^.]+$/, '')}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

function telechargerRapportIncidents(resultat: ResultatValidation) {
  const invalides = resultat.lignes_invalides ?? []
  if (!invalides.length) return
  const colonnes = Object.keys(invalides[0].donnees_brutes)
  const echapper = (v: string) => `"${(v ?? '').replace(/"/g, '""')}"`
  const header = [...colonnes.map(echapper), echapper('Raison')].join(';')
  const rows = invalides.map(l =>
    [...colonnes.map(c => echapper(l.donnees_brutes[c] ?? '')), echapper(l.raison)].join(';')
  )
  const csv = '﻿' + [header, ...rows].join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `rapport_incidents_${resultat.nom_fichier.replace(/\.[^.]+$/, '')}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

export function EtapeValidation({
  typeFichier, resultat, mapping, onConfirmer, onRetour, chargement,
}: Props) {
  const champs = typeFichier === 'csv_bancaire' ? CHAMPS_BANCAIRES
    : typeFichier === 'xlsx_factures' ? CHAMPS_FACTURES
    : typeFichier === 'import_lettrage' ? CHAMPS_LETTRAGES
    : typeFichier === 'maj_statut_facture' ? CHAMPS_STATUT_FACTURE
    : typeFichier === 'import_contacts' ? CHAMPS_CONTACTS
    : CHAMPS_CLIENTS
  const estLettrage = typeFichier === 'import_lettrage'
  const estClients = typeFichier === 'import_clients'
  const estContacts = typeFichier === 'import_contacts'
  const estStatut = typeFichier === 'maj_statut_facture'
  const [doublonsOuverts, setDoublonsOuverts] = useState(false)

  // Colonnes mappées à afficher dans l'aperçu (max 6 pour éviter le débordement)
  const colonnesMappees = mapping
    .filter(m => m.champ_cible !== null)
    .slice(0, 6)

  function labelColonne(champCle: string): string {
    return champs.find(c => c.cle === champCle)?.label ?? champCle
  }

  return (
    <div>
      {/* Statistiques */}
      <div className={`grid gap-3 mb-6 ${estLettrage || (!resultat.total_credit_fichier && !resultat.total_ttc_fichier) ? 'grid-cols-4' : 'grid-cols-5'}`}>
        <StatCard valeur={resultat.nb_total} label="Lignes détectées" couleur="border-gray-200 text-ockham-teal" />
        {estClients || estContacts
          ? <StatCard valeur={resultat.nb_nouvelles} label="À créer" couleur="border-emerald-200 text-emerald-600" />
          : <StatCard valeur={resultat.nb_nouvelles} label="À importer" couleur="border-emerald-200 text-emerald-600" />
        }
        {estLettrage
          ? <StatCard valeur={resultat.nb_avertissements ?? 0} label="Sur-paiements" couleur="border-amber-200 text-amber-600" />
          : estClients || estContacts
          ? <StatCard valeur={resultat.nb_doublons} label="À mettre à jour" couleur="border-ockham-teal/40 text-ockham-teal" />
          : <StatCard valeur={resultat.nb_doublons} label="Doublons (ignorés)" couleur="border-amber-200 text-amber-600" />
        }
        {estLettrage
          ? <StatCard valeur={resultat.nb_invalides ?? 0} label="Factures introuvables" couleur="border-red-200 text-red-500" />
          : estContacts
          ? <StatCard valeur={resultat.nb_invalides ?? 0} label="Erreurs format" couleur="border-red-200 text-red-500" />
          : estClients
          ? <StatCard valeur={0} label="Ignorés" couleur="border-gray-200 text-gray-400" />
          : (resultat.nb_mises_a_jour ?? 0) > 0
          ? <StatCard valeur={resultat.nb_mises_a_jour!} label="Soldes mis à jour" couleur="border-blue-200 text-blue-600" />
          : <StatCard valeur={0} label="Erreurs" couleur="border-gray-200 text-gray-400" />
        }
        {resultat.total_credit_fichier != null && (
          <StatCardMontant valeur={resultat.total_credit_fichier} label="Total crédits (fichier)" />
        )}
        {resultat.total_ttc_fichier != null && (
          <StatCardMontant valeur={resultat.total_ttc_fichier} label="Total TTC (fichier)" />
        )}
      </div>

      {/* Récapitulatif par statut, AVANT l'écriture.
          Un import de masse sur des données comptables ne doit pas se valider à
          l'aveugle : c'est aussi ici qu'une colonne branchée sur la mauvaise
          case se voit, parce que les chiffres deviennent absurdes. */}
      {estStatut && (resultat.recap_statuts?.length ?? 0) > 0 && (
        <div className="mb-6 rounded-xl border border-ockham-teal/30 bg-ockham-teal-muted/40 px-4 py-3">
          <p className="text-[10px] font-bold text-ockham-teal uppercase tracking-wider mb-2">
            Ce qui sera appliqué
          </p>
          <div className="flex flex-wrap gap-x-6 gap-y-1.5">
            {resultat.recap_statuts!.map(r => (
              <span key={r.libelle} className="text-xs text-gray-700">
                <strong className="tabular-nums">{r.nb.toLocaleString('fr-FR')}</strong>
                {' '}facture{r.nb > 1 ? 's' : ''} → <strong>{r.libelle}</strong>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Bannière responsables relance non reconnus (import_clients) */}
      {(resultat.responsables_non_reconnus?.length ?? 0) > 0 && (
        <div className="flex gap-3 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 mb-3 text-sm text-amber-800">
          <IcWarning size={15} className="flex-shrink-0 mt-0.5" />
          <div>
            <strong>
              {resultat.responsables_non_reconnus!.length} valeur
              {resultat.responsables_non_reconnus!.length > 1 ? 's' : ''} de la colonne Responsable relance
              non reconnue{resultat.responsables_non_reconnus!.length > 1 ? 's' : ''}
            </strong>
            {' '}— ces clients <strong>garderont leur responsable actuel</strong>, rien ne sera effacé.
            <div className="mt-1.5 font-mono text-[11px] leading-relaxed">
              {resultat.responsables_non_reconnus!.slice(0, 8).map(c => (
                <div key={c.valeur}>« {c.valeur} » — {c.nb} ligne{c.nb > 1 ? 's' : ''}</div>
              ))}
              {resultat.responsables_non_reconnus!.length > 8 && (
                <div>… et {resultat.responsables_non_reconnus!.length - 8} autre(s)</div>
              )}
            </div>
            <div className="mt-1.5 text-[12px]">
              Ce rôle ne se confie qu'à un <strong>administrateur</strong> ou un <strong>Credit Manager</strong> :
              une personne connue mais sans ce rôle est refusée ici. Utilisez son <strong>adresse email</strong>,
              c'est la seule clé sans ambiguïté.
            </div>
          </div>
        </div>
      )}

      {/* Bannière commerciaux non reconnus (import_clients) */}
      {(resultat.commerciaux_non_reconnus?.length ?? 0) > 0 && (
        <div className="flex gap-3 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 mb-3 text-sm text-amber-800">
          <IcWarning size={15} className="flex-shrink-0 mt-0.5" />
          <div>
            <strong>
              {resultat.commerciaux_non_reconnus!.length} valeur
              {resultat.commerciaux_non_reconnus!.length > 1 ? 's' : ''} de la colonne Commercial
              non reconnue{resultat.commerciaux_non_reconnus!.length > 1 ? 's' : ''}
            </strong>
            {' '}— ces clients <strong>garderont leur commercial actuel</strong>, rien ne sera effacé.
            <div className="mt-1.5 font-mono text-[11px] leading-relaxed">
              {resultat.commerciaux_non_reconnus!.slice(0, 8).map(c => (
                <div key={c.valeur}>« {c.valeur} » — {c.nb} ligne{c.nb > 1 ? 's' : ''}</div>
              ))}
              {resultat.commerciaux_non_reconnus!.length > 8 && (
                <div>… et {resultat.commerciaux_non_reconnus!.length - 8} autre(s)</div>
              )}
            </div>
            <div className="mt-1.5 text-[12px]">
              Utilisez l'<strong>adresse email</strong> de l'utilisateur : c'est la seule clé sans ambiguïté.
            </div>
          </div>
        </div>
      )}

      {/* Bannière rôles non reconnus (import_contacts) */}
      {(resultat.roles_non_reconnus?.length ?? 0) > 0 && (
        <div className="flex gap-3 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 mb-3 text-sm text-amber-800">
          <IcWarning size={15} className="flex-shrink-0 mt-0.5" />
          <div>
            <strong>
              {resultat.roles_non_reconnus!.length} valeur
              {resultat.roles_non_reconnus!.length > 1 ? 's' : ''} de la colonne Rôle
              non reconnue{resultat.roles_non_reconnus!.length > 1 ? 's' : ''}
            </strong>
            {' '}— ces contacts seront enregistrés en <strong>« autre »</strong>. Aucune ligne n'est rejetée.
            <div className="mt-1.5 font-mono text-[11px] leading-relaxed">
              {resultat.roles_non_reconnus!.slice(0, 8).map(r => (
                <div key={r.valeur}>« {r.valeur} » — {r.nb} ligne{r.nb > 1 ? 's' : ''}</div>
              ))}
              {resultat.roles_non_reconnus!.length > 8 && (
                <div>… et {resultat.roles_non_reconnus!.length - 8} autre(s)</div>
              )}
            </div>
            <div className="mt-1.5 text-[12px]">
              Rôles acceptés : <strong>comptabilite</strong>, <strong>relance</strong>,
              {' '}<strong>direction</strong>, <strong>terrain</strong>, <strong>autre</strong>.
              La casse et les accents n'ont pas d'importance.
            </div>
          </div>
        </div>
      )}

      {/* Bannière sur-paiement (import_lettrage uniquement) */}
      {estLettrage && (resultat.nb_avertissements ?? 0) > 0 && (
        <div className="flex gap-3 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 mb-3 text-sm text-amber-800">
          <IcWarning size={15} className="flex-shrink-0 mt-0.5" />
          <span>
            <strong>{resultat.nb_avertissements} facture{(resultat.nb_avertissements ?? 0) > 1 ? 's' : ''} déjà soldée{(resultat.nb_avertissements ?? 0) > 1 ? 's' : ''}</strong> figurent dans ce fichier.
            {' '}Si vous confirmez, ces factures passeront en statut <strong>trop perçu (sur-lettré)</strong>.
          </span>
        </div>
      )}

      {/* Bannière factures introuvables (import_lettrage uniquement) */}
      {estLettrage && (resultat.nb_invalides ?? 0) > 0 && (
        <div className="flex gap-3 bg-red-50 border border-red-200 rounded-lg px-4 py-3 mb-3 text-sm text-red-800">
          <span className="flex-shrink-0"><IcWarning size={13} /></span>
          <div className="flex-1">
            <div className="flex items-start justify-between gap-3">
              <div>
                <strong>{resultat.nb_invalides} ligne{(resultat.nb_invalides ?? 0) > 1 ? 's' : ''} ignorée{(resultat.nb_invalides ?? 0) > 1 ? 's' : ''}</strong> — numéro de facture introuvable en base, montant ou date invalide.
                {' '}Ces lignes ne seront pas importées.
              </div>
              {(resultat.lignes_invalides?.length ?? 0) > 0 && (
                <button
                  onClick={() => telechargerRapportIncidents(resultat)}
                  className="flex-shrink-0 flex items-center gap-1.5 text-[11px] font-semibold text-red-700 bg-red-100 hover:bg-red-200 border border-red-300 px-2.5 py-1.5 rounded-lg transition-colors whitespace-nowrap"
                >
                  <IcDownload size={12} className="inline-block mr-1 -mt-px" />Rapport d'incidents
                </button>
              )}
            </div>
            {resultat.apercu.filter(l => l.statut === 'invalide').length > 0 && (
              <div className="mt-2">
                <span className="text-[11px] font-semibold text-red-700">Numéros cherchés (aperçu) : </span>
                <span className="font-mono text-[11px] text-red-700">
                  {resultat.apercu.filter(l => l.statut === 'invalide').slice(0, 5).map(l => `"${l.cle_pivot}"`).join(' · ')}
                </span>
                <div className="mt-1 text-[10px] text-red-500">Vérifiez que ces numéros correspondent exactement aux <code>numero_piece</code> dans la table factures Supabase.</div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Bannière noms différents (import factures — informatif, non bloquant) */}
      {typeFichier === 'xlsx_factures' && (resultat.noms_differents?.length ?? 0) > 0 && (
        <div className="flex gap-3 bg-ockham-teal-muted border border-ockham-teal/40 rounded-lg px-4 py-3 mb-3 text-sm text-ockham-teal-dark">
          <IcInfo size={15} className="flex-shrink-0 mt-0.5" />
          <div>
            <strong>{resultat.noms_differents!.length} client{resultat.noms_differents!.length > 1 ? 's' : ''} avec un nom différent</strong> entre le fichier et la base.
            {' '}Le nom en base est conservé — modifiable depuis Compte Client.
            <div className="mt-2 flex flex-wrap gap-1.5">
              {resultat.noms_differents!.slice(0, 8).map(d => (
                <span key={d.code_client} className="font-mono text-[10px] bg-ockham-teal/10 px-1.5 py-0.5 rounded" title={`Fichier : ${d.nom_fichier}`}>
                  {d.code_client}
                </span>
              ))}
              {resultat.noms_differents!.length > 8 && (
                <span className="text-[10px] text-ockham-teal">+{resultat.noms_differents!.length - 8} autres</span>
              )}
            </div>
          </div>
        </div>
      )}

      {!estClients && !estContacts && resultat.nb_nouvelles === 0 && (resultat.nb_mises_a_jour ?? 0) === 0 && (
        <div className="flex gap-2 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 mb-4 text-sm text-amber-700">
          <IcWarning size={15} className="flex-shrink-0 mt-0.5" />
          <span>
            {(resultat.nb_invalides ?? 0) > 0
              ? 'Aucune ligne importable — toutes les lignes valides ont été ignorées (voir les erreurs ci-dessus).'
              : 'Toutes les lignes sont déjà présentes en base. Aucune donnée ne sera importée.'
            }
          </span>
        </div>
      )}
      {(estClients || estContacts) && resultat.nb_total === 0 && (
        <div className="flex gap-2 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 mb-4 text-sm text-amber-700">
          <IcWarning size={15} className="flex-shrink-0 mt-0.5" />
          <span>Aucune ligne valide détectée dans le fichier.</span>
        </div>
      )}

      {/* Aperçu */}
      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">
        Aperçu — {resultat.apercu.length} premières lignes
      </p>
      <div className="overflow-x-auto rounded-xl border border-gray-200 mb-5">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200">
              <th className="text-left px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-wide">
                Statut
              </th>
              {colonnesMappees.map(m => (
                <th key={m.colonne_source} className="text-left px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-wide">
                  {labelColonne(m.champ_cible!)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {resultat.apercu.map((ligne, i) => (
              <tr key={i} className={
                ligne.statut === 'doublon' || ligne.statut === 'sur_paiement' ? 'bg-amber-50' :
                ligne.statut === 'invalide' ? 'bg-red-50' :
                ligne.statut === 'modification' ? 'bg-blue-50' :
                'hover:bg-gray-50'
              }>
                <td className="px-4 py-2">
                  {ligne.statut === 'doublon' ? (
                    // Le même statut ne veut pas dire la même chose selon l'import.
                    // Pour un relevé bancaire, « doublon » est une ligne déjà
                    // présente, qui sera ignorée. Pour les clients et les
                    // contacts, c'est une fiche existante qui va être MISE À JOUR
                    // — l'import est un upsert. Afficher « Doublon fichier »
                    // contredisait le compteur « À mettre à jour » juste au-dessus.
                    <span className="bg-amber-100 text-amber-700 text-[10px] font-semibold px-2 py-0.5 rounded-full">
                      {estClients || estContacts ? 'Mise à jour' : 'Doublon fichier'}
                    </span>
                  ) : ligne.statut === 'modification' ? (
                    <span className="bg-blue-100 text-blue-700 text-[10px] font-semibold px-2 py-0.5 rounded-full">Modification</span>
                  ) : ligne.statut === 'sur_paiement' ? (
                    <span className="bg-amber-100 text-amber-700 text-[10px] font-semibold px-2 py-0.5 rounded-full">Sur-paiement</span>
                  ) : ligne.statut === 'invalide' ? (
                    <span className="bg-red-100 text-red-700 text-[10px] font-semibold px-2 py-0.5 rounded-full" title={ligne.message}>
                      {ligne.message ? `⚠ ${ligne.message}` : 'Introuvable'}
                    </span>
                  ) : (
                    <span className="bg-emerald-100 text-emerald-700 text-[10px] font-semibold px-2 py-0.5 rounded-full">Nouveau</span>
                  )}
                </td>
                {colonnesMappees.map(m => (
                  <td key={m.colonne_source} className="px-4 py-2 text-gray-700 font-mono max-w-[180px] truncate">
                    {fmtValeurApercu(m.champ_cible, ligne.donnees[m.colonne_source])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Doublons ignorés — csv_bancaire uniquement */}
      {typeFichier === 'csv_bancaire' && (resultat.lignes_doublons?.length ?? 0) > 0 && (
        <div className="mb-5 border border-amber-200 rounded-xl overflow-hidden">
          <div
            className="flex items-center justify-between px-4 py-3 bg-amber-50 cursor-pointer select-none"
            onClick={() => setDoublonsOuverts(o => !o)}
          >
            <span className="text-sm font-semibold text-amber-800">
              {doublonsOuverts ? '▾' : '▸'} {resultat.lignes_doublons!.length} doublon{resultat.lignes_doublons!.length > 1 ? 's' : ''} ignoré{resultat.lignes_doublons!.length > 1 ? 's' : ''} — cliquer pour {doublonsOuverts ? 'masquer' : 'afficher'}
            </span>
            <button
              onClick={e => { e.stopPropagation(); telechargerDoublons(resultat.lignes_doublons!, resultat.nom_fichier) }}
              className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-700 bg-amber-100 hover:bg-amber-200 border border-amber-300 px-2.5 py-1.5 rounded-lg transition-colors whitespace-nowrap"
            >
              <IcDownload size={12} className="inline-block mr-1 -mt-px" />Télécharger (.csv)
            </button>
          </div>
          {doublonsOuverts && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200">
                    {colonnesMappees.map(m => (
                      <th key={m.colonne_source} className="text-left px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-wide">
                        {labelColonne(m.champ_cible!)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {resultat.lignes_doublons!.slice(0, 20).map((ligne, i) => (
                    <tr key={i} className="bg-amber-50/50">
                      {colonnesMappees.map(m => (
                        <td key={m.colonne_source} className="px-4 py-2 text-gray-600 font-mono max-w-[180px] truncate">
                          {fmtValeurApercu(m.champ_cible, ligne[m.colonne_source])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {resultat.lignes_doublons!.length > 20 && (
                <p className="text-[11px] text-amber-700 px-4 py-2 border-t border-amber-100">
                  … et {resultat.lignes_doublons!.length - 20} autre{resultat.lignes_doublons!.length - 20 > 1 ? 's' : ''} — télécharger le CSV pour voir toutes les lignes.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex justify-between items-center">
        <button
          onClick={onRetour}
          disabled={chargement}
          className="text-sm font-medium text-gray-500 hover:text-gray-800 disabled:opacity-40 px-4 py-2 rounded-lg border border-gray-200 transition-colors"
        >
          Retour
        </button>
        <div className="flex items-center gap-3">
          <span className="text-sm text-gray-400">
            {/* « contacts » était affiché pour les deux : un import de comptes
                clients annonçait « 2 contacts seront traités ». */}
            {estClients
              ? `${resultat.nb_total.toLocaleString('fr-FR')} client${resultat.nb_total > 1 ? 's' : ''} seront traités`
              : estContacts
              ? `${resultat.nb_total.toLocaleString('fr-FR')} contact${resultat.nb_total > 1 ? 's' : ''} seront traités`
              : (resultat.nb_mises_a_jour ?? 0) > 0
              ? [
                  resultat.nb_nouvelles > 0 ? `${resultat.nb_nouvelles.toLocaleString('fr-FR')} insérée${resultat.nb_nouvelles > 1 ? 's' : ''}` : '',
                  `${resultat.nb_mises_a_jour!.toLocaleString('fr-FR')} solde${resultat.nb_mises_a_jour! > 1 ? 's' : ''} mis à jour`,
                ].filter(Boolean).join(', ')
              : `${resultat.nb_nouvelles.toLocaleString('fr-FR')} ligne${resultat.nb_nouvelles > 1 ? 's' : ''} seront importées`
            }
          </span>
          <button
            onClick={onConfirmer}
            disabled={chargement || (estClients || estContacts ? resultat.nb_total === 0 : resultat.nb_nouvelles === 0 && (resultat.nb_mises_a_jour ?? 0) === 0)}
            /* Teal et non emerald : c'est la couleur d'action d'Ockham, et
               c'est déjà celle du bouton « Prévisualiser l'import » à l'étape
               précédente. Deux écrans qui se suivent dans le même parcours ne
               peuvent pas avoir deux verts différents pour le même geste. */
            className="flex items-center gap-2 bg-ockham-teal hover:bg-ockham-teal-dark disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-semibold px-5 py-2.5 rounded-lg transition-colors"
          >
            {chargement ? (
              <><IcLoader size={13} /> Import en cours…</>
            ) : (
              <><IcUpload size={13} className="inline-block mr-1.5" />Lancer l'import</>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
