// « Il y a eu du mouvement côté contacts » — le voyant du menu Nettoyage.
//
// ─── CE QU'IL SIGNALE, ET CE QU'IL NE SIGNALE PAS ──────────────────────────
//
// Il ne dit PAS « il reste des contacts à nettoyer ». Cette liste-là n'est
// jamais vide bien longtemps : un voyant allumé en permanence devient un
// élément de décor qu'on cesse de voir au bout de deux jours. C'est la même
// leçon que la cloche de notifications, qui sonne par à-coups plutôt qu'en
// continu.
//
// Il dit « UN REBOND EST ARRIVÉ DEPUIS LA DERNIÈRE FOIS QUE VOUS AVEZ REGARDÉ ».
// C'est un événement, daté, qui a une fin : on va voir, on corrige ou pas, le
// voyant s'éteint. Les rôles inconnus, eux, arrivent par paquets à l'import et
// n'ont rien d'une nouvelle — ils ne déclenchent donc rien ici.
//
// ─── POURQUOI UNE REQUÊTE DÉDIÉE PLUTÔT QUE useNettoyage ───────────────────
//
// Ce voyant vit dans le menu latéral, donc sur TOUTES les pages. Y brancher
// `useNettoyage` chargerait les contacts, les clients et les rebonds de
// l'organisation à chaque écran, pour n'en tirer qu'un booléen. Ici on ne
// demande qu'une ligne : la date du dernier rebond.
//
// ─── LE REPÈRE EST LOCAL, ET C'EST ASSUMÉ ──────────────────────────────────
//
// « Vu » est stocké dans le navigateur, pas en base. Conséquence : le voyant
// se rallume si l'on change de poste. C'est le bon compromis pour un confort
// d'affichage — l'alternative demanderait une colonne, une migration et une
// écriture à chaque consultation, pour un drapeau qui n'engage rien.
//
// Le repère est posé PAR ORGANISATION : avec plusieurs structures, un rebond
// vu chez l'une n'a rien à voir avec l'autre.
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'

function clef(orgId: string) { return `ockham.contacts.dernier-rebond-vu.${orgId}` }

/** Toute lecture de localStorage peut lever : navigation privée, stockage
 *  bloqué par une politique d'entreprise. Un voyant ne doit jamais faire
 *  tomber le menu. */
function lire(k: string): string | null {
  try { return window.localStorage.getItem(k) } catch { return null }
}
function ecrire(k: string, v: string) {
  try { window.localStorage.setItem(k, v) } catch { /* sans repère, le voyant reste allumé — tant pis, jamais bloquant */ }
}

export function useAlerteContacts() {
  const { profil } = useAuth()
  const orgId = profil?.organisation_id ?? null

  // L'ÉTAT PORTE SON ORGANISATION, et ce n'est pas un détail. Deux problèmes
  // disparaissent d'un coup :
  //
  //   — on n'a plus à remettre l'état à zéro quand l'organisation change, donc
  //     plus de `setState` synchrone dans l'effet, que React interdit ;
  //   — entre un changement de structure et la fin du chargement, la valeur
  //     précédente n'est plus lue : le voyant ne peut pas s'allumer une
  //     seconde sur le rebond de l'autre société.
  const [etat, setEtat] = useState<{ org: string; date: string | null; vu: string | null } | null>(null)

  useEffect(() => {
    if (!orgId) return
    let annule = false

    async function charger(org: string) {
      // Une seule ligne, la plus récente. `head: false` + limit(1) : PostgREST
      // n'a pas d'agrégat MAX exposé, et trier puis couper revient au même sur
      // une colonne indexée.
      const { data, error } = await supabase
        .from('relances_auto_log')
        .select('envoye_le')
        .eq('organisation_id', org)
        .eq('statut', 'bounce')
        .order('envoye_le', { ascending: false })
        .limit(1)
      if (annule) return
      // Une erreur ici n'est pas signalée à l'écran : c'est un confort
      // d'affichage, pas une donnée de travail. On retombe sur « rien de
      // neuf », jamais sur un voyant allumé par accident.
      // Le cast est nécessaire : `relances_auto_log` ne figure pas dans les
      // types générés de Supabase (database.ts date de mai 2026, la table de
      // la migration 077). `data` y est donc typé `never[]`. Même contournement
      // que dans useRelances, qui interroge la même table.
      const lignes = (data ?? []) as { envoye_le: string }[]
      const date = error ? null : (lignes[0]?.envoye_le ?? null)
      setEtat({ org, date, vu: lire(clef(org)) })
    }

    charger(orgId)
    return () => { annule = true }
  }, [orgId])

  // Rien tant que l'état chargé ne correspond pas à l'organisation courante.
  const courant = etat && etat.org === orgId ? etat : null
  const date = courant?.date ?? null
  const vu   = courant?.vu   ?? null

  /** À appeler quand l'écran des contacts à nettoyer est réellement affiché.
   *  Pas à l'ouverture de Nettoyage : on peut y venir pour les clients sans
   *  jamais regarder les contacts.
   *
   *  LES DÉPENDANCES SONT DES CHAÎNES, PAS L'OBJET D'ÉTAT. `courant` est
   *  reconstruit à chaque rendu : en dépendre donnerait un callback d'identité
   *  neuve à chaque fois, et l'effet qui l'appelle dans PageNettoyage
   *  tournerait à chaque rendu. Avec des primitives, l'identité ne change que
   *  lorsque les valeurs changent vraiment.
   *
   *  L'écriture est faite ICI et non dans l'updater : un updater doit rester
   *  pur, React se réserve le droit de le rejouer. */
  const marquerVu = useCallback(() => {
    if (!orgId || !date || vu === date) return
    ecrire(clef(orgId), date)
    setEtat(e => (e && e.org === orgId ? { ...e, vu: date } : e))
  }, [orgId, date, vu])

  // Jamais de rebond : rien à signaler. Jamais regardé alors qu'il y en a un :
  // c'est une nouvelle. Sinon, on compare les dates.
  const nouveau = date !== null && (vu === null || date > vu)

  return { nouveau, dernierRebond: date, marquerVu }
}
