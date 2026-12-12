import { useState, useRef, useEffect } from 'react'
import { useAuth } from '../../contexts/AuthContext'
import { useRole } from '../../contexts/RoleContext'
import { supabase } from '../../lib/supabase'
import { ModalGestionRessources } from './ModalGestionRessources'
import { ModalChampsPersonnalises } from './ModalChampsPersonnalises'
import { ModalCorrectionLettrage } from './ModalCorrectionLettrage'
import { ModalReinitialisation } from './ModalReinitialisation'
import { ModalAlertesParametres } from './ModalAlertesParametres'
import { ModalIntegrations } from './ModalIntegrations'
import { ModalMonEntreprise } from './ModalMonEntreprise'
import { ModalJournal } from './ModalJournal'
import { IcUsers, IcSliders, IcEdit, IcBell, IcTrash, IcLogOut, IcLink, IcBuilding, IcClock } from '../Icones'

type ModalId = 'ressources' | 'champs' | 'lettrages' | 'alertes' | 'integrations' | 'reset' | 'entreprise' | 'journal'

function getInitiales(email?: string | null): string {
  if (!email) return '?'
  const nom = email.split('@')[0]
  const parties = nom.split(/[._-]/)
  if (parties.length >= 2) return (parties[0][0]! + parties[1][0]!).toUpperCase()
  return nom.slice(0, 2).toUpperCase()
}

interface ItemProps {
  label: string
  icon: React.ReactNode
  onClick: () => void
  danger?: boolean
  separator?: boolean
}

function Item({ label, icon, onClick, danger, separator }: ItemProps) {
  return (
    <>
      {separator && <div className="h-px bg-gray-100 my-1 mx-2" />}
      <button
        onClick={onClick}
        className={`w-full flex items-center gap-2.5 px-3.5 py-2 text-left text-[13px] transition-colors ${
          danger
            ? 'text-red-600 hover:bg-red-50'
            : 'text-gray-700 hover:bg-gray-50'
        }`}
      >
        <span className="w-4 flex items-center justify-center flex-shrink-0">{icon}</span>
        {label}
      </button>
    </>
  )
}

export function MenuAdmin() {
  const { utilisateur, profil } = useAuth()
  const { isAdmin, isSuperAdmin, peutModifier, isCommercial, isExterne } = useRole()
  const [ouvert, setOuvert] = useState(false)
  const [modal, setModal] = useState<ModalId | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  const initiales = getInitiales(utilisateur?.email)
  const nomAffiche = profil?.nom_organisation ?? utilisateur?.email?.split('@')[0] ?? '—'
  const roleAffiche = profil?.role === 'superadmin' ? 'Super Admin' : isExterne ? 'Externe' : isCommercial ? 'Commercial' : 'Administrateur'

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOuvert(false)
    }
    if (ouvert) document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [ouvert])

  useEffect(() => {
    function handleOuvrirIntegrations() { setModal('integrations') }
    window.addEventListener('ockham:ouvrir-integrations', handleOuvrirIntegrations)
    return () => window.removeEventListener('ockham:ouvrir-integrations', handleOuvrirIntegrations)
  }, [])

  function ouvrir(id: ModalId) {
    setModal(id)
    setOuvert(false)
  }

  return (
    <>
      {/* Wrapper positionné — le dropdown se cale dessus */}
      <div className="relative" ref={ref}>

        {/* Dropdown — s'ouvre vers le haut, contenu dans la sidebar */}
        {ouvert && (
          <div className="absolute left-0 right-0 bottom-full mb-2 bg-white border border-gray-200 rounded-xl shadow-lg z-50 py-1.5 overflow-hidden animate-slide-up">

            {/* En-tête organisation */}
            {profil?.nom_organisation && (
              <div className="px-3.5 py-2.5 border-b border-gray-100 mb-1">
                <p className="text-[11px] font-bold text-gray-800 truncate">{profil.nom_organisation}</p>
                {profil.code_org && (
                  <p className="text-[10px] text-gray-400 font-mono mt-0.5">{profil.code_org}</p>
                )}
              </div>
            )}

            {!isExterne && isAdmin && (
              <Item label="Gestion des ressources" icon={<IcUsers size={14} />} onClick={() => ouvrir('ressources')} />
            )}
            {!isExterne && peutModifier && (
              <Item label="Champs personnalisés" icon={<IcSliders size={14} />} onClick={() => ouvrir('champs')} />
            )}
            {/* « Historique d'import » a quitté ce menu le 2026-12-09. Il vivait
                ici, dans une modale, alors que les imports se lancent depuis
                Import / Export : pour défaire un import qu'on venait de faire,
                il fallait changer d'écran. L'historique et son annulation sont
                désormais sur la page Import / Export, sous le formulaire. */}
            {!isExterne && peutModifier && (
              <Item label="Correction lettrage" icon={<IcEdit size={14} />} onClick={() => ouvrir('lettrages')} />
            )}
            {!isExterne && peutModifier && (
              <Item label="Alertes & Scoring" icon={<IcBell size={14} />} onClick={() => ouvrir('alertes')} />
            )}
            {!isExterne && (
              <Item label="Mon entreprise" icon={<IcBuilding size={14} />} onClick={() => ouvrir('entreprise')} />
            )}
            {/* Réservé aux admins : une ligne qui dit « Marie a débloqué le
                compte Dupont » n'a pas à être lue par toute l'équipe. La policy
                de la migration 206 le garantit en base ; ceci ne fait que
                cacher une entrée inutile aux autres rôles. */}
            {!isExterne && isAdmin && (
              <Item label="Journal des actions" icon={<IcClock size={14} />} onClick={() => ouvrir('journal')} />
            )}
            {!isExterne && peutModifier && (
              <Item label="Intégrations" icon={<IcLink size={14} />} onClick={() => ouvrir('integrations')} separator />
            )}
            {/* LA RÉINITIALISATION N'EST PLUS OFFERTE AUX CLIENTS — 2026-12-12.

                Elle était visible par tout admin, donc par la personne qui a le
                plus à perdre : cinq DELETE qui vident lettrages, factures,
                lignes bancaires, imports et clients. Sur l'organisation de
                démonstration, cela représente 1 237 clients et 2 979 factures.

                Son besoin d'origine — repartir de zéro quand une mise en
                service part de travers — est couvert depuis décembre par
                l'annulation d'import : plus fine, réversible, avec photo du
                « avant » et refus en cas de lettrage verrouillé. Il ne reste
                que les démonstrations et les mises en service, c'est-à-dire
                OCKHAM et non le client. */}
            {!isExterne && isSuperAdmin && (
              <Item label="Réinitialisation" icon={<IcTrash size={14} />} onClick={() => ouvrir('reset')} danger separator />
            )}
            <Item
              label="Déconnexion"
              icon={<IcLogOut size={14} />}
              onClick={async () => { await supabase.auth.signOut(); window.location.href = '/connexion' }}
              separator
            />
          </div>
        )}

        {/* Trigger — toute la ligne profil est cliquable */}
        <button
          onClick={() => setOuvert(!ouvert)}
          className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors ${
            ouvert ? 'bg-white/[0.06]' : 'hover:bg-white/[0.05]'
          }`}
        >
          <div
            className="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold flex-shrink-0"
            style={{ background: '#142840', color: '#4CC5BB', border: '1.5px solid rgba(76,197,187,0.3)' }}
          >
            {initiales}
          </div>
          <div className="flex-1 overflow-hidden text-left">
            <p className="text-[12px] font-semibold text-white/80 truncate leading-tight">{nomAffiche}</p>
            <p className="text-[10px] text-white/40 leading-tight mt-0.5">{roleAffiche}</p>
          </div>
          <svg
            className={`w-3.5 h-3.5 text-white/35 flex-shrink-0 transition-transform duration-200 ${ouvert ? 'rotate-180' : ''}`}
            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>

      </div>

      {/* Modals */}
      {modal === 'ressources'   && <ModalGestionRessources   onClose={() => setModal(null)} />}
      {modal === 'champs'       && <ModalChampsPersonnalises onClose={() => setModal(null)} />}
      {modal === 'lettrages'    && <ModalCorrectionLettrage  onClose={() => setModal(null)} />}
      {modal === 'alertes'      && <ModalAlertesParametres   onClose={() => setModal(null)} />}
      {modal === 'integrations' && <ModalIntegrations        onClose={() => setModal(null)} />}
      {modal === 'reset'        && <ModalReinitialisation    onClose={() => setModal(null)} />}
      {modal === 'journal'      && <ModalJournal            onClose={() => setModal(null)} />}
      {modal === 'entreprise'   && <ModalMonEntreprise       onClose={() => setModal(null)} />}
    </>
  )
}
