// `/activity` (#39, docs/ux.md "Page map"): every call the history holds
// (activity/history.ts), with callsign search, mode, target, RF/Network and time
// range filters, a heartbeat bar of what matches, and a detail sheet per
// call. The list is windowed (activity/virtual.ts) and turns into cards on
// narrow screens (CSS container query), with no sideways scroll. Noise
// reduction (#178, activity/noise.ts): kerchunks hidden unless asked for,
// the live call on top, and an optional row per station.
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import CallDetail, { LateEntry } from '../activity/CallDetail.tsx'
import CallsHead from '../activity/CallsHead.tsx'
import {
  callFilter,
  filterOptions,
  filtersQuery,
  isFiltered,
  isNarrowed,
  MAX_FILTER_LENGTH,
  moreFiltersOn,
  NO_FILTERS,
  parseFilters,
  RANGES,
  resultSummary,
  SOURCES,
  type Filters,
} from '../activity/filters.ts'
import HeartbeatBar from '../activity/HeartbeatBar.tsx'
import { HISTORY_CAP, useCallHistory } from '../activity/history.ts'
import { isKerchunk, latestPerStation, liveFirst, stationKey } from '../activity/noise.ts'
import { moveFocus, rowWindow } from '../activity/virtual.ts'
import { useNotLive, wantFullHistory } from '../connection.ts'
import { pageScroller, useDeviceClass } from '../deviceClass.ts'
import type { Call } from '../feed.ts'
import { t } from '../i18n/index.ts'
import Icon from '../icons.tsx'
import { callDuration, callKeys, callMode, callNote, isActive } from '../format.ts'
import { thresholdText, useClock, useDisplayPrefs, windowMs, WINDOWS } from '../prefs/display.ts'
import { currentPath, replace, useSearch } from '../location.ts'
import Sheet from '../Sheet.tsx'
import { direction } from '../statusBar.ts'
import { useMinute, useNow } from '../ticker.ts'
import ToneIcon from '../ToneIcon.tsx'
import Callsign from '../tiles/Callsign.tsx'
import LookupLink from '../tiles/LookupLink.tsx'
import ModeTag from '../tiles/ModeTag.tsx'
import Skeleton from '../tiles/Skeleton.tsx'
import Source from '../tiles/Source.tsx'
import StatusChip from '../tiles/StatusChip.tsx'
import './activity.css'

interface Row {
  call: Call
  callKey: string
  /** What the row stands for: its call or, when folded, its station. A new
   * call of a station moves its row, which keeps the focus (#966). */
  key: string
  /** Calls the row stands for, when folded per station. */
  count?: number
}

/** Row height until the first row is measured (CSS sets the real one). */
const DEFAULT_ROW_PX = 44

export default function Activity() {
  // The dashboard's stream carries only the latest calls; this page asks
  // for the whole last hour (#234).
  useEffect(wantFullHistory, [])
  const history = useCallHistory()
  const stale = useNotLive() && history.ready
  const live = history.stream === 'open'
  const search = useSearch()
  const filters = useMemo(() => parseFilters(search), [search])
  const setFilters = useCallback((next: Filters) => replace(currentPath() + filtersQuery(next)), [])
  const minute = useMinute()
  const [prefs] = useDisplayPrefs()

  // Every call in the history window (display settings), newest first.
  const rows = useMemo(() => {
    const span = windowMs(prefs.window)
    const now = minute * 60_000 + 59_999
    const calls =
      span === Infinity ? history.calls : history.calls.filter((c) => !(now - Date.parse(c.started) > span))
    const keys = callKeys(calls)
    return calls.map((call, i): Row => ({ call, callKey: keys[i]!, key: keys[i]! }))
  }, [history.calls, prefs.window, minute])
  // What the filters match; the heartbeat bar counts kerchunks too.
  const matched = useMemo(() => {
    const keep = callFilter(filters, minute * 60_000 + 59_999)
    return rows.filter((r) => keep(r.call))
  }, [rows, filters, minute])
  const matchedCalls = useMemo(() => matched.map((r) => r.call), [matched])
  const hideShort = prefs.kerchunkS > 0 && !filters.kerchunks
  // The row last focused or opened stays even when its call turns out to be
  // a kerchunk (a live call that ends after 0.4 s), so it never disappears
  // under the user's focus or from behind its open sheet.
  const [pinned, setPinned] = useState<string>()
  const kept = useMemo(
    () =>
      hideShort ? matched.filter((r) => r.callKey === pinned || !isKerchunk(r.call, prefs.kerchunkS)) : matched,
    [matched, hideShort, prefs.kerchunkS, pinned],
  )
  const shown = useMemo(() => {
    const ordered = liveFirst(kept, (r) => r.call)
    if (!filters.stations) return ordered
    return latestPerStation(ordered, (r) => r.call).map(
      (s): Row => ({ ...s.latest, key: stationKey(s.latest.call), count: s.count }),
    )
  }, [kept, filters.stations])

  const [open, setOpen] = useState<Row | null>(null)
  const close = useCallback(() => setOpen(null), [])
  const onOpen = useCallback((row: Row) => setOpen(row), [])
  // The sheet follows its call as it updates (an active call ends).
  const openCall = open && (rows.find((r) => r.callKey === open.callKey)?.call ?? open.call)

  return (
    <section className="page activity-page" aria-labelledby="page-title" data-testid="page-activity">
      <div className="activity-title">
        <h1 id="page-title" tabIndex={-1}>
          Activity
        </h1>
        {stale && <StatusChip tone="warn" text="Not live: last known values" testId="not-live" />}
      </div>
      {/* No line under the h1 (#575). */}
      <FilterBar filters={filters} calls={history.calls} kerchunkS={prefs.kerchunkS} onChange={setFilters} />
      {!history.ready && history.stream !== 'error' ? (
        <div aria-busy="true">
          <Skeleton lines={6} />
        </div>
      ) : !history.ready ? (
        <p className="empty">Calls show here once the live feed reconnects.</p>
      ) : (
        <>
          {/* One count line (#575): the bar's own count is its text for
              screen readers only. */}
          <HeartbeatBar calls={matchedCalls} knownSince={history.knownSince} quiet />
          <p className="activity-count" role="status" data-testid="activity-count">
            {resultSummary(kept.length, rows.length, isNarrowed(filters), {
              hidden: matched.length - kept.length,
              stations: filters.stations ? shown.length : undefined,
              window: prefs.window,
            })}
          </p>
          {rows.length === 0 ? (
            <p className="empty">No radio activity yet. Calls show here as they are heard.</p>
          ) : shown.length === 0 ? (
            <p className="empty">
              No calls match these filters.{' '}
              <button type="button" className="button" onClick={() => setFilters(NO_FILTERS)}>
                Clear filters
              </button>
            </p>
          ) : (
            <CallList rows={shown} live={live} onOpen={onOpen} onPin={setPinned} />
          )}
          <p className="detail activity-end">
            Calls heard while FerroSpot is open in this browser, up to the last {HISTORY_CAP}
            {prefs.window === 'all' ? '' : ` from the ${WINDOWS.find(([w]) => w === prefs.window)![1].toLowerCase()}`}{' '}
            (display settings). Reloading the page starts again from the hotspot&apos;s recent calls.
          </p>
        </>
      )}
      {open && openCall && (
        <Sheet title={<Callsign callsign={openCall.from} />} onClose={close} testId="call-sheet">
          <CallDetail call={openCall} live={live} onLeave={close} />
          {filters.call !== openCall.from && (
            <p>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setFilters({ ...filters, call: openCall.from })
                  close()
                }}
              >
                Show calls from <bdi className="mono">{openCall.from}</bdi>
              </button>
            </p>
          )}
        </Sheet>
      )}
    </section>
  )
}

// --- Filters ---------------------------------------------------------------

function FilterBar({
  filters,
  calls,
  kerchunkS,
  onChange,
}: {
  filters: Filters
  calls: readonly Call[]
  /** The kerchunk threshold from the display settings; 0 = off. */
  kerchunkS: number
  onChange: (f: Filters) => void
}) {
  const id = useId()
  const { modes, targets } = useMemo(() => filterOptions(calls, filters), [calls, filters])
  const set = (patch: Partial<Filters>) => onChange({ ...filters, ...patch })
  // Phones (decision 71): everything but the callsign search folds behind
  // *Filters*, so the first calls show without scrolling. A link that brings
  // filters with it opens them, so the user sees why the list is narrowed.
  const on = moreFiltersOn(filters)
  const [more, setMore] = useState(on > 0)
  return (
    <form className="activity-filters" role="search" aria-label="Filter calls" onSubmit={(e) => e.preventDefault()}>
      <div className="field field-call">
        <label htmlFor={`${id}-call`}>Callsign or DMR ID</label>
        <input
          id={`${id}-call`}
          type="search"
          value={filters.call}
          maxLength={MAX_FILTER_LENGTH}
          placeholder="e.g. N0CALL or 1234567"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          onChange={(e) => set({ call: e.target.value })}
        />
      </div>
      <button
        type="button"
        className="button activity-more-toggle"
        aria-expanded={more}
        aria-controls={`${id}-more`}
        onClick={() => setMore(!more)}
        data-testid="more-filters"
      >
        <Icon name="sliders" />
        {t('activity.filters.more', { count: on })}
        <Icon name={more ? 'up' : 'down'} />
      </button>
      <div id={`${id}-more`} className="activity-more" data-open={more || undefined}>
        <div className="field">
          <label htmlFor={`${id}-mode`}>Mode</label>
          <select id={`${id}-mode`} value={filters.mode} onChange={(e) => set({ mode: e.target.value })}>
            <option value="">All modes</option>
            {modes.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-to`}>Target</label>
          <select id={`${id}-to`} value={filters.to} onChange={(e) => set({ to: e.target.value })}>
            <option value="">All targets</option>
            {targets.map((target) => (
              <option key={target} value={target}>
                {target}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-range`}>Time</label>
          <select
            id={`${id}-range`}
            value={filters.range}
            onChange={(e) => set({ range: e.target.value as Filters['range'] })}
          >
            {RANGES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <span className="field-label" id={`${id}-source`}>
            Source
          </span>
          <div className="chips" role="group" aria-labelledby={`${id}-source`}>
            {SOURCES.map(([value, label]) => (
              <button
                key={value}
                type="button"
                className="chip"
                aria-pressed={filters.source === value}
                onClick={() => set({ source: value })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <fieldset className="field activity-view">
          <legend className="field-label">Show</legend>
          {kerchunkS > 0 && (
            <label className="check">
              <input
                type="checkbox"
                checked={!filters.kerchunks}
                onChange={(e) => set({ kerchunks: !e.target.checked })}
                data-testid="hide-kerchunks"
              />
              Hide key-ups under {thresholdText(kerchunkS)}
            </label>
          )}
          <label className="check">
            <input
              type="checkbox"
              checked={filters.stations}
              onChange={(e) => set({ stations: e.target.checked })}
              data-testid="per-station"
            />
            Latest per station
          </label>
        </fieldset>
      </div>
      {isFiltered(filters) && (
        <button type="button" className="button ghost activity-clear" onClick={() => onChange(NO_FILTERS)}>
          Clear filters
        </button>
      )}
    </form>
  )
}

// --- The list --------------------------------------------------------------

/** Only the rows in view are drawn; one Tab stop, arrow keys move between
 * rows (roving tabindex), Enter opens a row. */
function CallList({
  rows,
  live,
  onOpen,
  onPin,
}: {
  rows: Row[]
  live: boolean
  onOpen: (r: Row) => void
  /** The call whose row has focus, by key. */
  onPin: (callKey: string) => void
}) {
  const list = useRef<HTMLUListElement>(null)
  // The list follows the page's scroller: the document on phones and
  // tablets, <main> on a desktop (decision 76).
  const device = useDeviceClass()
  const hint = useId()
  const head = useId()
  const [view, setView] = useState({ top: 0, height: window.innerHeight })
  const [rowH, setRowH] = useState(DEFAULT_ROW_PX)
  // The focused row by its key, and where it was: calls arriving at the top
  // move it down, and the arrow keys move from where it is now, not from
  // where it was when it got focus. Its call finds it again when *Latest per
  // station* is turned on or off.
  const [focus, setFocus] = useState<{ i: number; row?: Row }>({ i: 0 })
  const onRowFocus = useCallback(
    (i: number, row: Row) => {
      setFocus({ i, row })
      onPin(row.callKey)
    },
    [onPin],
  )
  /** The row an arrow key moved to, by key, focused once it is drawn. */
  const moveTo = useRef<string>(undefined)
  const at = rows.findIndex((r) => r.key === focus.row?.key || r.callKey === focus.row?.callKey)
  const current = at >= 0 ? at : Math.min(focus.i, rows.length - 1)

  // Follow the scroll and the window size.
  useEffect(() => {
    // Mounted by now: effects run after the list is in the DOM.
    const el = list.current!
    const scroller = pageScroller(el, device)
    const measure = () => {
      // Rows take their height from CSS (taller as cards): use what was drawn.
      const h = el.querySelector('li')?.offsetHeight
      if (h) setRowH(h)
      const top = scroller ? scroller.getBoundingClientRect().top : 0
      const next = {
        top: top - el.getBoundingClientRect().top,
        height: scroller?.clientHeight || window.innerHeight,
      }
      setView((v) => (v.top === next.top && v.height === next.height ? v : next))
    }
    // The first measure waits for the frame the list is first drawn in: read
    // here, its layout would be forced inside the task that rendered the
    // calls, one long task with both on a slow phone (BUDGETS.load). Applied
    // at once (flushSync), so that frame is painted with the measured rows.
    let frame = requestAnimationFrame(() => {
      frame = 0
      flushSync(measure)
    })
    const schedule = () => {
      if (frame === 0) {
        frame = requestAnimationFrame(() => {
          frame = 0
          measure()
        })
      }
    }
    const target = scroller ?? window
    target.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    // The page can change width without the window doing so (the sidebar).
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : undefined
    resize?.observe(el)
    return () => {
      resize?.disconnect()
      cancelAnimationFrame(frame)
      target.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [device])

  // After an arrow key, focus the row it moved to (drawn now, as the pin).
  useLayoutEffect(() => {
    if (moveTo.current === undefined) return
    const i = rows.findIndex((r) => r.key === moveTo.current)
    list.current?.querySelector<HTMLElement>(`[data-index="${i}"] button`)?.focus()
    moveTo.current = undefined
  })

  const win = rowWindow(rows.length, rowH, view.top, view.height, current)
  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const next = moveFocus(e.key, current, rows.length, Math.floor(view.height / rowH) - 1)
    if (next === undefined) return
    e.preventDefault()
    const row = rows[next]!
    moveTo.current = row.key
    setFocus({ i: next, row })
  }
  return (
    <div className="activity-calls">
      <p id={hint} className="visually-hidden">
        Use the arrow keys, Page Up, Page Down, Home and End to move between calls, and Enter to open one.
      </p>
      <CallsHead id={head} className="activity-head" />
      <ul
        ref={list}
        className="activity-list"
        aria-label="Calls, newest first"
        aria-describedby={`${head} ${hint}`}
        data-testid="activity-list"
        style={{ height: win.height }}
        onKeyDown={onKeyDown}
      >
        {win.indices.map((i) => {
          const row = rows[i]!
          return (
            <ActivityRow
              key={row.key}
              row={row}
              index={i}
              count={rows.length}
              top={i * rowH}
              tabbable={i === current}
              live={live}
              onOpen={onOpen}
              onFocus={onRowFocus}
            />
          )
        })}
      </ul>
    </div>
  )
}

/** A call on air with its running time: the only part of a row that ticks. */
function OnAirTimer({ call }: { call: Call }) {
  return <>{callDuration(call, useNow())}</>
}

/** One call. Its visible text, in order, is its accessible name (WCAG 2.5.3,
 * see #151): words the layout carries visually ("to", "on air") are added
 * as hidden text instead of a separate label. */
const ActivityRow = memo(function ActivityRow({
  row,
  index,
  count,
  top,
  tabbable,
  live,
  onOpen,
  onFocus,
}: {
  row: Row
  index: number
  count: number
  top: number
  tabbable: boolean
  live: boolean
  onOpen: (r: Row) => void
  onFocus: (i: number, row: Row) => void
}) {
  const { call } = row
  const active = isActive(call)
  const onAir = active && live
  const note = callNote(call)
  const clock = useClock()
  const duration = callDuration(call, 0)
  return (
    <li
      data-index={index}
      data-active={onAir || undefined}
      data-station={row.count !== undefined || undefined}
      aria-setsize={count}
      aria-posinset={index + 1}
      style={{ top }}
    >
      <button
        type="button"
        className="arow"
        tabIndex={tabbable ? 0 : -1}
        onFocus={() => onFocus(index, row)}
        onClick={() => {
          onFocus(index, row)
          onOpen(row)
        }}
      >
        <span className="arow-time">{clock(call.started)}</span>
        <span className="arow-who">
          <Callsign callsign={call.from} id={call.from_id} name={call.name} />
          {row.count !== undefined && row.count > 1 && <StationCount count={row.count} />}
        </span>
        {/* A column of its own, so a long callsign never runs into them (#130). */}
        <span className="arow-badges">
          {call.late_entry && <LateEntry />}
          {note && (
            <span className="badge call-note" data-tone="warn" title={note}>
              <ToneIcon tone="warn" />
              <span className="arow-note-text">{note}</span>
            </span>
          )}
        </span>
        <span className="arow-mode">
          <ModeTag mode={call.mode} label={callMode(call)} />
        </span>
        <span className="arow-to">
          <span className="visually-hidden">to </span>
          <bdi className="mono">{call.to}</bdi>
        </span>
        <span className="arow-src">
          <Source call={call} />
        </span>
        <span className="arow-dur">
          {onAir ? (
            <span className="dir-tag" data-dir={direction(call)}>
              <span className="live-dot" aria-hidden="true" />
              <span className="visually-hidden">on air </span>
              <OnAirTimer call={call} />
            </span>
          ) : active ? (
            <StatusChip tone="pending" text="Was on air" />
          ) : duration === '—' ? (
            ''
          ) : (
            duration
          )}
        </span>
      </button>
      {/* Latest per station (#297): a lookup is the main thing you'd do
       * there. Beside the row, not in it (no link inside a button); a Tab
       * stop only for the current row, after it. */}
      {row.count !== undefined && <LookupLink callsign={call.from} tabIndex={tabbable ? 0 : -1} reserve />}
    </li>
  )
})

/** How many calls a per-station row stands for. */
function StationCount({ count }: { count: number }) {
  return (
    <span className="badge station-count" data-testid="station-count">
      <span aria-hidden="true">×</span>
      {count}
      <span className="visually-hidden"> calls</span>
    </span>
  )
}
