// Le reporting des envois du robot, en bâtons empilés par jour ou par semaine.
//
// ─── POURQUOI IL NE REQUÊTE RIEN ───────────────────────────────────────────
//
// Il reçoit `envois` — la liste déjà regroupée par `useRelances` — au lieu
// d'interroger `relances_auto_log` lui-même. Ce n'est pas une économie de
// requête, c'est une garantie d'accord avec l'écran qui l'ouvre.
//
// La table porte UNE LIGNE PAR FACTURE, pas par email : 118 lignes pour 69
// envois au 2026-12-23. Un graphique qui compterait les lignes afficherait 118
// là où l'onglet annonce 69, et les deux chiffres seraient défendables. Cet
// écart-là, l'application l'a déjà payé plusieurs fois — l'encours en a eu
// trois définitions simultanées.
//
// Le regroupement vit donc à UN seul endroit (`envoisAuto`, clé `resend_id`),
// et tout ce qui compte des envois part de là.
//
// ─── LE TROISIÈME BÂTON N'EST PAS DESSINÉ TANT QU'IL EST VIDE ──────────────
//
// `relances_auto_log.statut` admet trois valeurs, mais seules deux sont
// écrites aujourd'hui : 'envoye' par le cron, 'bounce' par le webhook Resend.
// **Rien n'écrit jamais 'erreur'** — les adresses écartées par le filtre de
// plausibilité sont ignorées AVANT l'envoi et ne laissent aucune trace ici.
//
// Afficher une légende à trois couleurs dont une n'apparaît jamais serait pire
// qu'une légende à deux : une barre rouge constamment vide se lit « aucun mail
// en échec », alors qu'elle veut dire « on ne les compte pas ». La série
// n'apparaît donc QUE si la période en porte au moins un — et le jour où
// `relance-auto` journalisera ses rejets, elle s'allumera toute seule.
import { useMemo, useState } from 'react'
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts'
import { ModalBase } from '../admin/ModalBase'
import { NavigationPeriode, BadgeHistorique } from '../tableau-de-bord/NavigationPeriode'
import type { EnvoiAuto } from '../../hooks/useRelances'

type Granularite = 'jour' | 'semaine'

const PERIODES: { val: Granularite; label: string; taille: number }[] = [
  { val: 'jour',    label: '7 jours',  taille: 7  },
  { val: 'semaine', label: '12 sem.',  taille: 12 },
]

// Teal pour ce qui est parti, cuivre pour ce qui est revenu, rouge pour ce qui
// n'est jamais parti. Le cuivre est déjà la couleur d'alerte de la charte
// (BadgeHistorique, alertes de score) : un rebond est une anomalie à traiter,
// pas une erreur technique.
const SERIES: { cle: EnvoiAuto['statut']; label: string; couleur: string }[] = [
  { cle: 'envoye', label: 'Envoyé',  couleur: '#4CC5BB' },
  { cle: 'bounce', label: 'Rebond',  couleur: '#C07840' },
  { cle: 'erreur', label: 'Mail KO', couleur: '#DC2626' },
]

/** Minuit local. Travailler sur des dates sans heure évite qu'un envoi de
 *  23 h 50 tombe dans le seau du lendemain selon le fuseau. */
function jour(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

/** Le lundi de la semaine de `d`. getDay() rend 0 le dimanche : le décalage
 *  ramène la semaine au lundi, comme partout ailleurs dans l'application. */
function lundi(d: Date): Date {
  const j = jour(d)
  const delta = (j.getDay() + 6) % 7
  j.setDate(j.getDate() - delta)
  return j
}

function cle(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const _jourCourt = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit' })

interface Props {
  envois: EnvoiAuto[]
  onClose: () => void
}

export function ModalReportingAuto({ envois, onClose }: Props) {
  const [granularite, setGranularite] = useState<Granularite>('jour')
  const [decalage, setDecalage] = useState(0)

  const taille = PERIODES.find(p => p.val === granularite)!.taille

  // Les envois rangés par seau, une fois pour toutes. Recalculer à chaque
  // changement de décalage relirait la liste entière pour n'en garder que sept
  // jours ; ici on la parcourt une fois et on pioche ensuite.
  const parSeau = useMemo(() => {
    const m = new Map<string, { envoye: number; bounce: number; erreur: number }>()
    for (const e of envois) {
      const d = new Date(e.envoye_le)
      if (Number.isNaN(d.getTime())) continue
      const k = cle(granularite === 'jour' ? jour(d) : lundi(d))
      const seau = m.get(k) ?? { envoye: 0, bounce: 0, erreur: 0 }
      seau[e.statut] += 1
      m.set(k, seau)
    }
    return m
  }, [envois, granularite])

  // Jusqu'où on peut reculer sans sortir des données. Un cran = une unité de
  // la période affichée, comme sur les graphiques du tableau de bord.
  const decalageMax = useMemo(() => {
    let plusAncien: Date | null = null
    for (const e of envois) {
      const d = new Date(e.envoye_le)
      if (Number.isNaN(d.getTime())) continue
      if (!plusAncien || d < plusAncien) plusAncien = d
    }
    if (!plusAncien) return 0
    const debut = granularite === 'jour' ? jour(plusAncien) : lundi(plusAncien)
    const fin   = granularite === 'jour' ? jour(new Date())  : lundi(new Date())
    const pas   = granularite === 'jour' ? 86400000 : 7 * 86400000
    const crans = Math.round((fin.getTime() - debut.getTime()) / pas)
    return Math.max(0, crans - (taille - 1))
  }, [envois, granularite, taille])

  const points = useMemo(() => {
    const fin = granularite === 'jour' ? jour(new Date()) : lundi(new Date())
    const pasJours = granularite === 'jour' ? 1 : 7
    fin.setDate(fin.getDate() - decalage * pasJours)

    const res: { label: string; envoye: number; bounce: number; erreur: number }[] = []
    for (let i = taille - 1; i >= 0; i--) {
      const d = new Date(fin)
      d.setDate(d.getDate() - i * pasJours)
      const seau = parSeau.get(cle(d)) ?? { envoye: 0, bounce: 0, erreur: 0 }
      res.push({
        label: granularite === 'jour' ? _jourCourt.format(d) : `sem. ${_jourCourt.format(d)}`,
        ...seau,
      })
    }
    return res
  }, [parSeau, granularite, decalage, taille])

  // Une série n'est dessinée que si la fenêtre affichée en porte au moins une.
  // Voir l'en-tête : une barre toujours vide ment sur ce qu'elle mesure.
  const seriesVisibles = SERIES.filter(s => points.some(p => p[s.cle] > 0))
  const total = points.reduce((s, p) => s + p.envoye + p.bounce + p.erreur, 0)

  return (
    <ModalBase
      titre="Reporting des envois automatiques"
      onClose={onClose}
      largeur="max-w-3xl"
      icon={<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 3v18h18" /><rect x="7" y="10" width="3" height="7" /><rect x="13" y="6" width="3" height="11" /></svg>}
    >
      <div className="p-5">
        {/* ── Entête : période, navigation, total ── */}
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
          <div className="flex items-center gap-2">
            <div className="inline-flex bg-gray-100 rounded-lg p-0.5">
              {PERIODES.map(p => (
                <button
                  key={p.val}
                  // Changer d'échelle remet le décalage à zéro : sept crans de
                  // jours n'ont pas le même sens que sept crans de semaines, et
                  // conserver le nombre ferait sauter la fenêtre sans raison
                  // visible.
                  onClick={() => { setGranularite(p.val); setDecalage(0) }}
                  className={`px-3 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                    granularite === p.val ? 'bg-white text-ockham-navy shadow-sm' : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <NavigationPeriode
              decalage={decalage}
              decalageMax={decalageMax}
              onReculer={() => setDecalage(d => Math.min(d + 1, decalageMax))}
              onAvancer={() => setDecalage(d => Math.max(0, d - 1))}
            />
            {decalage > 0 && <BadgeHistorique onRetour={() => setDecalage(0)} />}
          </div>

          <div className="text-right">
            <p className="text-lg font-bold text-gray-900 leading-none">{total}</p>
            <p className="text-[10px] text-gray-400 mt-0.5">
              envoi{total > 1 ? 's' : ''} sur la période
            </p>
          </div>
        </div>

        {/* ── Le graphique ── */}
        {total === 0 ? (
          <div className="h-[260px] flex flex-col items-center justify-center text-center">
            <p className="text-sm font-semibold text-gray-500">Aucun envoi sur cette période</p>
            <p className="text-xs text-gray-400 mt-1">
              Reculez avec les flèches, ou passez en vue 12 semaines.
            </p>
          </div>
        ) : (
          <div className="h-[260px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={points} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#94A3B8' }} axisLine={false} tickLine={false} />
                {/* allowDecimals=false : on compte des emails, et un demi-email
                    n'existe pas. Sans ça, une échelle de 0 à 1 affiche 0,5. */}
                <YAxis tick={{ fontSize: 10, fill: '#94A3B8' }} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip content={<TooltipReporting />} cursor={{ fill: 'rgba(76,197,187,0.06)' }} />
                {seriesVisibles.map(s => (
                  <Bar key={s.cle} dataKey={s.cle} stackId="statut" name={s.label} fill={s.couleur} maxBarSize={38} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}

        {/* ── Légende ── */}
        <div className="flex items-center gap-4 mt-3 flex-wrap">
          {seriesVisibles.map(s => (
            <span key={s.cle} className="inline-flex items-center gap-1.5 text-[11px] text-gray-500">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.couleur }} />
              {s.label}
            </span>
          ))}
        </div>

        {/* ── Ce que le graphique ne dit pas ── */}
        {/* Une note, pas un détail d'implémentation : sans elle, une absence de
            rouge se lit comme « aucun mail en échec ». */}
        <p className="text-[10px] text-gray-400 mt-4 leading-relaxed border-t border-gray-100 pt-3">
          Un bâton = un email, pas une facture — même règle que le tableau.
          Les adresses écartées avant l'envoi ne sont pas comptées ici : elles
          se retrouvent dans Nettoyage · Contacts.
        </p>
      </div>
    </ModalBase>
  )
}

function TooltipReporting({ active, payload, label }: {
  active?: boolean
  payload?: { name: string; value: number; color: string }[]
  label?: string
}) {
  if (!active || !payload?.length) return null
  // Du haut de la pile vers le bas, pour suivre l'ordre visuel des barres.
  const lignes = payload.filter(p => p.value > 0).reverse()
  if (!lignes.length) return null
  const total = lignes.reduce((s, p) => s + p.value, 0)
  return (
    <div className="bg-white border border-gray-200 rounded-lg shadow-lg px-3 py-2">
      <p className="text-[11px] font-bold text-gray-900 mb-1">{label}</p>
      {lignes.map(p => (
        <p key={p.name} className="text-[11px] text-gray-600 flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-sm flex-shrink-0" style={{ background: p.color }} />
          {p.name} · <strong className="text-gray-900">{p.value}</strong>
        </p>
      ))}
      {lignes.length > 1 && (
        <p className="text-[10px] text-gray-400 mt-1 pt-1 border-t border-gray-100">
          Total · {total}
        </p>
      )}
    </div>
  )
}
