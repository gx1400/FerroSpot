// Runtime checks for JSON from the API and the live feed (#62). TypeScript
// types vanish at runtime, so every payload goes through a decoder before the
// UI sees it: wrong types are rejected instead of crashing a render, and text
// that came off the air or the network loses control and BiDi characters.
// Hand-written rather than a schema library to keep the bundle small (NFR-1).
import type {
  ConfigDiagnostic,
  ConfigStatus,
  ConfigWarning,
  Health,
  RunState,
  ServiceState,
  ServicesReply,
} from './api.ts'
import type {
  Call,
  CallerLookup,
  DmrMaster,
  DmrSettings,
  Heartbeat,
  ModeState,
  ModemInfo,
  NetworkLink,
  Overflows,
  Radio,
  Snapshot,
  StationSettings,
  YsfGatewayLink,
} from './feed.ts'
import { SERVICES } from './format.ts'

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

const dmrMasterDecoder = object<DmrMaster>({
  name: text(),
  enabled: bool,
  address: text(),
  port: count,
  id: optional(count),
})

/** Most timeslots: DMR has two. */
export const MAX_SLOTS = 2

const dmrSettingsDecoder = object<DmrSettings>({
  color_code: count,
  slots: array(count, MAX_SLOTS),
  networks: array(dmrMasterDecoder, MAX_NETWORKS),
})

const stationDecoder = object<StationSettings>({
  dmr_id: count,
  modem: text(),
  modem_port: optional(text()),
  dmr: optional(dmrSettingsDecoder),
})

const snapshotDecoder = object<Snapshot>({
  connected: bool,
  mode: optional(text()),
  modem_open: optional(bool),
  modem_problem: optional(text()),
  ysf_link: optional(text()),
  modem: optional(modemDecoder),
  dmr_networks: optional(record(networkLinkDecoder, MAX_NETWORKS)),
  ysf_gateway: optional(ysfGatewayDecoder),
  radio: optional(radioDecoder),
  modes: optional(record(modeStateDecoder, MAX_MODES)),
  station: optional(stationDecoder),
  services: record(
    text(),
    MAX_SERVICES,
    SERVICES.map(([id]) => id),
  ),
  last_heard: array(callDecoder, MAX_CALLS),
})

const healthDecoder = object<Health>({ status: text(), version: text() })

const heartbeatDecoder = object<Heartbeat>({ interval_ms: count, server_ms: count, version: text() })

/** Most config mistakes the server lists (`MAX_DIAGNOSTICS` in
 * `ferrospot-config/src/diagnostic.rs`); the rest are counted in `more`. */
export const MAX_DIAGNOSTICS = 20

/** One config mistake, as `Diagnostic` in `diagnostic.rs` serialises it:
 * `path`, `message` and `kind` always; position, excerpt and hint when known. */
const diagnosticDecoder = object<ConfigDiagnostic>({
  path: text(),
  message: text(300),
  kind: text(),
  line: optional(count),
  column: optional(count),
  excerpt: optional(text()),
  hint: optional(text(300)),
})

/** `ValidationError` from `validate::warnings`: a path and a message. */
const warningDecoder = object<ConfigWarning>({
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
/** Most calls of the stream's history the browser keeps (`HISTORY_CAP` in
 * activity/history.ts); the server sends up to an hour's worth (#146). */
export const MAX_HISTORY_CALLS = 500
/** The `history.calls` of a `snapshot` event (#146), newest first. */
export const decodeHistoryCalls = (v: unknown): Call[] =>
  array(callDecoder, MAX_HISTORY_CALLS)(v, 'history.calls')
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
  'restarting',
  'stopping',
  'stopped',
  'unknown',
]

/** The server lists exactly its managed services (`MANAGED` in `apply.rs`:
 * five, with `mmdvm-display`); a longer list breaks the contract and is
 * rejected. */
export const MAX_SERVICE_STATES = 5

/** `GET /api/v1/services` (#115): `name` and `state` always, `for_secs` (a
 * whole number of seconds) only when the supervisor's timestamp is known. */
const serviceStateDecoder = object<ServiceState>({
  name: text(),
  state: oneOf(RUN_STATES),
  for_secs: optional(count),
})

const servicesDecoder = object<ServicesReply>({
  services: boundedArray(serviceStateDecoder, MAX_SERVICE_STATES),
})

export const decodeServices = (v: unknown): ServicesReply => servicesDecoder(v, 'services')
