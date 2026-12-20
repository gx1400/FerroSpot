// Settings (#40, #125): the list of pages, and each task-oriented page
// generated from the config's JSON Schema (pages.ts, schema.ts). Edits on
// every page form one draft (store.ts), checked by the hotspot as you type
// and reviewed in the bar at the foot before it is applied. Loaded when
// Settings is first opened (App.tsx).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useCurrentRadio } from '../currentRadio.ts'
import Icon from '../icons.tsx'
import { t } from '../i18n/index.ts'
import Link from '../Link.tsx'
import { navigate, setLeaveGuard } from '../location.ts'
import Sheet from '../Sheet.tsx'
import { SETTINGS_PAGES } from '../routes.ts'
import { useStore } from '../store.ts'
import ToneIcon from '../ToneIcon.tsx'
import { configBase } from './api.ts'
import { List, Section } from './Fields.tsx'
import { byPath, diagnosticText, shownOn } from './model.ts'
import { PAGE_WORDS, PAGES, pagePaths, pageSpec, type PageSpec } from './pages.ts'
import Find from './Find.tsx'
import { useFindFocus } from './find.ts'
import ReviewBar from './Review.tsx'
import { discard, editor, isDirty, isWorking, loadEditor, type Editor } from './store.ts'
import { canApply, changedPages, list, settingName, staysInEditor } from './words.ts'
import './settings.css'

/** Mistakes the page doesn't show, with a link to the page that does. */
function Elsewhere({ e, spec }: { e: Editor; spec: PageSpec }) {
  const here = pagePaths(spec)
  const rows = e.errors
    .filter((d) => !shownOn(d.path, here.fields, here.tables))
    .map((d) => ({
      d,
      page: PAGES.find((p) => {
        const there = pagePaths(p)
        return p !== spec && shownOn(d.path, there.fields, there.tables)
      }),
    }))
  if (rows.length === 0 && e.more === 0) return null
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
  if (e.load === 'error') {
    return (
      <div className="cfg-load-error">
        <p className="cfg-error" role="alert">
          <ToneIcon tone="error" />
          <span>{e.loadError}</span>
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
        'list' in s ? <List key={i} list={s.list} editor={e} errors={errors} /> : <Section key={i} section={s} editor={e} errors={errors} />,
      )}
      {spec.note && <p className="detail cfg-note">{t(spec.note)}</p>}
      <Elsewhere e={e} spec={spec} />
    </form>
  )
}

/** Asked when an in-app link leaves the editor with unsaved changes. */
function LeaveDialog({ e, to, onClose, onReview }: { e: Editor; to: string; onClose: () => void; onReview: () => void }) {
  const pages = changedPages(e)
  const count = pages.reduce((n, p) => n + p.count, 0)
  return (
    <Sheet title={t('settings.leave.title')} onClose={onClose} testId="config-leave">
      <p>{t('settings.leave.body', { count, pages: list(pages.map((p) => t(PAGE_WORDS[p.page]!.title))) })}</p>
      <div className="cfg-actions cfg-leave-actions">
        <button type="button" className="button primary" onClick={onReview}>
          {t('settings.leave.review')}
        </button>
        <button
          type="button"
          className="button"
          onClick={() => {
            onClose()
            navigate(to, { force: true })
          }}
        >
          {t('settings.leave.keep')}
        </button>
        <button
          type="button"
          className="button cfg-danger"
          onClick={() => {
            discard()
            onClose()
            navigate(to, { force: true })
          }}
        >
          {t('settings.leave.discard')}
        </button>
      </div>
    </Sheet>
  )
}

export default function Settings({ page }: { page?: string }) {
  const base = configBase(useCurrentRadio())
  const e = useStore(editor, (s) => s)
  const spec = pageSpec(page)
  const dirty = isDirty(e)
  const [reviewing, setReviewing] = useState(false)
  const [leaving, setLeaving] = useState<string>()
  const [query, setQuery] = useState('')
  const changed = useMemo(() => new Map(changedPages(e).map((p) => [p.page, p.count])), [e])
  useEffect(() => {
    void loadEditor(base)
  }, [base])
  // Leaving the page with unsaved changes asks first (docs/ux.md).
  useEffect(() => {
    if (!dirty) return
    const ask = (ev: BeforeUnloadEvent) => ev.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [dirty])
  // In-app links out of the editor ask too (docs/ux.md): the draft is kept
  // if the user leaves, so it is still there when Settings opens again.
  // Not while an apply runs or waits: that was asked for.
  const working = isWorking(e)
  useEffect(() => {
    if (!dirty || working) return
    return setLeaveGuard((to) => {
      if (staysInEditor(to)) return true
      setLeaving(to)
      return false
    })
  }, [dirty, working])
  const closeLeave = useCallback(() => setLeaving(undefined), [])
  useFindFocus(spec, e.load === 'ready' && !!e.schema)
  const words = page ? PAGE_WORDS[page] : undefined
  return (
    <div className="cfg" data-page={spec ? page : undefined} data-testid={`page-settings${page ? `-${page}` : ''}`}>
      <nav className="cfg-list" aria-label={t('settings.nav')}>
        {!spec && (
          <h1 id="page-title" tabIndex={-1}>
            {t('settings.title')}
          </h1>
        )}
        <Find query={query} setQuery={setQuery} />
        <ul hidden={query.trim() !== ''}>
          {SETTINGS_PAGES.map((p) => (
            <li key={p.page}>
              <Link to={`/settings/${p.page}`} aria-current={p.page === page ? 'page' : undefined}>
                <span>
                  <strong>{t(PAGE_WORDS[p.page]!.title)}</strong>
                  <span className="detail">{t(PAGE_WORDS[p.page]!.summary)}</span>
                  {changed.has(p.page) && (
                    <span className="cfg-list-changed">{t('settings.list.changed', { count: changed.get(p.page)! })}</span>
                  )}
                </span>
                <Icon name="right" />
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {spec && words ? (
        <section className="cfg-content" aria-labelledby="page-title">
          <Link to="/settings" className="back-link">
            <Icon name="left" />
            {t('settings.title')}
          </Link>
          <h1 id="page-title" tabIndex={-1}>
            {t(words.title)}
          </h1>
          <p className="page-summary">{t(words.summary)}</p>
          <Body e={e} spec={spec} />
        </section>
      ) : (
        <section className="cfg-content cfg-pick" aria-label={t('settings.pick')}>
          <p className="detail">{t('settings.pickHelp')}</p>
        </section>
      )}
      <ReviewBar editor={e} open={reviewing} setOpen={setReviewing} />
      {leaving !== undefined && (
        <LeaveDialog
          e={e}
          to={leaving}
          onClose={closeLeave}
          onReview={() => {
            setLeaving(undefined)
            if (canApply(e)) setReviewing(true)
          }}
        />
      )}
    </div>
  )
}
