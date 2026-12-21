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

function computeInitiales(prenom: string, nom: string): string {
  const p = prenom.trim()
  const n = nom.trim()
  if (p && n) return (p[0]! + n.slice(0, 2)).toUpperCase()
  if (n) return n.slice(0, 3).toUpperCase()
  if (p) return p.slice(0, 3).toUpperCase()
  return '?'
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

    const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_KEY)

    const { data: caller } = await supabaseAdmin
      .from('utilisateurs')
      .select('role, organisation_id, prenom, nom, actif')
      .eq('id', user.id)
      .single()
    if (!caller || !['admin', 'superadmin'].includes(caller.role)) return json({ error: 'Accès réservé à l\'administrateur' }, 403)
    // Un admin desactive garde un jeton valide jusqu'a son expiration. Sans ce
    // test, il pourrait se reactiver lui-meme pendant cette fenetre.
    if (caller.actif === false) return json({ error: 'Compte désactivé' }, 403)

    const body = await req.json()
    const { action } = body

    if (action === 'invite') {
      const { email, role = 'responsable_poste_client', prenom = '', nom = '' } = body
      if (!email) return json({ error: 'Email requis' }, 400)
      const nomDisplay = nom || email.split('@')[0]
      const inviterNom = [caller.prenom, caller.nom].filter(Boolean).join(' ') || user.email?.split('@')[0] || 'Votre administrateur'

      let authUserId: string
      let inviteLink: string | null = null

      // Étape 1 : invitation standard (crée l'utilisateur + envoie l'email)
      const { data: invited, error: inviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(email, {
        redirectTo: SITE_URL,
        data: { inviter_nom: inviterNom },
      })

      if (!inviteError) {
        authUserId = invited.user.id
      } else {
        // Étape 2 : generateLink — crée l'utilisateur dans auth sans envoyer d'email
        // Couvre : rate limit email, SMTP non configuré, toute erreur d'envoi GoTrue
        const { data: linkData, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
          type: 'invite',
          email,
          options: { redirectTo: SITE_URL, data: { inviter_nom: inviterNom } },
        })

        if (!linkError && linkData?.user) {
          authUserId = linkData.user.id
          inviteLink = (linkData as { properties?: { action_link?: string } }).properties?.action_link ?? null
        } else {
          // Étape 3 : l'utilisateur existe déjà comme compte confirmé — on le retrouve
          const { data: list } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 })
          const found = (list?.users ?? []).find((u: { email?: string }) => u.email === email)
          if (!found) {
            return json({
              error: `Impossible de créer l'utilisateur (invite: ${inviteError.message} / link: ${linkError?.message ?? '?'})`,
            }, 400)
          }
          authUserId = found.id
        }
      }

      const { error: upsertError } = await supabaseAdmin.from('utilisateurs').upsert({
        id: authUserId,
        email,
        prenom,
        nom: nomDisplay,
        initiales: computeInitiales(prenom, nomDisplay),
        role,
        organisation_id: caller.organisation_id,
      } as never, { onConflict: 'id' })

      if (upsertError) {
        return json({ error: `Utilisateur créé dans auth mais erreur base : ${upsertError.message}` }, 500)
      }

      // inviteLink est non-null uniquement si l'email n'a pas pu être envoyé (fallback generateLink)
      return json({ ok: true, invite_link: inviteLink })
    }

    if (action === 'update_user') {
      const { user_id, prenom, nom, role } = body
      if (!user_id) return json({ error: 'user_id requis' }, 400)
      if (user_id === user.id) return json({ error: 'Impossible de modifier son propre compte' }, 400)
      const ROLES_VALIDES = ['admin', 'responsable_poste_client', 'commercial', 'externe']
      if (role && !ROLES_VALIDES.includes(role)) return json({ error: 'Rôle invalide' }, 400)
      const { data: target } = await supabaseAdmin
        .from('utilisateurs')
        .select('prenom, nom, role')
        .eq('id', user_id)
        .eq('organisation_id', caller.organisation_id)
        .single()
      if (!target) return json({ error: 'Utilisateur introuvable' }, 404)
      const newPrenom = prenom ?? target.prenom
      const newNom    = nom    ?? target.nom
      const newRole   = role   ?? target.role
      const { error } = await supabaseAdmin
        .from('utilisateurs')
        .update({
          prenom: newPrenom,
          nom: newNom,
          initiales: computeInitiales(newPrenom, newNom),
          role: newRole,
        } as never)
        .eq('id', user_id)
        .eq('organisation_id', caller.organisation_id)
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    // ── Desactivation / reactivation ─────────────────────────────────────
    //
    // La suppression dure a disparu, et ce n'est pas un oubli.
    //
    // Elle ne pouvait de toute facon pas aboutir : clients.commercial_id
    // reference utilisateurs(id) sans ON DELETE, donc en NO ACTION. Effacer
    // quelqu'un affecte a au moins un client echouait sur une violation de cle
    // etrangere, et l'admin lisait « Erreur suppression profil » sans savoir
    // pourquoi. Le contournement d'alors — reattribuer les relances a l'admin
    // qui supprime — faisait pire : le journal attribuait a celui-ci des
    // relances qu'il n'avait jamais envoyees.
    //
    // Garder une action destructrice injoignable depuis l'interface serait du
    // code mort dangereux, du meme genre que resetComplet, retire au lot 4 du
    // 12 decembre. L'effacement definitif d'un compte devient donc un geste
    // delibere en base, pas un bouton.
    //
    // LE DRAPEAU EN BASE NE BLOQUE RIEN PAR LUI-MEME. Un jeton deja emis reste
    // valide jusqu'a une heure. Le bannissement Auth ci-dessous est ce qui
    // ferme reellement la porte ; le front ferme en plus la session ouverte
    // des qu'il lit actif = false.
    if (action === 'deactivate' || action === 'reactivate') {
      const { user_id } = body
      if (!user_id) return json({ error: 'user_id requis' }, 400)
      const desactiver = action === 'deactivate'
      if (desactiver && user_id === user.id)
        return json({ error: 'Impossible de desactiver son propre compte' }, 400)

      const { data: target } = await supabaseAdmin
        .from('utilisateurs')
        .select('organisation_id, actif')
        .eq('id', user_id)
        .single()
      if (!target || target.organisation_id !== caller.organisation_id)
        return json({ error: 'Utilisateur introuvable' }, 404)
      if (target.actif === !desactiver)
        return json({ error: desactiver ? 'Ce compte est deja desactive' : 'Ce compte est deja actif' }, 400)

      // L'ordre compte : on bannit AVANT d'ecrire le drapeau. Si le
      // bannissement echoue, rien n'a bouge et l'admin voit l'erreur. Dans
      // l'autre sens, on afficherait un compte desactive qui peut encore se
      // connecter — le pire des deux etats.
      //
      // 876000h = 100 ans. L'API Auth n'offre pas de bannissement perpetuel,
      // seulement une duree ; 'none' est ce qui le leve.
      const { error: banError } = await supabaseAdmin.auth.admin.updateUserById(
        user_id,
        { ban_duration: desactiver ? '876000h' : 'none' },
      )
      if (banError) return json({ error: `Erreur sur le compte d'acces : ${banError.message}` }, 400)

      const { error: flagError } = await supabaseAdmin
        .from('utilisateurs')
        .update({
          actif:         !desactiver,
          desactive_le:  desactiver ? new Date().toISOString() : null,
          desactive_par: desactiver ? user.id : null,
        } as never)
        .eq('id', user_id)
        .eq('organisation_id', caller.organisation_id)
      // Le drapeau a echoue alors que le bannissement a reussi : on le leve
      // pour ne pas laisser un compte banni que rien n'affiche comme tel.
      if (flagError) {
        await supabaseAdmin.auth.admin.updateUserById(user_id, {
          ban_duration: desactiver ? 'none' : '876000h',
        })
        return json({ error: flagError.message }, 400)
      }

      // Le journal est ecrit par le declencheur tr_journal_utilisateur_actif
      // (migration 221), pas ici : il doit tracer le geste quel que soit le
      // chemin emprunte, y compris un UPDATE direct en console.
      return json({ ok: true })
    }

    if (action === 'update_role') {
      const { user_id, role } = body
      if (!user_id || !role) return json({ error: 'user_id et role requis' }, 400)
      if (user_id === user.id) return json({ error: 'Impossible de modifier son propre rôle' }, 400)
      const ROLES_VALIDES = ['admin', 'responsable_poste_client', 'commercial', 'externe']
      if (!ROLES_VALIDES.includes(role)) return json({ error: 'Rôle invalide' }, 400)
      const { error } = await supabaseAdmin
        .from('utilisateurs')
        .update({ role } as never)
        .eq('id', user_id)
        .eq('organisation_id', caller.organisation_id)
      if (error) return json({ error: error.message }, 400)
      return json({ ok: true })
    }

    return json({ error: 'Action inconnue' }, 400)
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Erreur interne' }, 500)
  }
})
