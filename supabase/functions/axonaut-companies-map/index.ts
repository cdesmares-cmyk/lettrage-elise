// Edge Function — Axonaut Companies Map
//
// Remplit la table axonaut_entreprises en parcourant les fiches entreprises
// d'Axonaut. C'est le LOT 1 du projet de synchro des factures : sans cette
// correspondance, une facture Axonaut ne sait pas à quel client elle appartient.
//
// ─── CE QU'ELLE FAIT, EN UNE PHRASE ────────────────────────────────────────
//
// Pour chaque fiche entreprise Axonaut : son `internal_id` EST le code client
// Ockham. On enregistre donc le lien entre l'identifiant interne de la fiche —
// la seule chose qu'une facture porte — et ce code.
//
//     Axonaut   id = 54071566, internal_id = "93004"
//     Ockham    code_dso = "93004"
//
// ─── POURQUOI UNE TABLE ET PAS UNE COLONNE ─────────────────────────────────
//
// Première version de cette fonction, le 2026-12-14 : elle écrivait dans
// `clients.axonaut_company_id`, une colonne, donc UN identifiant par client.
// La simulation a démenti l'hypothèse avant toute écriture :
//
//     code 87905  VALOREMA             -> 5 fiches Axonaut
//     code 84662  BOULANGER            -> 4 fiches
//     code 84517  GIE GAM - BNPP1CAPP  -> 4 fiches
//
// Axonaut crée des doublons. Avec une colonne, on n'en retient qu'une, et une
// facture émise sous une autre fiche ne retrouve plus son client. La migration
// 214 a remplacé la colonne par une table : N fiches par client, aucune
// hypothèse à faire.
//
// ─── POURQUOI internal_id ET PAS LE CHAMP PERSONNALISÉ ─────────────────────
//
// Mesuré sur 500 entreprises réelles :
//
//     internal_id                 500/500 renseigné, toujours 5 chiffres
//     custom_fields["N° Client"]  473/500, jamais en désaccord
//
// Le champ personnalisé est une copie incomplète du champ natif. Les écarts
// restent signalés, jamais arbitrés en silence : les deux relevés en
// simulation venaient de fiches classées « prospect », dont une avec le SIRET
// « 11111111111111 ».
//
// ─── CE QU'ELLE N'EXCLUT PAS ───────────────────────────────────────────────
//
// Toute fiche portant un code exploitable est enregistrée, MÊME si aucun client
// Ockham ne porte ce code, et même si Axonaut la classe en prospect. Ces lignes
// sont la liste des clients à créer lors de la synchro des factures : les
// filtrer ici reviendrait à découvrir le problème facture par facture.
//
// Seul `internal_id = "0"` est écarté — une valeur par défaut, pas un code. La
// contrainte de la migration 214 le refuse de toute façon.
//
// ─── LE MODE SIMULATION ────────────────────────────────────────────────────
//
// `simulation: true` lit Axonaut, recoupe, compte, et N'ÉCRIT RIEN. C'est ce
// qui a permis de voir le problème des doublons avant qu'il n'atteigne la base.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON_KEY     = Deno.env.get('SUPABASE_ANON_KEY')!
const CRON_SECRET  = Deno.env.get('CRON_SECRET') ?? ''

const AXONAUT_BASE = 'https://axonaut.com/api/v2'

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

/** Taille d'une page Axonaut — leur format, pas un reglage. Verifie le 14/12. */
const PER_PAGE = 500

/**
 * Pages lues par vague, et pause entre deux vagues.
 *
 * Axonaut est protege par DataDome, un service anti-robot : il ne compte pas
 * les requetes par minute, il juge si le comportement ressemble a celui d'une
 * machine. C'est lui qui coupait l'ancien import des PDF a la centieme facture.
 *
 * Volontairement lent, donc. Le parcours complet des 5 686 entreprises a tenu
 * en 12 pages et zero refus avec ces reglages.
 */
const PAGES_PAR_VAGUE = 2
const PAUSE_VAGUE_MS  = 1000

/**
 * Plafond par execution, pour tenir dans le temps alloue a une Edge Function.
 * 20 pages = 10 000 entreprises, soit deux fois ce qu'il faut aujourd'hui.
 * Au-dela, la fonction rend `prochaine_page` et on la rappelle.
 */
const MAX_PAGES_PAR_EXECUTION = 20

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

type Entreprise = {
  id?: number
  name?: string
  internal_id?: string | number | null
  siret?: string | null
  is_customer?: boolean
  custom_fields?: Record<string, unknown>
}

type Ligne = {
  company_id: number
  code_dso: string
  nom: string | null
  siret: string | null
  est_client: boolean | null
}

/** Lit une page d'entreprises. Ne jette jamais : une erreur devient un statut. */
async function lirePage(apiKey: string, page: number): Promise<
  { ok: true; entreprises: Entreprise[] } |
  { ok: false; raison: 'timeout' | 'rate_limit' | 'http'; code?: number }
> {
  const controller = new AbortController()
  const timeoutId  = setTimeout(() => controller.abort(), 30_000)
  try {
    const res = await fetch(`${AXONAUT_BASE}/companies?page=${page}`, {
      // La page voyage dans l'URL ET dans un en-tete : c'est ce que fait
      // axonaut-sync en production depuis des mois.
      headers: { userApiKey: apiKey, page: String(page) },
      signal: controller.signal,
    })
    clearTimeout(timeoutId)
    if (res.status === 429) return { ok: false, raison: 'rate_limit' }
    if (!res.ok)            return { ok: false, raison: 'http', code: res.status }
    const data = await res.json()
    return { ok: true, entreprises: Array.isArray(data) ? data as Entreprise[] : [] }
  } catch {
    clearTimeout(timeoutId)
    return { ok: false, raison: 'timeout' }
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  const cronSecret = req.headers.get('x-cron-secret')
  const authHeader = req.headers.get('Authorization')

  const parMachine = Boolean(CRON_SECRET) && cronSecret === CRON_SECRET
  if (!parMachine && !authHeader) return json({ error: 'unauthorized' }, 401)

  let body: { organisation_id?: string; simulation?: boolean; page_debut?: number }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'invalid json' }, 400)
  }

  const { organisation_id, simulation = false } = body
  const pageDebut = Math.max(1, Number(body.page_debut ?? 1))
  if (!organisation_id) return json({ error: 'organisation_id requis' }, 400)

  // ── D'où vient la clé, et pourquoi ça décide de l'isolation ───────────────
  //
  //   PAR MACHINE (x-cron-secret)
  //     Aucun utilisateur derriere la requete. La cle de service lit
  //     l'integration de l'organisation demandee. Le secret EST l'autorisation.
  //
  //   PAR UTILISATEUR (Authorization)
  //     La lecture passe par SON jeton, donc sous les regles d'isolation. S'il
  //     n'appartient pas a l'organisation demandee, la policy de `integrations`
  //     ne lui rend rien et la fonction s'arrete ici.
  //
  // La premiere version de ce fichier verifiait seulement qu'un utilisateur
  // etait connecte, puis lisait avec la cle de service : n'importe quel compte
  // authentifie pouvait declencher un remplissage dans n'importe quelle
  // organisation. axonaut-sync fait la lecture sous le jeton utilisateur depuis
  // le debut — c'est son motif qui est repris ici.
  const lecteur = parMachine
    ? supabase
    : createClient(SUPABASE_URL, ANON_KEY, {
        global: { headers: { Authorization: authHeader! } },
      })

  const { data: integ, error: integErr } = await lecteur
    .from('integrations')
    .select('api_key')
    .eq('organisation_id', organisation_id)
    .eq('provider', 'axonaut')
    .eq('actif', true)
    .single()

  if (integErr || !integ?.api_key)
    return json({
      error: 'Intégration Axonaut introuvable, inactive, ou hors de votre périmètre',
    }, 400)
  const apiKey = integ.api_key as string

  // ── Les codes clients déjà connus d'Ockham ────────────────────────────────
  //
  // Ils ne servent PAS à filtrer : toute fiche exploitable est enregistrée, y
  // compris celles sans client correspondant. Ils servent au compte rendu, pour
  // savoir d'un coup d'oeil si le rattachement a du sens — un `nb_avec_client`
  // proche de zéro dirait que les codes ne suivent pas la même convention.
  //
  // PostgREST tronque a 1 000 lignes par requete : on pagine, sinon un client
  // au-dela du millieme passerait pour inexistant dans le compte rendu.
  const codesConnus = new Set<string>()
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('clients')
      .select('code_dso')
      .eq('organisation_id', organisation_id)
      .range(from, from + 999)
    if (error) return json({ error: `Lecture des clients : ${error.message}` }, 400)
    const lot = (data ?? []) as { code_dso: string }[]
    for (const c of lot) codesConnus.add(String(c.code_dso))
    if (lot.length < 1000) break
  }

  // ── Parcours des entreprises ──────────────────────────────────────────────
  const lignes: Ligne[] = []
  let nbEntreprisesLues = 0
  let nbSansCode        = 0   // fiche sans internal_id exploitable, « 0 » compris
  let nbAvecClient      = 0   // code present dans Ockham
  let nbSansClient      = 0   // code absent d'Ockham -> client a creer
  let nbPagesLues       = 0
  let nbRateLimit       = 0
  let nbErreurApi       = 0
  let finDuJournal      = false
  let page              = pageDebut

  // Plusieurs fiches pour un meme code : c'est le fait qui a motive la table.
  // On le mesure pour pouvoir le montrer.
  const fichesParCode = new Map<string, number>()

  // Ecart entre internal_id et le champ personnalise : signale, jamais arbitre.
  const ecartsChampPerso: { company_id: number; internal_id: string; n_client: string }[] = []

  boucle:
  while (nbPagesLues < MAX_PAGES_PAR_EXECUTION) {
    if (nbPagesLues > 0) await sleep(PAUSE_VAGUE_MS)

    const vague = Array.from(
      { length: Math.min(PAGES_PAR_VAGUE, MAX_PAGES_PAR_EXECUTION - nbPagesLues) },
      (_, i) => page + i
    )
    const resultats = await Promise.all(vague.map(p => lirePage(apiKey, p)))

    for (const r of resultats) {
      nbPagesLues++
      if (!r.ok) {
        if (r.raison === 'rate_limit') nbRateLimit++
        else nbErreurApi++
        continue
      }

      for (const e of r.entreprises) {
        nbEntreprisesLues++
        const companyId = Number(e.id)
        const code = e.internal_id === null || e.internal_id === undefined
          ? '' : String(e.internal_id).trim()

        // « 0 » n'est pas un code client mais une valeur par defaut.
        if (!companyId || !code || code === '0') { nbSansCode++; continue }

        // Controle de coherence, sans consequence sur l'enregistrement.
        const nClient = e.custom_fields?.['N° Client']
        if (nClient !== undefined && nClient !== null && String(nClient).trim() !== ''
            && String(nClient).trim() !== code && ecartsChampPerso.length < 25) {
          ecartsChampPerso.push({ company_id: companyId, internal_id: code, n_client: String(nClient) })
        }

        fichesParCode.set(code, (fichesParCode.get(code) ?? 0) + 1)
        if (codesConnus.has(code)) nbAvecClient++
        else                       nbSansClient++

        lignes.push({
          company_id: companyId,
          code_dso:   code,
          nom:        e.name ?? null,
          siret:      e.siret ?? null,
          est_client: typeof e.is_customer === 'boolean' ? e.is_customer : null,
        })
      }

      // Une page incomplete, c'est la derniere.
      if (r.entreprises.length < PER_PAGE) { finDuJournal = true; break boucle }
    }

    page += vague.length
  }

  // ── Écriture ──────────────────────────────────────────────────────────────
  let nbEcrits = 0
  if (lignes.length && !simulation) {
    // Par lots : un jsonb de plusieurs milliers d'entrees en une seule requete
    // ferait une charge inutilement lourde.
    for (let i = 0; i < lignes.length; i += 500) {
      const lot = lignes.slice(i, i + 500)
      const { data: nb, error } = await supabase.rpc('bulk_upsert_axonaut_entreprises', {
        entreprises: lot,
        org_id:      organisation_id,
      })
      if (error) {
        console.error('[axonaut-companies-map] bulk_upsert_axonaut_entreprises:', error.message)
        nbErreurApi++
        break
      }
      nbEcrits += (nb as number) ?? 0
    }
  }

  const codesMultiFiches = [...fichesParCode.entries()].filter(([, n]) => n > 1)

  const message = [
    simulation ? '[SIMULATION]' : null,
    `${simulation ? lignes.length : nbEcrits} fiche(s) enregistrée(s)`,
    `${nbAvecClient} avec client Ockham`,
    nbSansClient       > 0 ? `${nbSansClient} sans client (à créer)` : null,
    nbSansCode         > 0 ? `${nbSansCode} sans code exploitable` : null,
    codesMultiFiches.length > 0 ? `${codesMultiFiches.length} code(s) en doublon chez Axonaut` : null,
    ecartsChampPerso.length > 0 ? `${ecartsChampPerso.length} écart(s) avec « N° Client »` : null,
    nbRateLimit        > 0 ? `${nbRateLimit} page(s) rate-limitée(s)` : null,
    nbErreurApi        > 0 ? `${nbErreurApi} erreur(s)` : null,
    `${nbEntreprisesLues} entreprises lues sur ${nbPagesLues} page(s)`,
  ].filter(Boolean).join(' · ')

  await supabase.from('cron_runs').insert({
    fonction:        'axonaut-companies-map',
    organisation_id,
    statut:          nbErreurApi > 0 || nbRateLimit > 0 ? 'partiel' : 'ok',
    nb_traite:       simulation ? 0 : nbEcrits,
    message,
  })

  console.log(`[axonaut-companies-map] org ${organisation_id} : ${message}`)

  return json({
    ok: true,
    simulation,
    nb_fiches:           lignes.length,
    nb_ecrits:           nbEcrits,
    nb_avec_client:      nbAvecClient,
    nb_sans_client:      nbSansClient,
    nb_sans_code:        nbSansCode,
    nb_codes_en_doublon: codesMultiFiches.length,
    nb_entreprises_lues: nbEntreprisesLues,
    nb_pages_lues:       nbPagesLues,
    nb_rate_limit:       nbRateLimit,
    nb_erreurs:          nbErreurApi,
    fin_du_journal:      finDuJournal,
    // Non nul tant qu'il reste des pages : la fonction est faite pour etre
    // rappelee jusqu'a ce que ce champ passe a null.
    prochaine_page:      finDuJournal ? null : page,
    // Les codes portes par plusieurs fiches, les plus charges d'abord.
    doublons:            codesMultiFiches.sort((a, b) => b[1] - a[1]).slice(0, 15)
                           .map(([code, n]) => ({ code_dso: code, nb_fiches: n })),
    apercu:              lignes.slice(0, 15),
    ecarts_champ_perso:  ecartsChampPerso,
  })
})
