// Détail d'un envoi du robot.
//
// Même architecture que le modal des relances manuelles : en-tête navy,
// destinataires, puis le tableau des factures avec ses six colonnes. Un
// opérateur ne doit pas réapprendre à lire un écran parce que l'email vient
// d'une machine.
//
// Statut, Exclure et Commentaire fonctionnent ici comme ailleurs : ces trois
// colonnes agissent sur la FACTURE, indexées par numero_piece, pas sur la
// relance. Elles n'ont aucune raison d'être absentes d'un envoi automatique.
//
// LA NOTE DE SUIVI EST ARRIVÉE LE 26/12/2026, et le commentaire qui disait
// qu'elle était impossible ici a vécu. L'argument tenait tant que la note
// n'avait nulle part où aller : elle écrivait sur une ligne de la table
// relances, qu'un envoi du robot ne possède pas. La migration 227 lui donne
// sa propre table, indexée sur la clé d'envoi.
//
// Ce qui l'a rendue nécessaire : depuis que le bouton « Répondre » renvoie au
// responsable relance du compte, les réponses aux mails du robot arrivent
// chez une personne identifiée, qui doit pouvoir les consigner.
//
// LE BOUTON ARCHIVER, LUI, RESTE ABSENT. Masquer une ligne du journal du
// robot réécrirait l'historique d'envoi, et c'est la seule trace qu'on ait.
import { useState, useEffect, Fragment } from 'react'
import { useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { supabase } from '../../lib/supabase'
import { useAppData } from '../../contexts/AppDataContext'
import { useAuth } from '../../contexts/AuthContext'
import { IcLoader } from '../Icones'
import type { EnvoiAuto } from '../../hooks/useRelances'
import type { CommentaireFacture, StatutFacture } from '../../types/client'
import { BadgeStatutFacture } from '../BadgeStatutFacture'
import { NumeroPiece } from '../NumeroPiece'
import { CodeClient } from '../ui/CodeClient'
import { CommentairesFil } from '../commentaires/CommentairesFil'
import { STATUTS_FACTURE } from '../../lib/statutsFacture'

const IcEquipe = () => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#4CC5BB" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
    <circle cx="9" cy="7" r="4"/>
    <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
    <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
  </svg>
)

interface SauvegarderComData {
  numero_piece: string
  contact: string
  date_contact: string
  commentaire: string
  operateur: string
  ne_pas_relancer?: boolean
}

interface Props {
  envoi: EnvoiAuto | null
  nomClient: string
  commentaires: Map<string, CommentaireFacture>
  onSauvegarderCommentaire: (data: SauvegarderComData) => Promise<boolean>
  onFermer: () => void
  /** Note de suivi de CET envoi, migration 227. */
  note?: string | null
  /** Omis = pas de bloc note. Garde le modal utilisable depuis un ecran qui
   *  n'a pas branche le stockage, plutot que d'afficher un champ qui perd ce
   *  qu'on y ecrit. */
  onSauvegarderNote?: (cle: string, codeClient: string, note: string) => Promise<boolean>
}

interface FactureLigne {
  numero_piece: string
  montant_ttc: number
  reste_du: number
  statut_facture: StatutFacture | null
  /** Lien vers le PDF chez Axonaut. Absent sur les factures qui n'en ont
   *  pas — anciennes, ou saisies hors synchro. */
  axonaut_pdf_url: string | null
}

function euros(n: number) {
  return n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
}

function joursDepuis(iso: string): number {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)
}

const STATUTS: { val: StatutFacture | null; label: string }[] = [
  ...STATUTS_FACTURE.map(s => ({ val: s.valeur as StatutFacture | null, label: s.libelle })),
  { val: null, label: 'Retirer le statut' },
]

export function ModalEnvoiAuto({ envoi, nomClient, commentaires, onSauvegarderCommentaire, onFermer, note, onSauvegarderNote }: Props) {
  const { mettreAJourStatutLocal } = useAppData()
  const { utilisateur } = useAuth()
  const navigate = useNavigate()
  const operateur = utilisateur?.email?.split('@')[0] ?? ''

  const [cache, setCache] = useState<Map<string, FactureLigne[]>>(new Map())
  const [statutsFac, setStatutsFac] = useState<Map<string, StatutFacture | null>>(new Map())
  const [nePasRelancer, setNePasRelancer] = useState<Map<string, boolean>>(new Map())
  const [comOuvertes, setComOuvertes] = useState<Set<string>>(new Set())
  const [textes, setTextes] = useState<Map<string, string>>(new Map())
  const [popupStatut, setPopupStatut] = useState<string | null>(null)
  const [onglet, setOnglet] = useState<'factures' | 'commentaires'>('factures')
  const [noteSaving, setNoteSaving] = useState(false)
  // LE BROUILLON NE COPIE PAS LA NOTE, IL LA MASQUE.
  //
  // Un effet qui ferait `setNoteTexte(note)` a l'ouverture serait un setState
  // synchrone dans un effet, et surtout il ecraserait la saisie en cours si
  // la note arrivait apres coup — elle est chargee en asynchrone. Ici, tant
  // que personne n'a tape, c'est la note enregistree qui s'affiche, meme si
  // elle arrive une seconde plus tard. Le remontage par `key` sur la cle
  // d'envoi remet le brouillon a null d'un envoi a l'autre.
  const [brouillon, setBrouillon] = useState<string | null>(null)
  const noteTexte = brouillon ?? note ?? ''

  const cle = envoi?.cle ?? null

  // Factures relues maintenant, pas figées à l'envoi : voir le reste dû du jour
  // est tout l'intérêt, il dit si le client a réglé depuis.
  useEffect(() => {
    if (!envoi || cache.has(envoi.cle)) return
    supabase
      .from('v_factures_avec_reste_du')
      .select('numero_piece, montant_ttc, reste_du, statut_facture, axonaut_pdf_url')
      .in('numero_piece', envoi.numeros)
      .then(({ data }) => {
        setCache(prev => new Map(prev).set(envoi.cle, (data ?? []) as FactureLigne[]))
      })
  }, [cle, envoi, cache])

  if (!envoi) return null

  const factures   = cache.get(envoi.cle)
  const chargement = !factures
  const jours      = joursDepuis(envoi.envoye_le)
  const enRetard   = jours >= 10

  async function changerStatut(numeroPiece: string, statut: StatutFacture | null) {
    setStatutsFac(prev => new Map(prev).set(numeroPiece, statut))
    mettreAJourStatutLocal(numeroPiece, statut)
    setPopupStatut(null)
    await supabase.from('factures').update({ statut_facture: statut } as never).eq('numero_piece', numeroPiece)
    toast.success(statut === 'litige' ? 'Facture passée en litige'
      : statut === 'provisionne' ? 'Facture provisionnée' : 'Statut effacé')
  }

  async function basculerExclure(numeroPiece: string, valeur: boolean) {
    setNePasRelancer(prev => new Map(prev).set(numeroPiece, valeur))
    await onSauvegarderCommentaire({
      numero_piece: numeroPiece, contact: '', date_contact: '',
      commentaire: textes.get(numeroPiece) ?? commentaires.get(numeroPiece)?.commentaire ?? '',
      operateur, ne_pas_relancer: valeur,
    })
    toast.success(valeur ? 'Facture exclue des prochaines relances' : 'Facture réintégrée aux relances')
  }

  async function enregistrerCommentaire(numeroPiece: string) {
    await onSauvegarderCommentaire({
      numero_piece: numeroPiece, contact: '', date_contact: '',
      commentaire: textes.get(numeroPiece) ?? '',
      operateur, ne_pas_relancer: nePasRelancer.get(numeroPiece) ?? false,
    })
    toast.success('Commentaire enregistré')
  }

  const TH = 'text-[10px] font-bold text-gray-500 uppercase tracking-wider py-3'

  // Le voile part le premier : le fond s'assombrit avant que la fenetre
  // n'arrive, donc elle a ou se poser. Rien ne joue a la fermeture — le
  // composant est demonte, et refermer doit rester instantane.
  return (
    <div className="animate-voile fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4"
         onClick={e => { if (e.target === e.currentTarget) onFermer() }}>
      <div className="animate-fenetre-rebond relative bg-white rounded-2xl shadow-2xl flex flex-col w-full max-w-3xl max-h-[88vh] overflow-hidden"
           onClick={e => e.stopPropagation()}>

        {/* En-tête navy — identique au modal des relances manuelles */}
        <div className="px-6 py-4 bg-ockham-navy flex items-start justify-between gap-4 flex-shrink-0 rounded-t-2xl">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-white truncate">{nomClient}</h2>
            <div className="flex items-center gap-2 mt-1">
              {/* Meme capsule que les listes, sur fond navy. */}
              <CodeClient code={envoi.code_client} lien ton="sombre" />
              <span className="text-[11px] text-white/50">
                Envoyée le {new Date(envoi.envoye_le).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' })}
              </span>
              <span className="text-[10px] font-bold text-ockham-teal bg-ockham-teal/15 border border-ockham-teal/30 px-1.5 py-0.5 rounded">
                AUTO
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <span className="text-xl font-bold text-ockham-teal tabular-nums">{euros(envoi.montant_total)}</span>
            <span className={`text-[11px] font-bold px-2 py-1 rounded-lg border ${enRetard ? 'bg-amber-500/20 text-amber-300 border-amber-500/30' : 'bg-white/10 text-white/70 border-white/20'}`}>
              {jours === 0 ? 'Auj.' : `J+${jours}`}
            </span>
            <button onClick={onFermer}
                    className="w-7 h-7 rounded-lg border border-white/20 flex items-center justify-center text-white/60 hover:text-red-400 hover:border-red-400/40 hover:bg-red-500/10 transition-colors text-sm leading-none">
              ✕
            </button>
          </div>
        </div>

        {/* Note de suivi — même bloc, même place que dans le modal manuel. */}
        {onSauvegarderNote && (
          <div className="px-6 py-4 border-b border-gray-100 flex-shrink-0 flex flex-col gap-2">
            <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">Note de suivi</p>
            <textarea
              value={noteTexte}
              onChange={e => setBrouillon(e.target.value)}
              placeholder="Saisir une note de suivi…"
              rows={3}
              className="w-full text-xs text-gray-700 bg-white border border-gray-200 focus:border-ockham-teal/50 rounded-xl px-3 py-2.5 outline-none resize-none placeholder-gray-300 transition-colors"
            />
            <div className="flex justify-end">
              <button
                disabled={noteSaving}
                onClick={async () => {
                  setNoteSaving(true)
                  const ok = await onSauvegarderNote(envoi.cle, envoi.code_client, noteTexte)
                  setNoteSaving(false)
                  // Le succes n'est annonce que s'il a eu lieu : l'echec a
                  // deja son propre message, pose par le hook.
                  if (ok) toast.success('Note enregistrée')
                }}
                className="text-[10px] font-semibold px-2.5 py-1 rounded-lg bg-ockham-teal text-white hover:bg-ockham-teal-dark disabled:opacity-50 transition-colors cursor-pointer"
              >
                {noteSaving ? '…' : '✓ Enregistrer'}
              </button>
            </div>
          </div>
        )}

        {/* Toggle Factures / Commentaires équipe — identique au modal manuel.
            Le fil s'indexe sur la CLE D'ENVOI : `commentaires.contexte_id`
            est un TEXT sans cle etrangere, et un identifiant Resend ne peut
            pas entrer en collision avec l'UUID d'une relance manuelle. */}
        <div className="px-6 py-2 border-b border-gray-100 flex-shrink-0 flex items-center gap-1">
          <button
            onClick={() => setOnglet('factures')}
            className={`px-3 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
              onglet === 'factures'
                ? 'bg-ockham-navy text-white border-ockham-navy'
                : 'text-gray-400 border-gray-200 hover:border-gray-300 hover:text-gray-600'
            }`}
          >
            Factures
          </button>
          <button
            onClick={() => setOnglet('commentaires')}
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
              onglet === 'commentaires'
                ? 'bg-ockham-navy text-white border-ockham-navy'
                : 'text-gray-400 border-gray-200 hover:border-gray-300 hover:text-gray-600'
            }`}
          >
            <IcEquipe /> Commentaires équipe
          </button>
        </div>

        {/* `hidden` plutot qu'un demontage : le fil garde son brouillon et sa
            position de defilement quand on repasse par l'onglet Factures. */}
        <div className={`flex-1 overflow-hidden flex flex-col${onglet !== 'commentaires' ? ' hidden' : ''}`}>
          <CommentairesFil contexte="relance" contexteId={envoi.cle} />
        </div>

        <div className={`flex-1 min-h-0 overflow-y-auto${onglet !== 'factures' ? ' hidden' : ''}`}>

          <div className="px-6 pt-4">
            <p className="text-[11px] font-bold text-ockham-navy/60 uppercase tracking-wider mb-2">Destinataires</p>
            {/* Meme cadre que le modal des relances manuelles. */}
            <div className="flex flex-wrap gap-2">
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-ockham-teal/25 bg-ockham-teal-muted/60">
                <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${envoi.statut === 'envoye' ? 'bg-ockham-teal' : 'bg-red-500'}`} />
                <span className="text-[12px] font-semibold text-ockham-navy leading-none">Relance Auto</span>
                <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-white border border-gray-200 text-gray-500 flex-shrink-0">
                  Relance
                </span>
                {/* SUR UN REBOND, LE GESTE SUIVANT EST TOUJOURS LE MEME :
                    aller corriger l'adresse. Le clic y mene directement, au
                    lieu des trois etapes d'avant — fermer, retrouver le
                    client, ouvrir son onglet Contacts. */}
                {envoi.contact_email
                  ? <button
                      type="button"
                      onClick={() => navigate(`/compte-client?client=${encodeURIComponent(envoi.code_client)}&onglet=contacts`)}
                      title="Ouvrir les contacts de ce client"
                      className="group inline-flex items-center gap-1.5 text-[11px] text-gray-400 font-mono cursor-pointer transition-colors hover:text-ockham-teal-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ockham-teal rounded"
                    >
                      {envoi.contact_email}
                      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"
                           className="opacity-0 transition-opacity group-hover:opacity-100">
                        <line x1="7" y1="17" x2="17" y2="7" /><polyline points="7 7 17 7 17 17" />
                      </svg>
                    </button>
                  : <span className="text-[11px] text-gray-400 font-mono">—</span>}
                {envoi.statut !== 'envoye' && (
                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 flex-shrink-0">
                    {envoi.statut === 'bounce' ? 'Rebond' : 'Erreur'}
                  </span>
                )}
              </div>
            </div>
            {/* Le journal ne conserve que la première adresse de l'envoi. */}
            <p className="text-[10px] text-gray-400 mt-1.5">
              Le journal du robot ne conserve que la première adresse. Les copies éventuelles ne sont pas tracées.
            </p>
          </div>

          <div className="px-1 pt-5 pb-2">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-gray-100">
                  <th className={`${TH} text-left px-5`}>N° Facture</th>
                  <th className={`${TH} text-right px-3`}>Montant TTC</th>
                  <th className={`${TH} text-right px-3`}>Reste dû</th>
                  <th className={`${TH} text-left px-3`}>Statut</th>
                  <th className={`${TH} text-left px-3`}>Exclure</th>
                  <th className={`${TH} text-center px-3`}>Commentaire</th>
                </tr>
              </thead>
              <tbody>
                {chargement && (
                  <tr><td colSpan={6} className="px-5 py-5 text-xs text-gray-400 italic">
                    <span className="inline-flex items-center gap-2"><IcLoader size={12} /> Chargement…</span>
                  </td></tr>
                )}
                {envoi.numeros.map(n => {
                  const f = factures?.find(x => x.numero_piece === n)
                  if (!f && !chargement) {
                    return (
                      <tr key={n} className="[&>td]:border-b [&>td]:border-gray-50">
                        {/* Meme regle que les lignes normales : aucun numero
                            en teal ne reste purement decoratif. Sans facture
                            a ouvrir, il se copie. */}
                        <td className="px-5 py-2.5">
                          <NumeroPiece numero={n} className="font-mono text-[12px] font-bold text-ockham-teal-dark" />
                        </td>
                        <td colSpan={5} className="px-3 py-2.5 text-[11px] text-gray-400 italic">Facture introuvable</td>
                      </tr>
                    )
                  }
                  if (!f) return null
                  const statut  = statutsFac.get(n) ?? f.statut_facture
                  const exclue  = nePasRelancer.get(n) ?? commentaires.get(n)?.ne_pas_relancer ?? false
                  const comOpen = comOuvertes.has(n)
                  const hasCom  = (commentaires.get(n)?.commentaire ?? '').trim().length > 0
                  const solde   = f.reste_du <= 0.005
                  return (
                    <Fragment key={n}>
                      <tr className="[&>td]:border-b [&>td]:border-gray-50 hover:bg-gray-50/60 transition-colors">
                        <td className="px-5 py-2.5">
                          {/* LE NUMERO ETAIT EN TEAL ET INERTE : il avait
                              l'apparence d'un lien sans en etre un, ce qui
                              apprend a ne plus essayer de cliquer.

                              Avec un PDF, il ouvre la facture. Sans PDF, il se
                              copie — l'interaction que NumeroPiece porte
                              partout ailleurs dans l'application. Dans les deux
                              cas le teal tient sa promesse ; il ne reste aucune
                              version purement decorative. */}
                          {f.axonaut_pdf_url
                            ? <a
                                href={f.axonaut_pdf_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                title="Ouvrir le PDF de la facture dans un nouvel onglet"
                                className="group inline-flex items-center gap-1.5 font-mono text-[12px] font-bold text-ockham-teal-dark hover:underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ockham-teal rounded"
                              >
                                {n}
                                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                                     className="opacity-40 transition-opacity group-hover:opacity-100">
                                  <path d="M7 17L17 7" /><path d="M8 7h9v9" />
                                </svg>
                              </a>
                            : <NumeroPiece numero={n} className="font-mono text-[12px] font-bold text-ockham-teal-dark" />}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-gray-600">{euros(f.montant_ttc)}</td>
                        <td className="px-3 py-2.5 text-right">
                          {solde
                            ? <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">Payée</span>
                            : <span className="font-semibold tabular-nums text-red-600">{euros(f.reste_du)}</span>}
                        </td>
                        <td className="px-3 py-2.5 relative">
                          <BadgeStatutFacture statut={statut} as="button" onClick={() => setPopupStatut(popupStatut === n ? null : n)} />
                          {popupStatut === n && (
                            <div className="absolute z-30 top-9 left-3 bg-white border border-gray-200 rounded-lg shadow-xl p-1 min-w-[130px]">
                              {STATUTS.map(s => (
                                <button key={s.label} onClick={() => changerStatut(n, s.val)}
                                        className="block w-full text-left text-[11.5px] px-2.5 py-1.5 rounded hover:bg-ockham-teal-muted hover:text-ockham-teal-dark text-gray-600">
                                  {s.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <input type="checkbox" checked={exclue}
                                 onChange={e => basculerExclure(n, e.target.checked)}
                                 title="Exclure cette facture des prochaines relances"
                                 className="accent-ockham-teal cursor-pointer" />
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <button onClick={() => setComOuvertes(prev => {
                                    const s = new Set(prev)
                                    if (s.has(n)) s.delete(n); else s.add(n)
                                    return s
                                  })}
                                  className={`text-[10px] font-semibold px-2 py-1 rounded border transition-colors ${
                                    hasCom ? 'bg-ockham-teal-muted text-ockham-teal-dark border-ockham-teal/30'
                                           : 'border-gray-200 text-gray-400 hover:border-gray-300'
                                  }`}>
                            Commentaire
                          </button>
                        </td>
                      </tr>
                      {comOpen && (
                        <tr>
                          <td colSpan={6} className="px-5 py-3 bg-gray-50/60 border-b border-gray-50">
                            <textarea
                              value={textes.get(n) ?? commentaires.get(n)?.commentaire ?? ''}
                              onChange={e => setTextes(prev => new Map(prev).set(n, e.target.value))}
                              placeholder="Saisir un commentaire…"
                              rows={2}
                              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-xs outline-none focus:border-ockham-teal resize-none"
                            />
                            <div className="flex justify-end mt-2">
                              <button onClick={() => enregistrerCommentaire(n)}
                                      className="text-[11px] font-semibold bg-ockham-teal text-white px-3 py-1.5 rounded-lg hover:bg-ockham-teal-dark transition-colors">
                                Enregistrer
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
            <p className="text-[10px] text-gray-400 px-5 mt-1.5">
              Reste dû du jour, pas celui de l'envoi : il dit si le client a réglé depuis.
            </p>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-gray-100 flex items-center justify-between flex-shrink-0">
          <p className="text-[10px] text-gray-400 max-w-md leading-snug">
            Pas d'archivage : le journal du robot est la seule trace de ce qui est parti,
            en masquer une ligne réécrirait l'historique d'envoi.
          </p>
          <button onClick={onFermer}
                  className="text-sm font-medium text-gray-500 border border-gray-200 hover:border-gray-300 px-5 py-2 rounded-lg transition-colors">
            Fermer
          </button>
        </div>
      </div>
    </div>
  )
}
