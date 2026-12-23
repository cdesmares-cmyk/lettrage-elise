// La carte d'indicateur, une fois pour toutes.
//
// ─── POURQUOI UN COMPOSANT POUR UNE BOÎTE BLANCHE ──────────────────────────
//
// Les trois bandeaux de KPI de l'application étaient dessinés trois fois, et
// avaient divergé sur tout ce qui peut diverger. Relevé le 2026-12-23 :
//
//   Compte client   rayon xl · px-5 py-4 ET px-4 py-3 · dégradé ET blanc
//                   · liseré coloré tout autour
//   Relances        rayon xl · px-5 py-4 · blanc · liseré pâle + bord
//                   gauche de 3 px
//   Procédures      rayon xl · px-5 py-5 · blanc · liseré GRIS + bloc
//                   d'accent de 6 px · aucune ombre
//
// Trois marges, trois traitements de l'accent, et Compte client se
// contredisait lui-même d'une carte à l'autre dans la MÊME rangée.
//
// ─── LA FORME ARRÊTÉE AVEC CLÉMENT LE 23/12 ────────────────────────────────
//
// Une seule : fond blanc, rayon xl, ombre légère, px-5 py-4, et un LISERÉ
// COLORÉ TOUT AUTOUR — pas de bord gauche épais, pas de bloc d'accent, pas de
// gris neutre.
//
// LA COULEUR VIT DANS LE CHIFFRE, pas dans la structure. Le liseré ne fait que
// la reprendre en sourdine. C'est ce qui permet d'avoir cinq tons sans avoir
// cinq designs : seules deux valeurs changent d'un ton à l'autre.
//
// La palette, elle, n'a pas bougé : les teintes sont exactement celles qui
// étaient déjà en place dans les trois écrans.
import type { ReactNode } from 'react'

export type TonKpi = 'teal' | 'vert' | 'cuivre' | 'rouge' | 'neutre' | 'eteint'

/** Pour chaque ton : la couleur du chiffre, et son liseré délavé.
 *  Les valeurs sont reprises telles quelles des trois écrans d'origine. */
const TONS: Record<TonKpi, { valeur: string; bord: string }> = {
  teal:   { valeur: '#3BA89F', bord: '#CFEDE9' },
  vert:   { valeur: '#059669', bord: '#D1FAE5' },
  cuivre: { valeur: '#C07840', bord: '#F5E9D8' },
  rouge:  { valeur: '#DC2626', bord: '#FEE2E2' },
  neutre: { valeur: '#111827', bord: '#E5E7EB' },
  // Un indicateur à zéro n'est pas une alerte éteinte, c'est une absence. Le
  // chiffre passe en gris pour ne pas crier une bonne nouvelle qui n'en est
  // pas une — et le liseré reste neutre avec lui.
  eteint: { valeur: '#9CA3AF', bord: '#E5E7EB' },
}

interface Props {
  libelle: string
  valeur: ReactNode
  /** La ligne sous le chiffre. Accepte du balisage : certaines cartes y
   *  comptent des pièces et des avoirs dans la même phrase. */
  sous?: ReactNode
  ton?: TonKpi
  /** Posé en haut à droite, sur la ligne du libellé : la pastille « 72 % » des
   *  relances, ou le témoin de rafraîchissement du compte client. */
  coin?: ReactNode
  /** Posé en bas à droite : un second chiffre, secondaire. Le portefeuille y
   *  met son nombre de factures sous son nombre de clients. */
  extra?: ReactNode
  className?: string
}

export function CarteKpi({ libelle, valeur, sous, ton = 'neutre', coin, extra, className = '' }: Props) {
  const t = TONS[ton]
  return (
    <div
      className={`bg-white rounded-xl px-5 py-4 shadow-sm border relative min-w-0 ${className}`}
      style={{ borderColor: t.bord }}
    >
      <div className="flex items-start justify-between gap-2 mb-2">
        <p className="text-[10px] font-bold uppercase tracking-widest text-gray-400">{libelle}</p>
        {coin}
      </div>
      {/* 26 px : la taille qu'avaient déjà les relances. Compte client montait
          à 28 sur sa carte vedette et descendait à 20 sur les trois autres,
          Procédures était à 30 — un seul chiffre pour tout le monde. */}
      <p className="font-extrabold tabular-nums leading-tight" style={{ fontSize: 26, color: t.valeur }}>
        {valeur}
      </p>
      {sous && <p className="text-[11px] text-gray-400 mt-1.5">{sous}</p>}
      {extra && <div className="absolute bottom-3 right-4 text-right">{extra}</div>}
    </div>
  )
}
