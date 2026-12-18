// HTTPS status and settings (#100). Lives in the System card for now; it
// moves to the settings page once that lands (#33).
import { useId, useState, type ReactNode } from 'react'
import {
  checkForm,
  day,
  fieldOf,
  fromForm,
  inDays,
  lockedFields,
  LETS_ENCRYPT,
  MODE_LABEL,
  removeDnsSecret,
  retryHttps,
  saveDnsSecret,
  saveHttpsSettings,
  toForm,
  httpsUrl,
  type Form,
  type HttpsMode,
  type HttpsStatus,
  type SaveResult,
} from './https.ts'
import type { Load } from './status.ts'
import StatusChip from './tiles/StatusChip.tsx'

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="status-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function Details({ s, now }: { s: HttpsStatus; now: number }) {
  const c = s.certificate
  const url = httpsUrl(s, window.location.host)
  return (
    <dl className="status-list" data-testid="https-details">
      <Row label="Mode">{MODE_LABEL[s.mode]}</Row>
      {url && (
        <Row label="Address">
          <a href={url}>{url}</a>
          {s.redirect_http && <span className="detail">Plain HTTP redirects here</span>}
        </Row>
      )}
      {c && (
        <>
          <Row label="Names">
            <span className="mono">{c.names.join(', ')}</span>
          </Row>
          <Row label="Valid until">
            {day(c.not_after)}
            <span className="detail">{inDays(c.not_after, now)}</span>
          </Row>
          <Row label="Issued by">
            {c.self_signed ? 'Itself (self-signed)' : c.issuer}
            {c.self_signed && (
              <span className="detail">
                Browsers warn about it once: compare the fingerprint below with the one your browser
                shows, then accept it.
              </span>
            )}
          </Row>
          <Row label="Fingerprint">
            <span className="mono fingerprint" title="SHA-256">
              {c.fingerprint_sha256}
            </span>
          </Row>
        </>
      )}
      {s.challenge_port !== null && (
        <Row label="ACME check">
          <span aria-live="polite">
            <StatusChip
              tone="warn"
              text={`Challenge listener open on :${s.challenge_port}`}
              testId="https-challenge"
            />
          </span>
          <span className="detail">
            Open only while the certificate authority checks the domain, then closed again. Forward
            port 80 on your router here. It answers certificate checks only.
          </span>
        </Row>
      )}
      {s.next_renewal !== null && (
        <Row label="Next renewal">
          {day(s.next_renewal)}
          <span className="detail">{inDays(s.next_renewal, now)}</span>
        </Row>
      )}
      {s.activity && (
        <Row label="Now">
          <span aria-live="polite">{s.activity}</span>
        </Row>
      )}
      {s.last_error && (
        <Row label="Problem">
          <span className="problem" role="alert" data-testid="https-problem">
            <strong>{s.last_error.message}</strong>
            {s.last_error.next_step && <span>{s.last_error.next_step}</span>}
            {s.last_error_at !== null && (
              <span className="detail">
                Since {new Date(s.last_error_at * 1000).toLocaleString()}
              </span>
            )}
          </span>
        </Row>
      )}
    </dl>
  )
}

/** One labelled input with its hint and error, wired up for screen readers. */
function Field({
  label,
  hint,
  error,
  locked,
  children,
}: {
  label: string
  hint?: ReactNode
  error?: string
  locked?: boolean
  children: (props: {
    id: string
    'aria-describedby'?: string
    'aria-invalid'?: true
    disabled?: true
  }) => ReactNode
}) {
  const id = useId()
  const notes = [hint && `${id}-hint`, locked && `${id}-lock`, error && `${id}-err`].filter(Boolean)
  return (
    <div className="field" data-invalid={error ? true : undefined}>
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        'aria-describedby': notes.length ? notes.join(' ') : undefined,
        'aria-invalid': error ? true : undefined,
        disabled: locked ? true : undefined,
      })}
      {hint && (
        <span className="hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      {locked && (
        <span className="hint" id={`${id}-lock`}>
          Fixed by the container's environment (FSP_HTTPS_*).
        </span>
      )}
      {error && (
        <span className="field-error" id={`${id}-err`}>
          {error}
        </span>
      )}
    </div>
  )
}

const MODE_HINT: Record<HttpsMode, string> = {
  off: 'Only plain HTTP. Nothing else changes.',
  self_signed:
    'Works offline with no setup. Browsers show a warning the first time, because no authority vouches for it.',
  files: 'Use a certificate and key you already have, for example from your own CA.',
  acme: 'A free certificate trusted by every browser. Needs a domain name that points at this station; renewed automatically.',
}

function DnsSecret({ set, onChanged }: { set: boolean; onChanged: () => void }) {
  const id = useId()
  const [secret, setSecret] = useState('')
  const [result, setResult] = useState<SaveResult | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<SaveResult>) => {
    setBusy(true)
    const r = await action()
    setBusy(false)
    setResult(r)
    if (r.ok) {
      setSecret('')
      onChanged()
    }
  }
  return (
    <div className="field">
      <label htmlFor={id}>TSIG secret</label>
      <div className="inline">
        <input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={secret}
          placeholder={
            set ? 'Saved (hidden). Type to replace it.' : 'Base64, as your DNS server shows it'
          }
          onChange={(e) => setSecret(e.target.value)}
          aria-describedby={`${id}-hint`}
        />
        <button
          type="button"
          disabled={busy || secret.trim() === ''}
          onClick={() => void run(() => saveDnsSecret(secret))}
        >
          Save secret
        </button>
        {set && (
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={() => void run(removeDnsSecret)}
          >
            Remove
          </button>
        )}
      </div>
      <span className="hint" id={`${id}-hint`}>
        {set ? 'A secret is saved. ' : 'No secret saved yet. '}
        Stored on the station only (readable by FerroSpot alone); never shown again or exported.
      </span>
      {result && (
        <span className={result.ok ? 'hint' : 'field-error'} role="status">
          {result.ok ? 'Done.' : result.message}
        </span>
      )}
    </div>
  )
}

function SettingsForm({ s, onSaved }: { s: HttpsStatus; onSaved: () => void }) {
  const [form, setForm] = useState<Form>(() => toForm(s.saved))
  const [errors, setErrors] = useState<Partial<Record<keyof Form | 'form', string>>>({})
  const [result, setResult] = useState<SaveResult | null>(null)
  const [busy, setBusy] = useState(false)
  const locked = lockedFields(s.overridden_by_env)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))
  const text = (k: keyof Form) => ({
    value: String(form[k]),
    onChange: (e: { target: { value: string } }) => set(k, e.target.value as never),
  })

  const save = async (e: { preventDefault: () => void }) => {
    e.preventDefault()
    const local = checkForm(form)
    if (Object.keys(local).length > 0) {
      setErrors(local)
      setResult({
        ok: false,
        message: 'Some settings need fixing: see the marked fields.',
        fields: {},
      })
      return
    }
    setBusy(true)
    const r = await saveHttpsSettings(fromForm(form))
    setBusy(false)
    setResult(r)
    if (r.ok) {
      setErrors({})
      onSaved()
      return
    }
    const byField: Partial<Record<keyof Form | 'form', string>> = {}
    for (const [path, msg] of Object.entries(r.fields)) byField[fieldOf(path)] ??= msg
    setErrors(byField)
  }

  const err = (k: keyof Form) => errors[k]
  const mode = form.mode
  return (
    <form className="https-form" onSubmit={(e) => void save(e)} noValidate>
      <fieldset disabled={locked.has('mode') || undefined}>
        <legend>How should the station prove who it is?</legend>
        {(Object.keys(MODE_LABEL) as HttpsMode[]).map((m) => (
          <label key={m} className="choice">
            <input
              type="radio"
              name="https-mode"
              value={m}
              checked={mode === m}
              onChange={() => set('mode', m)}
            />
            <span>
              <strong>{MODE_LABEL[m]}</strong>
              <span className="hint">{MODE_HINT[m]}</span>
            </span>
          </label>
        ))}
        {locked.has('mode') && (
          <span className="hint">Fixed by the container's environment (FSP_HTTPS_MODE).</span>
        )}
      </fieldset>

      {mode !== 'off' && (
        <>
          <Field
            label="HTTPS port"
            hint="8443 unless you need another. Plain HTTP keeps its own port."
            error={err('port')}
            locked={locked.has('port')}
          >
            {(p) => <input {...p} inputMode="numeric" className="short" {...text('port')} />}
          </Field>
          <div className="field">
            <label className="choice">
              <input
                type="checkbox"
                checked={form.redirect_http}
                disabled={locked.has('redirect_http') || undefined}
                onChange={(e) => set('redirect_http', e.target.checked)}
              />
              <span>
                <strong>Send plain HTTP visitors to HTTPS</strong>
                <span className="hint">
                  Off by default: plain HTTP keeps working. Turn on once HTTPS works for you.
                </span>
              </span>
            </label>
          </div>
        </>
      )}

      {mode === 'self_signed' && (
        <Field
          label="Extra names (optional)"
          hint="Other names or addresses you open the dashboard by, separated by commas. The station's own name and addresses are added for you."
          error={err('extra_names')}
        >
          {(p) => <input {...p} spellCheck={false} {...text('extra_names')} />}
        </Field>
      )}

      {mode === 'files' && (
        <>
          <Field
            label="Certificate file"
            hint="A file in ./config/tls on the host (/config/tls in the container), e.g. fullchain.pem. Checked every 30 s; replace it any time."
            error={err('cert_file')}
            locked={locked.has('cert_file')}
          >
            {(p) => <input {...p} spellCheck={false} {...text('cert_file')} />}
          </Field>
          <Field
            label="Private key file"
            hint="A file in ./config/tls too, e.g. privkey.pem. Keep it readable by FerroSpot only."
            error={err('key_file')}
            locked={locked.has('key_file')}
          >
            {(p) => <input {...p} spellCheck={false} {...text('key_file')} />}
          </Field>
        </>
      )}

      {mode === 'acme' && (
        <>
          <Field
            label="Domain names"
            hint="Names that point at this station, separated by commas, e.g. hotspot.example.org."
            error={err('domains')}
          >
            {(p) => <input {...p} spellCheck={false} {...text('domains')} />}
          </Field>
          <Field
            label="Contact email (optional)"
            hint="The certificate authority writes here about problems. Not shared with anyone else."
            error={err('contact_email')}
          >
            {(p) => <input {...p} type="email" {...text('contact_email')} />}
          </Field>
          <fieldset>
            <legend>How the certificate authority checks the name</legend>
            <label className="choice">
              <input
                type="radio"
                name="https-challenge"
                checked={form.challenge === 'dns-01'}
                onChange={() => set('challenge', 'dns-01')}
              />
              <span>
                <strong>Through your DNS server (DNS-01, recommended)</strong>
                <span className="hint">
                  No open ports. Needs a DNS server that accepts signed updates (RFC 2136), e.g.
                  BIND or Knot. Allows *.wildcard names.
                </span>
              </span>
            </label>
            <label className="choice">
              <input
                type="radio"
                name="https-challenge"
                checked={form.challenge === 'http-01'}
                onChange={() => set('challenge', 'http-01')}
              />
              <span>
                <strong>Over the internet (HTTP-01)</strong>
                <span className="hint">
                  Forward port 80 on your router to the challenge port below. That port answers
                  certificate checks only; never forward the dashboard's own port.
                </span>
              </span>
            </label>
            {err('challenge') && <span className="field-error">{err('challenge')}</span>}
          </fieldset>

          {form.challenge === 'http-01' && (
            <Field
              label="Challenge port"
              hint="A separate port that answers the certificate authority's checks and nothing else. Forward port 80 on your router here."
              error={err('http01_port')}
            >
              {(p) => (
                <input {...p} inputMode="numeric" className="short" {...text('http01_port')} />
              )}
            </Field>
          )}

          {form.challenge === 'dns-01' && (
            <fieldset>
              <legend>DNS server (RFC 2136)</legend>
              <Field
                label="Server"
                hint="Name or address of the DNS server that holds the zone."
                error={err('dns_server')}
              >
                {(p) => <input {...p} spellCheck={false} {...text('dns_server')} />}
              </Field>
              <Field label="Port" error={err('dns_port')}>
                {(p) => (
                  <input {...p} inputMode="numeric" className="short" {...text('dns_port')} />
                )}
              </Field>
              <Field
                label="Zone"
                hint="The zone the domain names are in, e.g. example.org."
                error={err('dns_zone')}
              >
                {(p) => <input {...p} spellCheck={false} {...text('dns_zone')} />}
              </Field>
              <Field label="TSIG key name" error={err('tsig_key_name')}>
                {(p) => <input {...p} spellCheck={false} {...text('tsig_key_name')} />}
              </Field>
              <Field label="TSIG algorithm" error={err('tsig_algorithm')}>
                {(p) => (
                  <select
                    {...p}
                    value={form.tsig_algorithm}
                    onChange={(e) =>
                      set('tsig_algorithm', e.target.value as Form['tsig_algorithm'])
                    }
                  >
                    <option value="hmac-sha256">HMAC-SHA256</option>
                    <option value="hmac-sha512">HMAC-SHA512</option>
                  </select>
                )}
              </Field>
              <Field
                label="Wait after the update (seconds)"
                hint="Time for the record to reach every DNS server of the zone."
                error={err('propagation_secs')}
              >
                {(p) => (
                  <input
                    {...p}
                    inputMode="numeric"
                    className="short"
                    {...text('propagation_secs')}
                  />
                )}
              </Field>
              <DnsSecret set={s.dns_secret_set} onChanged={onSaved} />
            </fieldset>
          )}

          <details className="advanced">
            <summary>Advanced</summary>
            <Field
              label="ACME directory URL"
              hint={`Let's Encrypt is ${LETS_ENCRYPT}. Use another CA, or Let's Encrypt staging to test.`}
              error={err('directory_url')}
            >
              {(p) => <input {...p} type="url" spellCheck={false} {...text('directory_url')} />}
            </Field>
            <Field
              label="CA certificate file (optional)"
              hint="Only for a private ACME server whose certificate the system doesn't trust. A file in ./config/tls, e.g. ca.pem."
              error={err('ca_file')}
            >
              {(p) => <input {...p} spellCheck={false} {...text('ca_file')} />}
            </Field>
            <Field label="Renew this many days before expiry" error={err('renew_days_before')}>
              {(p) => (
                <input
                  {...p}
                  inputMode="numeric"
                  className="short"
                  {...text('renew_days_before')}
                />
              )}
            </Field>
          </details>

          <div className="field" data-invalid={err('accept_terms') ? true : undefined}>
            <label className="choice">
              <input
                type="checkbox"
                checked={form.accept_terms}
                onChange={(e) => set('accept_terms', e.target.checked)}
              />
              <span>
                <strong>I accept the certificate authority's terms of service</strong>
                <span className="hint">
                  For Let's Encrypt, see letsencrypt.org/repository. Required to get a certificate.
                </span>
              </span>
            </label>
            {err('accept_terms') && <span className="field-error">{err('accept_terms')}</span>}
          </div>
        </>
      )}

      <div className="actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save HTTPS settings'}
        </button>
        {result && (
          <span
            className={result.ok ? 'hint' : 'field-error'}
            role="status"
            data-testid="https-save-result"
          >
            {result.ok ? 'Saved. HTTPS updates in a moment.' : (errors.form ?? result.message)}
          </span>
        )}
      </div>
    </form>
  )
}

export function HttpsPanel({
  load,
  now,
  reload,
}: {
  load: Load<HttpsStatus>
  now: number
  reload: () => void
}) {
  const [retry, setRetry] = useState<SaveResult | null>(null)
  if (load.state !== 'ok') return null
  const s = load.data
  const canRetry = s.mode !== 'off' && (s.last_error !== null || s.mode === 'acme')
  return (
    <section className="https" aria-labelledby="https-heading" data-testid="https-panel">
      <h3 id="https-heading">HTTPS</h3>
      {s.state === 'off' ? (
        <p className="hint">
          Optional. The dashboard works over plain HTTP; turn HTTPS on to encrypt the connection.
        </p>
      ) : (
        <Details s={s} now={now} />
      )}
      {canRetry && (
        <div className="actions">
          <button
            type="button"
            className="quiet"
            onClick={() =>
              void retryHttps().then((r) => {
                setRetry(r)
                reload()
              })
            }
          >
            Try again now
          </button>
          {retry && !retry.ok && (
            <span className="field-error" role="status">
              {retry.message}
            </span>
          )}
        </div>
      )}
      {s.saved === null ? (
        <p className="hint">
          Save the station settings first: HTTPS settings are stored with them.
        </p>
      ) : (
        <details className="advanced">
          <summary>Change HTTPS settings</summary>
          <SettingsForm s={s} onSaved={reload} />
        </details>
      )}
    </section>
  )
}
