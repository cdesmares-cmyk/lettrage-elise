// Edge Function — Axonaut PDF Import
//
// Complète axonaut_pdf_url pour une liste de factures qui viennent d'être
// importées. Même objectif qu'avant, méthode inverse.
//
// ─── POURQUOI CETTE RÉÉCRITURE, le 2026-12-14 ──────────────────────────────
//
// L'ancienne version interrogeait Axonaut FACTURE PAR FACTURE, via
// ?number=XXX. Un import de 1 500 pièces produisait donc 1 500 appels.
//
// Clément a constaté que seules ~100 factures recevaient leur lien. La cause
// était dans le code :
//
//     if (nbRateLimit > 10) break
//
// Au-delà de dix refus (HTTP 429), la fonction abandonnait. À 20 appels par
// lot, ce seuil tombait au cinquième ou sixième lot — soit une centaine de
// factures. Les 1 400 restantes n'avaient JAMAIS leur lien, et rien ne le
// signalait : un 429 était compté dans nbTraites, donc une facture refusée
// passait pour traitée.
//
// ─── CE QUI CHANGE ─────────────────────────────────────────────────────────
//
// On ne demande plus « cette facture ? » mille fois. On demande les PAGES du
// journal de ventes Axonaut — 500 factures par page — et on recoupe en
// mémoire avec les numéros importés.
//
//     avant   1 500 factures -> 1 500 appels -> Axonaut coupe vers 100
//     apres   1 500 factures ->   3 a 5 appels -> aucun throttling possible
//
// C'est la methode qu'axonaut-sync emploie deja, et c'est pour ça qu'elle
// encaisse 50 000 pièces là où celle-ci calait à 100.
//
// ─── POURQUOI L'ARRÊT ANTICIPÉ DEVIENT UNE BONNE NOUVELLE ──────────────────
//
// Clément a précisé que ses imports sont GROUPÉS PAR PÉRIODE : les factures de
// novembre, puis celles de décembre, jamais un mélange. Les pièces cherchées
// sont donc contiguës chez Axonaut.
//
// La boucle s'arrête dès que le dernier numéro attendu a été trouvé. Sur un
// import de factures récentes, elle lit deux ou trois pages et rend la main.
// Elle ne balaye loin que si la période est ancienne — et même dans ce cas,
// 100 pages valent toujours mieux que 1 500 appels unitaires.
//
// Aucune hypothèse n'est faite sur l'ordre de tri d'Axonaut : on cherche
// jusqu'à trouver, quel que soit l'endroit où ça se trouve.
//
// ─── CE QUI N'EST PLUS COMPTÉ POUR CE QU'IL N'EST PAS ──────────────────────
//
// Trois issues distinctes, là où l'ancienne version en mélangeait deux :
//
//   trouvee      Axonaut a un public_path -> on ecrit
//   sans_pdf     la facture EST chez Axonaut, mais sans public_path
//   introuvable  le numero n'a été vu sur AUCUNE page lue
//
// « introuvable » est la seule qui appelle une suite. Elle est renvoyée
// explicitement, avec de quoi reprendre.
//
// ─── LE MODE SIMULATION ────────────────────────────────────────────────────
//
// `simulation: true` lit Axonaut, recoupe, compte, et N'ÉCRIT RIEN. C'est ce
// qui permet de valider la fonction sur les données réelles d'un client payant
// sans toucher une seule ligne. À utiliser pour le premier essai.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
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

/** Taille d'une page Axonaut. Ce n'est pas un reglage : c'est leur format. */
const PER_PAGE = 500

/**
 * Pages lues en parallele par vague.
 *
 * Trois, et pas vingt. L'ancienne version lancait 20 appels de front et se
 * faisait couper ; ici chaque appel rapporte 500 factures, donc trois suffisent
 * a couvrir 1 500 pieces en une seule vague. Monter plus haut ne ferait que
 * lire des pages dont on n'a pas besoin.
 */
const PAGES_PAR_VAGUE = 3

/** Pause entre deux vagues. Sans objet quand une seule vague suffit. */
const PAUSE_VAGUE_MS = 400

/**
 * Plafond de pages par execution, pour ne pas depasser le temps alloue a une
 * Edge Function. 40 pages = 20 000 factures parcourues, ce qui couvre tres
 * largement un import groupe par periode.
 *
 * Si le plafond est atteint sans avoir tout trouve, la fonction ne ment pas :
 * elle renvoie `prochaine_page` et la liste de ce qui manque.
 */
const MAX_PAGES_PAR_EXECUTION = 40

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

type FactureAxonaut = { number?: string; public_path?: string }

/** Lit une page. Ne jette jamais : une erreur reseau devient un statut. */
async function lirePage(apiKey: string, page: number): Promise<
  { ok: true; factures: FactureAxonaut[] } |
  { ok: false; raison: 'timeout' | 'rate_limit' | 'http'; code?: number }
> {
  const controller = new AbortController()
  const timeoutId  = setTimeout(() => controller.abort(), 30_000)
  try {
    const res = await fetch(`${AXONAUT_BASE}/invoices?page=${page}`, {
      // La page voyage DANS L'URL ET DANS UN EN-TETE. C'est ce que fait
      // axonaut-sync depuis des mois, en production : on ne s'en ecarte pas.
      headers: { userApiKey: apiKey, page: String(page) },
      signal: controller.signal,
    })
    clearTimeout(timeoutId)
    if (res.status === 429) return { ok: false, raison: 'rate_limit' }
    if (!res.ok)            return { ok: false, raison: 'http', code: res.status }
    const data = await res.json()
    return { ok: true, factures: Array.isArray(data) ? data as FactureAxonaut[] : [] }
  } catch {
    clearTimeout(timeoutId)
    return { ok: false, raison: 'timeout' }
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  // Auth : CRON_SECRET (tests SQL) ou JWT utilisateur (frontend)
  const cronSecret = req.headers.get('x-cron-secret')
  const authHeader = req.headers.get('Authorization')

  let authenticated = false
  if (CRON_SECRET && cronSecret === CRON_SECRET) {
    authenticated = true
  } else if (authHeader) {
    const { data: { user } } = await supabase.auth.getUser(authHeader.replace('Bearer ', ''))
    if (user) authenticated = true
  }
  if (!authenticated) return json({ error: 'unauthorized' }, 401)

  let body: {
    organisation_id?: string
    numeros_pieces?: string[]
    simulation?: boolean
    page_debut?: number
  }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'invalid json' }, 400)
  }

  const { organisation_id, numeros_pieces, simulation = false } = body
  const pageDebut = Math.max(1, Number(body.page_debut ?? 1))

  if (!organisation_id || !Array.isArray(numeros_pieces) || !numeros_pieces.length)
    return json({ error: 'organisation_id et numeros_pieces requis' }, 400)

  const { data: integ } = await supabase
    .from('integrations')
    .select('api_key')
    .eq('organisation_id', organisation_id)
    .eq('provider', 'axonaut')
    .eq('actif', true)
    .single()

  if (!integ?.api_key) return json({ error: 'Intégration Axonaut non configurée' }, 400)
  const apiKey = integ.api_key as string

  // ── Ce qu'on cherche ──────────────────────────────────────────────────────
  //
  // Un Set, parce qu'on va y piocher une fois par facture lue chez Axonaut —
  // jusqu'a 20 000 fois. Sur un tableau, chaque recherche reparcourrait la
  // liste ; ici c'est immediat.
  //
  // On retire au fur et a mesure : ce qui reste a la fin EST la liste des
  // introuvables, sans calcul supplementaire.
  const attendus = new Set(numeros_pieces.map(n => String(n)))
  const total    = attendus.size

  const updates: { numero_piece: string; pdf_url: string }[] = []
  let nbSansPdf   = 0
  let nbPagesLues = 0
  let nbRateLimit = 0
  let nbErreurApi = 0
  let finDuJournal = false
  let page = pageDebut

  boucle:
  while (attendus.size > 0 && nbPagesLues < MAX_PAGES_PAR_EXECUTION) {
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

      for (const f of r.factures) {
        const numero = f.number ? String(f.number) : ''
        if (!numero || !attendus.has(numero)) continue
        attendus.delete(numero)
        if (f.public_path) updates.push({ numero_piece: numero, pdf_url: String(f.public_path) })
        else               nbSansPdf++
      }

      // Une page incomplete, c'est la derniere : inutile de demander la suite.
      if (r.factures.length < PER_PAGE) { finDuJournal = true; break boucle }
    }

    page += vague.length
    if (attendus.size === 0) break
  }

  // ── Écriture ──────────────────────────────────────────────────────────────
  //
  // En simulation, on s'arrete ici. La fonction a tout lu, tout recoupe, et
  // dit ce qu'elle AURAIT fait — sans qu'une seule ligne bouge en base. C'est
  // ce qui permet de l'essayer sur les donnees d'un client payant.
  let nbEcrits = 0
  if (updates.length && !simulation) {
    const { data: nb, error: rpcErr } = await supabase.rpc('bulk_update_axonaut_pdf', {
      updates: updates,
      org_id:  organisation_id,
    })
    if (rpcErr) {
      console.error('[axonaut-pdf-import] bulk_update_axonaut_pdf:', rpcErr.message)
      nbErreurApi++
    } else {
      nbEcrits = (nb as number) ?? 0
    }
  }

  // ── Compte rendu ──────────────────────────────────────────────────────────
  //
  // `introuvables` est volontairement renvoye en clair, plafonne a 50 pour ne
  // pas rendre la reponse illisible. Les connaitre est ce qui manquait le plus
  // a l'ancienne version : elle abandonnait sans dire QUOI elle abandonnait.
  const introuvables = Array.from(attendus)
  const complet = introuvables.length === 0

  const statut = complet
    ? 'ok'
    : (updates.length > 0 ? 'partiel' : 'erreur')

  const message = [
    simulation ? '[SIMULATION]' : null,
    `${updates.length}/${total} liens trouvés`,
    nbSansPdf          > 0 ? `${nbSansPdf} sans PDF chez Axonaut` : null,
    introuvables.length > 0 ? `${introuvables.length} introuvables` : null,
    nbRateLimit        > 0 ? `${nbRateLimit} pages rate-limitées` : null,
    nbErreurApi        > 0 ? `${nbErreurApi} erreurs API` : null,
    `${nbPagesLues} page(s) lue(s)`,
  ].filter(Boolean).join(' · ')

  await supabase.from('cron_runs').insert({
    fonction:        'axonaut-pdf-import',
    organisation_id,
    statut,
    nb_traite:       simulation ? 0 : nbEcrits,
    message,
  })

  console.log(`[axonaut-pdf-import] org ${organisation_id} : ${message}`)

  return json({
    ok: true,
    simulation,
    nb_demandes:    total,
    nb_trouves:     updates.length,
    nb_ecrits:      nbEcrits,
    nb_sans_pdf:    nbSansPdf,
    nb_introuvables: introuvables.length,
    nb_pages_lues:  nbPagesLues,
    nb_rate_limit:  nbRateLimit,
    nb_erreurs:     nbErreurApi,
    complet,
    fin_du_journal: finDuJournal,
    // De quoi reprendre si le plafond de pages a ete atteint sans tout trouver.
    prochaine_page: complet || finDuJournal ? null : page,
    introuvables:   introuvables.slice(0, 50),
  })
})
