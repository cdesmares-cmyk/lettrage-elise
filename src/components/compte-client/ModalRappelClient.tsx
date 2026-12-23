import { useState, useEffect } from 'react'
import { useGmailAuth } from '../../hooks/useGmailAuth'
import { useOutlookAuth } from '../../hooks/useOutlookAuth'
import { CalendrierSemaine } from './CalendrierSemaine'
import { InputMention, type Membre } from './InputMention'
import type { Rappel } from '../../hooks/useRappelClient'
import toast from 'react-hot-toast'
import { toastAttention } from '../../lib/toastsIcones'

interface Props {
  codeClient:      string
  nomClient:       string
  rappels:         Rappel[]
  creerRappel:     (p: { prevu_le: string; heure?: string | null; note?: string | null; calendar_event_id?: string | null }) => Promise<boolean>
  supprimerRappel: (id: string) => Promise<void>
  onClose:         () => void
}

const NOTE_DEFAUT = ''

async function creerEvenementGoogle(
  token:    string,
  titre:    string,
  prevu_le: string,
  heure:    string | null,
  note:     string | null,
  invites:  Membre[],
): Promise<string | null> {
  let start, end
  if (heure) {
    const [h, m]   = heure.split(':').map(Number)
    const totalMin = h * 60 + m + 15
    const endH     = String(Math.floor(totalMin / 60)).padStart(2, '0')
    const endM     = String(totalMin % 60).padStart(2, '0')
    start = { dateTime: `${prevu_le}T${heure}:00`, timeZone: 'Europe/Paris' }
    end   = { dateTime: `${prevu_le}T${endH}:${endM}:00`, timeZone: 'Europe/Paris' }
  } else {
    start = { date: prevu_le }; end = { date: prevu_le }
  }
  try {
    const res = await fetch(
      'https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all',
      {
        method:  'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          summary:     titre,
          description: note ?? '',
          colorId:     '7',
          start, end,
          attendees:   invites.map(i => ({ email: i.email })),
        }),
      }
    )
    if (!res.ok) return null
    return ((await res.json()).id as string) ?? null
  } catch { return null }
}

async function supprimerEvenementGoogle(token: string, eventId: string): Promise<void> {
  try {
    await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${eventId}?sendUpdates=all`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }
    )
  } catch { /* silencieux */ }
}

async function creerEvenementOutlook(
  token:    string,
  titre:    string,
  prevu_le: string,
  heure:    string | null,
  note:     string | null,
  invites:  Membre[],
): Promise<string | null> {
  const startH   = heure ?? '09:00'
  const [h, m]   = startH.split(':').map(Number)
  const totalMin = h * 60 + m + 15
  const endH     = String(Math.floor(totalMin / 60)).padStart(2, '0')
  const endM2    = String(totalMin % 60).padStart(2, '0')
  try {
    const res = await fetch('https://graph.microsoft.com/v1.0/me/events', {
      method:  'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject:   titre,
        body:      { contentType: 'text', content: note ?? '' },
        start:     { dateTime: `${prevu_le}T${startH}:00`, timeZone: 'Europe/Paris' },
        end:       { dateTime: `${prevu_le}T${endH}:${endM2}:00`, timeZone: 'Europe/Paris' },
        isAllDay:  !heure,
        attendees: invites.map(i => ({
          emailAddress: { address: i.email, name: `${i.prenom} ${i.nom}`.trim() },
          type: 'required',
        })),
      }),
    })
    if (!res.ok) return null
    return ((await res.json()).id as string) ?? null
  } catch { return null }
}

async function supprimerEvenementOutlook(token: string, eventId: string): Promise<void> {
  try {
    await fetch(
      `https://graph.microsoft.com/v1.0/me/events/${eventId}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }
    )
  } catch { /* silencieux */ }
}

function labelDate(prevu_le: string, heure: string): string {
  const d    = new Date(prevu_le + 'T12:00:00')
  const date = d.toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'long' })
  return `${date.charAt(0).toUpperCase() + date.slice(1)} · ${heure}`
}

export function ModalRappelClient({ codeClient: _codeClient, nomClient, rappels, creerRappel, supprimerRappel, onClose }: Props) {
  const gmail   = useGmailAuth()
  const outlook = useOutlookAuth()

  const [prevu_le,    setPrevu_le]    = useState('')
  const [heure,       setHeure]       = useState('')
  const [note,        setNote]        = useState(NOTE_DEFAUT)
  const [invites,     setInvites]     = useState<Membre[]>([])
  const [enCours,     setEnCours]     = useState(false)
  const [accessToken, setAccessToken] = useState<string | null>(null)
  const [editingId,   setEditingId]   = useState<string | null>(null)

  const provider = gmail.token ? 'gmail' : outlook.token ? 'outlook' : null

  useEffect(() => {
    async function charger() {
      if (gmail.token)        setAccessToken(await gmail.getTokenValide())
      else if (outlook.token) setAccessToken(await outlook.getTokenValide())
    }
    charger()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gmail.token, outlook.token])

  function editerRappel(r: Rappel) {
    setEditingId(r.id)
    setPrevu_le(r.prevu_le)
    setHeure(r.heure?.slice(0, 5) ?? '')
    setNote(r.note ?? NOTE_DEFAUT)
    setInvites([])
  }

  function annulerEdition() {
    setEditingId(null)
    setPrevu_le('')
    setHeure('')
    setNote(NOTE_DEFAUT)
    setInvites([])
  }

  async function supprimerAvecCalendrier(r: Rappel) {
    if (r.calendar_event_id && accessToken) {
      if (provider === 'gmail')   await supprimerEvenementGoogle(accessToken, r.calendar_event_id)
      if (provider === 'outlook') await supprimerEvenementOutlook(accessToken, r.calendar_event_id)
    }
    await supprimerRappel(r.id)
  }

  async function handleSubmit() {
    if (!prevu_le) { toast.error('Sélectionnez un créneau'); return }
    setEnCours(true)
    try {
      // En mode édition : supprimer l'ancien rappel (+ son event calendrier)
      if (editingId) {
        const ancien = rappels.find(r => r.id === editingId)
        if (ancien) await supprimerAvecCalendrier(ancien)
      }

      let calendarEventId: string | null = null
      const titre = `[Relance Ockham] — ${nomClient}`

      if (provider === 'gmail' && accessToken) {
        calendarEventId = await creerEvenementGoogle(accessToken, titre, prevu_le, heure || null, note || null, invites)
        if (!calendarEventId) toastAttention('Rappel créé sans calendrier — reconnectez Gmail pour activer Google Calendar')
      } else if (provider === 'outlook' && accessToken) {
        calendarEventId = await creerEvenementOutlook(accessToken, titre, prevu_le, heure || null, note || null, invites)
        if (!calendarEventId) toastAttention('Rappel créé sans calendrier — reconnectez Outlook pour activer Outlook Calendar')
      }

      const ok = await creerRappel({ prevu_le, heure: heure || null, note: note || null, calendar_event_id: calendarEventId })
      if (!ok) { toast.error('Erreur lors de l\'enregistrement'); return }

      if (calendarEventId) {
        const msg = invites.length > 0
          ? `Rappel ${editingId ? 'modifié' : 'créé'} · Invitation envoyée à ${invites.map(i => i.prenom || i.nom).join(', ')}`
          : `Rappel ${editingId ? 'modifié' : 'créé'} · Événement ajouté au calendrier`
        toast.success(msg)
      } else if (!provider) {
        toast.success(`Rappel ${editingId ? 'modifié' : 'créé'}`)
      }
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur')
    } finally {
      setEnCours(false)
    }
  }

  const selected = prevu_le ? { prevu_le, heure } : undefined

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-5xl overflow-hidden" onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="px-5 py-3.5 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-gray-800">
              {editingId ? 'Modifier le rappel' : 'Rappel personnel'}
            </h3>
            <p className="text-[11px] text-gray-400 mt-0.5 truncate max-w-[400px]">{nomClient}</p>
          </div>
          <button onClick={onClose} className="text-gray-300 hover:text-gray-500 transition-colors">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <div className="px-5 py-4 space-y-3">

          {/* Rappels existants (chips) */}
          {rappels.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {rappels.map(r => (
                <div
                  key={r.id}
                  className={[
                    'flex items-center gap-1.5 border rounded-full px-2.5 py-1 text-[10px] transition-colors',
                    editingId === r.id
                      ? 'bg-ockham-teal/10 border-ockham-teal/40'
                      : 'bg-blue-50 border-blue-100',
                  ].join(' ')}
                >
                  <span className={`font-semibold ${editingId === r.id ? 'text-ockham-teal' : 'text-blue-700'}`}>
                    {new Date(r.prevu_le + 'T12:00:00').toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })}
                    {r.heure && ` · ${r.heure.slice(0, 5)}`}
                  </span>
                  {r.note && <span className="text-blue-400 truncate max-w-[120px]">{r.note}</span>}

                  {/* Modifier */}
                  <button
                    onClick={() => editingId === r.id ? annulerEdition() : editerRappel(r)}
                    title={editingId === r.id ? 'Annuler la modification' : 'Modifier ce rappel'}
                    className="text-blue-200 hover:text-ockham-teal transition-colors ml-0.5"
                  >
                    {editingId === r.id
                      ? <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                      : <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                    }
                  </button>

                  {/* Supprimer */}
                  <button
                    onClick={() => supprimerAvecCalendrier(r)}
                    title="Supprimer ce rappel"
                    className="text-blue-200 hover:text-red-400 transition-colors"
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Calendrier ou saisie manuelle */}
          {provider ? (
            <CalendrierSemaine
              accessToken={accessToken}
              provider={provider}
              selected={selected}
              rappels={rappels}
              onSelect={(d, h) => { setPrevu_le(d); setHeure(h) }}
            />
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-1">Date</label>
                <input type="date" value={prevu_le} onChange={e => setPrevu_le(e.target.value)}
                  min={new Date().toISOString().slice(0, 10)} autoFocus
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-700 outline-none focus:border-ockham-teal transition-colors"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-1">Heure <span className="normal-case font-normal text-gray-300">(opt.)</span></label>
                <input type="time" value={heure} onChange={e => setHeure(e.target.value)}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm text-gray-700 outline-none focus:border-ockham-teal transition-colors"
                />
              </div>
            </div>
          )}

          {/* Créneau sélectionné */}
          <div>
            {prevu_le ? (
              <div className="flex items-center gap-2 bg-ockham-teal/5 border border-ockham-teal/20 rounded-lg px-3 py-2">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-ockham-teal flex-shrink-0"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                <span className="text-xs font-semibold text-ockham-teal">{labelDate(prevu_le, heure || '—')}</span>
                {provider && <span className="text-[10px] text-gray-300 ml-auto">→ {provider === 'gmail' ? 'Google Calendar' : 'Outlook Calendar'}</span>}
              </div>
            ) : (
              <p className="text-[11px] text-gray-300 italic px-1">
                {provider ? 'Cliquez sur un créneau libre pour sélectionner une date et une heure' : 'Sélectionnez une date'}
              </p>
            )}
          </div>

          {/* Note + @mention */}
          <div>
            <label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-1">
              Note <span className="normal-case font-normal text-gray-300">(opt. · tapez @ pour inviter un collègue)</span>
            </label>
            <InputMention
              value={note}
              onChange={setNote}
              invites={invites}
              onInvitesChange={setInvites}
              placeholder="Ex : Relancer pour accord de paiement… @Marie pour l'inclure"
            />
          </div>

          {!provider && (
            <p className="text-[10px] text-amber-500">Connectez Gmail ou Outlook pour créer aussi un événement calendrier.</p>
          )}

          {/* Actions */}
          <div className="flex items-center justify-end gap-2 pt-1">
            {editingId ? (
              <button onClick={annulerEdition} className="text-xs text-gray-400 border border-gray-200 hover:border-gray-300 px-3 py-1.5 rounded-lg transition-colors">
                Annuler la modification
              </button>
            ) : (
              <button onClick={onClose} className="text-xs text-gray-400 border border-gray-200 hover:border-gray-300 px-3 py-1.5 rounded-lg transition-colors">Annuler</button>
            )}
            <button onClick={handleSubmit} disabled={!prevu_le || enCours}
              className="text-xs font-semibold text-white bg-ockham-teal hover:bg-ockham-teal-dark px-4 py-1.5 rounded-lg disabled:opacity-40 transition-colors"
            >
              {enCours ? '…' : editingId ? 'Enregistrer les modifications' : invites.length > 0 ? `Créer et inviter (${invites.length})` : 'Créer le rappel'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
