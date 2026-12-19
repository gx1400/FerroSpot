// The typed live stream's events (#146, decision 44), applied to the status
// JSON the last `snapshot` event carried. Pure: stream.ts keeps the JSON,
// applies each event here and decodes the result once per animation frame, so
// the rest of the app still sees one checked `Snapshot` (decode.ts).
//
// The server's rules (`Hub::changed` in `crates/ferrospot/src/stream.rs`):
// `call` carries the whole call and whether it `start`ed, was `update`d (live
// RSSI/BER) or `end`ed; a call is the same call when mode, slot, start time
// and caller match. `modem`, `link` and `health` carry the snapshot fields
// they replace; `service` the services' last-seen times under `last_seen`.
import { MAX_CALLS } from './decode.ts'

/** Status JSON as the server sends it, not yet checked. */
export type RawStatus = Readonly<Record<string, unknown>>

/** The typed events that change the status (the others, `config`, `apply`,
 * `log` and `heartbeat`, don't). */
export const STATUS_EVENTS = ['call', 'modem', 'link', 'health', 'service'] as const
export type StatusEvent = (typeof STATUS_EVENTS)[number]

export const isStatusEvent = (name: string): name is StatusEvent =>
  (STATUS_EVENTS as readonly string[]).includes(name)

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Mode, slot, start time and caller: what makes two records the same call
 * (`history::same_call` on the server). */
export function sameCall(a: unknown, b: unknown): boolean {
  if (!isObject(a) || !isObject(b)) return false
  return (['mode', 'slot', 'started', 'from'] as const).every((k) => Object.is(a[k], b[k]))
}

/** `status.last_heard` with `call` in place of its older copy, or in front
 * when it is new (newest first, at most `MAX_CALLS`, as the server keeps it). */
function withCall(list: unknown, call: unknown): unknown[] {
  const calls = Array.isArray(list) ? list : []
  const i = calls.findIndex((c) => sameCall(c, call))
  if (i < 0) return [call, ...calls].slice(0, MAX_CALLS)
  const next = calls.slice()
  next[i] = call
  return next
}

/** `fields` merged over `status`: a field sent as `null` is gone. */
function merged(status: RawStatus, fields: Record<string, unknown>): RawStatus {
  const out: Record<string, unknown> = { ...status }
  for (const [k, v] of Object.entries(fields)) {
    if (v === null) delete out[k]
    else out[k] = v
  }
  return out
}

/** `status` after the event `name` with `data`. Returns `status` itself when
 * the event changes nothing in it or isn't one it understands, and throws
 * when the data isn't the shape the event needs, so the caller can flag the
 * frame unreadable. */
export function applyEvent(status: RawStatus, name: string, data: unknown): RawStatus {
  if (!isStatusEvent(name)) return status
  if (!isObject(data)) throw new TypeError(`${name}: expected an object`)
  switch (name) {
    case 'call':
      if (!isObject(data.call)) throw new TypeError('call: expected a call')
      return { ...status, last_heard: withCall(status.last_heard, data.call) }
    case 'modem':
    case 'link':
      return merged(status, data)
    case 'health':
      if (typeof data.broker_connected !== 'boolean') {
        throw new TypeError('health: expected broker_connected')
      }
      return status.connected === data.broker_connected
        ? status
        : { ...status, connected: data.broker_connected }
    case 'service':
      return isObject(data.last_seen) ? { ...status, services: data.last_seen } : status
  }
}
