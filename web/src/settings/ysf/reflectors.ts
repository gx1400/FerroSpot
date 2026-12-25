// The YSF startup picker's list (#353): what `GET /api/v1/hostfiles/ysf-reflectors`
// serves, already parsed by the hotspot (`app/reflectors.rs`), and the pure
// matching the picker does on it. Each entry's `value` is exactly what
// `ysf.startup` stores: a reflector's `<country>-<name>` (YSFGateway links
// at start by that name only, #192) or an FCS room such as `FCS00290`.
import { getJson } from '../../api.ts'
import { regionFromName, type Target } from '../../links/targets.ts'

export const REFLECTORS_PATH = '/api/v1/hostfiles/ysf-reflectors'

export type Group = 'ysf' | 'fcs'

export interface Entry extends Target {
  group: Group
  /** What `ysf.startup` stores. */
  value: string
  /** The reflector's 5-digit ID; the room's server for FCS (`FCS002`). */
  id: string
  /** Description (YSF) or room name (FCS); may be empty. */
  detail: string
  /** Lower-case text the filter searches. */
  haystack: string
}

export type FileState = 'ok' | 'missing' | 'unreadable'

export interface Reflectors {
  ysf: Entry[]
  fcs: Entry[]
  ysfState: FileState
  fcsState: FileState
  /** When the YSF list was made (ms since the epoch), if known. */
  updated?: number
}

/** How YSFGateway compares a YSF name: upper case, cut or padded to 16. */
const gatewayKey = (s: string) => s.toUpperCase().slice(0, 16).padEnd(16, ' ')

/** The browse view's key for a value (`links/targets.ts`): an FCS room as
 * it is, a YSF name as YSFGateway compares it, so `us-kcwide` from the
 * stream and `US-KCWide` from the host file are the same target. */
export const targetKey = (value: string): string => (value.startsWith('FCS') ? value : gatewayKey(value).trimEnd())

const state = (v: unknown): FileState => (v === 'ok' || v === 'missing' || v === 'unreadable' ? v : 'missing')
const rows = (v: unknown): string[][] =>
  Array.isArray(v) ? v.filter((r): r is string[] => Array.isArray(r) && r.every((c) => typeof c === 'string')) : []
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

const entry = (group: Group, value: string, id: string, detail: string): Entry => ({
  group,
  value,
  id,
  detail,
  key: targetKey(value),
  region: group === 'ysf' ? regionFromName(value) : undefined,
  haystack: `${value}\n${id}\n${detail}`.toLowerCase(),
})

/** The server's reply in the picker's terms; anything unexpected is left out. */
export function decodeReflectors(v: unknown): Reflectors {
  const ysf = obj(obj(v).ysf)
  const fcs = obj(obj(v).fcs)
  const generated = typeof ysf.generated_at === 'string' ? Date.parse(ysf.generated_at) : NaN
  const modified = typeof ysf.modified === 'number' ? ysf.modified * 1000 : NaN
  const updated = Number.isFinite(generated) ? generated : Number.isFinite(modified) ? modified : undefined
  return {
    ysf: rows(ysf.entries)
      .filter((r) => r.length >= 2)
      .map(([id, name, desc]) => entry('ysf', name!, id!, desc ?? '')),
    fcs: rows(fcs.entries)
      .filter((r) => r.length >= 2)
      .map(([room, name]) => entry('fcs', room!, room!.slice(0, 6), name!)),
    ysfState: state(ysf.state),
    fcsState: state(fcs.state),
    updated,
  }
}

let cached: Promise<Reflectors> | undefined
/** The list once it has arrived, and when. */
let arrived: { list: Reflectors; at: number } | undefined

/** The list, asked for once per page load (the browser revalidates it with
 * its `ETag`); a failed request is asked for again next time. */
export function loadReflectors(force = false): Promise<Reflectors> {
  if (!cached || force) {
    cached = getJson(REFLECTORS_PATH, decodeReflectors).then(
      (list) => {
        arrived = { list, at: Date.now() }
        return list
      },
      (err: unknown) => {
        cached = undefined
        throw err
      },
    )
  }
  return cached
}

/** The list if it has already arrived (Network logins asks for it with the
 * config), so the picker draws it in its first paint (#571). */
export const arrivedReflectors = () => arrived

/** Forget the cached list (tests). */
export function resetReflectors(): void {
  cached = undefined
  arrived = undefined
}

/** The entry `value` links to, compared as YSFGateway does: FCS rooms
 * exactly, YSF names in its 16-character upper-case form. */
export function findEntry(list: Reflectors | undefined, value: string): Entry | undefined {
  if (!list || value === '') return undefined
  if (value.startsWith('FCS')) return list.fcs.find((e) => e.value === value)
  const k = gatewayKey(value)
  return list.ysf.find((e) => gatewayKey(e.value) === k)
}

/** Most options drawn per group: a phone stays quick with ~4,000 entries
 * (NFR-1); typing more narrows the list. */
export const MAX_PER_GROUP = 40

export interface Matches {
  ysf: Entry[]
  fcs: Entry[]
  /** How many match in all, before the cap. */
  total: number
  /** Whether some matches are not drawn. */
  capped: boolean
}

/** The entries whose name, ID or description contains `query` (any case),
 * those that start with it first, at most `cap` per group. */
export function filterEntries(list: Reflectors, query: string, cap = MAX_PER_GROUP): Matches {
  const q = query.trim().toLowerCase()
  let total = 0
  let capped = false
  const pick = (entries: Entry[]) => {
    if (q === '') {
      total += entries.length
      if (entries.length > cap) capped = true
      return entries.slice(0, cap)
    }
    const first: Entry[] = []
    const rest: Entry[] = []
    for (const e of entries) {
      const at = e.haystack.indexOf(q)
      if (at < 0) continue
      // A match at the start of the name or the ID ranks first.
      if (at === 0 || e.id.toLowerCase().startsWith(q)) first.push(e)
      else rest.push(e)
    }
    const all = first.concat(rest)
    total += all.length
    if (all.length > cap) capped = true
    return all.slice(0, cap)
  }
  return { ysf: pick(list.ysf), fcs: pick(list.fcs), total, capped }
}

/** Days after which the YSF list counts as old (reflectors come and go). */
export const STALE_DAYS = 30

/** The list's age in whole days, if known. */
export function ageDays(list: Reflectors, now: number): number | undefined {
  return list.updated === undefined ? undefined : Math.max(0, Math.floor((now - list.updated) / 86_400_000))
}
