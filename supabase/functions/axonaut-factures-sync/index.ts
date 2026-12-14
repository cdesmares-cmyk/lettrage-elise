// Edge Function — Axonaut Factures Sync
//
// LOT 3 : elle écrit — mais seulement si on le lui demande.
//
// `simulation` vaut true PAR DÉFAUT, à l'inverse des autres fonctions de ce
// projet. Un appel mal formé, un paramètre oublié, un cron mal configuré :
// tout cela produit une simulation, jamais une écriture. Il faut passer
// explicitement `"simulation": false` pour toucher aux factures.
//
// Trois conditions doivent être réunies pour qu'une écriture ait lieu, et
// elles sont cumulatives :
//
//   1. simulation: false, demandé explicitement
//   2. passage SAIN — zéro erreur API, zéro refus DataDome
//   3. pour avancer le marque-page : passage COMPLET, jusqu'au marque-page
//      ou jusqu'au bout du journal
//
// Écrire sur une vue partielle puis avancer le marque-page ferait disparaître
// ce qu'on n'a pas lu. Si le passage est incomplet, les factures lues sont
// écrites — l'écriture est idempotente — mais le marque-page reste où il est,
// et le passage suivant rejouera toute la fenêtre.
//
// ─── CE QU'ELLE FAIT ───────────────────────────────────────────────────────
//
//   1. lit le marque-page de l'organisation (migration 215)
//   2. parcourt les factures d'Axonaut, de la plus récemment modifiée vers la
//      plus ancienne, et s'arrête au marque-page
//   3. traduit company.id en code client, via le pont du lot 1
//   4. compare chaque facture à ce qu'Ockham en sait
//   5. rend un compte rendu détaillé, et n'écrit rien
//
// ─── POURQUOI L'ARRÊT ANTICIPÉ EST SÛR ─────────────────────────────────────
//
// Mesuré le 2026-12-14 sur 500 factures réelles : les pages Axonaut sont
// triées par `last_update_date` DÉCROISSANT. Ni par identifiant, ni par
// numéro, ni par date d'émission — uniquement par date de modification.
//
// C'est le tri qu'il faut pour une synchro incrémentale : dès qu'une facture
// est plus ancienne que le marque-page, toutes les suivantes le sont aussi, et
// on peut s'arrêter sans rien manquer.
//
// MAIS CE TRI N'EST PAS DOCUMENTÉ. C'est une observation, pas une garantie
// d'Axonaut. La fonction le VÉRIFIE donc en avançant : si elle rencontre une
// facture plus récente après une plus ancienne, le tri est cassé, elle le
// signale et renonce à l'arrêt anticipé pour cette exécution. Un tri qui
// change ne doit pas faire disparaître des factures en silence.
//
// ─── CE QUE LA LECTURE A DÉJÀ ÉTABLI ───────────────────────────────────────
//
// Comparaison de 500 factures Axonaut avec Ockham, le 2026-12-14 :
//
//     449 présentes des deux côtés, 449 concordent exactement
//       0 écart de montant, de client ou de date
//      51 absentes d'Ockham, toutes émises après le 30/11
//
// Autrement dit : Ockham est juste, mais s'arrête au dernier import manuel.
// La synchro n'aura rien à corriger, seulement à compléter.
//
// ─── CE QU'ELLE NE FERA JAMAIS, MÊME AU LOT 3 ──────────────────────────────
//
// Toucher à `reste_du`, `statut_facture` ou `commentaire`. Ce sont des données
// d'Ockham : le reste dû vient du lettrage, le statut d'une décision humaine.
// Axonaut n'en sait rien. Décidé avec Clément le 2026-12-14.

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

const PER_PAGE        = 500
const PAGES_PAR_VAGUE = 2
const PAUSE_VAGUE_MS  = 1000

/**
 * Plafond de pages par execution.
 *
 * Avec un marque-page recent, la fonction s'arrete d'elle-meme au bout d'une
 * fraction de page : le tri par date de modification met le neuf en tete. Ce
 * plafond ne sert que le premier passage, ou un rattrapage apres interruption.
 */
const MAX_PAGES_PAR_EXECUTION = 20

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

type FactureAxonaut = {
  id?: number
  number?: string
  date?: string
  due_date?: string
  last_update_date?: string
  pre_tax_amount?: number
  total?: number
  /** Le lien vers le PDF, present sur 500/500 factures observees le 14/12. */
  public_path?: string
  company?: { id?: number; name?: string }
}

async function lirePage(apiKey: string, page: number): Promise<
  { ok: true; factures: FactureAxonaut[] } |
  { ok: false; raison: 'timeout' | 'rate_limit' | 'http'; code?: number }
> {
  const controller = new AbortController()
  const timeoutId  = setTimeout(() => controller.abort(), 30_000)
  try {
    const res = await fetch(`${AXONAUT_BASE}/invoices?page=${page}`, {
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

const centimes = (n: unknown) => Math.round(Number(n ?? 0) * 100) / 100

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

  const cronSecret = req.headers.get('x-cron-secret')
  const authHeader = req.headers.get('Authorization')
  const parMachine = Boolean(CRON_SECRET) && cronSecret === CRON_SECRET
  if (!parMachine && !authHeader) return json({ error: 'unauthorized' }, 401)

  let body: { organisation_id?: string; page_debut?: number; simulation?: boolean }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'invalid json' }, 400)
  }

  const { organisation_id } = body
  const pageDebut = Math.max(1, Number(body.page_debut ?? 1))
  if (!organisation_id) return json({ error: 'organisation_id requis' }, 400)

  // ── La simulation est le DÉFAUT, et c'est volontaire ──────────────────────
  //
  // Les autres fonctions de ce projet ecrivent sauf si on leur demande de ne
  // pas le faire. Celle-ci fait l'inverse : elle touche aux factures d'un
  // client payant, donc il faut demander l'ecriture explicitement.
  //
  // Un appel mal forme, un parametre oublie, un cron mal configure : tout cela
  // produit une simulation, pas une ecriture.
  const simulation = body.simulation !== false

  // ── L'intégration, lue sous le périmètre de l'appelant ────────────────────
  //
  // Par machine : la cle de service, le secret EST l'autorisation.
  // Par utilisateur : son jeton, donc les regles d'isolation s'appliquent. Qui
  // n'appartient pas a l'organisation n'obtient pas la cle.
  const lecteur = parMachine
    ? supabase
    : createClient(SUPABASE_URL, ANON_KEY, {
        global: { headers: { Authorization: authHeader! } },
      })

  const { data: integ, error: integErr } = await lecteur
    .from('integrations')
    .select('api_key, sync_factures_depuis, sync_factures_active')
    .eq('organisation_id', organisation_id)
    .eq('provider', 'axonaut')
    .eq('actif', true)
    .single()

  if (integErr || !integ?.api_key)
    return json({ error: 'Intégration Axonaut introuvable, inactive, ou hors de votre périmètre' }, 400)

  const apiKey     = integ.api_key as string
  const active     = Boolean(integ.sync_factures_active)
  const depuisIso  = integ.sync_factures_depuis as string | null

  // ── Les deux refus qui protègent de tout aspirer ──────────────────────────
  //
  // Un marque-page absent ne veut PAS dire « depuis toujours ». Melèze compte
  // 62 704 factures : traiter NULL comme une date vide les ferait toutes
  // remonter d'un coup. On refuse, et on dit quoi faire.
  if (!active)
    return json({
      error: 'Synchro des factures non armée. Appelez armer_sync_factures_axonaut() avant.',
      arme: false,
    }, 400)

  if (!depuisIso)
    return json({
      error: 'Marque-page absent alors que la synchro est active — état incohérent, rien ne sera lu.',
      arme: true, marque_page: null,
    }, 400)

  const depuis = new Date(depuisIso).getTime()
  if (Number.isNaN(depuis))
    return json({ error: `Marque-page illisible : ${depuisIso}` }, 400)

  // ── Le pont du lot 1 : company.id -> code client ──────────────────────────
  // Le pont porte aussi le nom et le SIRET : une facture Axonaut ne les
  // contient pas, et ils servent a creer le client s'il manque.
  const codeParCompany = new Map<number, string>()
  const ficheParCode   = new Map<string, { nom: string | null; siret: string | null }>()
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('axonaut_entreprises')
      .select('axonaut_company_id, code_dso, nom_axonaut, siret')
      .eq('organisation_id', organisation_id)
      .range(from, from + 999)
    if (error) return json({ error: `Lecture du pont : ${error.message}` }, 400)
    const lot = (data ?? []) as { axonaut_company_id: number; code_dso: string; nom_axonaut: string | null; siret: string | null }[]
    for (const p of lot) {
      codeParCompany.set(Number(p.axonaut_company_id), String(p.code_dso))
      // Plusieurs fiches par client : on garde la premiere qui porte un SIRET,
      // sinon la premiere tout court.
      const existante = ficheParCode.get(String(p.code_dso))
      if (!existante || (!existante.siret && p.siret))
        ficheParCode.set(String(p.code_dso), { nom: p.nom_axonaut, siret: p.siret })
    }
    if (lot.length < 1000) break
  }
  if (codeParCompany.size === 0)
    return json({ error: 'Le pont est vide — lancez axonaut-companies-map avant.' }, 400)

  // ── Le verrou ─────────────────────────────────────────────────────────────
  //
  // Pris seulement quand on va ECRIRE : deux lectures ne se genent pas, deux
  // ecritures journaliseraient deux fois la meme facture et avanceraient le
  // marque-page de travers.
  //
  // La prise est atomique (migration 218) : si elle rend false, quelqu'un
  // travaille deja sur cette organisation. On RENONCE — insister reviendrait a
  // creer precisement la situation que le verrou evite.
  let verrouPris = false
  if (!simulation) {
    const { data, error } = await supabase.rpc('prendre_verrou_sync_factures', {
      p_organisation_id: organisation_id,
      p_duree:           '15 minutes',
    })
    if (error) return json({ error: `Verrou : ${error.message}` }, 400)
    verrouPris = data === true
    if (!verrouPris)
      return json({
        error: 'Une synchro est déjà en cours sur cette organisation. Réessayez dans quelques minutes.',
        verrou_occupe: true,
      }, 409)
  }

  // ── Parcours ──────────────────────────────────────────────────────────────
  //
  // `debutPassage` est capture MAINTENANT, avant la premiere lecture. C'est lui
  // qui servira de nouveau marque-page, et non l'heure de fin : une facture
  // modifiee pendant le parcours tomberait sinon dans un angle mort.
  const debutPassage = new Date().toISOString()

  const candidates: FactureAxonaut[] = []
  let nbLues        = 0
  let nbPagesLues   = 0
  let nbRateLimit   = 0
  let nbErreurApi   = 0
  let finDuJournal  = false
  let atteintMarquePage = false
  let triCasse      = false
  let precedenteMaj = Number.POSITIVE_INFINITY
  let page          = pageDebut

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

      for (const f of r.factures) {
        nbLues++
        const maj = f.last_update_date ? new Date(f.last_update_date).getTime() : NaN
        if (Number.isNaN(maj)) continue

        // Controle du tri, a chaque facture. Une date plus RECENTE que la
        // precedente signifie que l'ordre decroissant n'est pas tenu.
        if (maj > precedenteMaj) triCasse = true
        precedenteMaj = maj

        if (maj > depuis) candidates.push(f)
        else              atteintMarquePage = true
      }

      if (r.factures.length < PER_PAGE) { finDuJournal = true; break boucle }
      // L'arret anticipe n'est permis QUE si le tri s'est tenu jusqu'ici.
      if (atteintMarquePage && !triCasse) break boucle
    }

    page += vague.length
  }

  // ── Comparaison avec ce qu'Ockham sait déjà ───────────────────────────────
  const numeros = candidates.map(f => String(f.number)).filter(Boolean)
  const dejaLa = new Map<string, { montant_ttc: number; montant_ht: number; code_client: string; date_emission: string | null }>()
  for (let i = 0; i < numeros.length; i += 50) {
    const lot = numeros.slice(i, i + 50)
    const { data, error } = await supabase
      .from('factures')
      .select('numero_piece, montant_ttc, montant_ht, code_client, date_emission')
      .eq('organisation_id', organisation_id)
      .in('numero_piece', lot)
    if (error) {
      // Seule sortie anticipee POSTERIEURE a la prise du verrou : on le rend
      // avant de partir. S'en remettre a l'expiration retarderait le passage
      // suivant d'un quart d'heure, pour rien.
      if (verrouPris) await supabase.rpc('relacher_verrou_sync_factures', { p_organisation_id: organisation_id })
      return json({ error: `Lecture des factures : ${error.message}` }, 400)
    }
    for (const f of (data ?? []) as Record<string, unknown>[]) {
      dejaLa.set(String(f.numero_piece), {
        montant_ttc:   Number(f.montant_ttc),
        montant_ht:    Number(f.montant_ht),
        code_client:   String(f.code_client),
        date_emission: f.date_emission ? String(f.date_emission) : null,
      })
    }
  }

  const aCreer: unknown[] = []
  const aMettreAJour: unknown[] = []
  const sansClient: unknown[] = []
  const clientAbsent: unknown[] = []
  let inchangees = 0

  // Les codes clients connus d'Ockham, pour distinguer « pont absent » de
  // « pont present mais client jamais cree ».
  const codesOckham = new Set<string>()
  for (let from = 0; ; from += 1000) {
    const { data } = await supabase
      .from('clients').select('code_dso')
      .eq('organisation_id', organisation_id).range(from, from + 999)
    const lot = (data ?? []) as { code_dso: string }[]
    for (const c of lot) codesOckham.add(String(c.code_dso))
    if (lot.length < 1000) break
  }

  for (const f of candidates) {
    const num  = String(f.number ?? '')
    const cid  = Number(f.company?.id)
    const code = codeParCompany.get(cid)
    const base = {
      numero: num,
      date: f.date ?? null,
      montant_ttc: centimes(f.total),
      montant_ht: centimes(f.pre_tax_amount),
      est_avoir: centimes(f.total) < 0,
      modifiee_le: f.last_update_date ?? null,
      company_id: cid || null,
      nom_axonaut: f.company?.name ?? null,
    }

    if (!code)                  { if (sansClient.length < 20)   sansClient.push(base);   continue }
    if (!codesOckham.has(code)) { if (clientAbsent.length < 20) clientAbsent.push({ ...base, code_dso: code }); continue }

    const o = dejaLa.get(num)
    if (!o) { if (aCreer.length < 20) aCreer.push({ ...base, code_dso: code }); continue }

    const diffs: string[] = []
    if (centimes(f.total) !== centimes(o.montant_ttc))        diffs.push(`ttc ${centimes(o.montant_ttc)} -> ${centimes(f.total)}`)
    if (centimes(f.pre_tax_amount) !== centimes(o.montant_ht)) diffs.push(`ht ${centimes(o.montant_ht)} -> ${centimes(f.pre_tax_amount)}`)
    if (f.date && o.date_emission && f.date !== o.date_emission) diffs.push(`date ${o.date_emission} -> ${f.date}`)
    if (code !== o.code_client)                                diffs.push(`client ${o.code_client} -> ${code}`)

    if (diffs.length) { if (aMettreAJour.length < 20) aMettreAJour.push({ ...base, code_dso: code, ecarts: diffs }) }
    else inchangees++
  }

  // Les compteurs portent sur TOUTES les candidates ; les listes ci-dessus
  // sont plafonnees a 20 pour que la reponse reste lisible.
  let nCreer = 0, nMaj = 0, nSansClient = 0, nClientAbsent = 0
  for (const f of candidates) {
    const code = codeParCompany.get(Number(f.company?.id))
    if (!code)                  { nSansClient++; continue }
    if (!codesOckham.has(code)) { nClientAbsent++; continue }
    const o = dejaLa.get(String(f.number))
    if (!o) { nCreer++; continue }
    if (centimes(f.total) !== centimes(o.montant_ttc)
     || centimes(f.pre_tax_amount) !== centimes(o.montant_ht)
     || (f.date && o.date_emission && f.date !== o.date_emission)
     || code !== o.code_client) nMaj++
  }

  // ── L'ÉCRITURE ────────────────────────────────────────────────────────────
  //
  // Elle n'a lieu que si on l'a demandee explicitement, et que le passage est
  // SAIN : une erreur API ou un refus de DataDome en cours de route veut dire
  // qu'on n'a pas tout vu. Ecrire sur une vue partielle, puis avancer le
  // marque-page, ferait disparaitre ce qu'on n'a pas lu.
  const passageSain = nbErreurApi === 0 && nbRateLimit === 0
  const passageComplet = passageSain && ((atteintMarquePage && !triCasse) || finDuJournal)

  let ecrit = { clients_crees: 0, factures_creees: 0, factures_modifiees: 0 }
  let marquePageAvance: string | null = null
  let refusEcriture: string | null = null

  if (!simulation) {
    if (!passageSain) {
      refusEcriture = `Passage incomplet (${nbErreurApi} erreur(s), ${nbRateLimit} refus) — rien n'a été écrit.`
    } else {
      // Les factures rattachables, enrichies du nom et du SIRET pris sur la
      // fiche entreprise. Celles sans pont sont ecartees : sans code client,
      // on ne saurait pas a qui les rattacher, et deviner serait pire.
      const aEcrire = candidates
        .map(f => {
          const code = codeParCompany.get(Number(f.company?.id))
          if (!code) return null
          const fiche = ficheParCode.get(code)
          return {
            numero:        String(f.number),
            code_dso:      code,
            nom_client:    f.company?.name ?? fiche?.nom ?? null,
            date:          f.date ?? null,
            date_echeance: f.due_date ?? null,
            montant_ht:    centimes(f.pre_tax_amount),
            montant_ttc:   centimes(f.total),
            est_avoir:     centimes(f.total) < 0,
            // Le lien du PDF est deja dans la reponse — present sur 500/500
            // factures observees. Le transmettre ne coute aucun appel, et evite
            // d'attendre un passage d'axonaut-pdf-import.
            pdf_url:       f.public_path ?? null,
            siret:         fiche?.siret ?? null,
          }
        })
        .filter(Boolean)

      // Par lots : chaque appel est une transaction complete et journalisee.
      // Si un lot echoue, les precedents restent — mais le marque-page
      // n'avancera pas, donc le passage suivant rejouera la fenetre entiere.
      // L'ecriture etant idempotente, relire ne coute rien.
      for (let i = 0; i < aEcrire.length; i += 200) {
        const lot = aEcrire.slice(i, i + 200)
        const { data, error } = await supabase.rpc('appliquer_sync_factures_axonaut', {
          p_factures: lot,
          p_org_id:   organisation_id,
        })
        if (error) {
          console.error('[axonaut-factures-sync] appliquer:', error.message)
          refusEcriture = `Écriture interrompue au lot ${Math.floor(i / 200) + 1} : ${error.message}`
          break
        }
        const r = (data ?? {}) as Record<string, number>
        ecrit = {
          clients_crees:      ecrit.clients_crees      + (r.clients_crees ?? 0),
          factures_creees:    ecrit.factures_creees    + (r.factures_creees ?? 0),
          factures_modifiees: ecrit.factures_modifiees + (r.factures_modifiees ?? 0),
        }
      }

      // ── Le marque-page n'avance QUE si tout s'est bien passé ─────────────
      //
      // On pose `debutPassage`, capture AVANT la premiere lecture, et non
      // l'heure de fin : une facture modifiee pendant le parcours tomberait
      // sinon dans un angle mort entre les deux dates.
      if (!refusEcriture && passageComplet) {
        const { data, error } = await supabase.rpc('avancer_sync_factures_axonaut', {
          p_organisation_id: organisation_id,
          p_jusqu_a:         debutPassage,
        })
        if (error) console.error('[axonaut-factures-sync] avancer:', error.message)
        else marquePageAvance = (data as string) ?? null
      }
    }
  }

  // ── Relâcher, quoi qu'il soit arrivé ──────────────────────────────────────
  //
  // Y compris apres un refus d'ecriture ou une erreur de lot : le verrou ne
  // doit jamais survivre au passage qui l'a pris. Il expire seul au bout de
  // quinze minutes, mais s'en remettre a l'expiration retarderait le passage
  // suivant sans raison.
  if (verrouPris) {
    const { error } = await supabase.rpc('relacher_verrou_sync_factures', {
      p_organisation_id: organisation_id,
    })
    if (error) console.error('[axonaut-factures-sync] relacher:', error.message)
  }

  const message = [
    simulation ? '[SIMULATION]' : (refusEcriture ? '[ÉCRITURE REFUSÉE]' : '[ÉCRITURE]'),
    `${candidates.length} facture(s) modifiée(s) depuis le ${depuisIso}`,
    !simulation && !refusEcriture ? `${ecrit.factures_creees} créée(s), ${ecrit.factures_modifiees} modifiée(s), ${ecrit.clients_crees} client(s) créé(s)` : null,
    refusEcriture,
    marquePageAvance ? `marque-page avancé au ${marquePageAvance}` : (!simulation ? 'marque-page NON avancé' : null),
    nCreer        > 0 ? `${nCreer} à créer` : null,
    nMaj          > 0 ? `${nMaj} à mettre à jour` : null,
    inchangees    > 0 ? `${inchangees} inchangée(s)` : null,
    nClientAbsent > 0 ? `${nClientAbsent} dont le client n'existe pas dans Ockham` : null,
    nSansClient   > 0 ? `${nSansClient} sans correspondance dans le pont` : null,
    triCasse ? 'TRI AXONAUT NON DECROISSANT — parcours complet' : null,
    nbRateLimit   > 0 ? `${nbRateLimit} page(s) rate-limitée(s)` : null,
    nbErreurApi   > 0 ? `${nbErreurApi} erreur(s)` : null,
    `${nbLues} lues sur ${nbPagesLues} page(s)`,
  ].filter(Boolean).join(' · ')

  await supabase.from('cron_runs').insert({
    fonction:        'axonaut-factures-sync',
    organisation_id,
    statut:          nbErreurApi > 0 || nbRateLimit > 0 ? 'partiel' : 'ok',
    nb_traite:       ecrit.factures_creees + ecrit.factures_modifiees,
    message,
  })

  console.log(`[axonaut-factures-sync] org ${organisation_id} : ${message}`)

  return json({
    ok: true,
    simulation,
    refus_ecriture:     refusEcriture,
    ecrit,
    marque_page_avance: marquePageAvance,
    passage_complet:    passageComplet,
    marque_page:   depuisIso,
    debut_passage: debutPassage,   // ce que le lot 3 posera comme nouveau marque-page
    nb_candidates:     candidates.length,
    nb_a_creer:        nCreer,
    nb_a_mettre_a_jour: nMaj,
    nb_inchangees:     inchangees,
    nb_client_absent:  nClientAbsent,
    nb_sans_pont:      nSansClient,
    nb_lues:           nbLues,
    nb_pages_lues:     nbPagesLues,
    nb_rate_limit:     nbRateLimit,
    nb_erreurs:        nbErreurApi,
    arret_au_marque_page: atteintMarquePage,
    tri_decroissant_respecte: !triCasse,
    fin_du_journal:    finDuJournal,
    prochaine_page:    (atteintMarquePage && !triCasse) || finDuJournal ? null : page,
    apercu_a_creer:         aCreer,
    apercu_a_mettre_a_jour: aMettreAJour,
    apercu_client_absent:   clientAbsent,
    apercu_sans_pont:       sansClient,
  })
})
