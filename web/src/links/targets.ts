// Browsing a link provider's targets (#424, decision 77): the pure part of
// the browse view, generic over a mode's targets so YSF reflectors and FCS
// rooms now, and D-Star (#405) and M17 (#402) reflectors later, share it.
// Everything here works on data the hotspot already serves from its host
// files; nothing is asked of a vendor (AGENTS.md "no vendor proxy").

/** One target a mode can link to. */
export interface Target {
  /** Which kind of target, e.g. `ysf` or `fcs`. */
  group: string
  /** What a link or the startup setting is given. */
  value: string
  /** The target's number or server, shown beside its name. */
  id: string
  /** Description or room name; may be empty. */
  detail: string
  /** The value as the gateway compares it: the same key is the same target. */
  key: string
  /** ISO 3166 region from the name's prefix (`US-KCWide`), when it has one. */
  region?: string
  /** Lower-case text the search looks in. */
  haystack: string
}

/** The region filter's value for targets without a known region. */
export const OTHER_REGION = 'other'

/** The region a name's `XX-` prefix names, if it is a two-letter code
 * other than `XX` (the host files' "no country"). */
export function regionFromName(name: string): string | undefined {
  const m = /^([A-Za-z]{2})-/.exec(name)
  const code = m?.[1]?.toUpperCase()
  return code && code !== 'XX' ? code : undefined
}

/** Region names per locale, each code asked of `Intl` once: the filter
 * looks one up per target on every keystroke. */
const regionNames = new Map<string, Map<string, string | undefined>>()

/** The region's name in `locale` ("Germany"), or undefined when the browser
 * doesn't know the code. */
export function regionName(code: string, locale: string): string | undefined {
  let names = regionNames.get(locale)
  if (!names) regionNames.set(locale, (names = new Map()))
  if (names.has(code)) return names.get(code)
  let name: string | undefined
  try {
    name = new Intl.DisplayNames([locale], { type: 'region', fallback: 'none' }).of(code) ?? undefined
  } catch {
    name = undefined
  }
  names.set(code, name)
  return name
}

export interface RegionOption {
  /** A region code, or `OTHER_REGION`. */
  code: string
  /** The region's name; empty for `OTHER_REGION` (the caller words it). */
  label: string
  count: number
}

/** The region a target counts under in the filter: its own when the
 * browser can name it, else `OTHER_REGION`. */
export function regionOf(target: Target, locale: string): string {
  return target.region && regionName(target.region, locale) ? target.region : OTHER_REGION
}

/** The regions `targets` come from, by name, with *Other* last. */
export function regionOptions(targets: readonly Target[], locale: string): RegionOption[] {
  const counts = new Map<string, number>()
  for (const t of targets) {
    const code = regionOf(t, locale)
    counts.set(code, (counts.get(code) ?? 0) + 1)
  }
  const collator = new Intl.Collator(locale)
  const named = [...counts]
    .filter(([code]) => code !== OTHER_REGION)
    .map(([code, count]) => ({ code, label: regionName(code, locale)!, count }))
    .sort((a, b) => collator.compare(a.label, b.label))
  const other = counts.get(OTHER_REGION)
  return other ? [...named, { code: OTHER_REGION, label: '', count: other }] : named
}

export type SortBy = 'name' | 'id' | 'recent'
export const SORTS: readonly SortBy[] = ['name', 'id', 'recent']

export type View = 'all' | 'favourites' | 'recent'
export const VIEWS: readonly View[] = ['all', 'favourites', 'recent']

export interface Criteria {
  query: string
  /** A group, or `''` for every group. */
  group: string
  /** A region code, `OTHER_REGION`, or `''` for every region. */
  region: string
  sort: SortBy
  view: View
}

export const NO_CRITERIA: Criteria = { query: '', group: '', region: '', sort: 'name', view: 'all' }

/** How many of the filters behind *Filters* are on (decision 71). */
export const filtersOn = (c: Criteria): number =>
  (c.group !== '' ? 1 : 0) + (c.region !== '' ? 1 : 0) + (c.sort !== 'name' ? 1 : 0)

/** `targets` in `sort` order. `recent` holds keys, the newest first: by
 * *Recently used* those come first in that order, the rest by name. */
export function sortTargets(targets: readonly Target[], sort: SortBy, recent: readonly string[], locale: string): Target[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' })
  const byName = (a: Target, b: Target) => collator.compare(a.value, b.value) || collator.compare(a.id, b.id)
  const out = targets.slice()
  if (sort === 'id') {
    out.sort((a, b) => collator.compare(a.id, b.id) || byName(a, b))
  } else if (sort === 'recent') {
    const rank = new Map(recent.map((k, i) => [k, i]))
    out.sort((a, b) => (rank.get(a.key) ?? Infinity) - (rank.get(b.key) ?? Infinity) || byName(a, b))
  } else {
    out.sort(byName)
  }
  return out
}

export interface Row {
  target: Target
  /** The target linked now (or chosen now), pinned at the top. */
  current: boolean
  favourite: boolean
  recent: boolean
}

/** The rows `criteria` leaves of `sorted` (from `sortTargets`), the
 * current target first. Several targets can share the current key (the host
 * files repeat a name under different numbers); the gateway can't tell them
 * apart, so every match is pinned, in sort order, and no row is dropped.
 * Linear in the list: no sort here, so a keystroke stays cheap with
 * thousands of targets (NFR-1). */
export function browseRows(
  sorted: readonly Target[],
  criteria: Criteria,
  marks: { current?: string; favourites: ReadonlySet<string>; recent: ReadonlySet<string> },
  locale: string,
): Row[] {
  const q = criteria.query.trim().toLowerCase()
  const rows: Row[] = []
  const pinned: Row[] = []
  for (const target of sorted) {
    if (criteria.group !== '' && target.group !== criteria.group) continue
    if (criteria.region !== '' && regionOf(target, locale) !== criteria.region) continue
    const favourite = marks.favourites.has(target.key)
    const recent = marks.recent.has(target.key)
    if (criteria.view === 'favourites' && !favourite) continue
    if (criteria.view === 'recent' && !recent) continue
    if (q !== '' && !target.haystack.includes(q)) continue
    const row = { target, current: target.key === marks.current, favourite, recent }
    if (row.current) pinned.push(row)
    else rows.push(row)
  }
  return pinned.length === 0 ? rows : [...pinned, ...rows]
}

/** Type-ahead: the first row from `from` on (wrapping) whose name starts
 * with `prefix`, any case; -1 when none does. */
export function typeAhead(rows: readonly Row[], from: number, prefix: string): number {
  const p = prefix.toLowerCase()
  if (p === '' || rows.length === 0) return -1
  for (let n = 0; n < rows.length; n++) {
    const i = (Math.max(0, from) + n) % rows.length
    if (rows[i]!.target.value.toLowerCase().startsWith(p)) return i
  }
  return -1
}
