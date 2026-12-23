import { useMemo } from 'react'
import { CarteKpi } from '../ui/CarteKpi'
import { etatVue, SEUIL_SANS_SUITE_DEFAUT } from '../../hooks/useRelances'
import type { Relance, LettrageRelance } from '../../hooks/useRelances'

function fmtEuros(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} M€`
  if (n >= 10_000) return `${Math.round(n / 1_000)} k€`
  return n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
}

function fmtPct(n: number) {
  return `${Math.round(n)} %`
}

interface Props {
  relances: Relance[]
  filtreOp: string
  chargement?: boolean
  seuilSansSuite?: number
  facturesMapRelances: Map<string, { reste_du: number; montant_ttc: number }>
  lettragesMap: Map<string, LettrageRelance[]>
}

export function BarreKpisRelances({ relances, filtreOp, chargement, seuilSansSuite = SEUIL_SANS_SUITE_DEFAUT, facturesMapRelances, lettragesMap }: Props) {

  const kpis = useMemo(() => {
    const base = relances.filter(r =>
      !r.archivee &&
      r.statut !== 'brouillon' &&
      r.envoyee_le != null &&
      (filtreOp === 'tous' || r.operateur_id === filtreOp)
    )

    // Déduplication par client — on garde la relance la plus récente par code_client
    const parClient = new Map<string, Relance>()
    for (const r of base) {
      const existing = parClient.get(r.code_client)
      if (!existing || r.envoyee_le! > existing.envoyee_le!) parClient.set(r.code_client, r)
    }
    const dedup = [...parClient.values()]

    const soldeCourant = (r: Relance) =>
      (r.factures_ids ?? []).reduce((s, id) => s + (facturesMapRelances.get(id)?.reste_du ?? 0), 0)

    const enCours    = dedup.filter(r => etatVue(r, lettragesMap, seuilSansSuite) === 'en_cours')
    const payees     = dedup.filter(r => etatVue(r, lettragesMap, seuilSansSuite) === 'payee')
    const sansSuite  = dedup.filter(r => etatVue(r, lettragesMap, seuilSansSuite) === 'sans_suite')

    const montantEnCours   = enCours.reduce((s, r) => s + soldeCourant(r), 0)
    const montantSansSuite = sansSuite.reduce((s, r) => s + soldeCourant(r), 0)

    // Montant encaissé = ce qui a été réglé depuis l'envoi (snapshot − reste actuel)
    const montantEncaisse = payees.reduce((s, r) => s + Math.max(0, r.solde_snapshot - soldeCourant(r)), 0)

    // Taux de recouvrement = encaissé / (encaissé + en cours + sans suite)
    const totalMasse = montantEncaisse + montantEnCours + montantSansSuite
    const tauxRecouvrement = totalMasse > 0 ? (montantEncaisse / totalMasse) * 100 : 0

    return { enCours, payees, sansSuite, montantEnCours, montantSansSuite, montantEncaisse, tauxRecouvrement }
  }, [relances, filtreOp, facturesMapRelances, lettragesMap, seuilSansSuite])

  const cls = chargement ? 'opacity-40 pointer-events-none' : ''

  return (
    <div className={`grid grid-cols-3 gap-3 ${cls}`}>

      {/* LE BORD GAUCHE DE 3 PX A DISPARU. C'était le seul endroit de
          l'application où l'accent passait par une arête plutôt que par le
          chiffre, et il rendait ce bandeau reconnaissable entre les trois —
          ce qu'un bandeau de KPI n'a aucune raison d'être. */}
      <CarteKpi
        libelle="En cours"
        ton="teal"
        valeur={fmtEuros(kpis.montantEnCours)}
        sous={`${kpis.enCours.length} client${kpis.enCours.length !== 1 ? 's' : ''}`}
      />

      <CarteKpi
        libelle="Payées"
        ton="vert"
        valeur={fmtEuros(kpis.montantEncaisse)}
        sous={`${kpis.payees.length} client${kpis.payees.length !== 1 ? 's' : ''} · taux recouvrement`}
        coin={
          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded flex-shrink-0" style={{ background: '#D1FAE5', color: '#059669' }}>
            {fmtPct(kpis.tauxRecouvrement)}
          </span>
        }
      />

      <CarteKpi
        libelle="Sans suite"
        ton="cuivre"
        valeur={fmtEuros(kpis.montantSansSuite)}
        sous={`${kpis.sansSuite.length} client${kpis.sansSuite.length !== 1 ? 's' : ''} sans réponse`}
      />

    </div>
  )
}
