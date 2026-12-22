// Barre d'outils partagée — identique sur toutes les vues du module Lettrage
import { IcSearch, IcClock, IcX, IcFlash } from '../Icones'
import type { FiltreStatut } from '../../hooks/useLignesBancaires'
import { OngletsGlissants } from '../ui/OngletsGlissants'

interface Props {
  recherche: string
  onRecherche: (v: string) => void
  filtre: FiltreStatut
  onFiltre: (v: FiltreStatut) => void
  dateDebut: string
  dateFin: string
  onDateDebut: (v: string) => void
  onDateFin: (v: string) => void
  onHistorique: () => void
  nbComptes?: number
  nbSurAffectees?: number
  nbDetections?: number
  onLettrageAuto?: () => void
}

const FILTRES: { val: FiltreStatut; label: string }[] = [
  { val: 'toutes',           label: 'Toutes' },
  { val: 'a_lettrer',        label: 'À lettrer' },
  { val: 'partiel',          label: 'Partielles' },
  { val: 'lettre',           label: 'Lettrées' },
  { val: 'compte',           label: 'Compte' },
  { val: 'autres_virements', label: 'Autres virements perçus' },
  // Onglet ajoute avec la migration 201. Il n'est pas un confort : 'sur_affecte'
  // sort du filtre « A lettrer », donc sans cet onglet une ligne sur-affectee
  // disparaitrait de l'ecran au lieu d'etre corrigee.
  { val: 'sur_affecte',      label: 'Anomalies' },
]

export function ToolbarLettrage({ recherche, onRecherche, filtre, onFiltre, dateDebut, dateFin, onDateDebut, onDateFin, onHistorique, nbComptes, nbSurAffectees, nbDetections, onLettrageAuto }: Props) {
  return (
    <div className="px-4 py-3 border-b border-gray-100 space-y-2">
      {/* Ligne 1 : recherche + période + historique */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-1 min-w-[180px] bg-gray-50 border border-gray-200 rounded-lg px-3 py-1.5">
          <IcSearch size={13} className="text-gray-400 flex-shrink-0" />
          <input
            type="text"
            value={recherche}
            onChange={e => onRecherche(e.target.value)}
            placeholder="Client, libellé, référence…"
            className="text-xs text-gray-700 placeholder-gray-400 outline-none flex-1 bg-transparent min-w-0"
          />
          {recherche && (
            <button onClick={() => onRecherche('')} className="text-gray-300 hover:text-gray-500 flex-shrink-0">
              <IcX size={11} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-shrink-0">
          <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">Du</span>
          <input
            type="date"
            value={dateDebut}
            onChange={e => onDateDebut(e.target.value)}
            className="border border-gray-200 rounded-lg px-2 py-1.5 text-xs text-gray-600 outline-none focus:border-ockham-teal bg-white"
          />
          <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-wide">au</span>
          <input
            type="date"
            value={dateFin}
            onChange={e => onDateFin(e.target.value)}
            className="border border-gray-200 rounded-lg px-2 py-1.5 text-xs text-gray-600 outline-none focus:border-ockham-teal bg-white"
          />
          {(dateDebut || dateFin) && (
            <button
              onClick={() => { onDateDebut(''); onDateFin('') }}
              className="text-gray-400 hover:text-red-400 transition-colors px-1"
              title="Effacer les dates"
            >
              <IcX size={10} />
            </button>
          )}
        </div>

        <button
          onClick={onHistorique}
          className="flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border border-gray-200 text-gray-500 hover:border-ockham-teal hover:text-ockham-teal transition-colors whitespace-nowrap flex-shrink-0"
        >
          <IcClock size={12} className="flex-shrink-0" /> Historique
        </button>
      </div>

      {/* Ligne 2 : filtres + bouton lettrage auto */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        {/* Sept onglets, dont un bien plus long que les autres : en largeurs
            egales la barre ferait 1 300 px. D'ou « repartie », qui laisse a
            chacun sa largeur propre et lui ajoute une part du reste de la
            ligne — l'onde l'accepte sans rien y perdre puisqu'elle mesure
            chaque onglet.

            PAS DE min-w-0 AVEC flex-1. La largeur minimale automatique est ce
            qui PLANCHE la barre a la largeur de ses sept onglets : sans elle,
            une fenetre etroite les ferait deborder du cadre arrondi. Avec
            elle, c'est le bouton « Lettrage auto » qui passe a la ligne grace
            au flex-wrap du parent — la degradation se voit, mais rien ne casse.

            Les deux signes passent par « indicateur » et non par « badge » :
            leurs couleurs portent un sens — orange pour « il y a des lignes de
            compte », rouge pour des anomalies — que le gris neutre du badge
            effacerait. */}
        <OngletsGlissants
          valeur={filtre}
          onChange={onFiltre}
          largeur="repartie"
          taille="large"
          className="flex-1"
          ariaLabel="Filtre des opérations"
          options={FILTRES.map(f => ({
            val: f.val,
            label: f.label,
            indicateur:
              f.val === 'compte' && !!nbComptes && nbComptes > 0
                ? <span className="w-1.5 h-1.5 rounded-full bg-orange-400 flex-shrink-0" />
                : f.val === 'sur_affecte' && !!nbSurAffectees && nbSurAffectees > 0
                ? <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold bg-red-100 text-red-700 flex-shrink-0">{nbSurAffectees}</span>
                : undefined,
          }))}
        />
        {!!nbDetections && nbDetections > 0 && (
          <button
            onClick={onLettrageAuto}
            className="flex items-center gap-1.5 text-xs font-semibold text-white bg-ockham-navy hover:bg-ockham-navy/90 px-3 py-2 rounded-md transition-colors flex-shrink-0"
          >
            <IcFlash size={11} />
            Lettrage auto
            <span className="bg-ockham-teal text-white text-[10px] font-bold px-1.5 py-0.5 rounded">
              {nbDetections}
            </span>
          </button>
        )}
      </div>
    </div>
  )
}
