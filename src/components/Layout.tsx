import { useMemo, useState, useRef, useLayoutEffect } from 'react'
import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom'
import { useRole } from '../contexts/RoleContext'
import { useAuth } from '../contexts/AuthContext'
import { ModalChangerStructure } from './ModalChangerStructure'
import { useCorrectionContext } from '../contexts/CorrectionContext'
import { useRelances, etatVue, joursDepuis } from '../hooks/useRelances'
import { MenuAdmin } from './admin/MenuAdmin'
import { ClocheNotifications } from './ClocheNotifications'

function ChipCorrection() {
  const { minimise, lignesCorrection, restaurer, fermer } = useCorrectionContext()
  const navigate = useNavigate()

  if (!minimise) return null

  const nbSaisies = lignesCorrection.filter(l => l.numero_facture.trim() || l.montant.trim()).length

  return (
    <div
      className="fixed bottom-6 right-6 z-50 flex items-center gap-3 bg-amber-500 hover:bg-amber-600 text-white pl-4 pr-2 py-2.5 rounded-xl shadow-xl cursor-pointer transition-colors select-none"
      onClick={() => { restaurer(); navigate('/lettrage') }}
    >
      <div>
        <p className="text-xs font-bold leading-none">✏ Correction en cours</p>
        {nbSaisies > 0 && (
          <p className="text-[10px] opacity-80 mt-0.5">
            {nbSaisies} ligne{nbSaisies > 1 ? 's' : ''} saisie{nbSaisies > 1 ? 's' : ''}
          </p>
        )}
      </div>
      <button
        onClick={e => { e.stopPropagation(); fermer() }}
        className="w-6 h-6 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-xs transition-colors flex-shrink-0"
        title="Abandonner la correction"
      >×</button>
    </div>
  )
}

// Icônes sidebar — stroke 1.8, viewBox 24×24
function IcDashboard() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/>
      <rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>
    </svg>
  )
}
function IcLettrage() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/>
    </svg>
  )
}
function IcCompteClient() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/>
    </svg>
  )
}
function IcRelances() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/>
      <path d="M13.73 21a2 2 0 01-3.46 0"/>
    </svg>
  )
}
function IcImportExport() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/>
      <polyline points="7 10 12 15 17 10"/>
      <line x1="12" y1="15" x2="12" y2="3"/>
    </svg>
  )
}
function IcNettoyage() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/>
      <path d="M18.5 14.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/>
    </svg>
  )
}
function IcProcedures() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
      <path d="M9 12l2 2 4-4"/>
    </svg>
  )
}

const NAV_PRINCIPALE = [
  { chemin: '/tableau-de-bord', label: 'Tableau de bord', icone: <IcDashboard />,    commercial: true,  externe: false },
  { chemin: '/lettrage',        label: 'Lettrage',        icone: <IcLettrage />,     commercial: true,  externe: false },
  { chemin: '/compte-client',   label: 'Compte client',   icone: <IcCompteClient />, commercial: true,  externe: true  },
  { chemin: '/relances',        label: 'Relances',        icone: <IcRelances />,     commercial: true,  externe: false },
  { chemin: '/procedures',      label: 'Procédures',      icone: <IcProcedures />,   commercial: false, externe: false },
]

const NAV_OUTILS = [
  { chemin: '/import-export', label: 'Import / Export', icone: <IcImportExport />, commercial: false, externe: true },
  // L'écran montre la base client entière avec les encours : ni commercial,
  // ni externe. Même périmètre que Procédures.
  { chemin: '/nettoyage',     label: 'Nettoyage',       icone: <IcNettoyage />,    commercial: false, externe: false },
]


export function Layout() {
  const [modaleStructure, setModaleStructure] = useState(false)
  const { isCommercial, isExterne } = useRole()
  const { profil, organisations } = useAuth()
  const { relances, lettragesMap, seuilSansSuite } = useRelances()

  const nbAlertes = useMemo(() => {
    const base = relances.filter(r => !r.archivee && r.statut !== 'brouillon' && r.envoyee_le)
    const parClient = new Map<string, typeof base[0]>()
    for (const r of base) {
      const ex = parClient.get(r.code_client)
      if (!ex || r.envoyee_le! > ex.envoyee_le!) parClient.set(r.code_client, r)
    }
    return [...parClient.values()].filter(r =>
      etatVue(r, lettragesMap, seuilSansSuite) === 'en_cours' &&
      joursDepuis(r.envoyee_le!) >= seuilSansSuite - 10
    ).length
  }, [relances, lettragesMap, seuilSansSuite])

  const navPrincipale = NAV_PRINCIPALE.filter(o =>
    (!isCommercial || o.commercial) && (!isExterne || o.externe)
  )
  const navOutils = NAV_OUTILS.filter(o =>
    (!isCommercial || o.commercial) && (!isExterne || o.externe)
  )

  // ═══ LA PASTILLE DU MENU LATERAL ═════════════════════════════════════════
  //
  // ICI LA MESURE EST INEVITABLE, contrairement aux onglets horizontaux de
  // l'ecran Compte client. Ceux-la se partagent une barre en parts egales,
  // donc la position de chacun se deduit d'une fraction. Ce menu-ci a deux
  // groupes separes par un trait et un titre « Outils » : les entrees ne sont
  // pas a un pas regulier, et aucun calcul ne peut le deviner.
  //
  // AUCUN ETAT REACT. La position est ecrite directement sur l'element dans un
  // effet de mise en page. Passer par un useState rendrait l'ecran une
  // premiere fois sans pastille, puis une seconde avec : un clignotement a
  // chaque changement de page, pour une valeur qui n'interesse personne
  // d'autre.
  //
  // SI LA MESURE ECHOUE — route absente du menu, superadmin, rendu partiel —
  // la pastille s'efface et l'entree active reste reconnaissable a son texte
  // et a son icone en teal. On perd l'ornement, jamais le reperage.
  const navRef = useRef<HTMLElement>(null)
  const pastilleRef = useRef<HTMLSpanElement>(null)
  const hautPrecedent = useRef(0)
  const { pathname } = useLocation()

  useLayoutEffect(() => {
    const nav = navRef.current
    const pastille = pastilleRef.current
    if (!nav || !pastille) return

    const actif = nav.querySelector('[data-nav-actif="true"]')
    if (!(actif instanceof HTMLElement)) {
      pastille.style.opacity = '0'
      return
    }

    const haut = actif.offsetTop
    const bas = nav.scrollHeight - (actif.offsetTop + actif.offsetHeight)
    // Le bord qui MENE part tout de suite, celui qui TRAINE attend 90 ms : la
    // pastille s'etire entre son ancienne et sa nouvelle place au lieu de
    // sauter. Descendre fait mener le bord du bas, monter celui du haut.
    const versLeBas = haut >= hautPrecedent.current
    const mene = '.3s cubic-bezier(.22,.9,.3,1)'
    const traine = '.3s cubic-bezier(.4,0,.25,1) .09s'

    pastille.style.opacity = '1'
    pastille.style.transition = versLeBas
      ? `bottom ${mene}, top ${traine}, opacity .2s ease`
      : `top ${mene}, bottom ${traine}, opacity .2s ease`
    pastille.style.top = `${haut}px`
    pastille.style.bottom = `${bas}px`
    hautPrecedent.current = haut
  }, [pathname, navPrincipale.length, navOutils.length])

  return (
    <div className="h-screen flex overflow-hidden bg-gray-50 dark:bg-slate-950">

      {/* ── SIDEBAR ── */}
      <aside className="w-[220px] flex-shrink-0 flex flex-col h-screen" style={{ background: '#0E1A2B' }}>

        {/* Logo */}
        <div className="flex items-center gap-2.5 px-4 py-5 border-b border-white/[0.06]">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center font-extrabold text-[1.1rem] flex-shrink-0"
            style={{ background: 'rgba(76,197,187,0.1)', color: '#4CC5BB', border: '1.5px solid rgba(76,197,187,0.35)' }}
          >O</div>
          <span className="text-white font-bold text-[15px] tracking-[0.06em]">OCKHAM</span>
        </div>

        {/* Navigation */}
        <nav ref={navRef} className="relative flex-1 overflow-y-auto px-2 py-3 flex flex-col gap-0.5">
          {/* Le fond de l'entree active est porte par CET element, pose une
              fois pour toutes, et non peint sur chaque entree : deux fonds
              differents qui se remplacent n'ont rien a animer entre eux. */}
          <span
            ref={pastilleRef}
            aria-hidden
            className="absolute left-2 right-2 rounded-lg bg-ockham-teal/[0.12] border border-ockham-teal/20 pointer-events-none"
            style={{ opacity: 0 }}
          />

          {/* Section Navigation */}
          <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-white/40 px-2.5 pt-1 pb-1.5">
            Navigation
          </p>

          {navPrincipale.map(({ chemin, label, icone }) => (
            <NavLink
              key={chemin}
              to={chemin}
              data-nav-actif={pathname === chemin ? 'true' : undefined}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors border ${
                  isActive
                    ? 'text-ockham-teal border-transparent'
                    : 'text-white/65 border-transparent hover:bg-white/[0.05] hover:text-white/90'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <span className={isActive ? 'text-ockham-teal' : 'text-white/55'}>
                    {icone}
                  </span>
                  {label}
                  {chemin === '/relances' && nbAlertes > 0 && (
                    <span className="ml-auto min-w-[18px] h-[18px] px-1.5 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center">
                      {nbAlertes}
                    </span>
                  )}
                </>
              )}
            </NavLink>
          ))}

          {/* Séparateur + Section Outils */}
          {navOutils.length > 0 && (
            <>
              <div className="h-px bg-white/[0.06] mx-1 my-2" />
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-white/40 px-2.5 pb-1.5">
                Outils
              </p>
              {navOutils.map(({ chemin, label, icone }) => (
                <NavLink
                  key={chemin}
                  to={chemin}
                  data-nav-actif={pathname === chemin ? 'true' : undefined}
                  className={({ isActive }) =>
                    `flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[13px] font-medium transition-colors border ${
                      isActive
                        ? 'text-ockham-teal border-transparent'
                        : 'text-white/65 border-transparent hover:bg-white/[0.05] hover:text-white/90'
                    }`
                  }
                >
                  {({ isActive }) => (
                    <>
                      <span className={isActive ? 'text-ockham-teal' : 'text-white/55'}>
                        {icone}
                      </span>
                      {label}
                    </>
                  )}
                </NavLink>
              ))}
            </>
          )}
        </nav>

        {/* Structure active — posee pres de l'identite, pas pres de la
            navigation : c'est une information de contexte, « ou suis-je », pas
            une destination.

            Sans ce repere, deux structures donnent des ecrans indiscernables —
            le chemin direct vers un import depose dans la mauvaise societe, et
            un import ne se revert pas.

            Aucun libelle « changer de structure » : le survol et le chevron
            suffisent a dire que c'est cliquable, comme le bloc profil juste en
            dessous. */}
        {organisations.length >= 2 && profil?.nom_organisation && (
          <button
            onClick={() => setModaleStructure(true)}
            className="mx-2 mb-1 px-2.5 py-2 rounded-lg bg-ockham-teal/[0.07] hover:bg-ockham-teal/[0.14] border border-ockham-teal/15 hover:border-ockham-teal/30 transition-colors text-left flex items-center gap-2 group"
          >
            <div className="min-w-0 flex-1">
              <p className="text-[9px] font-bold uppercase tracking-[0.1em] text-ockham-teal/70 mb-0.5">
                Structure
              </p>
              <p className="text-white text-[13px] font-semibold truncate leading-tight">
                {profil.nom_organisation}
              </p>
              {profil.code_org && (
                <p className="text-white/35 text-[10px] font-mono mt-0.5">{profil.code_org}</p>
              )}
            </div>
            <span className="text-ockham-teal/50 group-hover:text-ockham-teal text-[11px] flex-shrink-0 transition-colors">
              ▾
            </span>
          </button>
        )}

        {/* Bas sidebar — profil + menu admin (auto-suffisant) */}
        <div className="border-t border-white/[0.06] px-2 py-3">
          {/* Badge lecture seule */}
          {(isCommercial || isExterne) && (
            <div className="mx-1 mb-2 px-2.5 py-1.5 rounded-lg bg-amber-900/30 border border-amber-700/40 text-[11px] font-semibold text-amber-400 text-center">
              {isExterne ? 'Accès externe' : 'Lecture seule'}
            </div>
          )}

          {/* Super Admin */}
          {profil?.role === 'superadmin' && (
            <a
              href="/superadmin"
              className="flex items-center gap-2 px-2.5 py-2 mb-1 rounded-lg text-[12px] font-semibold text-ockham-teal border border-ockham-teal/20 hover:bg-ockham-teal/10 transition-colors"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 1 0-16 0"/>
              </svg>
              Super Admin
            </a>
          )}

          <ClocheNotifications />
          <MenuAdmin />
        </div>
      </aside>

      {modaleStructure && <ModalChangerStructure onFermer={() => setModaleStructure(false)} />}

      {/* ── ZONE DROITE ── */}
      <main className="flex-1 overflow-y-auto px-6 py-6 dark:bg-slate-950">
        <div className="max-w-screen-xl mx-auto">
          <Outlet />
        </div>
      </main>

      <ChipCorrection />
    </div>
  )
}
