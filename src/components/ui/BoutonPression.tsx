// Un bouton qui se valide en le MAINTENANT, pas en le cliquant.
//
// POURQUOI. Une confirmation a deux temps — « Supprimer » puis « Confirmer » —
// demande la decision APRES que le geste a commence, et la seconde fenetre se
// clique par reflexe. Le maintien demande l'engagement PENDANT : relacher
// annule, et relacher ne demande aucun effort.
//
// ═══ LE CLAVIER EST LA PARTIE QUI COMPTE ═══════════════════════════════════
//
// pointerdown/pointerup sont des evenements de pointeur. Un controle qui
// n'obeirait qu'a eux serait INFRANCHISSABLE au clavier : la personne
// tabulerait dessus, appuierait sur Entree, et rien ne se passerait — sans
// aucun message. C'est la seule facon dont ce composant pourrait bloquer
// quelqu'un, donc Espace et Entree maintenus font exactement la meme chose,
// et Echap annule en cours de route.
//
// La repetition automatique du clavier envoie des keydown en rafale tant que
// la touche est enfoncee ; `e.repeat` les ecarte, sinon la pression
// repartirait de zero a chaque repetition et n'aboutirait jamais.
//
// Espace fait defiler la page par defaut : preventDefault l'en empeche, sans
// quoi l'ecran partirait vers le bas pendant qu'on confirme.
//
// ═══ UN CLIC SEUL NE DOIT PAS ETRE UN SILENCE ══════════════════════════════
//
// Relacher trop tot n'est pas une erreur, c'est le plus souvent quelqu'un qui
// ignore la regle du jeu. Le bouton le dit alors au lieu de ne rien faire :
// un bouton muet passe pour casse.
import { useCallback, useEffect, useRef, useState } from 'react'

interface Props {
  children: React.ReactNode
  onValider: () => void
  /** Duree de maintien. 800 ms par defaut : assez pour etre deliberee, assez
   *  court pour ne pas peser quand le geste se repete. */
  dureeMs?: number
  disabled?: boolean
  /** « danger » pour un geste destructeur, « neutre » pour un geste qui engage
   *  sans rien detruire. */
  ton?: 'danger' | 'neutre'
  /** Remplace le libelle pendant le maintien. */
  libelleEnCours?: string
  className?: string
  title?: string
  'aria-label'?: string
  /** Icone seule, dans une liste serree. Les classes de remplissage sont
   *  echangees ici plutot que surchargees par className : Tailwind resout deux
   *  utilitaires concurrents par leur ordre dans la feuille, pas par celui de
   *  la chaine, donc une surcharge ne serait pas fiable. */
  compact?: boolean
}

const TONS = {
  danger: {
    repos:   'border-red-200 bg-red-50 text-red-600 hover:bg-red-100',
    jauge:   'bg-red-500/20',
    liseret: 'bg-red-500',
  },
  neutre: {
    repos:   'border-gray-200 bg-white text-gray-600 hover:border-gray-300',
    jauge:   'bg-ockham-teal/20',
    liseret: 'bg-ockham-teal',
  },
}

export function BoutonPression({
  children, onValider, dureeMs = 800, disabled = false, ton = 'danger',
  libelleEnCours = 'Maintenez…', className = '', title, compact = false, ...reste
}: Props) {
  const [avance, setAvance] = useState(0)
  const [tenu, setTenu] = useState(false)
  const [tropCourt, setTropCourt] = useState(false)
  const image = useRef<number | undefined>(undefined)
  const depart = useRef(0)
  const rappel = useRef(onValider)
  const minuteurIndice = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // La fonction de validation est lue au moment ou elle sert, pas capturee au
  // debut du maintien : un parent qui se re-rend pendant la pression ne doit
  // pas faire appeler une version perimee. L'affectation passe par un effet —
  // ecrire dans une reference pendant le rendu est ce que React interdit.
  useEffect(() => { rappel.current = onValider }, [onValider])

  const arreter = useCallback(() => {
    if (image.current !== undefined) cancelAnimationFrame(image.current)
    image.current = undefined
    depart.current = 0
  }, [])

  // Le nettoyage est indispensable : sans lui, une boucle continue d'appeler
  // setState sur un composant demonte des qu'une ligne disparait de la liste
  // pendant qu'on la maintient.
  useEffect(() => () => {
    if (image.current !== undefined) cancelAnimationFrame(image.current)
    if (minuteurIndice.current) clearTimeout(minuteurIndice.current)
  }, [])

  function commencer() {
    if (disabled || tenu) return
    setTropCourt(false)
    setTenu(true)
    depart.current = 0

    // La boucle est declaree ICI, a chaque pression, et non memorisee au
    // niveau du composant : elle lit donc toujours la duree du moment, et elle
    // n'a pas besoin de se nommer elle-meme depuis sa propre definition.
    //
    // Une boucle d'animation plutot qu'un intervalle fixe : la jauge suit
    // l'horloge de l'ecran. Sur un intervalle, elle saccade des que l'onglet
    // rame — c'est precisement le moment ou l'on doute d'avoir bien appuye.
    const boucle = (horodatage: number) => {
      if (!depart.current) depart.current = horodatage
      const a = Math.min(1, (horodatage - depart.current) / dureeMs)
      setAvance(a)
      if (a >= 1) {
        arreter()
        setTenu(false)
        setAvance(0)
        rappel.current()
        return
      }
      image.current = requestAnimationFrame(boucle)
    }
    image.current = requestAnimationFrame(boucle)
  }

  function lacher() {
    if (!tenu) return
    arreter()
    setTenu(false)
    setAvance(0)
    setTropCourt(true)
    if (minuteurIndice.current) clearTimeout(minuteurIndice.current)
    minuteurIndice.current = setTimeout(() => setTropCourt(false), 1600)
  }

  const t = TONS[ton]

  return (
    <button
      type="button"
      disabled={disabled}
      title={tropCourt && compact ? 'Maintenez pour confirmer' : title}
      onPointerDown={commencer}
      onPointerUp={lacher}
      onPointerLeave={lacher}
      onPointerCancel={lacher}
      onKeyDown={e => {
        if (e.repeat) return
        if (e.key === 'Escape') { lacher(); return }
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); commencer() }
      }}
      onKeyUp={e => {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); lacher() }
      }}
      onBlur={lacher}
      // Dit a voix haute ce que le dessin dit a l'oeil : ce bouton se maintient.
      aria-description="Maintenir pour confirmer"
      className={`relative overflow-hidden inline-flex items-center justify-center gap-1.5 border font-semibold transition-colors select-none touch-none disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
        compact ? 'w-6 h-6 rounded text-[11px]' : 'rounded-lg px-3.5 py-1.5 text-xs'
      } ${t.repos} ${className}`}
      {...reste}
    >
      <span
        aria-hidden
        className={`absolute inset-y-0 left-0 ${t.jauge}`}
        style={{
          width: `${avance * 100}%`,
          // Pendant le maintien la largeur est pilotee image par image : une
          // transition par-dessus ajouterait un retard sur une valeur deja
          // fluide. Au relachement elle reprend, pour le retour.
          transition: tenu ? 'none' : 'width .22s cubic-bezier(.4,0,.2,1)',
        }}
      />
      <span
        aria-hidden
        className={`absolute inset-y-0 w-px ${t.liseret}`}
        style={{ left: `${avance * 100}%`, opacity: tenu ? 1 : 0, transition: tenu ? 'none' : 'opacity .2s ease' }}
      />
      {/* En mode compact le bouton fait 24 px : aucun message n'y tiendrait.
          L'indice passe alors par l'infobulle, portee plus haut. */}
      <span className="relative z-[1] inline-flex items-center gap-1.5">
        {compact ? children : tenu ? libelleEnCours : tropCourt ? 'Maintenez pour confirmer' : children}
      </span>
    </button>
  )
}
