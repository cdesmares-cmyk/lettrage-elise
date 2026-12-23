import type { KpisCompteClient } from '../../types/client'
import { IcLoader } from '../Icones'
import { CarteKpi } from '../ui/CarteKpi'

function fmt(n: number) {
  return n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'
}

interface Props { kpis: KpisCompteClient; chargement: boolean; rafraichissement?: boolean }

export function BarreKpis({ kpis, chargement, rafraichissement = false }: Props) {
  const cls = chargement ? 'opacity-40 pointer-events-none' : ''
  const encoursNet = kpis.encoursSommeNette
  const avoirs     = kpis.encoursTotalAvoirs

  return (
    <div className={`grid gap-3 mb-5 ${cls}`} style={{ gridTemplateColumns: '1.6fr 1fr 1fr 1fr' }}>

      {/* LE DÉGRADÉ ET LE DISQUE DÉCORATIF ONT DISPARU, ainsi que l'écart de
          marge entre cette carte et les trois suivantes. C'est ce bandeau qui
          se contredisait le plus : px-5 py-4 sur fond dégradé ici, px-4 py-3
          sur fond blanc juste à côté, pour des objets de même nature.
          La carte reste la première et la plus large — la grille s'en charge
          avec son 1.6fr, c'est une affaire de place, pas de décoration. */}
      <CarteKpi
        libelle="Encours Net"
        ton="teal"
        valeur={fmt(encoursNet)}
        sous={avoirs > 0 ? `dont ${fmt(avoirs)} de débits déduits` : 'aucun débit client'}
        coin={
          <span className={`text-ockham-teal/50 transition-opacity duration-300 flex-shrink-0 ${rafraichissement ? 'opacity-100' : 'opacity-0'}`}>
            <IcLoader size={11} className="animate-spin" />
          </span>
        }
      />

      <CarteKpi
        libelle="Factures en attente"
        ton="rouge"
        valeur={fmt(kpis.encoursTotalTtc)}
        sous={<>
          {kpis.nbFacturesAttente} pièce{kpis.nbFacturesAttente > 1 ? 's' : ''} · restant dû &gt; 0
          {kpis.nbAvoirsCredits > 0 && ` · dont ${kpis.nbAvoirsCredits} avoir${kpis.nbAvoirsCredits > 1 ? 's' : ''}`}
        </>}
      />

      <CarteKpi
        libelle="Avoirs non soldés"
        ton="vert"
        valeur={fmt(avoirs)}
        sous="à déduire de l'encours"
      />

      {/* Le second chiffre en bas à droite est du CONTENU, pas une variante de
          forme : cette carte porte deux grandeurs là où les autres en portent
          une. D'où le passage par `extra` plutôt qu'un balisage à part. */}
      <CarteKpi
        libelle="Portefeuille"
        ton="neutre"
        valeur={kpis.nbClientsActifs}
        sous={<span className="font-semibold uppercase tracking-wide text-[10px]">clients actifs</span>}
        extra={<>
          <p className="text-base font-extrabold tabular-nums text-gray-400">{kpis.nbFacturesAttente}</p>
          <p className="text-[10px] font-semibold text-gray-300 uppercase tracking-wide">factures</p>
        </>}
      />

    </div>
  )
}
