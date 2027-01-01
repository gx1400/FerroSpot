// The typed live stream's events (#146, decision 44), applied to the last
// checked `Snapshot`. Pure: stream.ts applies each event as it comes and
// hands the result on once per batch. Only the event's own fields are
// decoded (decode.ts `decodeStatusPart`), never the whole status again, so
// a burst of RSSI updates costs the calls it carries, not 50 calls each
// (#234).
//
// The server's rules (`Hub::changed` in `crates/ferrospot/src/stream.rs`):
// `call` carries the whole call, whether it `start`ed, was `update`d (live
// RSSI/BER) or `end`ed, and the radio's `radio_id` (#181); a call is the
// same call when mode, slot, start time and caller match. `modem` and
// `link` carry the snapshot fields they replace, `health` the broker
// connection, `service` the services' last-seen times under `last_seen`.
import { decodeRadioId, decodeStatusPart, MAX_CALLS } from './decode.ts'
import type { Call, Snapshot } from './feed.ts'

/** The typed events that change the status (the others, `config`, `apply`,
 * `log` and `heartbeat`, don't). */
export const STATUS_EVENTS = ['call', 'modem', 'link', 'health', 'service'] as const
export type StatusEvent = (typeof STATUS_EVENTS)[number]

export const isStatusEvent = (name: string): name is StatusEvent =>
  (STATUS_EVENTS as readonly string[]).includes(name)

/** The snapshot fields each event may replace (`modem_part` and `link_part`
 * on the server); any other field it carries is ignored. */
const FIELDS = {
  modem: ['mode', 'modem_open', 'modem_problem', 'modem', 'radio', 'modes', 'capabilities', 'station', 'dstar_ignored', 'id_holdoff', 'id_cut', 'addresses'],
  link: ['ysf_link', 'dmr_networks', 'ysf_gateway', 'm17_gateway', 'dstar_links', 'dstar_gateway'],
} as const

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Mode, slot, start time and caller: what makes two records the same call
 * (`history::same_call` on the server). */
export function sameCall(a: unknown, b: unknown): boolean {
  if (!isObject(a) || !isObject(b)) return false
  return (['mode', 'slot', 'started', 'from'] as const).every((k) => Object.is(a[k], b[k]))
}

/** `calls` with `call` in place of its older copy, or in front when it is
 * new (newest first, at most `MAX_CALLS`, as the server keeps them). */
function withCall(calls: readonly Call[], call: Call): Call[] {
  const i = calls.findIndex((c) => sameCall(c, call))
  if (i < 0) return [call, ...calls].slice(0, MAX_CALLS)
  const next = calls.slice()
  next[i] = call
  return next
}

/** `status` with the `fields` of `data` it carries: checked, and a field
 * sent as `null` gone. */
function merged(status: Snapshot, data: Record<string, unknown>, fields: readonly string[]): Snapshot {
  const sent = fields.filter((k) => k in data)
  const part = decodeStatusPart(Object.fromEntries(sent.map((k) => [k, data[k]])))
  const out: Record<string, unknown> = { ...status }
  for (const k of sent) {
    if (data[k] === null) delete out[k]
    else out[k] = part[k as keyof Snapshot]
  }
  return out as unknown as Snapshot
}

/** `status` after the event `name` with `data`. Returns `status` itself when
 * the event changes nothing in it or isn't one it understands, and throws
 * when the data doesn't pass the decoders, so the caller can drop the event
 * and flag it unreadable. */
export function applyEvent(status: Snapshot, name: string, data: unknown): Snapshot {
  if (!isStatusEvent(name)) return status
  if (!isObject(data)) throw new TypeError(`${name}: expected an object`)
  switch (name) {
    case 'call': {
      if (!isObject(data.call)) throw new TypeError('call: expected a call')
      // The radio's id (#181): checked, not used until a hub merges radios.
      decodeRadioId(data.radio_id, 'call.radio_id')
      const [call] = decodeStatusPart({ last_heard: [data.call] }).last_heard
      return { ...status, last_heard: withCall(status.last_heard, call as Call) }
    }
    case 'modem':
    case 'link':
      return merged(status, data, FIELDS[name])
    case 'health':
      if (typeof data.broker_connected !== 'boolean') {
        throw new TypeError('health: expected broker_connected')
      }
      return status.connected === data.broker_connected
        ? status
        : { ...status, connected: data.broker_connected }
    case 'service':
      return isObject(data.last_seen)
        ? { ...status, services: decodeStatusPart({ services: data.last_seen }).services }
        : status
  }
}
