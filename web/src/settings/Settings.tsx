// Settings (#40, #125): the list of pages, and each task-oriented page
// generated from the config's JSON Schema (pages.ts, schema.ts). Edits on
// every page form one draft (store.ts), checked by the hotspot as you type
// and reviewed in the bar at the foot before it is applied. Loaded when
// Settings is first opened (App.tsx).
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { lazyPage } from '../chunk.ts'
import { useCurrentRadio } from '../currentRadio.ts'
import Icon from '../icons.tsx'
import { t } from '../i18n/index.ts'
import Link from '../Link.tsx'
import { setLeaveGuard } from '../location.ts'
import ProblemText from '../ProblemText.tsx'
import { LISTED_SETTINGS } from '../routes.ts'
import { useStore } from '../store.ts'
import ToneIcon from '../ToneIcon.tsx'
import { configBase } from './api.ts'
import { List, Section } from './Fields.tsx'
import { byPath, diagnosticText, shownOn } from './model.ts'
import { useCapabilities } from './modeSupport.ts'
import { NotOnThisRadio, RadioSection } from './RadioModes.tsx'
import { hiddenModes, MODE_NAMES, PAGE_WORDS, PAGES, pagePaths, pageShown, pageSpec, sectionMode, sectionShown, type Mode, type PageSpec } from './pages.ts'
import LeaveDialog from './Leave.tsx'
import ReviewBar from './Review.tsx'
import { useLoginFocus } from './networkLogin.ts'
import { discard, editor, forgetDiscarded, isDirty, isWorking, loadEditor, type Editor } from './store.ts'
import { settingName, unsavedByPage } from './words.ts'
import { loadReflectors } from './ysf/reflectors.ts'
import './settings.css'

/** Whether `to` is a settings page (or the list): moving there keeps the
 * draft in view, so it never asks. */
const inSettings = (to: string) => /^\/settings(?:[/?#]|$)/.test(to)

// Security (decision 53) saves on its own, outside the draft: its form is
// loaded when first opened and drawn in the page's tile (#429).
const SecurityForm = lazyPage(() => import('../pages/Security.tsx'))
// Account (#701) too: the operator's own password, outside the draft.
const AccountForm = lazyPage(() => import('../pages/Account.tsx'))
// The demo's clickable prototypes of pages not built yet (decision 21), in
// the tile too. `MODE` is a build-time constant, so normal builds drop them;
// they have no route to those pages either (#575).
const PrototypeBody =
  import.meta.env.MODE === 'demo'
    ? lazyPage(() => import('../demo/prototypes/Settings.tsx').then((m) => ({ default: m.PrototypeBody })))
    : undefined

/** The mode whose hidden section holds `path` in `doc`, if any (#355). */
function offMode(path: string, doc: Editor['draft']): Mode | undefined {
  for (const p of PAGES) {
    for (const s of p.sections) {
      const mode = sectionMode(s)
      if (!mode || sectionShown(s, doc)) continue
      const there = pagePaths({ ...p, sections: [s] })
      if (shownOn(path, there.fields, there.tables)) return mode
    }
  }
  return undefined
}

/** Mistakes the page doesn't show, with a link to the page that does. A
 * mistake in the settings of a mode that is off (the server still checks
 * some of them) names the mode instead, so it is never hidden (#355). */
function Elsewhere({ e, spec }: { e: Editor; spec: PageSpec }) {
  const here = pagePaths(spec, e.draft)
  const all = e.errors
    .filter((d) => !shownOn(d.path, here.fields, here.tables))
    .map((d) => ({
      d,
      page: PAGES.find((p) => {
        const there = pagePaths(p, e.draft)
        return p !== spec && shownOn(d.path, there.fields, there.tables)
      }),
      mode: d.path ? offMode(d.path, e.draft) : undefined,
    }))
  const off = all.filter((r) => r.mode)
  const rows = all.filter((r) => !r.mode)
  if (rows.length === 0 && off.length === 0 && e.more === 0) return null
  return (
    <>
      {off.length > 0 && (
        <section className="cfg-elsewhere" aria-labelledby="cfg-off-errors">
          <h2 id="cfg-off-errors">{t('settings.mode.offErrorsTitle')}</h2>
          <ul>
            {off.map(({ d, mode }, i) => (
              <li key={i}>
                <ToneIcon tone="error" />
                <span>
                  {t('settings.mode.offError', { mode: MODE_NAMES[mode!], setting: settingName(d.path, e.draft), problem: diagnosticText(d) })}{' '}
                  <Link to="/settings/modes">{t('settings.mode.openModes')}</Link>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(rows.length > 0 || e.more > 0) && <OtherPages e={e} rows={rows} />}
    </>
  )
}

function OtherPages({ e, rows }: { e: Editor; rows: { d: Editor['errors'][number]; page?: PageSpec }[] }) {
  return (
    <section className="cfg-elsewhere" aria-labelledby="cfg-elsewhere">
      <h2 id="cfg-elsewhere">{t('settings.elsewhere.title')}</h2>
      <ul>
        {rows.map(({ d, page }, i) => (
          <li key={i}>
            <ToneIcon tone="error" />
            <span>
              {d.path
                ? t('settings.elsewhere.item', { setting: settingName(d.path, e.draft), problem: diagnosticText(d) })
                : diagnosticText(d)}{' '}
              {page && <Link to={`/settings/${page.page}`}>{t('settings.elsewhere.open', { page: t(PAGE_WORDS[page.page]!.title) })}</Link>}
            </span>
          </li>
        ))}
        {e.more > 0 && <li className="detail">{t('settings.review.more', { count: e.more })}</li>}
      </ul>
    </section>
  )
}

function Body({ e, spec }: { e: Editor; spec: PageSpec }) {
  const errors = useMemo(() => byPath(e.errors), [e.errors])
  useLoginFocus(e)
  const caps = useCapabilities()
  if (e.load === 'error') {
    return (
      <div className="cfg-load-error">
        <p className="cfg-error" role="alert">
          <ToneIcon tone="error" />
          <span>{e.loadError && <ProblemText text={e.loadError} />}</span>
        </p>
        <button type="button" className="button" onClick={() => e.base && void loadEditor(e.base, true)}>
          {t('settings.load.retry')}
        </button>
      </div>
    )
  }
  if (e.load !== 'ready' || !e.schema) return <p className="empty">{t('settings.load.loading')}</p>
  return (
    <form className="cfg-form" onSubmit={(ev) => ev.preventDefault()} noValidate>
      {e.missing && <p className="cfg-note">{t('settings.load.missing')}</p>}
      {spec.sections.map((s, i) =>
        !sectionShown(s, e.draft) ? null : 'list' in s ? (
          <List key={i} list={s.list} editor={e} errors={errors} />
        ) : s.radioMode ? (
          <RadioSection key={i} mode={s.radioMode} caps={caps} section={s} editor={e} errors={errors} />
        ) : (
          <Section key={i} section={s} editor={e} errors={errors} />
        ),
      )}
      {spec.page === 'modes' && <NotOnThisRadio caps={caps} />}
      {hiddenModes(spec, e.draft).map((mode) => (
        <p key={mode} className="detail cfg-mode-hint" data-mode={mode}>
          {t('settings.mode.hidden', { mode: MODE_NAMES[mode] })}{' '}
          <Link to="/settings/modes">{t('settings.mode.openModes')}</Link>
        </p>
      ))}
      <Elsewhere e={e} spec={spec} />
    </form>
  )
}

/** Whether the settings list shows `entry`: a page made only of mode
 * sections leaves it while none of its modes is on in the draft (#355),
 * unless it is the page open now. */
function listed(entry: string, open: string | undefined, e: Editor): boolean {
  const spec = pageSpec(entry)
  return !spec || e.load !== 'ready' || entry === open || pageShown(spec, e.draft)
}

export default function Settings({ page }: { page?: string }) {
  const base = configBase(useCurrentRadio())
  const e = useStore(editor, (s) => s)
  const spec = pageSpec(page)
  const dirty = isDirty(e)
  useEffect(() => {
    void loadEditor(base)
  }, [base])
  // Network logins asks for the YSF reflector list with the config, not
  // once its form is drawn: the list's notice is otherwise the page's last
  // big paint (#571, the low-end phone's LCP budget). A failure is asked
  // for again by the picker.
  useEffect(() => {
    if (page === 'networks') loadReflectors().catch(() => {})
  }, [page])
  // Leaving the page with unsaved changes asks first (docs/ux.md).
  useEffect(() => {
    if (!dirty) return
    const ask = (ev: BeforeUnloadEvent) => ev.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [dirty])
  // *Undo* for discarded changes lasts until Settings is left (#337).
  useEffect(() => forgetDiscarded, [])
  // An in-app move out of Settings with unsaved changes asks first (#337):
  // not between settings pages, nor while an apply runs or waits.
  const working = isWorking(e)
  const [leaving, setLeaving] = useState<{ go: () => void }>()
  useEffect(() => {
    if (!dirty || working) return
    return setLeaveGuard((to, go) => {
      if (inSettings(to)) return false
      setLeaving({ go })
      return true
    })
  }, [dirty, working])
  const stay = useCallback(() => setLeaving(undefined), [])
  const leaveNow = (drop: boolean) => {
    setLeaving(undefined)
    if (drop) discard()
    leaving?.go()
  }
  const unsaved = useMemo(() => new Map(unsavedByPage(e).map((g) => [g.page, g.count])), [e])
  // Every settings page has words; a config editor page also has a spec.
  const words = page ? PAGE_WORDS[page] : undefined
  const loading = <p className="empty">{t('settings.load.loading')}</p>
  return (
    <div className="cfg" data-page={words ? page : undefined} data-testid={`page-settings${page ? `-${page}` : ''}`}>
      <nav className="cfg-list" aria-label={t('settings.nav')}>
        {!words && (
          <h1 id="page-title" tabIndex={-1}>
            {t('settings.title')}
          </h1>
        )}
        <ul>
          {LISTED_SETTINGS.filter((p) => listed(p.page, page, e)).map((p) => {
            const title = t(PAGE_WORDS[p.page]!.title)
            const count = unsaved.get(p.page)
            const changed = count ? t('settings.list.changed', { count }) : undefined
            return (
              <li key={p.page}>
                <Link to={`/settings/${p.page}`} aria-current={p.page === page ? 'page' : undefined}>
                  <span>
                    <strong>
                      {title}
                      {changed && <span className="cfg-sep">{t('settings.list.changedSep')}</span>}
                    </strong>
                    {/* In place of the summary on a phone, a second line on
                        desktop; the link reads "Modes, 2 unsaved changes". */}
                    {changed ? (
                      <>
                        {' '}
                        <span className="cfg-unsaved">{changed}</span>
                      </>
                    ) : (
                      <span className="detail">{t(PAGE_WORDS[p.page]!.summary)}</span>
                    )}
                  </span>
                  <Icon name="right" />
                </Link>
              </li>
            )
          })}
        </ul>
      </nav>
      {page && words ? (
        <section className="cfg-content" aria-labelledby="page-title">
          <Link to="/settings" className="back-link">
            <Icon name="left" />
            {t('settings.title')}
          </Link>
          <h1 id="page-title" tabIndex={-1}>
            {t(words.title)}
          </h1>
          {/* No line under the h1 (#569): the summary is in the list and the search. */}
          {spec ? (
            <Body e={e} spec={spec} />
          ) : (
            <Suspense fallback={loading}>
              {page === 'security' ? (
                <SecurityForm />
              ) : page === 'account' ? (
                <AccountForm />
              ) : (
                PrototypeBody && <PrototypeBody page={page} />
              )}
            </Suspense>
          )}
        </section>
      ) : (
        <section className="cfg-content cfg-pick" aria-label={t('settings.pick')}>
          <p className="detail">{t('settings.pickHelp')}</p>
        </section>
      )}
      {/* The draft's bar shows with the pages that edit it, not beside
          Security's own Save or a page that isn't built. */}
      {(spec || !page) && <ReviewBar editor={e} />}
      {leaving && <LeaveDialog editor={e} onStay={stay} onLeave={() => leaveNow(false)} onDiscard={() => leaveNow(true)} />}
    </div>
  )
}
