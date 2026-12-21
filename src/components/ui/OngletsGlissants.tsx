// Un groupe d'onglets dont le fond VOYAGE d'un onglet a l'autre.
//
// POURQUOI UN SEUL ELEMENT MOBILE. Le fond actif etait jusqu'ici peint sur le
// bouton selectionne : au changement, un fond disparaissait et un autre
// apparaissait ailleurs. Deux elements differents n'ont rien a animer entre
// eux. Ici le fond est un element unique, pose en absolu : il garde son
// identite pendant tout le trajet, donc il peut se deplacer.
//
// SES DEUX BORDS NE PARTENT PAS ENSEMBLE. Le bord avant s'elance, le bord
// arriere reste accroche a l'onglet qu'on quitte pendant 90 ms : la pilule
// s'etire entre les deux, puis se retracte sur sa cible. C'est ce decalage,
// et lui seul, qui fait lire un deplacement plutot qu'un saut.
//
// LES BORDS BOUGENT EN left/right, PAS EN transform. Un scaleX etirerait
// aussi les angles arrondis et la pilule se deformerait au lieu de s'allonger.
// C'est une propriete de mise en page, donc plus couteuse qu'une composition —
// sur quatre onglets cela ne se mesure pas, et la contrepartie visuelle vaut
// largement le prix.
//
// RIEN ICI NE PEUT BLOQUER. Le clic change la valeur immediatement ; la pilule
// ne fait que suivre. Si l'animation ne part pas — mouvement reduit, navigateur
// ancien — l'onglet est quand meme selectionne, au meme instant.
import { useState, type ReactNode } from 'react'

export interface OptionOnglet<T extends string> {
  val: T
  label: string
  icon?: ReactNode
  /** Infobulle facultative, pour un libelle qui ne dit pas tout. */
  title?: string
}

interface Props<T extends string> {
  options: OptionOnglet<T>[]
  valeur: T
  onChange: (v: T) => void
  /** « compacte » pour une barre secondaire, dans une barre d'outils chargee. */
  taille?: 'normale' | 'compacte'
  className?: string
  /** Lu par les lecteurs d'ecran a la place d'un titre visible. */
  ariaLabel?: string
}

export function OngletsGlissants<T extends string>({
  options, valeur, onChange, taille = 'normale', className = '', ariaLabel,
}: Props<T>) {
  const index = options.findIndex(o => o.val === valeur)
  // Le sens decide quel bord mene et quel bord traine. Sans lui, la pilule
  // s'etirerait toujours du meme cote et, une fois sur deux, sa traine
  // partirait AVANT sa tete : elle se comprimerait au lieu de s'allonger.
  //
  // Il est pose AU CLIC, dans la meme fournee que le changement de valeur, et
  // non deduit d'une reference comparee pendant le rendu : lire une reference
  // en cours de rendu est justement ce que React interdit, parce que le
  // resultat depend alors du nombre de rendus et non de ce que l'utilisateur
  // a fait.
  const [versLaDroite, setVersLaDroite] = useState(true)

  // Aucune option, ou une valeur hors liste : on ne dessine pas de pilule
  // fantome. Les boutons restent utilisables, c'est le seul point qui compte.
  if (options.length === 0) return null
  const n = options.length
  const piluleVisible = index >= 0

  const compacte = taille === 'compacte'
  // Le bord qui MENE sort vite et freine ; celui qui TRAINE attend 90 ms puis
  // rattrape. La traine finit donc apres la tete : la pilule arrive, puis se
  // referme sur elle-meme.
  const mene = '.3s cubic-bezier(.22,.9,.3,1)'
  const traine = '.3s cubic-bezier(.4,0,.25,1) .09s'
  const transition = versLaDroite
    ? `right ${mene}, left ${traine}`
    : `left ${mene}, right ${traine}`

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      // UNE GRILLE, ET NON UN FLEX — la pilule en depend entierement.
      //
      // En flex, `flex: 1 1 0` ne donne PAS des colonnes egales : `min-width`
      // vaut `auto`, donc l'onglet le plus large est plancheé a la largeur de
      // son texte pendant que les autres recoivent un quart du conteneur. La
      // pilule, elle, fait exactement un quart — d'ou le decalage, et le
      // libelle « Comptes client » qui depassait de son fond.
      //
      // `grid-auto-columns: 1fr` dans une grille a largeur automatique donne
      // a TOUTES les colonnes la taille de la plus large. La pilule retombe
      // alors pile sur l'onglet actif, sans la moindre mesure au pixel.
      //
      // 1fr et non minmax(0, 1fr) : l'utilitaire Tailwind auto-cols-fr produit
      // le second, qui autorise une colonne a passer SOUS la largeur de son
      // texte — le libelle serait alors rogne. D'ou le style en clair.
      style={{ gridAutoFlow: 'column', gridAutoColumns: '1fr' }}
      className={`relative inline-grid bg-white border border-gray-200 rounded-lg p-1 gap-0 ${className}`}
    >
      {piluleVisible && (
        <span
          aria-hidden
          className="absolute rounded-md bg-ockham-teal pointer-events-none"
          style={{
            top: 4,
            bottom: 4,
            left: `calc(4px + (100% - 8px) * ${index / n})`,
            right: `calc(4px + (100% - 8px) * ${(n - 1 - index) / n})`,
            transition,
          }}
        />
      )}
      {options.map((o, i) => {
        const actif = o.val === valeur
        return (
          <button
            key={o.val}
            type="button"
            onClick={() => { setVersLaDroite(i >= index); onChange(o.val) }}
            title={o.title}
            aria-pressed={actif}
            className={`relative z-[1] flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-semibold transition-colors cursor-pointer ${
              compacte ? 'px-2.5 py-1.5 text-[11px]' : 'px-4 py-1.5 text-xs'
            } ${actif ? 'text-white' : 'text-gray-500 hover:text-gray-700'}`}
          >
            {o.icon}
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
