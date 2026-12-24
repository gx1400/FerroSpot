// Settings → Security → HTTPS (#100 part C1, fs-ux's UI criteria): what
// `GET /api/v1/https` says, read-only. One state line (an icon and words,
// never colour alone), then the problem and its next step when there is one.
// Editing comes with part C2; the certificate details with C1b.
import { useId } from 'react'
import ToneIcon from '../ToneIcon.tsx'
import { sinceWhen } from '../format.ts'
import { getHttps } from '../https/api.ts'
import { openOverHttps, problemWords, stateLine, type HttpsTone } from '../https/view.ts'
import { t } from '../i18n/index.ts'
import { useDisplayPrefs } from '../prefs/display.ts'
import { invalidate, useQuery } from '../query.ts'

export const HTTPS_KEY = 'https'

function StateIcon({ tone }: { tone: HttpsTone }) {
  if (tone !== 'off') return <ToneIcon tone={tone} />
  return (
    <svg className="badge-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M4 8h8" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}

export default function HttpsSection({ now = Date.now }: { now?: () => number }) {
  const https = useQuery(HTTPS_KEY, getHttps)
  const [{ clock, zone }] = useDisplayPrefs()
  const id = useId()

  let body
  if (https.state === 'loading') {
    body = <p className="empty">{t('settings.security.loading')}</p>
  } else if (https.state === 'error') {
    body = (
      <p className="form-error section-error" role="alert">
        <span>{https.message}</span>{' '}
        <button type="button" className="button" onClick={() => invalidate(HTTPS_KEY)}>
          {t('about.retry')}
        </button>
      </p>
    )
  } else {
    const s = https.data
    const line = stateLine(s)
    const problem = s.state !== 'off' && s.last_error ? problemWords(s.last_error) : undefined
    const open = openOverHttps(s, window.location)
    body = (
      <>
        <p className="https-state" data-tone={line.tone} data-testid="https-state">
          <StateIcon tone={line.tone} />
          <span>
            <strong>{line.state}</strong>
            {line.detail && <> {line.detail}</>}
          </span>
        </p>
        {problem && (
          <div className="https-problem" data-testid="https-problem">
            <p>{problem.message}</p>
            <p>{problem.next}</p>
            {s.last_error_at !== undefined && (
              <p className="detail">
                {t('settings.https.since', {
                  when: sinceWhen(s.last_error_at * 1000, now(), clock === '12h', zone === 'utc'),
                })}
              </p>
            )}
          </div>
        )}
        {open && (
          <p>
            <a href={open}>{t('settings.https.open')}</a>
          </p>
        )}
      </>
    )
  }

  return (
    <section className="cfg-section security-section" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t('settings.security.httpsTitle')}</h2>
      {body}
    </section>
  )
}
