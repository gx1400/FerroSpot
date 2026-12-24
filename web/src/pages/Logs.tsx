// System → Logs (#28, decision 69): the services' log lines, live. Filter by
// service and level, search, pause, copy and download what the filters
// show. The list is windowed (activity/virtual.ts): only the lines in view
// are drawn, so a fast stream doesn't freeze the page. The hotspot masks
// credentials before it keeps a line, so a copy or a download holds none.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react'
import { rowWindow } from '../activity/virtual.ts'
import { feedSlice, useFeedSlice } from '../connection.ts'
import { openDisplaySettings } from '../displaySheet.ts'
import { t } from '../i18n/index.ts'
import Icon from '../icons.tsx'
import Link from '../Link.tsx'
import { currentPath, replace, useSearch } from '../location.ts'
import {
  DEFAULT_FILTERS,
  downloadName,
  filterLines,
  filtersQuery,
  isFiltered,
  isoTime,
  LEVELS,
  linesText,
  parseFilters,
  SEARCH_MAX,
  serviceName,
  SERVICES,
  type LogFilters,
  type LogLevel,
  type LogLine,
} from '../logs/model.ts'
import { useLogs } from '../logs/useLogs.ts'
import { useDisplayPrefs, useLogClock } from '../prefs/display.ts'
import { ROUTES } from '../routes.ts'
import StatusChip from '../tiles/StatusChip.tsx'
import Toggletip from '../Toggletip.tsx'
import './logs.css'

const ROUTE = ROUTES.find((r) => r.id === 'system-logs')!
const HOST = feedSlice('host')

/** Row height until the first row is measured (CSS sets the real one). */
const DEFAULT_ROW_PX = 24
/** How often the opt-in summary for screen readers may speak. */
export const ANNOUNCE_MS = 10_000
/** Lines the server keeps per service (`log::LINES_MAX`), for the footer. */
const SERVER_LINES = 300

const LEVEL_OPTION: Readonly<Record<LogLevel, () => string>> = {
  debug: () => t('logs.levelOption.debug'),
  info: () => t('logs.levelOption.info'),
  warning: () => t('logs.levelOption.warning'),
  error: () => t('logs.levelOption.error'),
}

const LEVEL_WORD: Readonly<Record<LogLevel, () => string>> = {
  debug: () => t('logs.level.debug'),
  info: () => t('logs.level.info'),
  warning: () => t('logs.level.warning'),
  error: () => t('logs.level.error'),
}

export default function Logs() {
  const logs = useLogs()
  const search = useSearch()
  const filters = useMemo(() => parseFilters(search), [search])
  const setFilters = useCallback((f: LogFilters) => replace(currentPath() + filtersQuery(f)), [])
  const [clock, utc] = useLogClock()
  const [{ help }] = useDisplayPrefs()
  const host = useFeedSlice(HOST).snapshot?.host

  /** While paused: the lines as they were, and how many had come by then. */
  const [frozen, setFrozen] = useState<{ lines: LogLine[]; at: number }>()
  const paused = frozen !== undefined
  const lines = frozen?.lines ?? logs.lines
  const shown = useMemo(() => filterLines(lines, filters), [lines, filters])
  const fresh = frozen ? logs.received - frozen.at : 0

  const pause = useCallback(() => setFrozen((f) => f ?? { lines: logs.lines, at: logs.received }), [logs.lines, logs.received])
  const resume = () => setFrozen(undefined)

  const [message, setMessage] = useState<{ ok: boolean; text: string }>()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(linesText(shown, utc))
      setMessage({ ok: true, text: t('logs.copied', { n: shown.length }) })
    } catch {
      setMessage({ ok: false, text: t('logs.copyFailed') })
    }
  }
  const download = () => {
    const blob = new Blob([linesText(shown, utc)], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = downloadName(host, Date.now())
    document.body.append(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    setMessage({ ok: true, text: t('logs.downloaded', { n: shown.length }) })
  }

  return (
    <section className="page logs-page" aria-labelledby="page-title" data-testid="page-system-logs">
      <Link to="/system" className="back-link">
        <Icon name="left" />
        {t('logs.back')}
      </Link>
      <div className="logs-title">
        <h1 id="page-title" tabIndex={-1}>
          {ROUTE.title}
        </h1>
        <StreamChip state={logs.state} paused={paused} />
      </div>
      <p className="page-summary">{t('logs.summaryText')}</p>
      <FilterBar filters={filters} onChange={setFilters} />
      <div className="logs-actions">
        {paused ? (
          <button type="button" className="button primary" onClick={resume} data-testid="logs-resume">
            <Icon name="play" />
            {t('logs.resume', { n: fresh })}
          </button>
        ) : (
          <button type="button" className="button" onClick={pause} data-testid="logs-pause">
            <Icon name="pause" />
            {t('logs.pause')}
          </button>
        )}
        <button type="button" className="button" onClick={() => void copy()} disabled={shown.length === 0} data-testid="logs-copy">
          <Icon name="copy" />
          {t('logs.copy')}
        </button>
        {/* What the hotspot keeps and what a copy holds: behind the (i),
            which wraps with Download, or a line under the list with Help
            text: Detailed (#575). */}
        <span className="logs-download">
          <button type="button" className="button" onClick={download} disabled={shown.length === 0} data-testid="logs-download">
            <Icon name="download" />
            {t('logs.download')}
          </button>
          {help !== 'detailed' && <Toggletip label={t('logs.download')} text={t('logs.footer', { n: SERVER_LINES })} />}
        </span>
        <Announcer received={logs.received} problems={logs.receivedProblems} />
      </div>
      <p className="logs-count detail" data-testid="logs-count">
        {t('logs.count', {
          filtered: shown.length === lines.length ? 'no' : 'yes',
          shown: shown.length,
          total: lines.length,
          paused: paused ? 'yes' : 'no',
        })}{' '}
        {t('logs.zone', { zone: utc ? 'utc' : 'local' })}{' '}
        <button type="button" className="link-button" onClick={() => openDisplaySettings()}>
          {t('logs.zoneChange')}
        </button>
      </p>
      <p className={message?.ok === false ? 'form-error' : 'detail'} role="status" data-testid="logs-message">
        {message?.text}
      </p>
      {logs.state !== 'open' && logs.lines.length === 0 ? (
        <p className="empty">{logs.state === 'error' ? t('logs.unreachable') : t('logs.loading')}</p>
      ) : lines.length === 0 ? (
        <p className="empty">{t('logs.empty')}</p>
      ) : shown.length === 0 ? (
        <p className="empty">
          {t('logs.noMatch')}{' '}
          <button type="button" className="button" onClick={() => setFilters(DEFAULT_FILTERS)}>
            {t('logs.clearFilters')}
          </button>
        </p>
      ) : (
        <LogList lines={shown} follow={!paused} clock={clock} utc={utc} onScrollUp={pause} />
      )}
      {help === 'detailed' && <p className="detail logs-end">{t('logs.footer', { n: SERVER_LINES })}</p>}
    </section>
  )
}

function StreamChip({ state, paused }: { state: 'connecting' | 'open' | 'error'; paused: boolean }) {
  if (state === 'open' && paused) return <StatusChip tone="pending" text={t('logs.state.paused')} testId="logs-state" />
  if (state === 'open') return <StatusChip tone="ok" text={t('logs.state.live')} testId="logs-state" />
  if (state === 'error') return <StatusChip tone="warn" text={t('logs.state.reconnecting')} testId="logs-state" />
  return <StatusChip tone="pending" text={t('logs.state.connecting')} testId="logs-state" />
}

// --- Filters ---------------------------------------------------------------

function FilterBar({ filters, onChange }: { filters: LogFilters; onChange: (f: LogFilters) => void }) {
  const id = useId()
  const set = (patch: Partial<LogFilters>) => onChange({ ...filters, ...patch })
  return (
    <form className="logs-filters" role="search" aria-label={t('logs.filter.label')} onSubmit={(e) => e.preventDefault()}>
      <div className="field">
        <label htmlFor={`${id}-service`}>{t('logs.filter.service')}</label>
        <select id={`${id}-service`} value={filters.service} onChange={(e) => set({ service: e.target.value })} data-testid="logs-service">
          <option value="">{t('logs.filter.allServices')}</option>
          {SERVICES.map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${id}-level`}>{t('logs.filter.level')}</label>
        <select
          id={`${id}-level`}
          value={filters.level}
          onChange={(e) => set({ level: e.target.value as LogLevel })}
          data-testid="logs-level"
        >
          {LEVELS.map((level) => (
            <option key={level} value={level}>
              {LEVEL_OPTION[level]()}
            </option>
          ))}
        </select>
      </div>
      <div className="field field-search">
        <label htmlFor={`${id}-q`}>{t('logs.filter.search')}</label>
        <input
          id={`${id}-q`}
          type="search"
          value={filters.q}
          maxLength={SEARCH_MAX}
          placeholder={t('logs.filter.searchPlaceholder')}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => set({ q: e.target.value })}
          data-testid="logs-search"
        />
      </div>
      {isFiltered(filters) && (
        <button type="button" className="button ghost logs-clear" onClick={() => onChange(DEFAULT_FILTERS)}>
          {t('logs.clearFilters')}
        </button>
      )}
    </form>
  )
}

// --- Announcements -----------------------------------------------------------

/** Opt-in, for screen readers: at most every `ANNOUNCE_MS`, how many lines
 * came and how many were problems. Never one announcement per line. */
function Announcer({ received, problems }: { received: number; problems: number }) {
  const [on, setOn] = useState(false)
  const [text, setText] = useState('')
  const said = useRef({ received, problems })
  const latest = useRef({ received, problems })
  useEffect(() => {
    latest.current = { received, problems }
  }, [received, problems])
  useEffect(() => {
    if (!on) return
    said.current = latest.current
    const timer = setInterval(() => {
      const now = latest.current
      const n = now.received - said.current.received
      if (n > 0) setText(t('logs.announceText', { n, problems: now.problems - said.current.problems }))
      said.current = now
    }, ANNOUNCE_MS)
    return () => clearInterval(timer)
  }, [on])
  return (
    <>
      <label className="check logs-announce">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked)
            setText('')
          }}
          data-testid="logs-announce"
        />
        {t('logs.announce')}
      </label>
      <p className="visually-hidden" role="status" data-testid="logs-announcement">
        {text}
      </p>
    </>
  )
}

// --- The list ----------------------------------------------------------------

function LogList({
  lines,
  follow,
  clock,
  utc,
  onScrollUp,
}: {
  lines: LogLine[]
  /** Keep the newest line in view. */
  follow: boolean
  clock: (t: number) => string
  utc: boolean
  /** The user scrolled up from the newest line: the page pauses. */
  onScrollUp: () => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const hint = useId()
  const [view, setView] = useState({ top: 0, height: 480 })
  const [rowH, setRowH] = useState(DEFAULT_ROW_PX)

  const measure = useCallback(() => {
    const el = scroller.current
    if (!el) return
    const h = el.querySelector('li')?.offsetHeight
    if (h) setRowH(h)
    const next = { top: el.scrollTop, height: el.clientHeight || 480 }
    setView((v) => (v.top === next.top && v.height === next.height ? v : next))
  }, [])

  // Follow the size of the box (the window, the sidebar).
  useEffect(() => {
    measure()
    const el = scroller.current
    const resize = typeof ResizeObserver === 'function' && el ? new ResizeObserver(measure) : undefined
    if (el) resize?.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      resize?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [measure])

  // Following: the newest line stays in view as lines come.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!follow || !el) return
    el.scrollTop = el.scrollHeight
    measure()
  }, [follow, lines, rowH, measure])

  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    const fromBottom = el.scrollHeight - el.clientHeight - el.scrollTop
    if (follow && fromBottom > rowH * 1.5) onScrollUp()
    measure()
  }

  const win = rowWindow(lines.length, rowH, view.top, view.height)
  return (
    <>
      <p id={hint} className="visually-hidden">
        {t('logs.list.hint')}
      </p>
      <div
        ref={scroller}
        className="log-scroll"
        role="region"
        aria-label={t('logs.list.label')}
        aria-describedby={hint}
        tabIndex={0}
        onScroll={onScroll}
        data-testid="logs-list"
      >
        <ol className="log-list" style={{ height: win.height }}>
          {win.indices.map((i) => {
            const line = lines[i]!
            return (
              <li
                key={`${line.t}-${i}-${line.service}`}
                className="log-row"
                data-level={line.level}
                style={{ top: i * rowH }}
                aria-setsize={lines.length}
                aria-posinset={i + 1}
              >
                <time className="log-time" dateTime={isoTime(line.t, utc)}>
                  {clock(line.t)}
                </time>{' '}
                <span className="log-service" translate="no">
                  {serviceName(line.service)}
                </span>{' '}
                <span className="log-level">{LEVEL_WORD[line.level]()}</span>{' '}
                <span className="log-message" translate="no">
                  {line.message}
                </span>
              </li>
            )
          })}
        </ol>
      </div>
    </>
  )
}
