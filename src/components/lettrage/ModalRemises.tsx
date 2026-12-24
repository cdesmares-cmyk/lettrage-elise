// Modal de gestion des remises Chèque / LCR (Sprint 4)
import { useState, useEffect, useRef } from 'react'
import { IcBuilding, IcEdit, IcCheck, IcLoader, IcWarning, IcX, IcCheque, IcLcr } from '../Icones'
import { supabase } from '../../lib/supabase'
import { useRemises } from '../../hooks/useRemises'
import type { RemiseSuccessData } from '../../hooks/useRemises'
import type { Remise, RemiseFacture, LigneFormRemise, TypeRemise, ClasseLigneRemise } from '../../types/remise'
import type { InfoFacture } from '../../types/lettrage'
import { NumeroPiece } from '../NumeroPiece'
import { libelleDepuisCommentaire } from '../../lib/remises'
import { ModalBase } from '../admin/ModalBase'

interface Props {
  ouvert: boolean
  onFermer: () => void
  onSuccess: (data?: RemiseSuccessData) => void
}

function fmt(n: number) {
  return n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
}

function BadgeType({ type }: { type: TypeRemise }) {
  return type === 'cheque'
    ? <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-800 text-white">CHQ</span>
    : <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-sky-200 text-sky-800 border border-sky-300">LCR</span>
}

interface RowFactureInfo { reste_du: number; code_client: string; nom_client: string | null; statut_paiement: string }

// Une ligne 471 n'a pas de numéro de pièce à copier : on affiche sa nature.
function RefLigne({ ligne }: { ligne: RemiseFacture }) {
  if (ligne.numero_facture) {
    return <NumeroPiece numero={ligne.numero_facture} className="font-mono text-xs font-semibold text-ockham-teal" />
  }
  return <span className="text-xs font-semibold text-slate-600">Autres · 471</span>
}

let _k = 200
function cle() { return String(++_k) }
function nouvelleLigne(classe: ClasseLigneRemise = 'facture'): LigneFormRemise {
  return { _key: cle(), classe, numero_facture: '', libelle: '', montant: '', info_facture: null, chargement: false }
}

export function ModalRemises({ ouvert, onFermer, onSuccess }: Props) {
  const { remises, chargement, charger, creer, modifier, supprimer } = useRemises(onSuccess)

  // Vue : 'liste' | 'formulaire'
  const [vue, setVue] = useState<'liste' | 'formulaire'>('liste')
  const [onglet, setOnglet] = useState<'attente' | 'encaisse'>('attente')
  const [remiseEnEdition, setRemiseEnEdition] = useState<Remise | null>(null)
  const [ouvertes, setOuvertes] = useState<Set<string>>(new Set())
  const [pendingSupprimer, setPendingSupprimer] = useState<string | null>(null)

  // État formulaire
  const [typeForm, setTypeForm] = useState<TypeRemise>('cheque')
  const [numeroForm, setNumeroForm] = useState('')
  const [montantLcrForm, setMontantLcrForm] = useState('')
  const [lignesForm, setLignesForm] = useState<LigneFormRemise[]>([nouvelleLigne()])
  const debounceRefs = useRef<Record<string, ReturnType<typeof setTimeout>>>({})

  useEffect(() => { if (ouvert) charger() }, [ouvert])

  useEffect(() => {
    if (!ouvert) { setVue('liste'); setOnglet('attente'); setRemiseEnEdition(null) }
  }, [ouvert])

  function ouvrirFormulaire(remise?: Remise) {
    if (remise) {
      // Edition : pré-remplir le formulaire
      setRemiseEnEdition(remise)
      setTypeForm(remise.type)
      setNumeroForm(remise.numero)
      setMontantLcrForm(remise.montant_total != null ? String(remise.montant_total) : '')
      // numero_facture null ⇒ ligne 471 : on restaure sa classe et son libellé.
      const lignesInit: LigneFormRemise[] = remise.lignes.length > 0
        ? remise.lignes.map(l => l.numero_facture === null
            ? { _key: cle(), classe: 'autres' as const, numero_facture: '', libelle: libelleDepuisCommentaire(l.commentaire), montant: String(l.montant), info_facture: null, chargement: false }
            : { _key: cle(), classe: 'facture' as const, numero_facture: l.numero_facture, libelle: '', montant: String(l.montant), info_facture: null, chargement: false })
        : [nouvelleLigne()]
      setLignesForm(lignesInit)
      // Déclencher le lookup pour afficher le nom client sans écraser le montant
      setTimeout(() => {
        lignesInit.forEach(l => { if (l.classe === 'facture' && l.numero_facture.length >= 4) chercherFacture(l._key, l.numero_facture, true) })
      }, 50)
    } else {
      setRemiseEnEdition(null)
      setTypeForm('cheque')
      setNumeroForm('')
      setMontantLcrForm('')
      setLignesForm([nouvelleLigne()])
    }
    setVue('formulaire')
  }

  function retourListe() { setVue('liste'); setRemiseEnEdition(null) }

  function toggleOuverte(id: string) {
    setOuvertes(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s })
  }

  // Gestion lignes formulaire
  function modifierLigne(key: string, champ: Partial<LigneFormRemise>) {
    setLignesForm(prev => prev.map(l => l._key === key ? { ...l, ...champ } : l))
  }
  function supprimerLigne(key: string) {
    setLignesForm(prev => prev.length > 1 ? prev.filter(l => l._key !== key) : prev)
  }
  function ajouterLigne() { setLignesForm(prev => [...prev, nouvelleLigne()]) }

  // Changer de classe remet la ligne à zéro : garder un numéro de facture sur
  // une ligne 471 (ou l'inverse) ne produirait qu'une saisie incohérente.
  function changerClasse(key: string, classe: ClasseLigneRemise) {
    modifierLigne(key, { classe, numero_facture: '', libelle: '', montant: '', info_facture: null, chargement: false })
  }

  // preserverMontant = true en mode édition : ne pas écraser le montant déjà saisi
  async function chercherFacture(key: string, numero: string, preserverMontant = false) {
    if (numero.length < 4) { modifierLigne(key, { info_facture: null, chargement: false }); return }
    modifierLigne(key, { chargement: true })
    const { data } = await supabase
      .from('v_factures_avec_reste_du')
      .select('reste_du, code_client, nom_client, statut_paiement')
      .eq('numero_piece', numero).maybeSingle()
    const row = data as unknown as RowFactureInfo | null
    if (row) {
      // Le solde peut être négatif (avoir ou facture surpayée) : on le pré-remplit tel quel.
      const resteDu = Math.round(row.reste_du * 100) / 100
      modifierLigne(key, {
        chargement: false,
        info_facture: row as InfoFacture,
        ...(preserverMontant ? {} : { montant: Math.abs(resteDu) >= 0.005 ? String(resteDu) : '' }),
      })
    } else {
      modifierLigne(key, { chargement: false, info_facture: null })
    }
  }

  function handleNumeroChange(key: string, value: string) {
    modifierLigne(key, { numero_facture: value, info_facture: null })
    clearTimeout(debounceRefs.current[key])
    debounceRefs.current[key] = setTimeout(() => chercherFacture(key, value), 400)
  }

  // Calculs totaux
  const somme = Math.round(lignesForm.reduce((s, l) => s + (parseFloat(l.montant) || 0), 0) * 100) / 100
  const montantLcr = parseFloat(montantLcrForm.replace(',', '.')) || 0
  const ecartLcr = Math.abs(somme - montantLcr)
  const lcrValide = typeForm !== 'lcr' || ecartLcr <= 0.05

  // info_facture requise : garantit que code_client est toujours renseigné avant l'insert
  const facturesDoublon = new Set(
    lignesForm
      .filter(l => l.classe === 'facture')
      .map(l => l.numero_facture.trim())
      .filter((f, i, arr) => f.length >= 4 && arr.indexOf(f) !== i)
  )

  // Un montant négatif est légitime sur une facture en crédit (avoir ou surpaiement) :
  // le client déduit l'avoir du chèque ou de la LCR. Sur une facture qui reste due,
  // c'est une faute de frappe. Seuil 0,005 € : le même que creer_compensation_atomique
  // (migration 148).
  function signeInvalide(l: LigneFormRemise): boolean {
    const m = parseFloat(l.montant)
    return !!l.info_facture && !isNaN(m) && m < 0 && l.info_facture.reste_du > -0.005
  }
  const lignesSigneInvalide = new Set(lignesForm.filter(signeInvalide).map(l => l._key))

  // Le libellé est obligatoire sur une ligne 471. C'est sa seule identification :
  // il n'y a ni numéro de pièce, ni client, et c'est lui qui remonte dans la
  // colonne Commentaire de l'export comptable.
  const lignesLibelleManquant = new Set(
    lignesForm.filter(l => l.classe === 'autres' && !l.libelle.trim()).map(l => l._key)
  )

  const lignesValides = lignesForm.length > 0 && lignesForm.every(l => {
    const m = parseFloat(l.montant)
    if (!l.montant || isNaN(m) || Math.abs(m) < 0.005) return false
    if (l.classe === 'autres') return !!l.libelle.trim()
    if (!l.numero_facture.trim() || !l.info_facture || l.chargement) return false
    return !signeInvalide(l)
  })
  const peutValider = !!numeroForm.trim() && lignesValides && (typeForm !== 'lcr' || (montantLcr > 0 && lcrValide))

  async function handleValider() {
    if (!peutValider) return
    if (remiseEnEdition) {
      await modifier(remiseEnEdition.id, typeForm, numeroForm, lignesForm, typeForm === 'lcr' ? montantLcr : null)
    } else {
      await creer(typeForm, numeroForm, lignesForm, typeForm === 'lcr' ? montantLcr : null)
    }
    retourListe()
  }

  const remisePendante = pendingSupprimer ? remises.find(r => r.id === pendingSupprimer) : null

  if (!ouvert) return null

  const enAttente = remises.filter(r => r.statut === 'en_attente')
  const encaisses = remises.filter(r => r.statut === 'encaisse')

  if (pendingSupprimer && remisePendante) {
    return (
      // La confirmation imbriquée garde son enveloppe propre — elle n'a ni
      // titre long, ni badge, ni corps défilant — mais elle prend la même
      // ouverture que les autres : le voile puis la fenêtre en rebond.
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <div className="animate-voile absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setPendingSupprimer(null)} />
        <div className="animate-fenetre-rebond relative bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden">
          <div className="px-6 py-4 flex items-center gap-3" style={{ background: '#0E1A2B' }}>
            <IcWarning size={15} className="text-ockham-teal flex-shrink-0" />
            <h2 className="text-sm font-bold text-white">Annuler cette remise ?</h2>
          </div>
          <div className="px-5 py-5 flex flex-col items-center gap-4 text-center">
            <p className="text-xs text-gray-500 leading-relaxed">
              Supprimer la remise{' '}
              <span className="font-semibold text-gray-800">
                {remisePendante.type === 'cheque' ? 'CHQ' : 'LCR'} {remisePendante.numero}
              </span>{' '}
              et {remisePendante.lignes.length} facture{remisePendante.lignes.length > 1 ? 's' : ''} rattachée{remisePendante.lignes.length > 1 ? 's' : ''} ?
            </p>
            <div className="flex gap-2.5 justify-center">
              <button
                onClick={async () => { await supprimer(pendingSupprimer); setPendingSupprimer(null) }}
                disabled={chargement}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[11.5px] font-semibold border border-teal-600/30 bg-teal-600/[0.07] text-teal-700 hover:bg-teal-600/[0.14] transition-colors disabled:opacity-40"
              >
                <IcCheck size={12} /> Oui, annuler
              </button>
              <button
                onClick={() => setPendingSupprimer(null)}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[11.5px] font-semibold border border-red-500/25 bg-red-500/[0.06] text-red-600 hover:bg-red-500/[0.12] transition-colors"
              >
                <IcX size={12} /> Annuler
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    // LE SOCLE PARTAGÉ PLUTÔT QU'UNE ENVELOPPE MAISON. Cette fenêtre se
    // distinguait des dix autres par un en-tête blanc à liseré gris et par
    // l'absence d'animation : deux écarts qui la faisaient paraître venue
    // d'une autre application. Le socle apporte l'en-tête navy, le voile,
    // l'ouverture en rebond et la fermeture à Échap — cette dernière
    // n'existait pas ici.
    <ModalBase
      titre="Remises Chèque / LCR"
      sousTitre="Pré-lettrage avant encaissement — factures client ou compte d'attente 471"
      onClose={onFermer}
      largeur="max-w-3xl"
      icon={<IcBuilding size={15} />}
      badge={enAttente.length > 0 ? (
        // Ambre clair sur fond navy : l'ambre pâle de l'application s'y
        // effacerait, celui-ci garde son contraste.
        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full flex-shrink-0 whitespace-nowrap"
          style={{ background: 'rgba(245,158,11,0.18)', color: '#FCD34D' }}>
          {enAttente.length} en attente
        </span>
      ) : undefined}
    >
      <div className="flex flex-col">

        {/* ─── VUE LISTE ─── */}
        {vue === 'liste' && (
          <>
            {/* Onglets */}
            <div className="flex border-b border-gray-100 px-7">
              {(['attente', 'encaisse'] as const).map(t => (
                <button key={t} onClick={() => setOnglet(t)}
                  className={`py-3 px-4 text-sm font-semibold border-b-2 transition-colors ${onglet === t ? 'border-ockham-teal text-ockham-teal' : 'border-transparent text-gray-400 hover:text-gray-600'}`}>
                  {t === 'attente' ? `À encaisser · ${enAttente.length}` : `Encaissé · ${encaisses.length}`}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto px-7 py-5">
              {onglet === 'attente' && (
                <>
                  <div className="flex items-center justify-between mb-4">
                    <p className="text-xs text-gray-400">{enAttente.length} remise(s) en attente d'encaissement</p>
                    <button onClick={() => ouvrirFormulaire()}
                      className="flex items-center gap-1.5 bg-ockham-teal hover:bg-ockham-teal-dark text-white text-xs font-semibold px-4 py-2 rounded-lg transition-colors">
                      + Saisir une remise
                    </button>
                  </div>

                  {enAttente.length === 0 && (
                    <div className="flex flex-col items-center justify-center py-12 text-gray-400">
                      <div className="mb-3 opacity-20 text-gray-400"><IcBuilding size={40} /></div>
                      <p className="text-sm font-medium">Aucune remise en attente</p>
                      <p className="text-xs mt-1">Cliquez sur "Saisir une remise" pour créer votre première remise.</p>
                    </div>
                  )}

                  <div className="space-y-2">
                    {enAttente.map(remise => {
                      const total = remise.type === 'cheque'
                        ? remise.lignes.reduce((s, l) => s + l.montant, 0)
                        : (remise.montant_total ?? 0)
                      const isOpen = ouvertes.has(remise.id)
                      return (
                        <div key={remise.id} className="border border-gray-200 rounded-xl overflow-hidden bg-gray-50">
                          <div className="flex items-center justify-between px-4 py-3 cursor-pointer hover:bg-gray-100 transition-colors"
                            onClick={() => toggleOuverte(remise.id)}>
                            <div className="flex items-center gap-3">
                              <BadgeType type={remise.type} />
                              <span className="font-mono text-sm font-semibold text-gray-800">{remise.numero}</span>
                              <span className="text-xs text-gray-400">{remise.lignes.length} ligne{remise.lignes.length > 1 ? 's' : ''}</span>
                            </div>
                            <div className="flex items-center gap-4">
                              <span className="font-mono font-bold text-sm text-gray-800 tabular-nums">{fmt(total)}</span>
                              <span className={`text-gray-300 flex-shrink-0 transition-transform duration-300 ${isOpen ? 'rotate-90' : ''}`}>
                              <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d="M8 5l11 7-11 7z" />
                              </svg>
                            </span>
                            </div>
                          </div>
                          {/* MEME DEPLIAGE QUE LE COMPTE CLIENT. La hauteur
                              se deroule par grid-template-rows : aucune hauteur
                              n'est codee en dur, une ligne de plus ne demande
                              aucun reglage. La cascade fait tomber les lignes
                              l'une apres l'autre.

                              RIEN NE JOUE A LA FERMETURE : le panneau est
                              demonte, donc refermer reste instantane. */}
                          {isOpen && (
                            <div className="deplier">
                            <div className="cascade-blocs border-t border-gray-200 bg-white">
                              <div className="grid grid-cols-[130px_1fr_100px] gap-2 px-4 py-2 bg-gray-50 border-b border-gray-100">
                                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wide">Référence</span>
                                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wide">Client / Libellé</span>
                                <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wide text-right">Montant</span>
                              </div>
                              {remise.lignes.map(l => (
                                <div key={l.id} className="grid grid-cols-[130px_1fr_100px] gap-2 px-4 py-2 border-b border-gray-50 last:border-0">
                                  <RefLigne ligne={l} />
                                  <span className="text-xs text-gray-500 truncate">
                                    {l.numero_facture === null ? libelleDepuisCommentaire(l.commentaire) : l.code_client}
                                  </span>
                                  <span className="font-mono text-xs text-right tabular-nums">{fmt(l.montant)}</span>
                                </div>
                              ))}
                              <div className="flex justify-end gap-2 px-4 py-3">
                                <button onClick={() => ouvrirFormulaire(remise)}
                                  className="text-xs font-semibold text-ockham-teal border border-ockham-teal/40 hover:bg-ockham-teal-muted px-3 py-1.5 rounded-lg transition-colors">
                                  <IcEdit size={11} className="inline-block mr-1" /> Modifier
                                </button>
                                <button onClick={() => setPendingSupprimer(remise.id)}
                                  disabled={chargement}
                                  className="flex items-center gap-1 text-xs font-semibold text-red-500 border border-red-200 hover:bg-red-50 px-3 py-1.5 rounded-lg transition-colors disabled:opacity-40">
                                  <IcX size={11} /> Annuler
                                </button>
                              </div>
                            </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </>
              )}

              {onglet === 'encaisse' && (
                <div className="space-y-2">
                  {encaisses.length === 0 && (
                    <div className="text-center py-12 text-gray-400 text-sm">Aucune remise encaissée.</div>
                  )}
                  {encaisses.map(remise => {
                    const total = remise.montant_total ?? remise.lignes.reduce((s, l) => s + l.montant, 0)
                    const isOpen = ouvertes.has(remise.id)
                    return (
                      <div key={remise.id} className="border border-gray-200 rounded-xl overflow-hidden">
                        <div className="flex items-center justify-between px-4 py-3 cursor-pointer hover:bg-gray-50 transition-colors"
                          onClick={() => toggleOuverte(remise.id)}>
                          <div className="flex items-center gap-3">
                            <BadgeType type={remise.type} />
                            <span className="font-mono text-sm font-semibold text-gray-800">{remise.numero}</span>
                            {remise.date_encaissement && (
                              <span className="text-xs text-emerald-600 font-medium">
                                ✓ {new Date(remise.date_encaissement).toLocaleDateString('fr-FR')}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-4">
                            <span className="font-mono font-bold text-sm text-gray-600 tabular-nums">{fmt(total)}</span>
                            <span className={`text-gray-300 flex-shrink-0 transition-transform duration-300 ${isOpen ? 'rotate-90' : ''}`}>
                              <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <path d="M8 5l11 7-11 7z" />
                              </svg>
                            </span>
                          </div>
                        </div>
                        {isOpen && (
                          <div className="deplier">
                          <div className="cascade-blocs border-t border-gray-100 bg-white">
                            {remise.lignes.map(l => (
                              <div key={l.id} className="grid grid-cols-[130px_1fr_100px] gap-2 px-4 py-2 border-b border-gray-50 last:border-0">
                                <RefLigne ligne={l} />
                                <span className="text-xs text-gray-500 truncate">
                                  {l.numero_facture === null ? libelleDepuisCommentaire(l.commentaire) : l.code_client}
                                </span>
                                <span className="font-mono text-xs text-right tabular-nums">{fmt(l.montant)}</span>
                              </div>
                            ))}
                            <div className="flex justify-end px-4 py-3">
                              <span className="text-[10px] text-gray-400 italic">Remise encaissée — non modifiable</span>
                            </div>
                          </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="px-7 py-4 border-t border-gray-100 flex justify-end">
              <button onClick={onFermer} className="text-sm font-medium text-gray-500 border border-gray-200 hover:border-gray-300 px-5 py-2.5 rounded-lg transition-colors">
                Fermer
              </button>
            </div>
          </>
        )}

        {/* ─── VUE FORMULAIRE ─── */}
        {vue === 'formulaire' && (
          <>
            <div className="flex-1 overflow-y-auto px-7 py-5">
              <div className="flex items-center gap-3 mb-5">
                <button onClick={retourListe} className="text-sm text-gray-400 hover:text-gray-600 flex items-center gap-1.5 transition-colors">
                  ← Retour
                </button>
                <span className="text-sm font-bold text-gray-800">
                  {remiseEnEdition ? `Modifier ${remiseEnEdition.numero}` : 'Nouvelle remise'}
                </span>
              </div>

              {/* Type + N° remise */}
              <div className="grid grid-cols-2 gap-4 mb-5">
                <div>
                  <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-2">Type</p>
                  <div className="flex bg-gray-100 rounded-lg p-1 gap-1">
                    {(['cheque', 'lcr'] as const).map(t => (
                      <button key={t} onClick={() => setTypeForm(t)}
                        className={`flex-1 py-2 rounded-md text-xs font-bold transition-all ${typeForm === t ? 'bg-white shadow text-gray-800' : 'text-gray-400 hover:text-gray-600'}`}>
                        {t === 'cheque'
                          ? <span className="flex items-center justify-center gap-1.5"><IcCheque size={13} className="flex-shrink-0" /> Chèque</span>
                          : <span className="flex items-center justify-center gap-1.5"><IcLcr size={13} className="flex-shrink-0" /> LCR</span>
                        }
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-2">N° de remise</p>
                  <input type="text" value={numeroForm} onChange={e => setNumeroForm(e.target.value)}
                    placeholder="Ex : REM-2026-005"
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:border-ockham-teal" />
                </div>
              </div>

              {/* Montant LCR uniquement */}
              {typeForm === 'lcr' && (
                <div className="mb-5">
                  <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-2">Montant total LCR</p>
                  <input type="text" value={montantLcrForm} onChange={e => setMontantLcrForm(e.target.value)}
                    placeholder="Ex : 1 125,50"
                    className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm font-mono text-right outline-none focus:border-ockham-teal" />
                  <p className="text-[10px] text-gray-400 mt-1">Montant du titre LCR — contrôlé contre la somme des factures (tolérance ±5 ct)</p>
                </div>
              )}

              {/* Lignes de la remise : factures client ou encaissements 471 */}
              <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-2">Lignes à rattacher</p>
              <div className="border border-gray-200 rounded-xl overflow-hidden mb-3">
                <div className="grid grid-cols-[124px_1fr_90px_24px] gap-2 px-4 py-2 bg-gray-50 border-b border-gray-200">
                  <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wide">Type</span>
                  <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wide">N° facture / Libellé</span>
                  <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wide text-right">Montant</span>
                  <span />
                </div>
                {lignesForm.map(ligne => (
                  <div key={ligne._key} className="border-b border-gray-100 last:border-0">
                    <div className="grid grid-cols-[124px_1fr_90px_24px] gap-2 px-4 py-2 items-center">
                      <select value={ligne.classe} onChange={e => changerClasse(ligne._key, e.target.value as ClasseLigneRemise)}
                        className="w-full border border-gray-200 rounded-full px-3 py-1.5 text-xs bg-white outline-none focus:border-ockham-teal cursor-pointer">
                        <option value="facture">Facture</option>
                        <option value="autres">Autres (471)</option>
                      </select>
                      {ligne.classe === 'autres' ? (
                        <input type="text" value={ligne.libelle} onChange={e => modifierLigne(ligne._key, { libelle: e.target.value })}
                          placeholder="Ex : remboursement trop-payé fournisseur X"
                          className="w-full border border-gray-200 rounded-md px-2.5 py-1.5 text-xs outline-none focus:border-ockham-teal" />
                      ) : (
                        <div className="relative">
                          <input type="text" value={ligne.numero_facture} onChange={e => handleNumeroChange(ligne._key, e.target.value)}
                            placeholder="N° facture…"
                            className="w-full border border-gray-200 rounded-md px-2.5 py-1.5 text-xs font-mono outline-none focus:border-ockham-teal pr-5" />
                          {ligne.chargement && <span className="absolute right-2 top-1/2 -translate-y-1/2 text-ockham-teal"><IcLoader size={10} /></span>}
                        </div>
                      )}
                      <input type="text" value={ligne.montant} onChange={e => modifierLigne(ligne._key, { montant: e.target.value })}
                        placeholder="0,00"
                        className="border border-gray-200 rounded-md px-2 py-1.5 text-xs text-right font-mono outline-none focus:border-ockham-teal" />
                      <button onClick={() => supprimerLigne(ligne._key)}
                        className="w-6 h-6 rounded-full border border-red-200 bg-red-50 text-red-400 hover:bg-red-100 flex items-center justify-center transition-colors">
                        <IcX size={11} />
                      </button>
                    </div>
                    {ligne.classe === 'autres' ? (
                      <>
                        {lignesLibelleManquant.has(ligne._key) && (
                          <div className="px-4 pb-2 text-[10px] text-red-400 -mt-1">
                            Libellé obligatoire : c'est la seule identification de cette ligne dans l'export.
                          </div>
                        )}
                        {!!ligne.libelle.trim() && (
                          <div className="px-4 pb-2 text-[10px] text-slate-500 font-medium -mt-1">
                            Compte d'attente 471 — aucune facture client mouvementée.
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        {ligne.info_facture && (
                          <div className="px-4 pb-2 text-[10px] text-emerald-600 font-medium -mt-1">
                            ✓ {ligne.info_facture.nom_client ?? ligne.info_facture.code_client} · reste dû : {fmt(ligne.info_facture.reste_du)}
                          </div>
                        )}
                        {lignesSigneInvalide.has(ligne._key) && (
                          <div className="px-4 pb-2 text-[10px] text-red-500 font-medium -mt-1">
                            Montant négatif impossible : cette facture n'est pas en crédit.
                          </div>
                        )}
                        {facturesDoublon.has(ligne.numero_facture.trim()) && (
                          <div className="px-4 pb-2 text-[10px] text-amber-600 font-medium -mt-1">
                            ⚠ Déjà dans la remise, paiement partiel ?
                          </div>
                        )}
                        {!ligne.info_facture && !ligne.chargement && ligne.numero_facture.length >= 4 && (
                          <div className="px-4 pb-2 text-[10px] text-red-400 -mt-1">Facture introuvable</div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </div>
              <button onClick={ajouterLigne}
                className="flex items-center gap-1.5 w-full border border-dashed border-gray-200 hover:border-ockham-teal/40 hover:text-ockham-teal text-gray-400 text-xs font-medium py-2 rounded-lg transition-all mb-4">
                <span className="mx-auto">+ Ajouter une ligne</span>
              </button>

              {/* Totaux */}
              <div className={`rounded-lg border px-4 py-3 flex items-center justify-between text-sm ${
                typeForm === 'lcr' && montantLcr > 0 && ecartLcr > 0.05 ? 'bg-red-50 border-red-200' :
                typeForm === 'lcr' && montantLcr > 0 && ecartLcr > 0.005 ? 'bg-amber-50 border-amber-200' :
                'bg-gray-50 border-gray-200'
              }`}>
                <div>
                  <p className="text-xs text-gray-500">
                    {typeForm === 'cheque' ? 'Total remise (calculé)' : 'Somme factures saisies'}
                  </p>
                  {typeForm === 'lcr' && montantLcr > 0 && ecartLcr > 0.005 && ecartLcr <= 0.05 && (
                    <p className="text-[10px] text-amber-600 mt-0.5 flex items-center gap-0.5"><IcWarning size={10} /> Écart de {fmt(ecartLcr)} — tolérance ±5 ct acceptée</p>
                  )}
                  {typeForm === 'lcr' && montantLcr > 0 && ecartLcr > 0.05 && (
                    <p className="text-[10px] text-red-500 mt-0.5">Écart de {fmt(ecartLcr)} — dépasse la tolérance de ±5 ct</p>
                  )}
                </div>
                <span className={`font-bold tabular-nums ${
                  typeForm === 'lcr' && montantLcr > 0 && ecartLcr > 0.05 ? 'text-red-600' :
                  typeForm === 'lcr' && montantLcr > 0 && ecartLcr > 0.005 ? 'text-amber-600' :
                  'text-gray-800'
                }`}>{fmt(somme)}</span>
              </div>
            </div>

            <div className="flex gap-3 px-7 py-5 border-t border-gray-100">
              <button onClick={retourListe} disabled={chargement}
                className="flex-1 text-sm font-medium text-gray-500 border border-gray-200 hover:border-gray-300 py-2.5 rounded-lg transition-colors disabled:opacity-40">
                Annuler
              </button>
              <button onClick={handleValider} disabled={!peutValider || chargement}
                className="flex-[2] flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-semibold py-2.5 rounded-lg transition-colors">
                {chargement ? <><IcLoader size={13} /> En cours…</> : remiseEnEdition ? <><IcCheck size={13} /> Enregistrer les modifications</> : <><IcCheck size={13} /> Créer la remise</>}
              </button>
            </div>
          </>
        )}

      </div>
    </ModalBase>
  )
}
