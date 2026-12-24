// Settings → Security: two sections. Sign-in (decision 53, #228): whether
// anyone on the network may look at the dashboard without signing in.
// Settings and every change always need a sign-in; this only decides who may
// look. It saves on its own, outside the config draft. HTTPS (#100 part C1):
// where HTTPS is at, read-only. The Settings shell draws the page's heading
// and the sections in its tile (#429).
import { useId, useState } from 'react'
import ProblemText from '../ProblemText.tsx'
import { getSecurity, saveSecurity } from '../auth/settings.ts'
import { t } from '../i18n/index.ts'
import { invalidate, useQuery } from '../query.ts'
import HttpsSection from './HttpsSection.tsx'
import './security.css'

export const SECURITY_KEY = 'auth/settings'

export default function Security({ now }: { now?: () => number } = {}) {
  const settings = useQuery(SECURITY_KEY, getSecurity)
  const saved = settings.state === 'ok' ? settings.data.anonymous_view : undefined
  const [open, setOpen] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string }>()
  const id = useId()
  // The form shows what the hotspot has until it is changed here.
  const value = open ?? saved ?? true
  const changed = saved !== undefined && value !== saved

  const save = async () => {
    setBusy(true)
    setMessage(undefined)
    const error = await saveSecurity({ anonymous_view: value })
    setBusy(false)
    if (error) {
      setMessage({ ok: false, text: error })
      return
    }
    setMessage({
      ok: true,
      text: value
        ? 'Saved. Anyone who opens the dashboard can watch it, read-only.'
        : 'Saved. Every page now needs a sign-in.',
    })
    invalidate(SECURITY_KEY)
  }

  // Two sections that load on their own (#100 part C1): a failed request
  // shows its error, with Try again, only in its own section.
  return (
    <div className="security-page">
      <section className="cfg-section security-section" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t('settings.security.signInTitle')}</h2>
      {settings.state === 'loading' && <p className="empty">{t('settings.security.loading')}</p>}
      {settings.state === 'error' && (
        <p className="form-error section-error" role="alert">
          <span>{settings.message}</span>{' '}
          <button type="button" className="button" onClick={() => invalidate(SECURITY_KEY)}>
            {t('about.retry')}
          </button>
        </p>
      )}
      {settings.state === 'ok' && (
        <form
          className="security-form"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <div className="check-row">
            <input
              id={id}
              type="checkbox"
              checked={value}
              onChange={(e) => setOpen(e.target.checked)}
              aria-describedby={`${id}-hint`}
              data-testid="anonymous-view"
            />
            <label htmlFor={id}>Show the dashboard without signing in</label>
          </div>
          <p id={`${id}-hint`} className="detail">
            On (the default): anyone who can reach this hotspot sees the dashboard, Activity and
            network status, read-only, like a classic hotspot dashboard. Off: every page needs a
            sign-in. Settings, logs and every change always need one. The setting is{' '}
            <code>anonymous_view</code> under <code>[auth]</code> in <code>ferrospot.toml</code>.
          </p>
          <div className="form-actions">
            <button type="submit" className="button primary" disabled={!changed || busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
          <p className={message?.ok ? 'form-ok' : 'form-error'} role="status">
            {message && <ProblemText text={message.text} />}
          </p>
        </form>
      )}
      </section>
      <HttpsSection now={now} />
    </div>
  )
}
