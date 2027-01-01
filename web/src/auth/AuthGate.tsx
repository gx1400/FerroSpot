// The app shows once someone is signed in (#10), or read-only to anyone while
// the anonymous view is on (decision 53, #228): then the pages behind sign-in
// (settings, system) send a viewer to `/login?next=<page>` and back. Without
// either: the sign-in page, or on first run the page that creates the admin
// account with the setup code from the container log. The rest of first-run
// setup is #127.
import {
  useEffect,
  useId,
  useState,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react'
import ActionButton from '../ActionButton.tsx'
import BrandLockup from '../BrandLockup.tsx'
import { t } from '../i18n/index.ts'
import { tRich } from '../i18n/rich.tsx'
import Icon from '../icons.tsx'
import Link from '../Link.tsx'
import { replace, usePathname, useSearch } from '../location.ts'
import { matchRoute, normalisePath } from '../routes.ts'
import {
  checkSession,
  createAdmin,
  LOGIN_PATH,
  loginUrl,
  MIN_PASSWORD_CHARS,
  nextPath,
  signIn,
  useAuth,
} from './session.ts'
import './auth.css'

/** localStorage key: set while this browser was last signed out, so the
 * next load waits for the session check instead of showing the app. */
export const SIGNED_OUT_HINT = 'ferrospot-signed-out'

function readHint(): boolean {
  try {
    return window.localStorage.getItem(SIGNED_OUT_HINT) === '1'
  } catch {
    return false
  }
}

function writeHint(signedOut: boolean) {
  try {
    if (signedOut) window.localStorage.setItem(SIGNED_OUT_HINT, '1')
    else window.localStorage.removeItem(SIGNED_OUT_HINT)
  } catch {
    // Storage blocked: every load just waits for the check.
  }
}

export default function AuthGate({ children }: { children: ReactNode }) {
  const auth = useAuth()
  const path = normalisePath(usePathname())
  const search = useSearch()
  const onLogin = path === LOGIN_PATH
  // A page a viewer may not see: where it sends them.
  const gated = auth.status === 'viewer' && !onLogin && matchRoute(path)?.signIn === true
  // Read once: whether this browser was signed out when it last looked.
  const [wasSignedOut] = useState(readHint)
  useEffect(() => {
    void checkSession()
  }, [])
  useEffect(() => {
    if (auth.status === 'signed-in' || auth.status === 'viewer') writeHint(false)
    else if (auth.status === 'signed-out' || auth.status === 'setup') writeHint(true)
  }, [auth.status])
  useEffect(() => {
    // Signed in on the sign-in page: back to where they came from.
    if (auth.status === 'signed-in' && onLogin) replace(nextPath(search))
    // A viewer on a page behind sign-in: to the sign-in page, and back after.
    else if (gated) replace(loginUrl(path + search + window.location.hash))
  }, [auth.status, onLogin, gated, path, search])
  switch (auth.status) {
    case 'signed-in':
      return onLogin ? null : <>{children}</>
    case 'viewer':
      return onLogin || gated ? <SignInPage viewer /> : <>{children}</>
    case 'checking':
      // Most loads are signed in: show the app at once instead of waiting a
      // round trip for the session check (first paint on a slow phone link,
      // NFR-11). If the check says otherwise, the sign-in page replaces it;
      // the app's requests meanwhile get 401 and change nothing.
      return wasSignedOut || onLogin ? (
        <p className="auth-wait" role="status">
          {t('auth.loading')}
        </p>
      ) : (
        <>{children}</>
      )
    case 'setup':
      return <SetupPage />
    case 'signed-out':
      return <SignInPage expired={auth.expired} />
    case 'unreachable':
      return (
        <AuthCard title={t('auth.unreachable.title')}>
          <p className="detail">{t('auth.unreachable.body')}</p>
          <button type="button" className="button primary" onClick={() => void checkSession()}>
            {t('auth.unreachable.retry')}
          </button>
        </AuthCard>
      )
  }
}

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = t('auth.pageTitle', { title })
  }, [title])
  return (
    <main className="auth-page" id="main">
      <div className="auth-column">
        {/* The large mark (#259): the tagline lockup, stacked on phones. */}
        <BrandLockup stack priority className="auth-lockup" />
        <section className="auth-card" aria-labelledby="auth-title">
          <h1 id="auth-title">{title}</h1>
          {children}
        </section>
      </div>
    </main>
  )
}

function Field({
  label,
  hint,
  ...input
}: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId()
  return (
    <div className="auth-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
      {hint && (
        <span id={`${id}-hint`} className="detail">
          {hint}
        </span>
      )}
    </div>
  )
}

/** Run `action` on submit: busy while it runs, its message shown after. */
function useSubmit(action: () => Promise<string | undefined> | string | undefined) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(undefined)
    const message = await action()
    // On success the gate swaps this page for the app.
    setError(message)
    setBusy(false)
  }
  return { busy, error, onSubmit }
}

function ErrorText({ error }: { error?: string }) {
  return (
    <p className="auth-error" role="alert">
      {error}
    </p>
  )
}

/** `viewer`: the anonymous view is on, so the dashboard is one click away. */
export function SignInPage({ expired, viewer }: { expired?: boolean; viewer?: boolean }) {
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('')
  const { busy, error, onSubmit } = useSubmit(() => signIn(username.trim(), password))
  return (
    <AuthCard title={t('auth.signIn.title')}>
      {expired && (
        <p className="auth-note" role="status">
          {t('auth.signIn.expired')}
        </p>
      )}

      <form className="auth-form" onSubmit={(e) => void onSubmit(e)}>
        <Field
          label={t('auth.field.username')}
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <Field
          label={t('auth.field.password')}
          name="password"
          type="password"
          autoComplete="current-password"
          required
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <ErrorText error={error} />
        <ActionButton type="submit" className="button primary" busy={busy}>
          <Icon name="lock" />
          {busy ? t('auth.signIn.busy') : t('auth.signIn.submit')}
        </ActionButton>
      </form>
      <details className="auth-help">
        <summary>{t('auth.signIn.forgot')}</summary>
        <p className="detail">{tRich('auth.signIn.forgotHelp', { file: <code>/data/secrets/accounts.json</code> })}</p>
      </details>
      {viewer && (
        <p className="auth-back">
          <Link to="/">
            <Icon name="left" />
            {t('auth.signIn.back')}
          </Link>
        </p>
      )}
    </AuthCard>
  )
}

export function SetupPage() {
  const [code, setCode] = useState('')
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const { busy, error, onSubmit } = useSubmit(() => {
    if ([...password].length < MIN_PASSWORD_CHARS) {
      return t('auth.setup.tooShort', { min: MIN_PASSWORD_CHARS })
    }
    if (password !== confirm) return t('auth.setup.mismatch')
    return createAdmin(code.trim(), username.trim(), password)
  })
  return (
    <AuthCard title={t('auth.setup.title')}>
      <p className="detail">{t('auth.setup.intro')}</p>
      <details className="auth-help" open>
        <summary>{t('auth.setup.where')}</summary>
        <p className="detail">
          {tRich('auth.setup.whereHelp', {
            podman: <code>podman logs ferrospot</code>,
            docker: <code>docker logs ferrospot</code>,
            line: <code>Setup code: XXXX-XXXX</code>,
          })}
        </p>
      </details>
      <form className="auth-form" onSubmit={(e) => void onSubmit(e)}>
        <Field
          label={t('auth.field.setupCode')}
          name="setup-code"
          className="mono"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder={t('auth.field.setupCodePlaceholder')}
          required
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <Field
          label={t('auth.field.username')}
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          hint={t('auth.field.usernameHint')}
          required
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <Field
          label={t('auth.field.password')}
          name="new-password"
          type="password"
          autoComplete="new-password"
          hint={t('auth.field.passwordHint', { min: MIN_PASSWORD_CHARS })}
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Field
          label={t('auth.field.passwordAgain')}
          name="confirm-password"
          type="password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <ErrorText error={error} />
        <ActionButton type="submit" className="button primary" busy={busy}>
          {busy ? t('auth.setup.busy') : t('auth.setup.submit')}
        </ActionButton>
      </form>
    </AuthCard>
  )
}
