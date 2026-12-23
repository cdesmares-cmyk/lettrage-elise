import { useState, useEffect, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useRelances, etatVue } from '../hooks/useRelances'
import type { EtatVueRelance } from '../hooks/useRelances'
import { useLeaderboard } from '../hooks/useLeaderboard'
import { useCommentairesFactures } from '../hooks/useCommentairesFactures'
import { BarreKpisRelances } from '../components/relances/BarreKpisRelances'
import { TableauRelances } from '../components/relances/TableauRelances'
import { TableRelancesAuto } from '../components/relances/TableRelancesAuto'
import { LeaderboardEquipe } from '../components/relances/LeaderboardEquipe'
import { ModalParametresRelances } from '../components/admin/ModalParametresRelances'
import { useRole } from '../contexts/RoleContext'
import { IcSliders } from '../components/Icones'
import { OngletsGlissants } from '../components/ui/OngletsGlissants'
import { ModalReportingAuto } from '../components/relances/ModalReportingAuto'
import { toastInfo } from '../lib/toastsIcones'

const IcClock = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
  </svg>
)
const IcCheckCircle = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>
  </svg>
)
const IcXCircle = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>
  </svg>
)
const IcRobot = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4"/><circle cx="12" cy="3" r="1"/>
    <line x1="9" y1="13" x2="9" y2="13"/><line x1="15" y1="13" x2="15" y2="13"/><path d="M9 17h6"/>
  </svg>
)

type OngletRelances = EtatVueRelance | 'auto'

const _jourLong = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' })
/** 'AAAA-MM-JJ' -> '23 décembre'. Découpé à la main plutôt que passé à Date :
 *  new Date('2026-12-23') est interprété en UTC et recule d'un jour à l'ouest
 *  de Greenwich. */
function fmtJour(iso: string): string {
  const [a, m, j] = iso.split('-').map(Number)
  return _jourLong.format(new Date(a, m - 1, j))
}

function infoStrip(seuil: number): Record<OngletRelances, string> {
  return {
    en_cours:   `1 relance affichée par client · seuil sans suite : ${seuil} jours · alerte à J-${seuil - 10}`,
    payee:      'Paiement détecté automatiquement à l\'ouverture · archivage automatique à 60 jours',
    sans_suite: `Aucun retour client depuis ${seuil} jours · archivage automatique à 60 jours`,
    auto:       'Envois du robot · une ligne par email, pas par facture · le compteur de l\'onglet indique le DERNIER PASSAGE, le tableau liste tout l\'historique',
  }
}

export function PageRelances() {
  const { relances, chargement, mettreAJourStatut, mettreAJourNote, archiver, seuilSansSuite, facturesMapRelances, lettragesMap, envoisAuto, dernierPassageAuto } = useRelances()
  const { isCommercial, peutModifier } = useRole()
  const [ongletActif, setOngletActif] = useState<OngletRelances>('en_cours')
  const [reportingOuvert, setReportingOuvert] = useState(false)
  const [scenariosOuvert, setScenariosOuvert] = useState(false)
  const [showLeaderboard, setShowLeaderboard] = useState(false)
  const [filtreOp, setFiltreOp] = useState('tous')
  const classement = useLeaderboard(relances)
  const { commentaires, chargerTous, sauvegarder } = useCommentairesFactures()
  const [searchParams, setSearchParams] = useSearchParams()
  const [relanceInitialeId, setRelanceInitialeId] = useState<string | null>(null)
  const [ongletInitialModal, setOngletInitialModal] = useState<'factures' | 'commentaires'>('factures')

  useEffect(() => { chargerTous() }, [])

  // Ouverture automatique d'une relance depuis une notification (?relance=UUID&onglet=commentaires)
  useEffect(() => {
    const relanceParam = searchParams.get('relance')
    if (!relanceParam || chargement || relances.length === 0) return
    setSearchParams({}, { replace: true })
    const r = relances.find(r => r.id === relanceParam)
    if (!r) {
      toastInfo('Cette relance n\'est plus accessible (archivée ou introuvable).')
      return
    }
    const etat = etatVue(r, lettragesMap, seuilSansSuite) as EtatVueRelance
    setOngletActif(etat)
    setOngletInitialModal(searchParams.get('onglet') === 'commentaires' ? 'commentaires' : 'factures')
    setRelanceInitialeId(relanceParam)
  }, [searchParams, relances, chargement])

  // Déduplication globale : 1 relance par client (la plus récente)
  const grouped = useMemo(() => {
    const base = relances.filter(r => !r.archivee && r.statut !== 'brouillon' && r.envoyee_le)
    const parClient = new Map<string, typeof base[0]>()
    for (const r of base) {
      const ex = parClient.get(r.code_client)
      if (!ex || r.envoyee_le! > ex.envoyee_le!) parClient.set(r.code_client, r)
    }
    const dedup = [...parClient.values()]
    return {
      en_cours:   dedup.filter(r => etatVue(r, lettragesMap, seuilSansSuite) === 'en_cours'),
      payee:      dedup.filter(r => etatVue(r, lettragesMap, seuilSansSuite) === 'payee'),
      sans_suite: dedup.filter(r => etatVue(r, lettragesMap, seuilSansSuite) === 'sans_suite'),
    }
  }, [relances, lettragesMap, seuilSansSuite])

  const onglets: { id: OngletRelances; label: string; icon: React.ReactNode }[] = [
    { id: 'en_cours',   label: 'En cours',   icon: <IcClock /> },
    { id: 'payee',      label: 'Payées',      icon: <IcCheckCircle /> },
    { id: 'sans_suite', label: 'Sans suite',  icon: <IcXCircle /> },
    { id: 'auto',       label: 'Auto',        icon: <IcRobot /> },
  ]

  return (
    <div className="space-y-6">
      {/* En-tête */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Relances</h1>
          <p className="text-sm text-gray-400 mt-0.5">Pilotage du recouvrement</p>
        </div>
        <div className="flex items-center gap-2">
          {peutModifier && (
            <button
              onClick={() => setScenariosOuvert(true)}
              className="flex items-center gap-2 text-sm font-semibold text-gray-600 border border-gray-200 bg-white hover:border-ockham-teal hover:text-ockham-teal px-4 py-2 rounded-xl transition-colors shadow-sm"
            >
              <IcSliders size={13} />
              Paramètres Relances
            </button>
          )}
          {!isCommercial && classement.length > 0 && (
            <button
              onClick={() => setShowLeaderboard(true)}
              className="text-sm font-semibold text-gray-600 border border-gray-200 bg-white hover:border-ockham-teal hover:text-ockham-teal px-4 py-2 rounded-xl transition-colors shadow-sm"
            >
              Classement équipe ↗
            </button>
          )}
        </div>
      </div>

      {/* KPIs 3 cartes */}
      <BarreKpisRelances relances={relances} filtreOp={filtreOp} chargement={chargement} seuilSansSuite={seuilSansSuite} facturesMapRelances={facturesMapRelances} lettragesMap={lettragesMap} />

      {/* Navigation 3 onglets */}
      <div className="bg-white border border-gray-100 rounded-xl shadow-sm overflow-hidden">
        <div className="px-5 py-3 border-b border-gray-100 flex items-center justify-between gap-3 flex-wrap">
          {/* Meme composant que la barre de l'ecran Compte client : deux
              barres de vues doivent se comporter pareil, ce qui n'etait pas le
              cas tant que chacune peignait son propre fond actif. */}
          <OngletsGlissants
            valeur={ongletActif}
            onChange={setOngletActif}
            ariaLabel="Vue des relances"
            options={onglets.map(o => ({
              val: o.id,
              label: o.label,
              icon: o.icon,
              // LE BADGE « AUTO » NE COMPTE PLUS LA MEME CHOSE QUE LES AUTRES,
              // et c'est assume : les trois premiers onglets montrent un STOCK
              // a traiter, celui-ci montre un EVENEMENT. Un cumul depuis la
              // mise en service ne se regarde jamais — il ne dit ni si le robot
              // a tourne cette nuit, ni combien est parti.
              //
              // Le tableau, lui, reste complet. Deux chiffres differents sur un
              // meme ecran, c'est ce qui coute des matinees quand rien ne le
              // dit : l'infobulle du badge et le bandeau sous la barre le
              // disent tous les deux.
              badge: o.id === 'auto' ? (dernierPassageAuto?.nb ?? 0) : grouped[o.id].length,
              title: o.id === 'auto'
                ? (dernierPassageAuto
                    ? `Dernier passage du robot le ${fmtJour(dernierPassageAuto.jour)} · ${dernierPassageAuto.nb} envoi${dernierPassageAuto.nb > 1 ? 's' : ''}. Le tableau liste les ${envoisAuto.length} envois enregistrés.`
                    : 'Le robot n\'a encore envoyé aucune relance.')
                : undefined,
            }))}
          />
          {/* RESERVE A L'ONGLET AUTO, et c'est une limite assumee : seuls les
              envois du robot sont journalises avec un statut (envoye / bounce).
              Les relances manuelles n'ont pas d'equivalent, un bouton partout
              promettrait un graphique qu'on ne saurait pas remplir. */}
          {ongletActif === 'auto' && (
            <button
              onClick={() => setReportingOuvert(true)}
              className="flex items-center gap-1.5 text-xs font-semibold text-gray-600 bg-white border border-gray-200 hover:border-ockham-teal hover:text-ockham-teal px-3 py-1.5 rounded-lg transition-colors cursor-pointer flex-shrink-0"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M3 3v18h18" /><rect x="7" y="10" width="3" height="7" /><rect x="13" y="6" width="3" height="11" />
              </svg>
              Reporting
            </button>
          )}
        </div>

        {/* Info strip contextuel */}
        <div className="px-5 py-2 border-b border-gray-50 bg-gray-50/50 flex items-center gap-1.5">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          <p className="text-[10px] text-gray-400">{infoStrip(seuilSansSuite)[ongletActif]}</p>
        </div>

        {/* Tableau filtré par onglet */}
        <div className="p-4">
          {ongletActif === 'auto' ? (
            <TableRelancesAuto envois={envoisAuto} chargement={chargement}
                               commentaires={commentaires} onSauvegarderCommentaire={sauvegarder} />
          ) : (
          <TableauRelances
            relances={grouped[ongletActif]}
            chargement={chargement}
            onglet={ongletActif}
            onMajStatut={mettreAJourStatut}
            onArchiver={archiver}
            onSauvegarderNote={mettreAJourNote}
            onSauvegarderCommentaire={sauvegarder}
            classement={classement}
            commentaires={commentaires}
            filtreOp={filtreOp}
            onFiltreOpChange={setFiltreOp}
            seuilSansSuite={seuilSansSuite}
            facturesMapRelances={facturesMapRelances}
            relanceInitialeId={relanceInitialeId}
            ongletInitialModal={ongletInitialModal}
          />
          )}
        </div>
      </div>

      {/* Panneau latéral classement */}
      {showLeaderboard && (
        <div className="fixed inset-0 z-50 flex items-center justify-end" onClick={() => setShowLeaderboard(false)}>
          <div
            className="bg-white border-l border-gray-200 shadow-2xl h-full w-full max-w-sm overflow-y-auto"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between sticky top-0 bg-white z-10">
              <p className="text-[11px] font-bold text-ockham-navy/60 uppercase tracking-wider">Classement équipe</p>
              <button onClick={() => setShowLeaderboard(false)} className="text-gray-400 hover:text-gray-600 text-lg leading-none">✕</button>
            </div>
            <LeaderboardEquipe classement={classement} />
          </div>
        </div>
      )}

      {scenariosOuvert && <ModalParametresRelances onClose={() => setScenariosOuvert(false)} />}

      {/* Les envois lui sont PASSES, pas rechargés : le regroupement par email
          vit dans useRelances et ne doit exister qu'une fois. */}
      {reportingOuvert && (
        <ModalReportingAuto envois={envoisAuto} onClose={() => setReportingOuvert(false)} />
      )}
    </div>
  )
}
