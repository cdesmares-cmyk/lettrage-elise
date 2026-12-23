// La capsule du code client, une fois pour toutes.
//
// POURQUOI UN COMPOSANT POUR SI PEU. La meme donnee etait dessinee de cinq
// facons : capsule teal sur fond clair dans Compte client, texte nu avec un
// chevron au survol dans la liste des relances, texte souligne dans le journal
// du robot, et deux variantes sur navy dans les en-tetes de modals. Cinq
// apparences pour un meme objet, donc cinq choses a reconnaitre la ou il n'y
// en a qu'une — et cinq endroits a corriger a chaque retouche, dont plusieurs
// seraient oublies.
//
// Regle posee par Clement le 2026-12-22 : une structure de ligne identique sur
// des elements identiques. Un composant partage est la seule forme qui
// l'empeche de rediverger.
//
// AUCUNE FLECHE, ET C'EST UN CORRECTIF. Il y en avait une, masquee au repos
// par opacity-0 — mais une fleche transparente OCCUPE QUAND MEME SA PLACE :
// la capsule cliquable etait plus large que la capsule simple, pour un signe
// que personne ne voyait. Le changement de couleur au survol dit deja qu'il
// se passe quelque chose, et il ne coute pas un pixel.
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
  /** Une autre destination que la fiche client, pour les ecrans ou l'on est
   *  DEJA sur la fiche. Dans la vue Factures du compte client, naviguer vers
   *  le client ferait quitter une liste qu'on est en train de parcourir ;
   *  le code y ouvre donc le recap du compte, qui se referme et rend la
   *  liste intacte.
   *
   *  LA CAPSULE NE CHANGE PAS D'APPARENCE POUR AUTANT. Meme forme, meme
   *  survol, meme promesse : « ce code mene quelque part ». Seule la
   *  destination s'adapte a l'ecran — c'est la regle « meme donnee, meme
   *  possibilite », pas « meme donnee, meme page ». */
  onOuvrir?: () => void
  /** « sombre » pour les en-tetes navy des modals, ou le teal clair ne
   *  passerait pas. Meme objet, meme forme, deux fonds. */
  ton?: 'clair' | 'sombre'
  className?: string
}

const FORME = 'inline-flex items-center font-mono text-xs font-bold px-2 py-0.5 rounded whitespace-nowrap'

const TONS = {
  clair: {
    repos: 'text-ockham-teal bg-ockham-teal-muted border border-transparent',
    survol: 'hover:bg-ockham-teal/20 hover:border-ockham-teal/30',
  },
  sombre: {
    repos: 'text-white/50 bg-white/10 border border-white/10',
    survol: 'hover:bg-ockham-teal/20 hover:text-ockham-teal hover:border-ockham-teal/30',
  },
}

export function CodeClient({ code, lien = false, onOuvrir, ton = 'clair', className = '' }: Props) {
  const navigate = useNavigate()
  const t = TONS[ton]

  // Une destination explicite rend la capsule cliquable sans qu'on ait a
  // penser a passer `lien` en plus : fournir l'action EST la demande.
  const cliquable = lien || !!onOuvrir
  if (!cliquable) {
    return <span className={`${FORME} ${t.repos} ${className}`}>{code}</span>
  }

  return (
    <button
      type="button"
      // L'arret de propagation est PORTE ICI, pas chez l'appelant : la capsule
      // vit dans des lignes qui ont leur propre clic, et compter sur chaque
      // appelant pour y penser, c'est accepter qu'un oubli ouvre deux choses
      // a la fois.
      onClick={e => {
        e.stopPropagation()
        if (onOuvrir) onOuvrir()
        else navigate(`/compte-client?client=${encodeURIComponent(code)}`)
      }}
      title={onOuvrir ? 'Voir l\'encours de ce client' : 'Ouvrir la fiche de ce client'}
      className={`${FORME} ${t.repos} ${t.survol} cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ockham-teal ${className}`}
    >
      {code}
    </button>
  )
}
