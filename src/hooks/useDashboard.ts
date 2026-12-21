import { useState, useEffect, useMemo } from 'react'
import { supabase } from '../lib/supabase'
import { useAppData } from '../contexts/AppDataContext'
import { useAuth } from '../contexts/AuthContext'
import { useAlertesScore } from './useAlertesScore'
import type { FactureDetail } from '../types/client'

export type PeriodeEncaissement = 'jour' | 'semaine' | 'mois' | 'trimestre' | 'annee'
export type TopNb = 5 | 10 | 15
export type SeuilAnciennete = 3 | 6 | 12 | 18 | 24

export interface TopClient { code: string; nom: string; montant: number }
/** Un portefeuille = l'ensemble des clients rattaches a un utilisateur.
 *  L'identifiant special 'aucun' porte les clients sans commercial. */
export interface Portefeuille { id: string; label: string; nb: number }
export interface CouvertureRelance {
  enRetard: number      // clients du portefeuille ayant au moins une facture echue
  relances: number      // ... dont une relance date de 30 jours ou moins
  enAttente: number     // ... les autres : c'est la liste de travail
}
export interface JourActiviteRelance { date_operation: string; operateur_id: string | null; nb_relances: number; montant: number }
export interface PointActiviteRelance { label: string; nb_relances: number; montant: number }

/** Les quatre canaux de l'activite de recouvrement. Migration 188. */
export type CanalRecouvrement = 'manuel' | 'auto' | 'appel' | 'mail'

export interface JourActiviteRecouvrement {
  date_operation: string
  /** NULL sur les envois du robot : personne ne les a declenches. */
  operateur_id: string | null
  canal: CanalRecouvrement
  nb: number
  montant: number
}

/** Un point du graphique : les quatre canaux empiles, plus la courbe. */
export interface PointActiviteRecouvrement {
  label: string
  manuel: number
  auto: number
  appel: number
  mail: number
  /** manuel + auto. Appel et mail ne portent aucun perimetre de factures. */
  montant: number
}

/** Valeur speciale du filtre operateur : isoler les envois du robot, qui n'ont
 *  pas d'operateur. « Relance Auto » a l'ecran, et pas « Robot ». */
export const FILTRE_AUTO = '__auto__'
export interface TopFacture {
  numero: string; nomClient: string; montant: number
  dateEcheance: string | null; joursRetard: number
}
export interface TrancheAge { label: string; montant: number }
export interface PointEncaissement { label: string; client: number; autres: number }

const _ref = new Date()
_ref.setHours(0, 0, 0, 0)
const TODAY = _ref

function echeanceEff(f: FactureDetail): Date {
  if (f.date_echeance) return new Date(f.date_echeance)
  return new Date(new Date(f.date_emission).getTime() + 15 * 86400000)
}
function nbJoursRetard(f: FactureDetail): number {
  const e = echeanceEff(f)
  return e < TODAY ? Math.floor((TODAY.getTime() - e.getTime()) / 86400000) : 0
}
function estEchu(f: FactureDetail): boolean { return echeanceEff(f) < TODAY }
// Heure locale — évite le décalage UTC qui décale les mois en France (UTC+1/+2)
function isoMois(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function computeTopClients(factures: FactureDetail[], n: number): TopClient[] {
  const map = new Map<string, TopClient>()
  factures.forEach(f => {
    if (f.reste_du <= 0.005) return
    const e = map.get(f.code_client)
    if (e) e.montant += f.reste_du
    else map.set(f.code_client, { code: f.code_client, nom: f.nom_client ?? f.code_client, montant: f.reste_du })
  })
  return [...map.values()].sort((a, b) => b.montant - a.montant).slice(0, n)
}

function computeTopFactures(factures: FactureDetail[], nb: number): TopFacture[] {
  return factures
    .filter(f => f.reste_du > 0.005)
    .sort((a, b) => b.reste_du - a.reste_du)
    .slice(0, nb)
    .map(f => ({
      numero: f.numero_piece,
      nomClient: f.nom_client ?? f.code_client,
      montant: f.reste_du,
      dateEcheance: f.date_echeance,
      joursRetard: nbJoursRetard(f),
    }))
}

function computeBalanceAgee(factures: FactureDetail[]): TrancheAge[] {
  const sums = [0, 0, 0, 0, 0]
  factures.forEach(f => {
    if (f.reste_du <= 0.005) return
    if (!estEchu(f)) { sums[0] += f.reste_du; return }
    const jr = nbJoursRetard(f)
    if (jr <= 30) sums[1] += f.reste_du
    else if (jr <= 60) sums[2] += f.reste_du
    else if (jr <= 90) sums[3] += f.reste_du
    else sums[4] += f.reste_du
  })
  return [
    { label: 'Non échu', montant: sums[0] },
    { label: '1 – 30j', montant: sums[1] },
    { label: '31 – 60j', montant: sums[2] },
    { label: '61 – 90j', montant: sums[3] },
    { label: '+90j', montant: sums[4] },
  ]
}

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

interface Bucket { label: string; start: string; end: string }

/**
 * Les tranches de temps d'un graphique de periode.
 *
 * Partagee par les encaissements et leur decomposition par anciennete : deux
 * graphiques affiches l'un sous l'autre doivent avoir exactement les memes
 * barres, aux memes dates, avec les memes libelles.
 */
function estWeekend(d: Date): boolean {
  const j = d.getDay()
  return j === 0 || j === 6
}

/** Le jour ouvre qui precede d, strictement. */
function jourOuvrePrecedent(d: Date): Date {
  const p = new Date(d)
  do { p.setDate(p.getDate() - 1) } while (estWeekend(p))
  return p
}

/**
 * Combien de crans en arriere on peut aller sans sortir des donnees chargees.
 *
 * Les RPC ramenent 24 mois. Au-dela, les barres seraient vides et on croirait
 * a une panne plutot qu'a une absence de donnees. Chaque periode a donc sa
 * propre borne, exprimee dans son unite.
 */
export const DECALAGE_MAX: Record<PeriodeEncaissement, number> = {
  jour:      720,
  semaine:   100,
  mois:       23,
  trimestre:   7,
  annee:       1,
}

/**
 * @param decalage nombre de crans vers le passe, dans l'unite de la periode.
 *        0 = la fenetre se termine aujourd'hui. En vue « 7 jours », 3 recule
 *        de trois jours ; en vue « 12 mois », de trois mois.
 */
function construireBuckets(periode: PeriodeEncaissement, joursOuvresSeuls = false, decalage = 0): Bucket[] {
  const buckets: Bucket[] = []

  // On decale la date de REFERENCE, et toute la construction qui suit en
  // decoule. Decaler chaque tranche une par une aurait demande de toucher les
  // cinq branches, et l'une aurait fini par diverger.
  const now = new Date(TODAY)
  if (decalage > 0) {
    if      (periode === 'jour')      now.setDate(now.getDate() - decalage)
    else if (periode === 'semaine')   now.setDate(now.getDate() - decalage * 7)
    else if (periode === 'mois')      now.setMonth(now.getMonth() - decalage)
    else if (periode === 'trimestre') now.setMonth(now.getMonth() - decalage * 3)
    else                              now.setFullYear(now.getFullYear() - decalage)
  }

  if (periode === 'jour') {
    if (joursOuvresSeuls) {
      // Les sept derniers jours OUVRES. Sans ca, deux barres sur sept sont
      // systematiquement vides : aucune operation bancaire le week-end.
      //
      // RIEN N'EST PERDU, et c'est le point delicat. Chaque barre couvre depuis
      // le lendemain du jour ouvre precedent : le lundi porte donc samedi,
      // dimanche et lundi. Se contenter de masquer samedi et dimanche ferait
      // disparaitre du graphique tout encaissement date d'un week-end — les
      // dates de valeur bancaires en produisent — et le total ne tomberait plus
      // juste.
      const ouvres: Date[] = []
      const curseur = new Date(now)
      while (ouvres.length < 7) {
        if (!estWeekend(curseur)) ouvres.push(new Date(curseur))
        curseur.setDate(curseur.getDate() - 1)
      }
      for (const jour of ouvres.reverse()) {
        const debut = jourOuvrePrecedent(jour)
        debut.setDate(debut.getDate() + 1)
        buckets.push({
          label: jour.toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit' }),
          start: isoDate(debut),
          end:   isoDate(jour),
        })
      }
    } else {
      for (let i = 6; i >= 0; i--) {
        const d = new Date(now); d.setDate(d.getDate() - i)
        buckets.push({ label: d.toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit' }), start: isoDate(d), end: isoDate(d) })
      }
    }
  } else if (periode === 'semaine') {
    for (let i = 11; i >= 0; i--) {
      const end = new Date(now); end.setDate(end.getDate() - i * 7)
      const start = new Date(end); start.setDate(start.getDate() - 6)
      buckets.push({ label: `S ${start.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })}`, start: isoDate(start), end: isoDate(end) })
    }
  } else if (periode === 'mois') {
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      const endD = new Date(now.getFullYear(), now.getMonth() - i + 1, 0)
      buckets.push({ label: d.toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' }), start: isoDate(d), end: isoDate(endD) })
    }
  } else if (periode === 'trimestre') {
    const cQ = Math.floor(now.getMonth() / 3)
    for (let i = 3; i >= 0; i--) {
      let qIdx = cQ - i; let yr = now.getFullYear()
      while (qIdx < 0) { qIdx += 4; yr-- }
      const startD = new Date(yr, qIdx * 3, 1)
      const endD = new Date(yr, qIdx * 3 + 3, 0)
      buckets.push({ label: `T${qIdx + 1} ${yr}`, start: isoDate(startD), end: isoDate(endD) })
    }
  } else {
    for (let i = 1; i >= 0; i--) {
      const yr = now.getFullYear() - i
      buckets.push({ label: String(yr), start: `${yr}-01-01`, end: `${yr}-12-31` })
    }
  }

  return buckets
}

function computeEncaissements(
  raw: { date_operation: string; montant: number; montant_autres: number }[],
  periode: PeriodeEncaissement,
  joursOuvresSeuls: boolean,
  decalage: number,
): PointEncaissement[] {
  return construireBuckets(periode, joursOuvresSeuls, decalage).map(b => {
    const slice = raw.filter(l => l.date_operation >= b.start && l.date_operation <= b.end)
    return {
      label:  b.label,
      client: slice.reduce((s, l) => s + l.montant, 0),
      // montant_autres : credits bancaires non rattaches a un client — aides
      // publiques, remboursements. Le ?? 0 protege le cas ou la fonction SQL
      // n'a pas encore ete mise a jour en base.
      autres: slice.reduce((s, l) => s + (l.montant_autres ?? 0), 0),
    }
  })
}

/** Une journee d'encaissements, decomposee par anciennete de la facture payee. */
export interface JourEncaissementAge {
  date_operation: string
  non_echue: number
  j1_30: number
  j31_60: number
  j61_90: number
  j90_plus: number
}

/** Un point du graphique : les cinq tranches sur une periode. */
export interface PointEncaissementAge {
  label: string
  nonEchue: number
  j1_30: number
  j31_60: number
  j61_90: number
  j90_plus: number
}

function computeEncaissementsParAge(
  raw: JourEncaissementAge[],
  periode: PeriodeEncaissement,
  joursOuvresSeuls: boolean,
  decalage: number,
): PointEncaissementAge[] {
  return construireBuckets(periode, joursOuvresSeuls, decalage).map(b => {
    const slice = raw.filter(l => l.date_operation >= b.start && l.date_operation <= b.end)
    const somme = (cle: keyof Omit<JourEncaissementAge, 'date_operation'>) =>
      // Number() et non la valeur brute : Postgres renvoie les numeric sous
      // forme de chaines via PostgREST, et une addition de chaines concatene.
      slice.reduce((s, l) => s + Number(l[cle] ?? 0), 0)
    return {
      label:    b.label,
      nonEchue: somme('non_echue'),
      j1_30:    somme('j1_30'),
      j31_60:   somme('j31_60'),
      j61_90:   somme('j61_90'),
      j90_plus: somme('j90_plus'),
    }
  })
}

function computeActiviteRecouvrement(
  raw: JourActiviteRecouvrement[],
  periode: PeriodeEncaissement,
  // Chaine vide = tous les canaux et tous les operateurs. FILTRE_AUTO isole
  // les envois du robot. Sinon, un identifiant d'utilisateur.
  //
  // Filtrer sur une personne exclut mecaniquement la barre Auto, dont
  // operateur_id est NULL. C'est voulu : le robot n'est pas quelqu'un.
  operateurId: string,
  // Canaux masques par les boutons de categorie. Filtrage cote navigateur,
  // sur des donnees deja chargees : aucun aller-retour reseau.
  canauxMasques: CanalRecouvrement[],
  decalage: number,
  joursOuvresSeuls: boolean,
): PointActiviteRecouvrement[] {
  return construireBuckets(periode, joursOuvresSeuls, decalage).map(b => {
    const lignes = raw.filter(l => {
      if (l.date_operation < b.start || l.date_operation > b.end) return false
      if (canauxMasques.includes(l.canal)) return false
      if (operateurId === FILTRE_AUTO) return l.canal === 'auto'
      if (operateurId) return l.operateur_id === operateurId
      return true
    })
    const nb = (canal: CanalRecouvrement) =>
      lignes.filter(l => l.canal === canal).reduce((s, l) => s + Number(l.nb ?? 0), 0)
    return {
      label:   b.label,
      manuel:  nb('manuel'),
      auto:    nb('auto'),
      appel:   nb('appel'),
      mail:    nb('mail'),
      // Number() : PostgREST renvoie les numeric en chaines de caracteres, et
      // une addition de chaines concatene au lieu d'additionner.
      montant: lignes.reduce((s, l) => s + Number(l.montant ?? 0), 0),
    }
  })
}

function computeActiviteRelances(
  raw: JourActiviteRelance[],
  periode: PeriodeEncaissement,
  // Chaine vide = tous les operateurs. Le filtrage se fait ici, sur des donnees
  // deja chargees : changer d'operateur ne declenche aucune requete.
  operateurId: string,
  joursOuvresSeuls: boolean,
): PointActiviteRelance[] {
  // Meme decoupage du temps que les deux graphiques d encaissements : trois
  // graphiques sur la meme page doivent avoir les memes barres aux memes dates.
  const buckets = construireBuckets(periode, joursOuvresSeuls)

  const lignes = operateurId ? raw.filter(l => l.operateur_id === operateurId) : raw

  return buckets.map(b => {
    const slice = lignes.filter(l => l.date_operation >= b.start && l.date_operation <= b.end)
    return {
      label:       b.label,
      nb_relances: slice.reduce((s, l) => s + Number(l.nb_relances), 0),
      montant:     slice.reduce((s, l) => s + Number(l.montant), 0),
    }
  })
}

export function useDashboard() {
  const { facturesActives, clients, moisMaxBrut, ca12Mois, ca12MoisPrec, membresOrg } = useAppData()
  // utilisateur.id est l identifiant Supabase, egal a utilisateurs.id
  // (regle d acces : auth.uid() = id). profil ne le porte pas.
  const { utilisateur } = useAuth()
  const { alertes } = useAlertesScore()
  void ca12MoisPrec // conserve pour le bandeau "hors dernier mois" des autres KPI
  const [exclureDernierMois, setExclureDernierMois] = useState(false)
  const [topNbClients, setTopNbClients] = useState<TopNb>(10)
  const [topNbFactures, setTopNbFactures] = useState<TopNb>(10)
  const [periodeEncaissement, setPeriodeEncaissement] = useState<PeriodeEncaissement>('semaine')
  // Actif par defaut : deux barres vides sur sept, c'est une vue a 71 % utile.
  // N'a d'effet qu'en vue « 7 jours » — sur les autres periodes, les week-ends
  // sont DANS les tranches et les exclure ferait perdre des encaissements.
  const [joursOuvresSeuls, setJoursOuvresSeuls] = useState(true)
  // Stocke AVEC sa periode, comme pour l'activite : changer de periode remet la
  // fenetre sur aujourd'hui, puisque « 30 crans » exprimes en jours n'ont aucun
  // sens en vue annuelle.
  const [decalageEnc, setDecalageEnc] = useState<{ periode: PeriodeEncaissement; crans: number }>(
    { periode: 'semaine', crans: 0 }
  )
  const [seuilAnciennete, setSeuilAnciennete] = useState<SeuilAnciennete>(18)
  const [encaissementsRaw, setEncaissementsRaw] = useState<{ date_operation: string; montant: number; montant_autres: number }[]>([])
  const [encaissementsAgeRaw, setEncaissementsAgeRaw] = useState<JourEncaissementAge[]>([])
  const [activiteRelancesRaw, setActiviteRelancesRaw] = useState<JourActiviteRelance[]>([])
  const [periodeActiviteRelances, setPeriodeActiviteRelances] = useState<PeriodeEncaissement>('mois')
  const [filtreOperateur, setFiltreOperateur] = useState<string>('')
  const [canauxMasques, setCanauxMasques] = useState<CanalRecouvrement[]>([])
  // Actif par defaut, comme sur les encaissements : deux barres vides sur sept
  // font une vue utile a 71 %. N'a d'effet qu'en vue « 7 jours ».
  const [joursOuvresActivite, setJoursOuvresActivite] = useState(true)
  // Crans vers le passe. 0 = la fenetre se termine aujourd'hui.
  const [decalageActivite, setDecalageActivite] = useState<{ periode: PeriodeEncaissement; crans: number }>(
    { periode: 'mois', crans: 0 }
  )
  const [activiteRecouvrementRaw, setActiviteRecouvrementRaw] = useState<JourActiviteRecouvrement[]>([])
  const [chargement, setChargement] = useState(true)

  // Encaissements clients agrégés par jour sur 24 mois via RPC
  // Source : lettrages (annule=false, hors 471) joints à la date bancaire réelle
  useEffect(() => {
    const il24Mois = new Date(TODAY); il24Mois.setFullYear(il24Mois.getFullYear() - 2)
    supabase.rpc('get_encaissements_clients' as never, { p_date_debut: il24Mois.toISOString().slice(0, 10) } as never)
      .then(({ data }) => {
        if (data) setEncaissementsRaw(data as { date_operation: string; montant: number; montant_autres: number }[])
        setChargement(false)
      })
  }, [])

  // Activite de recouvrement sur ses quatre canaux. Migration 188.
  //
  // Le tableau reste vide tant que la migration n'est pas executee : le
  // graphique retombe alors sur l'ancienne source, qui n'a pas bouge.
  useEffect(() => {
    const il24Mois = new Date(TODAY); il24Mois.setFullYear(il24Mois.getFullYear() - 2)
    supabase.rpc('get_activite_recouvrement' as never, { p_date_debut: il24Mois.toISOString().slice(0, 10) } as never)
      .then(({ data }) => { if (data) setActiviteRecouvrementRaw(data as JourActiviteRecouvrement[]) })
  }, [])

  // Encaissements decomposes par anciennete de la facture payee, meme source
  // et meme perimetre que ci-dessus : la somme des cinq tranches egale le
  // montant client. Migration 187.
  //
  // Le tableau reste vide tant que la migration n'est pas executee : le
  // graphique ne s'affiche alors pas, plutot que d'afficher des barres a zero.
  useEffect(() => {
    const il24Mois = new Date(TODAY); il24Mois.setFullYear(il24Mois.getFullYear() - 2)
    supabase.rpc('get_encaissements_par_anciennete' as never, { p_date_debut: il24Mois.toISOString().slice(0, 10) } as never)
      .then(({ data }) => { if (data) setEncaissementsAgeRaw(data as JourEncaissementAge[]) })
  }, [])

  // Activité recouvrement : données journalières sur 2 ans — agrégation période côté client
  useEffect(() => {
    const il24Mois = new Date(TODAY); il24Mois.setFullYear(il24Mois.getFullYear() - 2)
    supabase.rpc('get_activite_relances' as never, { p_date_debut: il24Mois.toISOString().slice(0, 10) } as never)
      .then(({ data }) => { if (data) setActiviteRelancesRaw(data as JourActiviteRelance[]) })
  }, [])

  const factures = useMemo(
    () => facturesActives.filter(f => !f.numero_piece.startsWith('411_') && !f.est_avoir),
    [facturesActives]
  )

  // moisMax = vrai mois le plus récent en BDD, mis à jour à chaque import
  const moisMax = moisMaxBrut

  // M-1 et N-1 par rapport à moisMax
  const moisRefYear = moisMax ? parseInt(moisMax.slice(0, 4)) : TODAY.getFullYear()
  const moisRefMonth = moisMax ? parseInt(moisMax.slice(5, 7)) : TODAY.getMonth() + 1
  const moisPrecDate = new Date(moisRefYear, moisRefMonth - 2, 1)
  const moisAnPrecDate = new Date(moisRefYear - 1, moisRefMonth - 1, 1)
  const moisPrecStr = isoMois(moisPrecDate)
  const moisAnPrecStr = isoMois(moisAnPrecDate)

  // Toggle ON → exclut moisMax des données (mois potentiellement incomplet)
  const facsFiltrees = useMemo(
    () => exclureDernierMois ? factures.filter(f => (f.date_emission?.slice(0, 7) ?? '') < moisMax) : factures,
    [factures, exclureDernierMois, moisMax]
  )

  const impayeesEchues = useMemo(() => facsFiltrees.filter(f => f.reste_du > 0.005 && estEchu(f)), [facsFiltrees])
  const nbImpayeesEchues = impayeesEchues.length
  const nbClientsEchus = useMemo(() => new Set(impayeesEchues.map(f => f.code_client)).size, [impayeesEchues])

  const encoursCourant = useMemo(
    () => facsFiltrees.filter(f => f.reste_du > 0.005).reduce((s, f) => s + f.reste_du, 0),
    [facsFiltrees]
  )

  // L'ancien encours12Mois a ete retire : il ne retenait que les factures
  // emises dans les 12 derniers mois, laissant hors du DSO toutes les creances
  // plus anciennes — jusqu'a quatre ans dans les donnees reelles. C'etait
  // l'inverse de ce qu'on attend d'un indicateur de recouvrement, et cela
  // sous-estimait le DSO de pres de 20 %.

  // ── DSO, lecture comptable ──────────────────────────────────────────────
  // Solde par client, puis somme des seuls soldes DEBITEURS.
  //
  // Un bilan ne compense jamais un client debiteur avec un client crediteur :
  // les creances vont a l'actif, les avances recues au passif. En revanche un
  // avoir chez Dupont s'impute bien sur les factures de Dupont. On compense
  // donc DANS chaque client, jamais ENTRE clients.
  //
  // On part de facturesActives et non de factures : il faut les avoirs et les
  // pseudo-pieces 411 pour que la compensation ait un sens.
  //
  // Aucun filtre d'age : une creance de quatre ans pese autant qu'une creance
  // du mois. C'est tout l'interet de l'indicateur. L'ancienne version ne
  // retenait que 12 mois d'emission et sous-estimait le DSO de 20 %.
  const soldesParClient = useMemo(() => {
    const m = new Map<string, number>()
    for (const f of facturesActives) {
      if (Math.abs(f.reste_du) <= 0.005) continue
      m.set(f.code_client, (m.get(f.code_client) ?? 0) + f.reste_du)
    }
    return m
  }, [facturesActives])

  const creancesClients = useMemo(() => {
    let s = 0
    for (const v of soldesParClient.values()) if (v > 0) s += v
    return s
  }, [soldesParClient])

  const nbClientsDebiteurs = useMemo(() => {
    let n = 0
    for (const v of soldesParClient.values()) if (v > 0) n++
    return n
  }, [soldesParClient])

  // Periode du denominateur, pour l'encart d'audit. Fenetre de 12 mois se
  // terminant au mois de reference inclus.
  const dsoPeriode = useMemo(() => {
    if (!moisMax) return ''
    const yr = parseInt(moisMax.slice(0, 4)), mo = parseInt(moisMax.slice(5, 7))
    const fmt = (d: Date) => d.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' })
    return fmt(new Date(yr, mo - 12, 1)) + ' → ' + fmt(new Date(yr, mo - 1, 1))
  }, [moisMax])

  // Le bouton "exclure le dernier mois" ne s'applique plus au DSO : il decalait
  // la fenetre d'un mois, ce qui retirait du numerateur le mois le plus recent
  // — presque entierement impaye — et y ajoutait celui d'il y a un an, presque
  // entierement regle. Le DSO baissait mecaniquement. Le bouton garde ses
  // autres effets, sur les factures echues et l'encours.
  const dsoRoulant = ca12Mois > 0 ? creancesClients / ca12Mois * 365 : null

  const montantMoisPrec = useMemo(
    () => factures.filter(f => f.reste_du > 0.005 && f.date_emission?.slice(0, 7) === moisPrecStr).reduce((s, f) => s + f.reste_du, 0),
    [factures, moisPrecStr]
  )
  const montantAnPrec = useMemo(
    () => factures.filter(f => f.reste_du > 0.005 && f.date_emission?.slice(0, 7) === moisAnPrecStr).reduce((s, f) => s + f.reste_du, 0),
    [factures, moisAnPrecStr]
  )
  const montantSeuilMois = useMemo(() => {
    const dateRef = new Date(TODAY.getFullYear(), TODAY.getMonth() - seuilAnciennete, 1)
    return factures.filter(f => f.reste_du > 0.005 && f.date_emission && new Date(f.date_emission) < dateRef).reduce((s, f) => s + f.reste_du, 0)
  }, [factures, seuilAnciennete])

  // ── Portefeuilles commerciaux ──────────────────────────────────────────────
  //
  // Le cadrage s'applique au SEUL bloc d'analyse, pas a la page. Les tuiles du
  // haut restent globales — le DSO notamment, dont le denominateur (le chiffre
  // d'affaires sur 12 mois) n'existe qu'une fois par organisation. Un selecteur
  // en haut de page laisserait croire que tout suit, et un chiffre global pose
  // au milieu de chiffres cadres finit toujours par etre lu de travers.
  const PF_AUCUN = 'aucun'

  // Les titulaires de portefeuille possibles. Hisse hors des deux useMemo qui
  // s'en servent : le compteur et la liste doivent appliquer la meme regle,
  // sinon « Non attribues » annonce un nombre que sa liste ne contient pas.
  const idsMembresActifs = useMemo(() => new Set(membresOrg.map(m => m.id)), [membresOrg])

  const portefeuilles = useMemo<Portefeuille[]>(() => {
    // membresOrg ne contient plus que les comptes actifs (migration 221).
    // Un client dont le commercial a ete desactive n'a donc plus de
    // portefeuille d'accueil : sans ce rattrapage il sortirait de TOUS les
    // portefeuilles sans sortir du total, et personne ne le verrait plus.
    // Il rejoint « Non attribues », qui est deja decrit ici comme un sujet de
    // travail et non comme un residu — c'est exactement ce qu'il est devenu.
    // UN CLIENT PEUT COMPTER DANS DEUX PORTEFEUILLES : celui de son
    // commercial et celui de son responsable relance. C'est le but meme du
    // champ — le Credit Manager n'avait aucun portefeuille avant, il retombait
    // sur la vue globale. La somme des portefeuilles depasse donc le nombre de
    // clients, et c'est normal : ce sont deux lectures du meme perimetre, pas
    // une repartition.
    const parId = new Map<string, number>()
    let sansTitulaire = 0
    for (const c of clients) {
      const commercial  = c.commercial_id && idsMembresActifs.has(c.commercial_id) ? c.commercial_id : null
      const responsable = c.responsable_relance_id && idsMembresActifs.has(c.responsable_relance_id) ? c.responsable_relance_id : null
      if (commercial)  parId.set(commercial,  (parId.get(commercial)  ?? 0) + 1)
      // Le meme titulaire dans les deux roles ne compte qu'une fois.
      if (responsable && responsable !== commercial) parId.set(responsable, (parId.get(responsable) ?? 0) + 1)
      if (!commercial && !responsable) sansTitulaire++
    }
    const liste: Portefeuille[] = membresOrg
      .filter(m => parId.has(m.id))
      .map(m => ({
        id: m.id,
        label: m.prenom ? `${m.prenom} ${m.nom}` : m.nom,
        nb: parId.get(m.id) ?? 0,
      }))
      .sort((a, b) => b.nb - a.nb)
    // « Non attribues » se place apres les vrais portefeuilles : c'est un sujet
    // de travail, pas un residu qu'on releguerait en fin de liste.
    if (sansTitulaire > 0) liste.push({ id: PF_AUCUN, label: 'Non attribués', nb: sansTitulaire })
    return liste
  }, [clients, membresOrg, idsMembresActifs])

  // Par defaut, chacun ouvre sur SON portefeuille. Sans ce reglage, la
  // fonctionnalite reste un filtre qu'on pense a utiliser ; avec lui, elle
  // devient le tableau de bord de la personne.
  //
  // Le defaut est DEDUIT, pas pose par un effet : null = « je n'ai pas encore
  // choisi », et la chaine vide = « j'ai choisi tout le portefeuille ». Les deux
  // se distinguent, donc un clic sur « Tout le portefeuille » tient, meme si les
  // clients arrivent apres. Un useEffect qui appelle setState ici reglerait le
  // filtre pendant le rendu suivant : deuxieme passe, et le choix de
  // l'utilisateur ecrase au prochain chargement.
  const [choixPortefeuille, setFiltrePortefeuille] = useState<string | null>(null)
  const filtrePortefeuille =
    choixPortefeuille ??
    (utilisateur?.id && portefeuilles.some(p => p.id === utilisateur.id) ? utilisateur.id : '')

  const codesPortefeuille = useMemo(() => {
    if (!filtrePortefeuille) return null
    const codes = new Set<string>()
    for (const c of clients) {
      // Meme regle que pour les compteurs ci-dessus, sinon le portefeuille
      // « Non attribues » afficherait un nombre que sa liste ne contient pas.
      const commercial  = c.commercial_id && idsMembresActifs.has(c.commercial_id) ? c.commercial_id : null
      const responsable = c.responsable_relance_id && idsMembresActifs.has(c.responsable_relance_id) ? c.responsable_relance_id : null
      const retenu = (!commercial && !responsable)
        ? filtrePortefeuille === PF_AUCUN
        : filtrePortefeuille === commercial || filtrePortefeuille === responsable
      if (retenu) codes.add(c.code_dso)
    }
    return codes
  }, [clients, filtrePortefeuille, idsMembresActifs])

  const facsAnalyse = useMemo(
    () => codesPortefeuille ? facsFiltrees.filter(f => codesPortefeuille.has(f.code_client)) : facsFiltrees,
    [facsFiltrees, codesPortefeuille]
  )

  const resumePortefeuille = useMemo(() => {
    const ouvertes = facsAnalyse.filter(f => f.reste_du > 0.005)
    return {
      encours:  ouvertes.reduce((s, f) => s + f.reste_du, 0),
      clients:  codesPortefeuille ? codesPortefeuille.size : new Set(clients.map(c => c.code_dso)).size,
      factures: ouvertes.length,
    }
  }, [facsAnalyse, codesPortefeuille, clients])

  // Couverture de relance. Denominateur volontaire : les clients EN RETARD.
  // Relancer un client qui n'est pas echu n'a aucun sens, et l'inclure
  // fabriquerait un taux decourageant et faux.
  const couvertureRelance = useMemo<CouvertureRelance>(() => {
    const concernes = alertes.filter(a => !codesPortefeuille || codesPortefeuille.has(a.code_client))
    const relances = concernes.filter(
      a => a.jours_derniere_relance !== null && a.jours_derniere_relance <= 30
    ).length
    return { enRetard: concernes.length, relances, enAttente: concernes.length - relances }
  }, [alertes, codesPortefeuille])

  const topClients = useMemo(() => computeTopClients(facsAnalyse, topNbClients), [facsAnalyse, topNbClients])
  const topFactures = useMemo(() => computeTopFactures(facsAnalyse, topNbFactures), [facsAnalyse, topNbFactures])
  const balanceAgee = useMemo(() => computeBalanceAgee(facsAnalyse), [facsAnalyse])
  const decalageEncaissement = decalageEnc.periode === periodeEncaissement ? decalageEnc.crans : 0

  function reculerEncaissement() {
    setDecalageEnc({
      periode: periodeEncaissement,
      crans: Math.min(decalageEncaissement + 1, DECALAGE_MAX[periodeEncaissement]),
    })
  }
  function avancerEncaissement() {
    setDecalageEnc({ periode: periodeEncaissement, crans: Math.max(decalageEncaissement - 1, 0) })
  }
  function revenirAAujourdhuiEncaissement() {
    setDecalageEnc({ periode: periodeEncaissement, crans: 0 })
  }

  const pointsEncaissement   = useMemo(() => computeEncaissements(encaissementsRaw, periodeEncaissement, joursOuvresSeuls, decalageEncaissement), [encaissementsRaw, periodeEncaissement, joursOuvresSeuls, decalageEncaissement])
  // Le meme selecteur de periode pilote les deux graphiques : ils se lisent
  // l'un sous l'autre, ils doivent bouger ensemble.
  const pointsEncaissementAge = useMemo(() => computeEncaissementsParAge(encaissementsAgeRaw, periodeEncaissement, joursOuvresSeuls, decalageEncaissement), [encaissementsAgeRaw, periodeEncaissement, joursOuvresSeuls, decalageEncaissement])
  // On ne propose que les operateurs qui ont REELLEMENT relance : une liste de
  // tous les membres afficherait des noms sans aucune donnee derriere.
  // Un operateur parti de l'organisation disparait de la liste, mais ses
  // relances restent comptees dans "Tous les operateurs".
  const operateursActivite = useMemo(() => {
    // La liste se construit sur la source a QUATRE canaux : un operateur qui
    // n'a passe que des appels doit apparaitre, meme sans relance manuelle.
    const source = activiteRecouvrementRaw.length
      ? activiteRecouvrementRaw.map(l => l.operateur_id)
      : activiteRelancesRaw.map(l => l.operateur_id)
    const ids = new Set(source.filter(Boolean))
    const personnes = membresOrg
      .filter(m => ids.has(m.id))
      .map(m => ({ id: m.id, label: m.prenom ? `${m.prenom} ${m.nom}` : m.nom }))
      .sort((a, b) => a.label.localeCompare(b.label, 'fr'))
    // Le robot n'a pas d'operateur : sans cette entree, aucun moyen d'isoler
    // ce qu'il a envoye.
    const aDesEnvoisAuto = activiteRecouvrementRaw.some(l => l.canal === 'auto')
    return aDesEnvoisAuto
      ? [...personnes, { id: FILTRE_AUTO, label: 'Relance Auto' }]
      : personnes
  }, [activiteRecouvrementRaw, activiteRelancesRaw, membresOrg])

  const pointsActiviteRelances = useMemo(
    () => computeActiviteRelances(activiteRelancesRaw, periodeActiviteRelances, filtreOperateur, joursOuvresActivite),
    [activiteRelancesRaw, periodeActiviteRelances, filtreOperateur, joursOuvresActivite]
  )

  // Le decalage est stocke AVEC la periode a laquelle il se rapporte. Changer
  // de periode le remet donc a zero tout seul : « 30 crans » exprimes en jours
  // n'ont aucun sens une fois passe en vue annuelle. Derive plutot que remis a
  // zero dans un effet, qui aurait affiche une fenetre absurde le temps d'un
  // rendu avant de se corriger.
  const decalage = decalageActivite.periode === periodeActiviteRelances ? decalageActivite.crans : 0

  const pointsActiviteRecouvrement = useMemo(
    () => computeActiviteRecouvrement(activiteRecouvrementRaw, periodeActiviteRelances, filtreOperateur, canauxMasques, decalage, joursOuvresActivite),
    [activiteRecouvrementRaw, periodeActiviteRelances, filtreOperateur, canauxMasques, decalage, joursOuvresActivite]
  )

  function reculer() {
    setDecalageActivite({
      periode: periodeActiviteRelances,
      crans: Math.min(decalage + 1, DECALAGE_MAX[periodeActiviteRelances]),
    })
  }
  function avancer() {
    setDecalageActivite({ periode: periodeActiviteRelances, crans: Math.max(decalage - 1, 0) })
  }
  function revenirAAujourdhui() {
    setDecalageActivite({ periode: periodeActiviteRelances, crans: 0 })
  }

  // Tant que la migration 188 n'est pas passee, la source a quatre canaux est
  // vide : le graphique doit retomber sur l'ancienne plutot que d'afficher une
  // page blanche.
  const activiteSurQuatreCanaux = activiteRecouvrementRaw.length > 0

  // Y a-t-il de l'activite, toutes periodes et tous operateurs confondus ?
  // Sert a decider de l'affichage du bloc. Il ne faut surtout pas se baser sur
  // pointsActiviteRelances : un filtre operateur qui ne renvoie rien ferait
  // disparaitre le bloc, donc le selecteur, donc le moyen de revenir en
  // arriere. Un controle ne doit jamais dependre de ce qu'il controle.
  const aDesRelances = activiteRelancesRaw.length > 0

  const moisExclusLabel = moisMax
    ? new Date(moisMax + '-01').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })
    : ''

  return {
    nbImpayeesEchues, nbClientsEchus, dsoRoulant,
    exclureDernierMois, setExclureDernierMois, moisExclusLabel,
    montantMoisPrec, montantAnPrec,
    montantSeuilMois, seuilAnciennete, setSeuilAnciennete,
    libelleMoisPrec: moisPrecDate.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }),
    libelleMoisAnPrec: moisAnPrecDate.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }),
    topClients, topNbClients, setTopNbClients,
    topFactures, topNbFactures, setTopNbFactures, balanceAgee,
    portefeuilles, filtrePortefeuille, setFiltrePortefeuille,
    resumePortefeuille, couvertureRelance,
    pointsEncaissement, periodeEncaissement, setPeriodeEncaissement,
    pointsEncaissementAge, joursOuvresSeuls, setJoursOuvresSeuls,
    decalageEncaissement, reculerEncaissement, avancerEncaissement,
    revenirAAujourdhuiEncaissement,
    decalageMaxEncaissement: DECALAGE_MAX[periodeEncaissement],
    pointsActiviteRelances, periodeActiviteRelances, setPeriodeActiviteRelances,
    operateursActivite, filtreOperateur, setFiltreOperateur, aDesRelances,
    pointsActiviteRecouvrement, activiteSurQuatreCanaux,
    canauxMasques, setCanauxMasques,
    decalage, reculer, avancer, revenirAAujourdhui,
    decalageMax: DECALAGE_MAX[periodeActiviteRelances],
    joursOuvresActivite, setJoursOuvresActivite,
    encoursCourant, chargement,
    creancesClients, nbClientsDebiteurs, dsoPeriode, ca12Mois,
    factures, clients,
  }
}
