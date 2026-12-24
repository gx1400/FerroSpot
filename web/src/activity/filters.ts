// The Activity page's filters (#39, docs/ux.md "Page map"): callsign search,
// mode, target, RF or network, and a time range. They live in the query
// string (`/activity?call=N0CALL&mode=DMR`), so the command palette can link
// to a callsign, a filtered view can be bookmarked, and a reload keeps it.
// Two view options live there too (#178): kerchunks are hidden unless
// `kerchunks=show`, and `view=stations` folds the list to one row per
// station. Pure, unit-tested.
import type { Call } from '../feed.ts'
import { t } from '../i18n/index.ts'
import type { WindowPref } from '../prefs/display.ts'

export type SourceFilter = 'all' | 'rf' | 'network'
export type RangeFilter = 'all' | '15m' | '1h' | '24h'

export interface Filters {
  /** Callsign or DMR ID, as typed. */
  call: string
  /** A mode (`DMR`), or `''` for every mode. */
  mode: string
  /** A target (`TG 91`, a reflector), or `''` for every target. */
  to: string
  source: SourceFilter
  range: RangeFilter
  /** Show kerchunks (hidden by default). */
  kerchunks: boolean
  /** Latest call per station, with a count, instead of every call. */
  stations: boolean
}

export const NO_FILTERS: Filters = {
  call: '',
  mode: '',
  to: '',
  source: 'all',
  range: 'all',
  kerchunks: false,
  stations: false,
}

export const SOURCES: readonly [SourceFilter, string][] = [
  ['all', 'All'],
  ['rf', 'RF'],
  ['network', 'Network'],
]

export const RANGES: readonly [RangeFilter, string, number][] = [
  ['all', 'Any time', Infinity],
  ['15m', 'Last 15 minutes', 15 * 60_000],
  ['1h', 'Last hour', 60 * 60_000],
  ['24h', 'Last 24 hours', 24 * 60 * 60_000],
]

/** Longest value taken from the URL: longer than any callsign or target. */
export const MAX_FILTER_LENGTH = 64

const pick = <T extends string>(value: string | null, allowed: readonly (readonly [T, ...unknown[]])[]): T | undefined =>
  allowed.find(([id]) => id === value)?.[0]

/** The filters in a query string; unknown or invalid values are ignored. */
export function parseFilters(search: string): Filters {
  const p = new URLSearchParams(search)
  const text = (key: string) => (p.get(key) ?? '').slice(0, MAX_FILTER_LENGTH)
  return {
    call: text('call'),
    mode: text('mode'),
    to: text('to'),
    source: pick(p.get('source'), SOURCES) ?? 'all',
    range: pick(p.get('range'), RANGES) ?? 'all',
    kerchunks: p.get('kerchunks') === 'show',
    stations: p.get('view') === 'stations',
  }
}

/** The query string for `f` (`''` when nothing is filtered), in a fixed order. */
export function filtersQuery(f: Filters): string {
  const p = new URLSearchParams()
  if (f.call !== '') p.set('call', f.call)
  if (f.mode !== '') p.set('mode', f.mode)
  if (f.to !== '') p.set('to', f.to)
  if (f.source !== 'all') p.set('source', f.source)
  if (f.range !== 'all') p.set('range', f.range)
  if (f.kerchunks) p.set('kerchunks', 'show')
  if (f.stations) p.set('view', 'stations')
  const q = p.toString()
  return q === '' ? '' : `?${q}`
}

/** Anything other than the defaults: *Clear filters* shows. */
export const isFiltered = (f: Filters) => filtersQuery(f) !== ''

/** How many filters other than the callsign search are on: the count on the
 * phone's *Filters* button, which folds them away (decision 71). */
export const moreFiltersOn = (f: Filters) =>
  [f.mode !== '', f.to !== '', f.source !== 'all', f.range !== 'all', f.kerchunks, f.stations].filter(Boolean).length

/** A filter that leaves out calls by what they are (not the view options). */
export const isNarrowed = (f: Filters) =>
  f.call !== '' || f.mode !== '' || f.to !== '' || f.source !== 'all' || f.range !== 'all'

/** Whether `c` matches the typed callsign or DMR ID: part of the callsign,
 * any case, or the start of the ID. Spaces around it don't count. */
export function matchesCall(c: Call, typed: string): boolean {
  const q = typed.trim().toUpperCase()
  if (q === '') return true
  return c.from.toUpperCase().includes(q) || (c.from_id !== undefined && String(c.from_id).startsWith(q))
}

/** A test for calls that match `f` at `now` (ms). A call with an unreadable
 * start time only matches "Any time". */
export function callFilter(f: Filters, now: number): (c: Call) => boolean {
  // In RANGES by construction (parseFilters, the select's options).
  const span = RANGES.find(([id]) => id === f.range)![2]
  return (c) =>
    (f.source === 'all' || c.source === f.source) &&
    (f.mode === '' || c.mode === f.mode) &&
    (f.to === '' || c.to === f.to) &&
    (span === Infinity || now - Date.parse(c.started) <= span) &&
    matchesCall(c, f.call)
}

/** The modes and targets to offer, most heard first (then by name), plus the
 * selected ones even when no kept call has them, so the select can show them. */
export function filterOptions(calls: readonly Call[], f: Pick<Filters, 'mode' | 'to'>): { modes: string[]; targets: string[] } {
  const rank = (values: string[], selected: string) => {
    const counts = new Map<string, number>()
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
    if (selected !== '' && !counts.has(selected)) counts.set(selected, 0)
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v)
  }
  return { modes: rank(calls.map((c) => c.mode), f.mode), targets: rank(calls.map((c) => c.to), f.to) }
}

/** The result count in words, for the status line (announced politely).
 * `hidden`: kerchunks left out; `stations`: rows when folded per station;
 * `window`: the display settings' history window the total covers (#575). */
export function resultSummary(
  shown: number,
  total: number,
  filtered: boolean,
  { hidden = 0, stations, window = 'all' }: { hidden?: number; stations?: number; window?: WindowPref } = {},
): string {
  return t('activity.summary', {
    filtered: filtered || hidden > 0 ? 'yes' : 'no',
    shown,
    total,
    window,
    folded: stations === undefined ? 'no' : 'yes',
    stations: stations ?? 0,
    hidden,
  })
}
