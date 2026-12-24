// Display formatting for the live feed. Pure functions, unit-tested.
import type { Call, Snapshot } from './feed.ts'
import { t } from './i18n/index.ts'
import { getLocale } from './i18n/locale.ts'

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

/** One formatter per locale and clock style for every `clock()` call, made
 * on first use. The same output as `toLocaleTimeString(locale,
 * CLOCK_OPTIONS)`, which builds a new formatter on each call: on a slow phone
 * that was most of each live update (#154). */
const formats = new Map<string, Intl.DateTimeFormat | Intl.NumberFormat | Intl.ListFormat>()
function cached<T extends Intl.DateTimeFormat | Intl.NumberFormat | Intl.ListFormat>(key: string, make: (locale: string) => T): T {
  const locale = getLocale()
  let f = formats.get(`${key}|${locale}`) as T | undefined
  if (!f) formats.set(`${key}|${locale}`, (f = make(locale)))
  return f
}

/** Local wall-clock time in the active locale (docs/i18n.md), `HH:MM:SS`,
 * or `h:MM:SS AM` with `hour12` (the display settings' 12-hour clock, #178).
 * `utc`: in UTC instead of this device's time zone (the display settings'
 * time zone, #28). */
export function clock(iso: string, hour12 = false, utc = false): string {
  const when = parse(iso)
  if (when === undefined) return '—'
  return clockFormat(hour12, utc, false).format(when)
}

function clockFormat(hour12: boolean, utc: boolean, ms: boolean): Intl.DateTimeFormat {
  const options: Intl.DateTimeFormatOptions = {
    ...CLOCK_OPTIONS,
    hour12,
    ...(hour12 && { hour: 'numeric' as const }),
    ...(utc && { timeZone: 'UTC' }),
    ...(ms && { fractionalSecondDigits: 3 as const }),
  }
  return cached(`clock${hour12}${utc}${ms}`, (l) => new Intl.DateTimeFormat(l, options))
}

/** When something started, to the minute (#100): `14:02` today, else with
 * the day, `21 Dec, 14:02` (in the locale's order). `ms` and `now` are
 * milliseconds since the epoch; `hour12` and `utc` as in `clock()`. */
export function sinceWhen(ms: number, now: number, hour12 = false, utc = false): string {
  if (!Number.isFinite(ms)) return '—'
  const zone = utc ? { timeZone: 'UTC' } : {}
  const time: Intl.DateTimeFormatOptions = { hour: hour12 ? 'numeric' : '2-digit', minute: '2-digit', hour12, ...zone }
  const day = cached(`day${utc}`, (l) => new Intl.DateTimeFormat(l, { year: 'numeric', month: 'numeric', day: 'numeric', ...zone }))
  const today = day.format(ms) === day.format(now)
  const options = today ? time : { ...time, day: 'numeric' as const, month: 'short' as const }
  return cached(`since${today}${hour12}${utc}`, (l) => new Intl.DateTimeFormat(l, options)).format(ms)
}

/** A log line's time (#28): `16:40:00.123`, as `clock()` with milliseconds;
 * `t` is milliseconds since the epoch. */
export function logClock(t: number, hour12 = false, utc = false): string {
  return Number.isFinite(t) ? clockFormat(hour12, utc, true).format(t) : '—'
}

/** `n` with exactly `digits` decimals in the active locale: `4.2`, `4,2`. */
export const fixed = (n: number, digits: number) =>
  cached(`fixed${digits}`, (l) => new Intl.NumberFormat(l, { minimumFractionDigits: digits, maximumFractionDigits: digits })).format(n)

/** `3 DMR, 1 YSF`: a list of short items in the active locale. */
export const list = (items: string[]) =>
  cached('list', (l) => new Intl.ListFormat(l, { type: 'unit', style: 'short' })).format(items)

/** Steps that make the live feed's formatters (the 24- and 12-hour clocks,
 * one-decimal seconds, short lists) for the active locale ahead of first
 * use, one formatter per step (see i18n/warm.ts). */
export const formatSteps = (): (() => unknown)[] => [
  () => clock(new Date(0).toISOString()),
  () => clock(new Date(0).toISOString(), true),
  () => fixed(0, 1),
  () => list(['a', 'b']),
]

/** `just now`, `12 s ago`, `3 min ago`, `2 h ago`, `4 d ago`. */
export function age(iso: string, now: number): string {
  const when = parse(iso)
  if (when === undefined) return t('format.ago.unknown')
  const s = Math.max(0, Math.round((now - when) / 1000))
  if (s < 2) return t('format.ago.now')
  if (s < 60) return t('format.ago.seconds', { n: s })
  if (s < 3600) return t('format.ago.minutes', { n: Math.floor(s / 60) })
  if (s < 86400) return t('format.ago.hours', { n: Math.floor(s / 3600) })
  return t('format.ago.days', { n: Math.floor(s / 86400) })
}

/** `4.2 s`, `1:05`; `—` for a negative or non-finite time. */
export function seconds(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '—'
  if (s < 60) return t('format.seconds', { s: fixed(s, 1) })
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

/** `RF` or `Network`: one word for each, everywhere (docs/ux.md, Terms). */
export const callSource = (c: Pick<Call, 'source'>) =>
  c.source === 'rf' ? t('activity.source.rf') : t('activity.source.network')

/** RSSI (RF calls only). */
export const callRssi = (c: Call) =>
  c.rssi_dbm === undefined ? '—' : `${String(c.rssi_dbm).replace('-', '\u2212')} dBm`

/** Modes whose gateway reports no RSSI at all: m17-gateway (#275). Their
 * RF calls say so ("Not reported") instead of a dash that looks broken. */
const NO_RSSI_MODES: ReadonlySet<string> = new Set(['M17'])

/** Whether `c` is an RF call whose RSSI its mode never reports. */
export const rssiNotReported = (c: Call) =>
  c.source === 'rf' && c.rssi_dbm === undefined && NO_RSSI_MODES.has(c.mode)

/** Packet loss (network calls only). */
export const callLoss = (c: Call) => (c.loss_pct === undefined ? '—' : `${fixed(c.loss_pct, 1)} %`)

export const callBer = (c: Call) => (c.ber_pct === undefined ? '—' : `${fixed(c.ber_pct, 1)} %`)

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
  ['m17-gateway', 'm17-gateway'],
  ['dstar-gateway', 'DStarGateway'],
]

/** Known services shown only once something reports them: the supervisor
 * knows the service, or it has sent a message. MMDVM-Display (#217) is `off`
 * on a hotspot without a screen; with no supervisor to say so, its row would
 * only ever read "No messages yet". m17-gateway (#275) runs only on an M17
 * hotspot. */
export const OPTIONAL_SERVICES: ReadonlySet<string> = new Set(['mmdvm-display', 'dstar-gateway', 'm17-gateway'])

/** Optional services left out altogether while they are off: DStarGateway
 * (decision 79) is off on every hotspot without D-Star, m17-gateway (#275) on
 * every hotspot without an SX1255 radio. */
export const HIDDEN_WHEN_OFF: ReadonlySet<string> = new Set(['dstar-gateway', 'm17-gateway'])

/** Services that publish nothing on MQTT (DStarGateway, decision 79), so
 * their rows never say "No messages yet". */
export const SILENT_SERVICES: ReadonlySet<string> = new Set(['dstar-gateway'])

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
