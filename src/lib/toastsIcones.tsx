// Les toasts qui portent une icône — et qui n'ont pas le droit d'en porter
// une en caractère.
//
// ─── POURQUOI UN FICHIER POUR TROIS FONCTIONS ──────────────────────────────
//
// `toast(message, { icon: 'ℹ️' })` est trop facile à écrire. L'émoji passe la
// relecture, s'affiche à peu près, et personne ne le reprend — jusqu'à ce
// qu'on le voie sur un autre poste, rendu dans une autre fonte, décalé d'un
// pixel et d'une couleur qui n'est pas celle du texte.
//
// Huit appels portaient un caractère au 2026-12-23, dont un que je venais
// d'ajouter. La règle posée par Clément — QUE DES SVG, JAMAIS D'ÉMOTICÔNE —
// ne tiendra que si la bonne version est plus courte à écrire que la
// mauvaise. D'où ces trois fonctions : `toastInfo('…')` est plus rapide à
// taper que `toast('…', { icon: 'ℹ️' })`.
//
// Elles ne remplacent pas `toast.success` ni `toast.error`, qui dessinent déjà
// leurs propres marques en SVG.
import toast from 'react-hot-toast'
import { IcInfo, IcWarning, IcEdit } from '../components/Icones'

/** Une information neutre : rien à faire, on signale. */
export function toastInfo(message: string) {
  return toast(message, { icon: <IcInfo size={16} className="text-ockham-teal flex-shrink-0" /> })
}

/** Un refus ou une limite atteinte — plus fort qu'une information, moins
 *  qu'une erreur, qui a déjà `toast.error`. */
export function toastAttention(message: string) {
  return toast(message, { icon: <IcWarning size={16} className="text-amber-500 flex-shrink-0" /> })
}

/** Un travail en cours qu'on protège : une saisie qu'on refuse de jeter. */
export function toastEdition(message: string) {
  return toast(message, { icon: <IcEdit size={16} className="text-ockham-teal flex-shrink-0" /> })
}
