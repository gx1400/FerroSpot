// About page (#259): the large tagline lockup, what this build is (with a
// Copy for bug reports), the update check and the project's links; and the
// Attributions page beside it. Both load as one lazy chunk (App.tsx), so the
// main bundle doesn't grow. Everything but the update check and the outside
// links works without internet. An anonymous viewer (decision 53) sees the
// build facts and the links; the update settings and the check are for
// signed-in users.
import { useEffect, useState, type ReactNode } from 'react'
import ActionButton from '../ActionButton.tsx'
import { useSignedIn } from '../auth/session.ts'
import { feedSlice, useFeedSlice } from '../connection.ts'
import Icon from '../icons.tsx'
import Link from '../Link.tsx'
import ProblemText from '../ProblemText.tsx'
import Skeleton from '../tiles/Skeleton.tsx'
import { t } from '../i18n/index.ts'
import { invalidate, useQuery } from '../query.ts'
import type { Load } from '../status.ts'
import {
  checkForUpdates,
  getAbout,
  getNotices,
  NPM_NOTICES,
  RUST_NOTICES,
  type Build,
  type Check,
  type Notices,
  type NoticeText,
  type UpdateSettings,
} from '../about/api.ts'
import {
  checkSummary,
  imageName,
  issueUrl,
  REPO_URL,
  shortCommit,
  versionText,
  versionWithCommit,
  when,
} from '../about/info.ts'
import { COMPONENTS, type Component } from '../about/components.ts'
import { copyText } from '../about/copy.ts'
import './about.css'

export const ABOUT_KEY = 'about'

/** Icons only these pages use, kept out of the main bundle's icon set
 * (Lucide `copy` and `external-link`, ISC, as icons.tsx). */
const LOCAL_ICONS = {
  copy: [
    'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z',
    'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2',
  ],
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
}

function LocalIcon({ name, className }: { name: keyof typeof LOCAL_ICONS; className?: string }) {
  return (
    <svg className={className ? `icon ${className}` : 'icon'} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {LOCAL_ICONS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}
const modemSlice = feedSlice('modem')

/** A link that leaves FerroSpot: new tab, no referrer, said so. */
export function Outside({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
      <LocalIcon name="external" className="outside-icon" />
      <span className="visually-hidden"> (opens in a new tab)</span>
    </a>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="about-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function Commit({ repo, sha }: { repo: string; sha?: string }) {
  if (!sha) return <span className="muted">Not recorded in this build</span>
  return (
    <Outside href={`${repo}/commit/${sha}`}>
      <code title={sha}>{shortCommit(sha)}</code>
    </Outside>
  )
}

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <>
      <button
        type="button"
        className="button"
        onClick={() => void copyText(text).then((ok) => setState(ok ? 'copied' : 'failed'))}
        data-testid="copy-version"
      >
        <LocalIcon name="copy" />
        Copy
      </button>
      <span role="status" className="about-copied">
        {state === 'copied' && 'Copied.'}
        {state === 'failed' && 'Copying was refused: select the text below and copy it.'}
      </span>
    </>
  )
}

function Version({ build, firmware }: { build: Build; firmware?: string }) {
  const text = versionText(build, firmware)
  const built = build.built && Date.parse(build.built)
  return (
    <section className="about-section" aria-labelledby="about-version">
      <div className="about-head">
        <h2 id="about-version">Version</h2>
        <CopyButton text={text} />
      </div>
      <dl className="about-facts" data-testid="about-version">
        <Fact label="FerroSpot">{versionWithCommit(build.version, build.commit)}</Fact>
        <Fact label="Commit">
          <Commit repo={REPO_URL} sha={build.commit} />
          {build.ref && <span className="muted"> {build.ref}</span>}
        </Fact>
        <Fact label="Built">{built ? when(built / 1000) : <span className="muted">Not recorded</span>}</Fact>
        <Fact label="Image">
          {imageName(build) ?? <span className="muted">Not a published image (a local or test build)</span>}
        </Fact>
        <Fact label="Architecture">{build.arch}</Fact>
        {build.upstream.map((u) => (
          <Fact key={u.name} label={u.name}>
            <Commit repo={u.repo} sha={u.commit} />
          </Fact>
        ))}
        <Fact label="Modem firmware">{firmware ?? <span className="muted">Not reported yet</span>}</Fact>
      </dl>
      <details className="about-text">
        <summary>Show as text</summary>
        <pre>{text}</pre>
      </details>
    </section>
  )
}

/** Rows in the Version list: five build facts, the four G4KLX programs and
 * the modem firmware. The skeleton draws as many, so nothing moves when the
 * facts arrive (#339). */
const VERSION_ROWS = 10

/** The Version section's shape while the build facts load. */
function VersionSkeleton() {
  return (
    <section className="about-section" aria-labelledby="about-version" aria-busy="true" data-testid="about-loading">
      <div className="about-head">
        <h2 id="about-version">Version</h2>
      </div>
      <p className="visually-hidden">{t('about.loading')}</p>
      <div className="about-facts" aria-hidden="true">
        {Array.from({ length: VERSION_ROWS }, (_, i) => (
          <div key={i} className="about-fact about-fact-skeleton">
            <span className="skeleton-line" />
            <span className="skeleton-line" />
          </div>
        ))}
      </div>
    </section>
  )
}

/** A failed load: the plain reason (api.ts) and a way to ask again. */
function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="about-error" role="alert">
      <p>
        <ProblemText text={message} />
      </p>
      <button type="button" className="button" onClick={retry}>
        <Icon name="reset" />
        {t('about.retry')}
      </button>
    </div>
  )
}

function Updates({ settings, build }: { settings: UpdateSettings; build: Build }) {
  const [check, setCheck] = useState<Check | undefined>(settings.last)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string>()
  const run = async () => {
    setBusy(true)
    setFailed(undefined)
    try {
      setCheck(await checkForUpdates())
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const summary = check && checkSummary(check)
  const tag = build.image_tag ?? 'main'
  return (
    <section className="about-section" aria-labelledby="about-updates">
      <h2 id="about-updates">Updates</h2>
      <p className="about-check" role="status" data-tone={failed ? 'error' : summary?.tone} data-testid="update-status">
        {busy && 'Checking…'}
        {!busy && failed && <ProblemText text={failed} />}
        {!busy && !failed && !summary && 'Not checked yet.'}
        {!busy && !failed && summary && (
          <>
            <ProblemText text={summary.text} />{' '}
            {summary.link && <Outside href={summary.link.href}>{summary.link.label}</Outside>}
          </>
        )}
      </p>
      {check && !busy && (
        <p className="detail">
          Checked {when(check.checked_at)}
          {check.automatic ? ' by the daily check' : ''}.
        </p>
      )}
      <ActionButton type="button" className="button primary" onClick={() => void run()} busy={busy}>
        <Icon name="reset" />
        Check for updates
      </ActionButton>
      <p className="detail">
        The check asks GitHub directly (<code className="about-url">{settings.url}</code>), naming only
        FerroSpot and its version. Daily check: <strong>{settings.check_daily ? 'on' : 'off'}</strong>{' '}
        (<code>check_daily</code> under <code>[updates]</code> in <code>ferrospot.toml</code>).
      </p>
      <p className="detail">
        FerroSpot doesn't update itself from this page. With Podman's auto-update (the{' '}
        <Outside href={`${REPO_URL}/blob/main/docs/quick-start.md#8-updates-backups-and-going-back`}>
          quick start
        </Outside>
        , step 4.3) the hotspot pulls a new <code>{tag}</code> image within the hour and restarts with it;
        settings and data stay. By hand: <code>podman pull {`ghcr.io/gx1400/ferrospot:${tag}`}</code>, then
        restart the container.
      </p>
    </section>
  )
}

function Links({ version }: { version: string }) {
  return (
    <section className="about-section" aria-labelledby="about-links">
      <h2 id="about-links">Project</h2>
      <ul className="about-links">
        <li>
          <Outside href={REPO_URL}>Source code on GitHub</Outside>
        </li>
        <li>
          <Outside href={issueUrl(version)}>Report a problem</Outside>
          <span className="detail"> A new issue with the version filled in.</span>
        </li>
        <li>
          Licence: GNU General Public License v3.0 or later (
          <Outside href={`${REPO_URL}/blob/main/LICENSE`}>LICENSE</Outside>)
        </li>
        <li>
          <Link to="/about/attributions">Attributions</Link>
          <span className="detail"> The software and data FerroSpot ships with, and their licences.</span>
        </li>
        <li>
          <Outside href={`${REPO_URL}/graphs/contributors`}>Contributors</Outside>
        </li>
        <li>
          <Outside href={`${REPO_URL}/blob/main/AI-DECLARATION.md`}>AI declaration</Outside>
        </li>
        <li>
          <Outside href={`${REPO_URL}/blob/main/CODE_OF_CONDUCT.md`}>Code of conduct</Outside>
        </li>
      </ul>
    </section>
  )
}

export default function About() {
  const signedIn = useSignedIn()
  // Signing in changes what the server answers (the update settings).
  const key = signedIn ? `${ABOUT_KEY}:signed-in` : ABOUT_KEY
  const about = useQuery(key, getAbout)
  const firmware = useFeedSlice(modemSlice).snapshot?.modem?.firmware
  const build = about.state === 'ok' ? about.data.build : undefined
  return (
    <section className="page about" aria-labelledby="page-title" data-testid="page-about">
      {/* The lockup above this page is drawn by App.tsx, outside the lazy
          chunk, so it loads beside it (the page's largest paint). */}
      <h1 id="page-title" tabIndex={-1}>
        About
      </h1>
      <p className="page-summary">
        FerroSpot runs a digital voice hotspot (MMDVM-Host and its gateways) in one container, with this
        dashboard to watch and set it up.
      </p>
      {about.state === 'loading' && <VersionSkeleton />}
      {about.state === 'error' && <LoadError message={about.message} retry={() => invalidate(key)} />}
      {about.state === 'ok' && (
        <>
          <Version build={about.data.build} firmware={firmware} />
          {/* Update settings and the check: signed in only (decision 53). */}
          {signedIn && about.data.updates && <Updates settings={about.data.updates} build={about.data.build} />}
        </>
      )}
      <Links version={build ? versionText(build, firmware) : 'FerroSpot (version unknown)'} />
    </section>
  )
}

// --- Attributions -----------------------------------------------------------

function ComponentRow({ c }: { c: Component }) {
  return (
    <li className="credit">
      <div className="credit-head">
        <strong>{c.url ? <Outside href={c.url}>{c.name}</Outside> : c.name}</strong>
        <span className="credit-licence">{c.license}</span>
      </div>
      <p className="detail">{c.what}</p>
      {c.credit && <p className="detail">{c.credit}</p>}
    </li>
  )
}

function LicenceText({ notices, t }: { notices: Notices; t: NoticeText }) {
  const [open, setOpen] = useState(false)
  const users = t.packages.map((i) => notices.packages[i]?.name).filter(Boolean)
  return (
    <details className="licence-text" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {t.license} <span className="muted">({users.join(', ')})</span>
      </summary>
      {/* Drawn only when opened: the Rust list has about 80 texts. */}
      {open && <pre>{t.text}</pre>}
    </details>
  )
}

/** A notices file, loaded once per visit (no refresh on focus: it doesn't
 * change while the server runs, and the Rust one is about 340 KB). */
function useNotices(url: string): [Load<Notices | undefined>, () => void] {
  const [state, setState] = useState<Load<Notices | undefined>>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const ctrl = new AbortController()
    getNotices(url, ctrl.signal).then(
      (data) => setState({ state: 'ok', data }),
      (e: unknown) => {
        if (!ctrl.signal.aborted) setState({ state: 'error', message: e instanceof Error ? e.message : String(e) })
      },
    )
    return () => ctrl.abort()
  }, [url, attempt])
  const retry = () => {
    setState({ state: 'loading' })
    setAttempt((n) => n + 1)
  }
  return [state, retry]
}

function NoticeList({ title, url, missing }: { title: string; url: string; missing: string }) {
  const [notices, retry] = useNotices(url)
  return (
    <section className="about-section" aria-labelledby={`notices-${title}`}>
      <h2 id={`notices-${title}`}>{title}</h2>
      {notices.state === 'loading' && (
        <div aria-busy="true">
          <Skeleton lines={4} />
        </div>
      )}
      {notices.state === 'error' && <LoadError message={notices.message} retry={retry} />}
      {notices.state === 'ok' && !notices.data && <p className="empty">{missing}</p>}
      {notices.state === 'ok' && notices.data && (
        <>
          <p className="detail">
            {notices.data.packages.length} packages, listed by {notices.data.source} when this build was made.
          </p>
          <ul className="package-list">
            {notices.data.packages.map((p) => (
              <li key={`${p.name}@${p.version}`}>
                {p.url ? <Outside href={p.url}>{p.name}</Outside> : p.name} <span className="muted">{p.version}</span>{' '}
                <span className="credit-licence">{p.license}</span>
              </li>
            ))}
          </ul>
          <h3>Licence texts</h3>
          {notices.data.texts.map((t, i) => (
            <LicenceText key={i} notices={notices.data!} t={t} />
          ))}
        </>
      )}
    </section>
  )
}

export function Attributions() {
  return (
    <section className="page about" aria-labelledby="page-title" data-testid="page-attributions">
      <p className="about-back">
        <Link to="/about">
          <Icon name="left" />
          About
        </Link>
      </p>
      <h1 id="page-title" tabIndex={-1}>
        Attributions
      </h1>
      <p className="page-summary">
        FerroSpot is free software under the GNU General Public License v3.0 or later. It builds on the work
        of many others; their programs, screens, fonts and data, and the licences they come under, are listed
        here.
      </p>
      <section className="about-section" aria-labelledby="credits-components">
        <h2 id="credits-components">Programs, screens, fonts and data</h2>
        <ul className="credits">
          {COMPONENTS.map((c) => (
            <ComponentRow key={c.name} c={c} />
          ))}
        </ul>
      </section>
      <NoticeList
        title="Web UI packages (npm)"
        url={NPM_NOTICES}
        missing="This copy of the web UI was built without its package list."
      />
      <NoticeList
        title="Server crates (Rust)"
        url={RUST_NOTICES}
        missing="This build has no crate list: the container image build makes it (about.toml)."
      />
    </section>
  )
}
