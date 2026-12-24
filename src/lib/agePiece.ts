// L'AGE D'UNE PIECE S'ARRETE LE JOUR OU ELLE EST REGLEE.
//
// Avant, l'ecran affichait toujours `aujourd'hui − date_emission`. Pour une
// facture encore due c'est juste ; pour une facture soldee, le nombre montait
// indefiniment — une piece payee en 2024 affichait 785 jours, et en afficherait
// 1 150 l'an prochain. Pire, le badge passe au rouge au-dela de 90 jours :
// des factures payees depuis longtemps criaient au milieu de celles qui
// attendent vraiment.
//
// Trois etats, et non deux :
//   due                     -> age vivant, depuis l'emission
//   soldee, date connue     -> delai de reglement, fige
//   soldee, date inconnue   -> RIEN. La piece a ete reglee hors Ockham, on
//                              ignore quand ; un nombre serait invente.
export interface AgePiece { jours: number | null; fige: boolean }

export function agePiece(f: {
  date_emission: string | null
  reste_du: number
  date_reglement?: string | null
}): AgePiece {
  if (!f.date_emission) return { jours: null, fige: false }
  const solde = Math.abs(f.reste_du) <= 0.005
  if (solde && !f.date_reglement) return { jours: null, fige: false }
  const fin = solde && f.date_reglement ? new Date(f.date_reglement) : new Date()
  const debut = new Date(f.date_emission)
  if (Number.isNaN(fin.getTime()) || Number.isNaN(debut.getTime())) return { jours: null, fige: false }

  const jours = Math.floor((fin.getTime() - debut.getTime()) / 86_400_000)

  // UN DELAI NEGATIF N'EST PAS RAMENE A ZERO, IL EST TU.
  //
  // Mesure du 2026-12-24 sur SAS MELEZE : 238 factures portent une date de
  // reglement ANTERIEURE a leur emission, jusqu'a 286 jours avant. Des
  // lettrages antidates, ou une date d'emission corrigee apres coup par la
  // synchro Axonaut.
  //
  // Les clamper a zero afficherait « 0j » — « reglee le jour meme », une
  // affirmation nette et fausse. Le tiret dit « on ne sait pas », ce qui est
  // exactement l'etat de la donnee.
  if (jours < 0) return { jours: null, fige: false }

  return { jours, fige: solde }
}

// UN DELAI FIGE NE S'ALARME PAS. Les seuils ambre et rouge disent « cette
// creance traine » : sur une facture payee, ils crieraient pour une situation
// close. Le delai reste lisible, en gris.
export function badgeAge(a: AgePiece): string {
  if (a.fige) return 'bg-slate-100 text-slate-500'
  if (a.jours === null || a.jours <= 60) return 'bg-gray-100 text-gray-500'
  if (a.jours <= 90) return 'bg-amber-100 text-amber-700'
  return 'bg-red-100 text-red-700'
}
