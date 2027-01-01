// Runtime checks for JSON from the API and the live feed (#62). TypeScript
// types vanish at runtime, so every payload goes through a decoder before the
// UI sees it: wrong types are rejected instead of crashing a render, and text
// that came off the air or the network loses control and BiDi characters.
// Hand-written rather than a schema library to keep the bundle small (NFR-1).
import type {
  ConfigDiagnostic,
  ListLine,
  ConfigStatus,
  ConfigWarning,
  Health,
  RunState,
  ServicePause,
  ServiceState,
  ServicesReply,
} from './api.ts'
import type {
  Call,
  CallerLookup,
  Capability,
  DmrMaster,
  DmrSettings,
  DstarAttempt,
  DstarGateway,
  DstarIgnored,
  DstarLink,
  DstarStation,
  Heartbeat,
  HostAddress,
  IdCheck,
  MinuteCount,
  IdResult,
  M17GatewayLink,
  ModeState,
  ModemInfo,
  NetworkLink,
  Overflows,
  ParrotRoute,
  Radio,
  Snapshot,
  StationSettings,
  YsfGatewayLink,
} from './feed.ts'
import { SERVICES } from './format.ts'
import { LOOKUP_VALUES, type LookupSite } from './lookup.ts'

/** Why a payload was rejected (for the console, never shown to users). */
export class DecodeError extends Error {
  constructor(path: string, expected: string) {
    super(`${path}: expected ${expected}`)
    this.name = 'DecodeError'
  }
}

export type Decoder<T> = (value: unknown, path: string) => T

/** One decoder per field, so adding a field to a type without decoding it
 * fails the type check. */
export type Schema<T> = { [K in keyof T]-?: Decoder<T[K]> }

/** Longest text kept from the server (its own field cap, `feed.rs`). */
export const MAX_TEXT = 128
/** Most calls kept (the server's `LAST_HEARD_MAX`). */
export const MAX_CALLS = 50
/** Most services kept: a broker flooded with topics must not make every
 * frame expensive to decode and render (#62). */
export const MAX_SERVICES = 64

// C0 and C1 controls, and the invisible format characters that reorder or hide
// text: Arabic letter mark, zero-width space, LRM/RLM, BiDi embeddings,
// overrides and isolates, word joiner and invisible operators, BOM. ZWNJ and
// ZWJ stay: some scripts and emoji need them.
const UNSAFE_CHARS =
  // oxlint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g

/** Text made safe to show: control and BiDi characters removed, runs of
 * whitespace (line breaks too) made one space, at most `max` characters. */
export function cleanText(s: string, max = MAX_TEXT): string {
  const one = s
    .replace(/[\t\n\v\f\r\u2028\u2029]/g, ' ')
    .replace(UNSAFE_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(one)
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : one
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export const text =
  (max = MAX_TEXT): Decoder<string> =>
  (v, path) => {
    if (typeof v !== 'string') throw new DecodeError(path, 'text')
    return cleanText(v, max)
  }

export const finite: Decoder<number> = (v, path) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new DecodeError(path, 'a number')
  return v
}

/** A count or position: a whole number, zero or more. */
export const count: Decoder<number> = (v, path) => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) {
    throw new DecodeError(path, 'a whole number, zero or more')
  }
  return v
}

export const bool: Decoder<boolean> = (v, path) => {
  if (typeof v !== 'boolean') throw new DecodeError(path, 'true or false')
  return v
}

/** Absent or `null` → `undefined`; anything else must pass `d`. */
export const optional =
  <T>(d: Decoder<T>): Decoder<T | undefined> =>
  (v, path) =>
    v === undefined || v === null ? undefined : d(v, path)

/** An array, keeping at most the first `max` items. */
export const array =
  <T>(d: Decoder<T>, max: number): Decoder<T[]> =>
  (v, path) => {
    if (!Array.isArray(v)) throw new DecodeError(path, 'a list')
    return v.slice(0, max).map((item, i) => d(item, `${path}[${i}]`))
  }

/** An array of at most `max` items; more breaks the server's contract, so the
 * payload is rejected rather than cut. */
export const boundedArray =
  <T>(d: Decoder<T>, max: number): Decoder<T[]> =>
  (v, path) => {
    if (Array.isArray(v) && v.length > max) {
      throw new DecodeError(path, `a list of at most ${max}`)
    }
    return array(d, max)(v, path)
  }

/** A map with text keys, at most `max` of them: the keys in `always` first
 * (if present), then others in the order sent; the rest are dropped unread.
 * Built with `Object.fromEntries`, so a key such as `__proto__` is an ordinary
 * entry, never the object's prototype. */
export const record =
  <T>(d: Decoder<T>, max: number, always: readonly string[] = []): Decoder<Record<string, T>> =>
  (v, path) => {
    if (!isObject(v)) throw new DecodeError(path, 'an object')
    const first = always.filter((k) => Object.hasOwn(v, k))
    const keys = new Set(first)
    // for-in stops early, unlike Object.keys; parsed JSON has no inherited keys.
    for (const k in v) {
      if (keys.size >= max) break
      keys.add(k)
    }
    return Object.fromEntries(
      [...keys].map((k) => [cleanText(k), d(v[k], `${path}.${k}`)]),
    )
  }

/** One of a fixed set of words; anything else rejects the payload. */
export const oneOf =
  <T extends string>(values: readonly T[]): Decoder<T> =>
  (v, path) => {
    if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) {
      throw new DecodeError(path, `one of ${values.join(', ')}`)
    }
    return v as T
  }

/** An object with exactly the fields of `schema`; unknown fields are dropped,
 * absent optional ones left out. */
export const object =
  <T>(schema: Schema<T>): Decoder<T> =>
  (v, path) => {
    if (!isObject(v)) throw new DecodeError(path, 'an object')
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(schema) as (keyof T & string)[]) {
      const value = schema[key](Object.hasOwn(v, key) ? v[key] : undefined, `${path}.${key}`)
      if (value !== undefined) out[key] = value
    }
    return out as T
  }

/** A newer server may answer in a way this UI doesn't know: then it says
 * nothing about the database rather than rejecting the whole frame. */
const callerLookup: Decoder<CallerLookup | undefined> = (v) =>
  v === 'found' || v === 'not_found' ? v : undefined

const callDecoder = object<Call>({
  mode: text(),
  source: text(),
  slot: optional(finite),
  from: text(),
  from_id: optional(finite),
  name: optional(text()),
  location: optional(text()),
  lookup: callerLookup,
  to: text(),
  started: text(),
  duration_s: optional(finite),
  ber_pct: optional(finite),
  loss_pct: optional(finite),
  rssi_dbm: optional(finite),
  state: text(),
  late_entry: optional(bool),
})

/** Most DMR networks kept (the server's `MAX_NETWORKS`, `feed/station.rs`). */
export const MAX_NETWORKS = 16
/** Most modes kept from the modem's list (the server's `MAX_MODEM_MODES`). */
export const MAX_MODEM_MODES = 8
/** Most per-mode states kept: the server sends only the modes FerroSpot
 * configures (two today); the cap guards against a flood all the same. */
export const MAX_MODES = 16

const overflowsDecoder = object<Overflows>({
  adc: count,
  dac: count,
  rx: count,
  tx: count,
  polls: optional(count),
  at: text(),
})

const modemDecoder = object<ModemInfo>({
  protocol: optional(count),
  firmware: optional(text()),
  cpu: optional(text()),
  modes: optional(array(text(), MAX_MODEM_MODES)),
  connection: optional(text()),
  port: optional(text()),
  speed: optional(count),
  address: optional(text()),
  unknown_protocol: optional(count),
  overflows: optional(overflowsDecoder),
})

const networkLinkDecoder = object<NetworkLink>({
  action: text(),
  state: optional(text()),
  reason: optional(text()),
  module: optional(text()),
  since: text(),
})

const ysfGatewayDecoder = object<YsfGatewayLink>({
  action: text(),
  reason: optional(text()),
  reflector: optional(text()),
  protocol: optional(text()),
  since: text(),
})

/** m17-gateway's link (#275), sanitised and capped like YSFGateway's. */
const m17GatewayDecoder = object<M17GatewayLink>({
  action: text(),
  reason: optional(text()),
  reflector: optional(text()),
  module: optional(text()),
  since: text(),
  // The link a refused one dropped (#847).
  previous: optional(object<{ reflector: string; module: string }>({ reflector: text(), module: text() })),
})

/** Most D-Star links read: a hotspot's one repeater has one at a time. */
export const MAX_DSTAR_LINKS = 4

const dstarLinkDecoder = object<DstarLink>({
  reflector: text(),
  protocol: text(),
  linked: bool,
  outgoing: bool,
})

/** Milliseconds since the epoch that a `Date` can hold (at most 8.64e15),
 * so `toISOString()` on it can't throw. */
const epochMs: Decoder<number> = (v, path) => {
  const ms = count(v, path)
  if (ms > 8.64e15) throw new DecodeError(path, 'a time a date can hold')
  return ms
}

/** `DStarGateway`'s REF state and last link attempt (#634). */
const dstarGatewayDecoder = object<DstarGateway>({
  ref_hosts: optional(count),
  dplus_reply: optional(text(8)),
  last_attempt: optional(object<DstarAttempt>({ reflector: text(16), result: text(16), at_ms: epochMs })),
})

/** A D-Star field exactly as the radio sent it (#633): spaces are the
 * point, so not `text()`, which folds and trims them. Printable ASCII, at
 * most 8; anything else is left out rather than shown changed. */
const dstarField: Decoder<string | undefined> = (v) =>
  typeof v === 'string' && /^[ -~]{1,8}$/.test(v) ? v : undefined

const dstarIgnoredDecoder = object<DstarIgnored>({
  kind: oneOf(['wrong_repeater', 'not_repeater'] as const),
  call: text(16),
  rpt1: dstarField,
  at: text(),
})

/** A notice this UI can't read (a newer server's kind) shows nothing,
 * rather than rejecting the whole frame. */
const dstarIgnored: Decoder<DstarIgnored | undefined> = (v, path) => {
  try {
    return dstarIgnoredDecoder(v, path)
  } catch {
    return undefined
  }
}

const dstarStationDecoder = object<DstarStation>({
  callsign: text(16),
  module: text(1),
})

const radioDecoder = object<Radio>({
  rx_frequency_hz: count,
  tx_frequency_hz: count,
  duplex: bool,
})

const modeStateDecoder = object<ModeState>({
  enabled: bool,
  supported: optional(bool),
  fault: optional(text()),
  paused: optional(bool),
})

/** Most mode capabilities kept: the server sends one per mode it knows. */
export const MAX_CAPABILITIES = 16

const capabilityDecoder = object<Capability>({
  status: oneOf(['supported', 'unsupported_by_modem', 'unsupported_by_software', 'unknown']),
  assumed: optional(bool),
  from: optional(text()),
  radio: optional(text()),
  firmware: optional(text()),
  protocol: optional(count),
  needs: optional(text()),
})

const dmrMasterDecoder = object<DmrMaster>({
  name: text(),
  enabled: bool,
  address: optional(text()),
  port: optional(count),
  id: optional(count),
})

/** Most timeslots: DMR has two. */
export const MAX_SLOTS = 2

const parrotRouteDecoder = object<ParrotRoute>({
  slot: count,
  private_call: count,
  network: text(),
})
const dmrSettingsDecoder = object<DmrSettings>({
  color_code: count,
  slots: array(count, MAX_SLOTS),
  networks: array(dmrMasterDecoder, MAX_NETWORKS),
  parrot: optional(array(parrotRouteDecoder, MAX_SLOTS)),
})

/** A value this UI doesn't know (a newer server's) leaves the station
 * default unsaid rather than rejecting the frame. */
const stationLookup: Decoder<LookupSite | undefined> = (v) =>
  LOOKUP_VALUES.includes(v as LookupSite) ? (v as LookupSite) : undefined
const idResultDecoder = object<IdResult>({
  id: count,
  network: optional(text()),
  result: oneOf(['ok', 'missing', 'other'] as const),
  listed: optional(text()),
})

const idCheckDecoder = object<IdCheck>({
  callsign: text(),
  // The station's ID and one per network.
  ids: array(idResultDecoder, MAX_NETWORKS + 1),
})

const stationDecoder = object<StationSettings>({
  dmr_id: count,
  modem: text(),
  modem_port: optional(text()),
  modem_owner: optional(text()),
  dmr: optional(dmrSettingsDecoder),
  dstar: optional(dstarStationDecoder),
  lookup: stationLookup,
  radioid: optional(idCheckDecoder),
})

/** A radio id (#181, `radio.rs`): 26 Crockford base-32 characters, the
 * first 0-7 (128 bits). The server sends only this form. */
const RADIO_ID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/

const radioId: Decoder<string> = (v, path) => {
  if (typeof v !== 'string' || !RADIO_ID.test(v)) throw new DecodeError(path, 'a radio id')
  return v
}

/** An IP address as the server writes it: dotted IPv4, or IPv6 in hex and
 * colons. Anything else isn't shown: a wrong address is worse than none. */
const ip =
  (re: RegExp, what: string): Decoder<string> =>
  (v, path) => {
    if (typeof v !== 'string' || !re.test(v)) throw new DecodeError(path, what)
    return v
  }

/** Most interfaces kept (the server's `MAX_IFACES`, `host_addrs.rs`). */
const MAX_IFACES = 16

const hostAddressDecoder = object<HostAddress>({
  name: text(16),
  ipv4: optional(ip(/^\d{1,3}(\.\d{1,3}){3}$/, 'an IPv4 address')),
  ipv6: optional(ip(/^[0-9a-f:]{2,39}$/i, 'an IPv6 address')),
})

const snapshotDecoder = object<Snapshot>({
  connected: bool,
  host: optional(text()),
  addresses: optional(array(hostAddressDecoder, MAX_IFACES)),
  radio_id: optional(radioId),
  radio_name: optional(text()),
  mode: optional(text()),
  modem_open: optional(bool),
  modem_problem: optional(text()),
  ysf_link: optional(text()),
  modem: optional(modemDecoder),
  dmr_networks: optional(record(networkLinkDecoder, MAX_NETWORKS)),
  ysf_gateway: optional(ysfGatewayDecoder),
  m17_gateway: optional(m17GatewayDecoder),
  dstar_links: optional(array(dstarLinkDecoder, MAX_DSTAR_LINKS)),
  dstar_gateway: optional(dstarGatewayDecoder),
  dstar_ignored: dstarIgnored,
  radio: optional(radioDecoder),
  modes: optional(record(modeStateDecoder, MAX_MODES)),
  capabilities: optional(record(capabilityDecoder, MAX_CAPABILITIES)),
  station: optional(stationDecoder),
  id_holdoff: optional(bool),
  id_cut: optional(bool),
  services: record(
    text(),
    MAX_SERVICES,
    SERVICES.map(([id]) => id),
  ),
  last_heard: array(callDecoder, MAX_CALLS),
})

/** The commit the hotspot was built from (#420): one that doesn't look like
 * a commit id is left out rather than failing the whole answer. */
const revision: Decoder<string | undefined> = (v) =>
  typeof v === 'string' && /^[0-9a-f]{7,40}$/.test(v) ? v : undefined

/** A word a newer server may add to: unknown means unknown, not a rejected
 * health answer. */
const underVoltage: Decoder<Health['under_voltage']> = (v) => (v === 'ok' || v === 'seen' ? v : undefined)

/** Anything but a boolean says nothing, as for `under_voltage`. */
const clockSynced: Decoder<Health['clock_synced']> = (v) => (typeof v === 'boolean' ? v : undefined)

const LAYOUT_PROBLEMS: readonly unknown[] = ['not_found', 'unreadable', 'not_layout', 'newer', 'damaged']

/** A configured default layout file that isn't used (#426 part B6b); a
 * reason this build doesn't know is no row. */
const defaultLayout: Decoder<Health['default_layout']> = (v) => {
  const o = (typeof v === 'object' && v) as { problem?: unknown; path?: unknown } | false
  if (!o || !LAYOUT_PROBLEMS.includes(o.problem)) return undefined
  const problem = o.problem as NonNullable<Health['default_layout']>['problem']
  return typeof o.path === 'string' ? { problem, path: o.path } : { problem }
}

const healthDecoder = object<Health>({
  status: text(),
  version: text(),
  revision,
  under_voltage: underVoltage,
  clock_synced: clockSynced,
  default_layout: defaultLayout,
})

const heartbeatDecoder = object<Heartbeat>({ interval_ms: count, server_ms: count, version: text(), revision })

/** Most config mistakes the server lists (`MAX_DIAGNOSTICS` in
 * `ferrospot-config/src/diagnostic.rs`); the rest are counted in `more`. */
export const MAX_DIAGNOSTICS = 20

/** One config mistake, as `Diagnostic` in `diagnostic.rs` serialises it:
 * `path`, `message` and `kind` always; position, excerpt and hint when known. */
export const diagnosticDecoder = object<ConfigDiagnostic>({
  path: text(),
  message: text(300),
  kind: text(),
  line: optional(count),
  column: optional(count),
  excerpt: optional(text()),
  hint: optional(text(300)),
  list_line: optional(
    object<ListLine>({
      kind: text(16),
      line: optional(count),
      value: optional(text(200)),
      other_line: optional(count),
      count: optional(count),
    }),
  ),
})

/** `ValidationError` from `validate::warnings`: a path and a message. */
export const warningDecoder = object<ConfigWarning>({
  path: text(),
  message: text(300),
})

/** The config error is one line of at most 300 characters, so a long or
 * multi-line diagnostic never floods the status page. */
const configStatusDecoder = object<ConfigStatus>({
  present: bool,
  valid: bool,
  error: optional(text(300)),
  errors: optional(boundedArray(diagnosticDecoder, MAX_DIAGNOSTICS)),
  more: optional(count),
  warnings: optional(boundedArray(warningDecoder, MAX_DIAGNOSTICS)),
})

export const decodeSnapshot = (v: unknown): Snapshot => snapshotDecoder(v, 'snapshot')
/** Some fields of a status, checked as `decodeSnapshot` checks them, at the
 * cost of those fields alone: what a typed stream event changes (#234). */
export const decodeStatusPart = (fields: Readonly<Record<string, unknown>>): Snapshot =>
  snapshotDecoder({ connected: true, services: {}, last_heard: [], ...fields }, 'event')
/** Most calls of the stream's history the browser keeps (`HISTORY_CAP` in
 * activity/history.ts); the server sends up to an hour's worth (#146). */
export const MAX_HISTORY_CALLS = 500
/** Calls in the history of a snapshot without the `history` topic (the
 * server's `DASHBOARD_CALLS`, `crates/ferrospot/src/stream/history.rs`,
 * whose test `the_web_knows_the_call_caps` keeps it and `MAX_CALLS` equal). */
export const DASHBOARD_HISTORY_CALLS = 8
/** The `history.calls` of a `snapshot` event (#146), newest first. */
export const decodeHistoryCalls = (v: unknown): Call[] =>
  array(callDecoder, MAX_HISTORY_CALLS)(v, 'history.calls')
const minuteDecoder = object<{ t: number; modes?: Record<string, number> }>({
  t: count,
  modes: optional(record(count, MAX_MODES)),
})
/** The `history.minutes` of a `snapshot` event (#146), oldest first, with
 * `t` in milliseconds: at most an hour of them. */
export const decodeHistoryMinutes = (v: unknown): MinuteCount[] =>
  array(minuteDecoder, 60)(v, 'history.minutes').map((m) => ({ t: m.t * 1000, modes: m.modes ?? {} }))

/** The `radio_id` of a `call` event or a snapshot's `history` (#181):
 * absent from an older server, else checked as the status's. */
export const decodeRadioId = (v: unknown, path: string): string | undefined => optional(radioId)(v, path)
export const decodeHealth = (v: unknown): Health => healthDecoder(v, 'health')
export const decodeHeartbeat = (v: unknown): Heartbeat => heartbeatDecoder(v, 'heartbeat')
export const decodeConfigStatus = (v: unknown): ConfigStatus =>
  configStatusDecoder(v, 'config status')

/** Every `RunState` the server sends (`supervise.rs`). */
export const RUN_STATES: readonly RunState[] = [
  'running',
  'starting',
  'waiting_for_config',
  'off',
  'waiting_for_network',
  'backing_off',
  'waiting_for_reflector',
  'restarting',
  'stopping',
  'stopped',
  'unknown',
]

/** The server lists exactly its managed services (`MANAGED` in `apply.rs`:
 * seven, with `mmdvm-display`, `dstargateway` and `m17-gateway`); a longer
 * list breaks the contract and is rejected. */
export const MAX_SERVICE_STATES = 7

/** A back-off's next try and delay, or the reflector m17-gateway waits for
 * (#742); each absent unless that state is on. The name is at most 32
 * characters, as the server passes it on. */
export const PAUSE: Schema<ServicePause> = {
  next_try: optional(count),
  delay_secs: optional(count),
  reflector: optional(text(32)),
}

/** `GET /api/v1/services` (#115): `name` and `state` always, `for_secs` (a
 * whole number of seconds) only when the supervisor's timestamp is known. */
const serviceStateDecoder = object<ServiceState>({
  name: text(),
  state: oneOf(RUN_STATES),
  for_secs: optional(count),
  ...PAUSE,
})

const servicesDecoder = object<ServicesReply>({
  services: boundedArray(serviceStateDecoder, MAX_SERVICE_STATES),
})

export const decodeServices = (v: unknown): ServicesReply => servicesDecoder(v, 'services')

/** One service in the stream's `services.run` (`services_now` in
 * `stream.rs`, #146): `since`, when it last went up or down, is Unix
 * seconds rounded down to 10 s, `null` when unknown. */
export interface StreamServiceRun extends ServicePause {
  name: string
  state: RunState
  since?: number
}

const streamRunDecoder = object<StreamServiceRun>({
  name: text(),
  state: oneOf(RUN_STATES),
  since: optional(count),
  ...PAUSE,
})

/** `run` of a `snapshot`'s `services` or of a `service` event. */
export const decodeServiceRuns = (v: unknown): StreamServiceRun[] =>
  boundedArray(streamRunDecoder, MAX_SERVICE_STATES)(v, 'run')

/** A restart the server holds back until a call ends (#179): `waiting` in
 * `GET /api/v1/services` and the stream's `services` payload. `since` and
 * `until` (when it gives up) are Unix seconds. */
export interface RestartWait {
  job: string
  services: string[]
  modes: string[]
  since: number
  until: number
}

/** The server lets four applies wait at once, plus its own jobs. */
export const MAX_RESTART_WAITS = 8

const restartWaitDecoder = object<RestartWait>({
  job: text(32),
  services: array(text(32), 8),
  modes: array(text(16), 8),
  since: count,
  until: count,
})

export const decodeRestartWaits = (v: unknown): RestartWait[] =>
  array(restartWaitDecoder, MAX_RESTART_WAITS)(v, 'waiting')
