// La capsule du code client, une fois pour toutes.
//
// POURQUOI UN COMPOSANT POUR SI PEU. La meme donnee etait dessinee de trois
// facons selon l'ecran : capsule teal sur fond clair dans Compte client, texte
// nu avec un chevron au survol dans la liste des relances, texte souligne dans
// le journal du robot. Trois apparences pour un meme objet, donc trois choses
// a reconnaitre la ou il n'y en a qu'une — et trois endroits a corriger a
// chaque retouche, dont au moins un serait oublie.
//
// Regle posee par Clement le 2026-12-22 : une structure de ligne identique sur
// des elements identiques. Un composant partage est la seule forme qui
// l'empeche de rediverger.
//
// AVEC OU SANS LIEN, SELON CE QUE FAIT DEJA LA LIGNE. Dans Compte client, la
// ligne entiere deplie les factures du client : le code n'y est qu'un
// marqueur, et le rendre cliquable ouvrirait une page sur laquelle on est
// deja. Dans les listes de relances, la ligne ouvre la relance — le code est
// alors le seul chemin vers la fiche, et il mene.
import { useNavigate } from 'react-router-dom'

interface Props {
  code: string
  /** Rend la capsule cliquable vers la fiche du client. A laisser faux quand
   *  la ligne qui la porte mene deja a ce client. */
  lien?: boolean
  className?: string
}

const CAPSULE = 'inline-flex items-center gap-1 font-mono text-xs font-bold text-ockham-teal bg-ockham-teal-muted px-2 py-0.5 rounded whitespace-nowrap'

export function CodeClient({ code, lien = false, className = '' }: Props) {
  const navigate = useNavigate()

  if (!lien) {
    return <span className={`${CAPSULE} ${className}`}>{code}</span>
  }

  return (
    <button
      type="button"
      // L'arret de propagation est PORTE ICI, pas chez l'appelant : la capsule
      // vit dans des lignes qui ont leur propre clic, et compter sur chaque
      // appelant pour y penser, c'est accepter qu'un oubli ouvre deux choses
      // a la fois.
      onClick={e => { e.stopPropagation(); navigate(`/compte-client?client=${encodeURIComponent(code)}`) }}
      title="Ouvrir la fiche de ce client"
      className={`${CAPSULE} group cursor-pointer transition-colors hover:bg-ockham-teal/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ockham-teal ${className}`}
    >
      {code}
      {/* Un indice de 9 px : toute la capsule clique, la fleche ne fait que
          le dire. En faire la cible donnerait quelque chose d'invisable. */}
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"
           className="opacity-0 transition-opacity group-hover:opacity-100">
        <line x1="7" y1="17" x2="17" y2="7" /><polyline points="7 7 17 7 17 17" />
      </svg>
    </button>
  )
}
