import { useEffect, type ReactNode } from 'react'

interface Props {
  titre: string
  onClose: () => void
  children: ReactNode
  largeur?: string
  icon?: ReactNode
  /** Une ligne sous le titre, pour ce qu'un titre de trois mots ne dit pas :
   *  « Pré-lettrage avant encaissement », par exemple. Elle n'est PAS le
   *  titre en plus long — si elle répète le titre, c'est qu'elle est inutile. */
  sousTitre?: string
  /** Une pastille posée à droite du titre : un compte en attente, un état.
   *  Elle vit dans l'en-tête navy, donc ses couleurs doivent tenir sur fond
   *  sombre — les tons clairs de l'application y disparaissent. */
  badge?: ReactNode
}

export function ModalBase({ titre, onClose, children, largeur = 'max-w-2xl', icon, sousTitre, badge }: Props) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* CE SOCLE PORTE DIX FENETRES — suivi de procedure, gestion des
          ressources, journal, integrations, Mon entreprise… Elles
          apparaissaient toutes sechement. L'animer ici les sert toutes d'un
          coup, et surtout elle ne peut plus diverger d'une fenetre a l'autre.
          Rien ne joue a la fermeture : le composant est demonte. */}
      <div className="animate-voile absolute inset-0 bg-black/50" onClick={onClose} />
      <div className={`animate-fenetre-rebond relative bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full ${largeur} max-h-[90vh] flex flex-col`}>
        <div className="flex items-center justify-between gap-3 px-6 py-4 flex-shrink-0 rounded-t-2xl"
          style={{ background: '#0E1A2B' }}>
          <div className="flex items-center gap-3 min-w-0">
            {icon && (
              <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0"
                style={{ background: 'rgba(76,197,187,0.12)' }}>
                <span className="text-ockham-teal">{icon}</span>
              </div>
            )}
            {/* Le sous-titre descend SOUS le titre et non à côté : à côté, il
                se ferait tronquer le premier sur une fenêtre étroite, et
                c'est lui qui porte le sens. */}
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-sm font-bold text-white truncate">{titre}</h2>
                {badge}
              </div>
              {sousTitre && <p className="text-[11px] text-slate-400 mt-0.5">{sousTitre}</p>}
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-lg leading-none transition-colors"
            style={{ background: 'rgba(255,255,255,0.07)', color: 'rgba(255,255,255,0.4)' }}
            onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = 'rgba(255,255,255,0.14)'; (e.currentTarget as HTMLButtonElement).style.color = '#fff' }}
            onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'rgba(255,255,255,0.07)'; (e.currentTarget as HTMLButtonElement).style.color = 'rgba(255,255,255,0.4)' }}
          >×</button>
        </div>
        <div className="flex-1 overflow-y-auto">
          {children}
        </div>
      </div>
    </div>
  )
}
