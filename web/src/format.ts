// Display formatting for the live feed. Pure functions, unit-tested.
import type { Call, Snapshot } from './feed.ts'

function parse(iso: string): number | undefined {
  const t = Date.parse(iso)
  return Number.isNaN(t) ? undefined : t
}

export const CLOCK_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
}

/** One formatter per clock style for every `clock()` call, made on first
 * use. The same output as `toLocaleTimeString([], CLOCK_OPTIONS)`, which
 * builds a new formatter on each call: on a slow phone that was most of each
 * live update (#154). */
const clockFormats = new Map<boolean, Intl.DateTimeFormat>()

/** Local wall-clock time, `HH:MM:SS`, or `h:MM:SS AM` with `hour12` (the
 * display settings' 12-hour clock, #178). */
export function clock(iso: string, hour12 = false): string {
  const t = parse(iso)
  if (t === undefined) return '—'
  let f = clockFormats.get(hour12)
  if (!f) {
    f = new Intl.DateTimeFormat([], { ...CLOCK_OPTIONS, hour12, ...(hour12 && { hour: 'numeric' }) })
    clockFormats.set(hour12, f)
  }
  return f.format(t)
}

/** `just now`, `12 s ago`, `3 min ago`, `2 h ago`, `4 d ago`. */
export function age(iso: string, now: number): string {
  const t = parse(iso)
  if (t === undefined) return 'unknown'
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 2) return 'just now'
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

/** `4.2 s`, `1:05`; `—` for a negative or non-finite time. */
export function seconds(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '—'
  if (s < 60) return `${s.toFixed(1)} s`
  const m = Math.floor(s / 60)
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

export const isActive = (c: Call) => c.state === 'start'

/** Duration, or the running time of an active call. */
export function callDuration(c: Call, now: number): string {
  if (c.duration_s !== undefined) return seconds(c.duration_s)
  if (isActive(c)) {
    const t = parse(c.started)
    return t === undefined ? 'active' : seconds(Math.max(0, (now - t) / 1000))
  }
  return '—'
}

/** `DMR TS2`, `YSF`. */
export const callMode = (c: Call) => (c.slot ? `${c.mode} TS${c.slot}` : c.mode)

export const callSource = (c: Call) => (c.source === 'rf' ? 'RF' : 'Net')

/** RSSI (RF calls only). */
export const callRssi = (c: Call) =>
  c.rssi_dbm === undefined ? '—' : `${String(c.rssi_dbm).replace('-', '\u2212')} dBm`

/** Packet loss (network calls only). */
export const callLoss = (c: Call) => (c.loss_pct === undefined ? '—' : `${c.loss_pct.toFixed(1)} %`)

export const callBer = (c: Call) => (c.ber_pct === undefined ? '—' : `${c.ber_pct.toFixed(1)} %`)

/** End states other than a clean end, as shown to the user. A `Map`, so a
 * state such as `constructor` finds nothing instead of an inherited member. */
const END_NOTE = new Map([
  ['lost', 'Lost'],
  ['timeout', 'Timed out'],
  ['rejected', 'Rejected'],
  ['superseded', 'Superseded'],
])
export const callNote = (c: Call): string | undefined => END_NOTE.get(c.state)

/** Why a DMR caller has no name: not in the database, or no database yet. */
export function callerHint(c: Call): string | undefined {
  if (c.lookup === 'not_found') return 'Not in the RadioID.net database'
  if (c.lookup === undefined && c.from_id !== undefined) {
    return 'Names appear once the hotspot has downloaded the DMR ID database'
  }
  return undefined
}

/** A React key per call. Two calls can match on every field shown (same
 * second, mode, slot and caller), so repeats get a counter. */
export function callKeys(calls: readonly Call[]): string[] {
  const seen = new Map<string, number>()
  return calls.map((c) => {
    const base = `${c.started}|${c.mode}|${c.slot ?? 0}|${c.from}`
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return n === 0 ? base : `${base}|${n}`
  })
}

/** Services the image always runs, in display order, with their names. */
export const SERVICES: [string, string][] = [
  ['mmdvm-host', 'MMDVM-Host'],
  ['dmr-gateway', 'DMRGateway'],
  ['ysf-gateway', 'YSFGateway'],
  ['mmdvm-display', 'Display'],
]

/** Known services shown only once something reports them: the supervisor
 * knows the service, or it has sent a message. MMDVM-Display (#217) is `off`
 * on a hotspot without a screen; with no supervisor to say so, its row would
 * only ever read "No messages yet". */
export const OPTIONAL_SERVICES: ReadonlySet<string> = new Set(['mmdvm-display'])

/** Services beyond the known ones that are listed; the rest are counted. */
export const MAX_EXTRA_SERVICES = 8

type ServiceEntry = [id: string, name: string, last: string | undefined]

/** Known services first, then up to `MAX_EXTRA_SERVICES` others by name, and
 * how many more were left out. */
export function serviceList(snapshot: Pick<Snapshot, 'services'> | undefined): {
  rows: ServiceEntry[]
  hidden: number
} {
  const seen = new Map(Object.entries(snapshot?.services ?? {}))
  const known = SERVICES.map(([id, name]): ServiceEntry => [id, name, seen.get(id)])
  const extra = [...seen.keys()].filter((id) => !SERVICES.some(([k]) => k === id)).sort()
  return {
    rows: [
      ...known,
      ...extra.slice(0, MAX_EXTRA_SERVICES).map((id): ServiceEntry => [id, id, seen.get(id)]),
    ],
    hidden: Math.max(0, extra.length - MAX_EXTRA_SERVICES),
  }
}
