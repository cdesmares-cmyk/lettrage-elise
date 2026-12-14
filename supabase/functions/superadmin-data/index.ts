import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const SITE_URL     = Deno.env.get('SITE_URL') ?? 'https://app.ockham-finance.com'

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

function genTempPassword(): string {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'
  const arr = new Uint8Array(10)
  crypto.getRandomValues(arr)
  const raw = Array.from(arr).map(b => chars[b % chars.length]).join('')
  return `${raw.slice(0, 4)}-${raw.slice(4, 7)}-${raw.slice(7)}`
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Non autorisé' }, 401)

    const supabaseUser = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user } } = await supabaseUser.auth.getUser()
    if (!user) return json({ error: 'Non authentifié' }, 401)

    const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

    const { data: caller } = await supabase
      .from('utilisateurs').select('role').eq('id', user.id).single()
    if (!caller || caller.role !== 'superadmin')
      return json({ error: 'Accès réservé au superadmin' }, 403)

    const body = await req.json()
    const { action } = body

    // ── GET_DASHBOARD ─────────────────────────────────────────────────────────
    if (action === 'get_dashboard') {
      const [
        { data: orgs },
        { data: users },
        { data: statsClients },
        { data: integs },
      ] = await Promise.all([
        supabase.from('organisations').select('id, nom, slug, actif, cree_le').order('cree_le'),
        supabase.from('utilisateurs').select('id, organisation_id, role, email, initiales, cree_le'),
        supabase.rpc('superadmin_stats_clients'),
        supabase.from('integrations').select('organisation_id, provider, actif, verifie_le').eq('provider', 'axonaut'),
      ])

      const usersByOrg    = new Map<string, typeof users>()
      const clientsByOrg  = new Map<string, { count: number; encours: number }>()
      const axonautByOrg  = new Map<string, { actif: boolean; verifie_le: string | null }>()

      for (const u of users ?? []) {
        if (!u.organisation_id) continue
        if (!usersByOrg.has(u.organisation_id)) usersByOrg.set(u.organisation_id, [])
        usersByOrg.get(u.organisation_id)!.push(u)
      }
      for (const c of (statsClients ?? []) as { organisation_id: string; nb_clients: number; encours_total: number }[]) {
        clientsByOrg.set(c.organisation_id, { count: c.nb_clients, encours: c.encours_total ?? 0 })
      }
      for (const i of (integs ?? []) as { organisation_id: string; actif: boolean; verifie_le: string | null }[]) {
        axonautByOrg.set(i.organisation_id, { actif: i.actif, verifie_le: i.verifie_le })
      }

      const organisations = (orgs ?? []).map(org => {
        const ax = axonautByOrg.get(org.id)
        return {
          ...org,
          nb_utilisateurs: usersByOrg.get(org.id)?.length ?? 0,
          nb_clients:      clientsByOrg.get(org.id)?.count ?? 0,
          encours_total:   clientsByOrg.get(org.id)?.encours ?? 0,
          utilisateurs:    usersByOrg.get(org.id) ?? [],
          axonaut_actif:   ax?.actif ?? false,
          axonaut_verifie_le: ax?.verifie_le ?? null,
        }
      })

      return json({ organisations })
    }

    // ── GET_ORG_DETAIL ────────────────────────────────────────────────────────
    if (action === 'get_org_detail') {
      const { organisation_id } = body
      if (!organisation_id) return json({ error: 'organisation_id requis' }, 400)

      const [{ data: users }, { data: integs }, { data: runs }] = await Promise.all([
        supabase.from('utilisateurs').select('id, email, initiales, role, cree_le').eq('organisation_id', organisation_id),
        supabase.from('integrations').select('provider, actif, verifie_le, api_key').eq('organisation_id', organisation_id),
        supabase.rpc('superadmin_get_monitoring', { nb: 5 }),
      ])

      const utilisateurs = await Promise.all(
        (users ?? []).map(async u => {
          const { data: { user: au } } = await supabase.auth.admin.getUserById(u.id)
          return {
            ...u,
            derniere_connexion:    au?.last_sign_in_at ?? null,
            invitation_en_attente: !au?.email_confirmed_at,
            suspendu:              au?.banned_until ? new Date(au.banned_until) > new Date() : false,
          }
        })
      )

      const orgRuns = (runs ?? []).filter((r: { organisation_id: string | null }) =>
        r.organisation_id === organisation_id || r.organisation_id === null
      )

      type RawInteg = { provider: string; actif: boolean; verifie_le: string | null; api_key: string | null }
      const integrations = (integs ?? []).map((i: RawInteg) => ({
        provider: i.provider, actif: i.actif, verifie_le: i.verifie_le,
        api_key_masked: i.api_key ? `••••••${i.api_key.slice(-4)}` : null,
      }))

      return json({ utilisateurs, integrations, runs: orgRuns })
    }

    // ── CREATE_ORG ────────────────────────────────────────────────────────────
    if (action === 'create_org') {
      const { nom, slug, email_admin, nom_admin, siren, siret, raison_sociale } = body
      if (!nom || !slug || !email_admin)
        return json({ error: 'nom, slug et email_admin sont requis' }, 400)

      // SIREN et SIRET sont facultatifs — on n'empeche pas une mise en service
      // parce qu'un identifiant manque. Mais s'ils sont fournis, ils sont
      // verifies : un SIRET a 14 chiffres, un SIREN en a 9. Les separateurs
      // (espaces, points) sont retires avant controle, parce que c'est ainsi
      // qu'on les lit sur un Kbis.
      const chiffres = (v: unknown) => String(v ?? '').replace(/[^0-9]/g, '')
      const sirenNet = chiffres(siren)
      const siretNet = chiffres(siret)
      if (siren && sirenNet.length !== 9)
        return json({ error: `SIREN invalide : ${sirenNet.length} chiffres au lieu de 9` }, 400)
      if (siret && siretNet.length !== 14)
        return json({ error: `SIRET invalide : ${siretNet.length} chiffres au lieu de 14` }, 400)
      // Les 9 premiers chiffres d'un SIRET SONT le SIREN. S'ils se contredisent,
      // l'un des deux est faux et on ne devine pas lequel.
      if (sirenNet && siretNet && !siretNet.startsWith(sirenNet))
        return json({ error: 'Le SIRET ne commence pas par le SIREN indique' }, 400)

      const { data: existing } = await supabase.from('organisations').select('id').eq('slug', slug).maybeSingle()
      if (existing) return json({ error: `Le slug "${slug}" est déjà utilisé` }, 400)

      // nom.trim() : le formulaire le fait deja, mais cette fonction est une
      // porte ouverte a tout appel direct. Un nom avec un retour a la ligne
      // part desormais dans la LIGNE OBJET des relances, via la balise
      // [Nom organisation] des scenarios par defaut (migration 209).
      const { data: newOrg, error: errOrg } = await supabase
        .from('organisations').insert({
          nom: String(nom).replace(/\s+/g, ' ').trim(),
          slug,
          siren: sirenNet || null,
          siret: siretNet || null,
          raison_sociale: raison_sociale ? String(raison_sociale).trim() : null,
        }).select('id').single()
      if (errOrg) return json({ error: errOrg.message }, 400)

      const { data: invited, error: errInvite } = await supabase.auth.admin.inviteUserByEmail(
        email_admin, { redirectTo: SITE_URL, data: { inviter_nom: 'OCKHAM Finance' } }
      )
      if (errInvite) {
        await supabase.from('organisations').delete().eq('id', newOrg.id)
        return json({ error: errInvite.message }, 400)
      }

      await supabase.from('utilisateurs').upsert({
        id: invited.user.id, email: email_admin,
        nom: nom_admin || email_admin.split('@')[0], prenom: '', initiales: (nom_admin || email_admin.split('@')[0]).slice(0, 3).toUpperCase(),
        role: 'admin', organisation_id: newOrg.id,
      } as never, { onConflict: 'id' })

      return json({ ok: true, organisation_id: newOrg.id })
    }

    // ── INVITE_USER ───────────────────────────────────────────────────────────
    if (action === 'invite_user') {
      const { organisation_id, email, nom, role } = body
      if (!organisation_id || !email || !role)
        return json({ error: 'organisation_id, email et role sont requis' }, 400)

      const { data: invited, error: errInvite } = await supabase.auth.admin.inviteUserByEmail(
        email, { redirectTo: SITE_URL, data: { inviter_nom: 'OCKHAM Finance' } }
      )
      if (errInvite) return json({ error: errInvite.message }, 400)

      await supabase.from('utilisateurs').upsert({
        id: invited.user.id, email,
        nom: nom || email.split('@')[0], prenom: '', initiales: (nom || email.split('@')[0]).slice(0, 3).toUpperCase(),
        role, organisation_id,
      } as never, { onConflict: 'id' })

      return json({ ok: true })
    }

    // ── GET_USER_STRUCTURES ───────────────────────────────────────────────────
    // La lecture passe par ici, et pas par le navigateur.
    //
    // membres_organisations porte des regles d'isolation ecrites pour les
    // CLIENTS : chacun voit ses appartenances, un admin celles de son
    // perimetre. Le superadmin OCKHAM n'entre dans aucune de ces deux cases
    // quand il consulte le compte d'un tiers — la lecture revenait vide, et
    // l'ecran annoncait « compte mono-structure » a propos d'un compte qui en
    // avait trois.
    //
    // La cle de service ignore ces regles, et le controle de role en tete de
    // fonction suffit : seul un superadmin arrive jusqu'ici.
    if (action === 'get_user_structures') {
      const { user_id } = body
      if (!user_id) return json({ error: 'user_id requis' }, 400)

      const [{ data: membres }, { data: cible }] = await Promise.all([
        supabase.from('membres_organisations').select('organisation_id').eq('utilisateur_id', user_id),
        supabase.from('utilisateurs').select('organisation_id').eq('id', user_id).single(),
      ])

      return json({
        structures: ((membres ?? []) as { organisation_id: string }[]).map(m => m.organisation_id),
        origine_id: (cible as { organisation_id: string } | null)?.organisation_id ?? null,
      })
    }

    // ── ATTACH_STRUCTURE ──────────────────────────────────────────────────────
    // Rattacher un compte a une structure supplementaire. C'est le PERIMETRE,
    // et il n'est accorde que par OCKHAM : un client ne doit jamais pouvoir
    // s'ajouter une structure qu'il ne paye pas.
    //
    // On ecrit AUSSI la structure d'origine si elle manque. Le declencheur
    // trg_utilisateurs_valider_structure_active exige qu'elle figure parmi les
    // appartenances des qu'il en existe une : l'omettre rendrait le compte
    // immodifiable, sans message comprehensible.
    if (action === 'attach_structure') {
      const { user_id, organisation_id } = body
      if (!user_id || !organisation_id)
        return json({ error: 'user_id et organisation_id sont requis' }, 400)

      const { data: cible } = await supabase
        .from('utilisateurs').select('organisation_id, role').eq('id', user_id).single()
      if (!cible) return json({ error: 'Utilisateur introuvable' }, 404)

      const c = cible as { organisation_id: string; role: string }
      if (c.role === 'externe')
        return json({ error: 'Un compte externe ne peut pas etre multi-structures' }, 400)

      const { error } = await supabase
        .from('membres_organisations')
        .upsert(
          [
            { utilisateur_id: user_id, organisation_id: c.organisation_id },
            { utilisateur_id: user_id, organisation_id },
          ] as never,
          { onConflict: 'utilisateur_id,organisation_id', ignoreDuplicates: true },
        )
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    // ── DETACH_STRUCTURE ──────────────────────────────────────────────────────
    if (action === 'detach_structure') {
      const { user_id, organisation_id } = body
      if (!user_id || !organisation_id)
        return json({ error: 'user_id et organisation_id sont requis' }, 400)

      const { data: cible } = await supabase
        .from('utilisateurs').select('organisation_id, organisation_active_id').eq('id', user_id).single()
      if (!cible) return json({ error: 'Utilisateur introuvable' }, 404)

      const c = cible as { organisation_id: string; organisation_active_id: string | null }

      // Retirer l'origine casserait l'invariant. Pour deplacer quelqu'un, on
      // change sa structure d'origine — ce n'est pas la meme operation.
      if (c.organisation_id === organisation_id)
        return json({ error: "On ne retire pas la structure d'origine. Changez-la plutot." }, 400)

      const { error } = await supabase
        .from('membres_organisations')
        .delete()
        .eq('utilisateur_id', user_id)
        .eq('organisation_id', organisation_id)
      if (error) return json({ error: error.message }, 400)

      // La structure retiree etait la structure active : on ramene le compte
      // sur son origine plutot que de le laisser pointer vers un acces perdu.
      if (c.organisation_active_id === organisation_id) {
        await supabase.from('utilisateurs')
          .update({ organisation_active_id: null } as never).eq('id', user_id)
      }

      // S'il ne reste que l'origine, l'appartenance n'a plus d'objet : on
      // revient a l'etat « mono-structure », sans portail ni bloc de contexte.
      const { data: restantes } = await supabase
        .from('membres_organisations').select('organisation_id').eq('utilisateur_id', user_id)
      const liste = (restantes ?? []) as { organisation_id: string }[]
      if (liste.length === 1 && liste[0].organisation_id === c.organisation_id) {
        await supabase.from('membres_organisations').delete().eq('utilisateur_id', user_id)
      }

      return json({ ok: true })
    }

    // ── TOGGLE_ORG ────────────────────────────────────────────────────────────
    if (action === 'toggle_org') {
      const { organisation_id, actif } = body
      if (!organisation_id || typeof actif !== 'boolean')
        return json({ error: 'organisation_id et actif requis' }, 400)
      const { error } = await supabase.from('organisations').update({ actif }).eq('id', organisation_id)
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    // ── UPDATE_USER_ROLE ──────────────────────────────────────────────────────
    if (action === 'update_user_role') {
      const { user_id, role } = body
      const roles = ['admin', 'commercial', 'lecteur', 'responsable_poste_client']
      if (!user_id || !roles.includes(role))
        return json({ error: 'user_id et role valide requis' }, 400)
      const { error } = await supabase.from('utilisateurs').update({ role }).eq('id', user_id)
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    // ── RESET_USER_PASSWORD ───────────────────────────────────────────────────
    if (action === 'reset_user_password') {
      const { email } = body
      if (!email) return json({ error: 'email requis' }, 400)
      const { error } = await supabase.auth.admin.generateLink({
        type: 'recovery', email, options: { redirectTo: SITE_URL }
      })
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    // ── RESEND_INVITATION ─────────────────────────────────────────────────────
    if (action === 'resend_invitation') {
      const { email } = body
      if (!email) return json({ error: 'email requis' }, 400)
      const { error } = await supabase.auth.admin.inviteUserByEmail(
        email, { redirectTo: SITE_URL }
      )
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    // ── SET_TEMP_PASSWORD ─────────────────────────────────────────────────────
    if (action === 'set_temp_password') {
      const { user_id, new_password } = body
      if (!user_id) return json({ error: 'user_id requis' }, 400)
      if (!new_password || typeof new_password !== 'string' || new_password.length < 8)
        return json({ error: 'new_password invalide' }, 400)
      const { error } = await supabase.auth.admin.updateUserById(user_id, { password: new_password })
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    // ── SUSPEND_USER ──────────────────────────────────────────────────────────
    if (action === 'suspend_user') {
      const { user_id, suspendu } = body
      if (!user_id || typeof suspendu !== 'boolean')
        return json({ error: 'user_id et suspendu requis' }, 400)
      const { error } = await supabase.auth.admin.updateUserById(user_id, {
        ban_duration: suspendu ? '876000h' : 'none',
      })
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    // ── GET_MONITORING ────────────────────────────────────────────────────────
    if (action === 'get_monitoring') {
      const { data, error } = await supabase.rpc('superadmin_get_monitoring', { nb: 5 })
      if (error) return json({ error: error.message }, 400)
      return json({ runs: data ?? [] })
    }

    // ── SET_INTEGRATION_KEY ───────────────────────────────────────────────────
    if (action === 'set_integration_key') {
      const { organisation_id, provider, api_key } = body
      if (!organisation_id || !provider || !api_key)
        return json({ error: 'organisation_id, provider et api_key requis' }, 400)
      const { error } = await supabase.from('integrations').upsert(
        { organisation_id, provider, api_key, actif: true },
        { onConflict: 'organisation_id,provider' }
      )
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    // ── TEST_INTEGRATION ──────────────────────────────────────────────────────
    if (action === 'test_integration') {
      const { organisation_id, provider } = body
      if (!organisation_id || !provider) return json({ error: 'organisation_id et provider requis' }, 400)
      const { data: integ } = await supabase.from('integrations')
        .select('api_key').eq('organisation_id', organisation_id).eq('provider', provider).single()
      if (!integ?.api_key) return json({ error: 'Clé API non configurée' }, 400)
      if (provider === 'axonaut') {
        const resp = await fetch('https://axonaut.com/api/v2/invoices?page=1', {
          headers: { userApiKey: integ.api_key, page: '1' },
        })
        if (!resp.ok) return json({ error: `Axonaut HTTP ${resp.status}` }, 400)
        await supabase.from('integrations').update({ verifie_le: new Date().toISOString() })
          .eq('organisation_id', organisation_id).eq('provider', provider)
        return json({ ok: true })
      }
      return json({ error: `Test non implémenté pour ${provider}` }, 400)
    }

    // ── TRIGGER_SYNC ──────────────────────────────────────────────────────────
    if (action === 'trigger_sync') {
      const { organisation_id, provider } = body
      if (!organisation_id || !provider) return json({ error: 'organisation_id et provider requis' }, 400)
      const { data: integ } = await supabase.from('integrations')
        .select('api_key').eq('organisation_id', organisation_id).eq('provider', provider).single()
      if (!integ?.api_key) return json({ error: 'Clé API non configurée' }, 400)
      const debut = Date.now()
      if (provider === 'axonaut') {
        try {
          const resp = await fetch('https://axonaut.com/api/v2/invoices?page=1', {
            headers: { userApiKey: integ.api_key, page: '1' },
          })
          if (!resp.ok) throw new Error(`Axonaut HTTP ${resp.status}`)
          const data = await resp.json()
          const nb_traite = Array.isArray(data) ? data.length : 0
          await supabase.from('cron_runs').insert({
            fonction: 'axonaut-sync', organisation_id, statut: 'ok',
            nb_traite, duree_ms: Date.now() - debut,
          })
          return json({ ok: true, nb_traite })
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Erreur'
          await supabase.from('cron_runs').insert({
            fonction: 'axonaut-sync', organisation_id, statut: 'erreur',
            nb_traite: 0, message, duree_ms: Date.now() - debut,
          })
          return json({ error: message }, 400)
        }
      }
      return json({ error: `Sync non implémenté pour ${provider}` }, 400)
    }

    // ── UPDATE_ORG ────────────────────────────────────────────────────────────
    if (action === 'update_org') {
      const { organisation_id, nom } = body
      if (!organisation_id || !nom?.trim()) return json({ error: 'organisation_id et nom requis' }, 400)
      const { error } = await supabase.from('organisations').update({ nom: nom.trim() }).eq('id', organisation_id)
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    return json({ error: 'Action inconnue' }, 400)
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Erreur interne' }, 500)
  }
})
