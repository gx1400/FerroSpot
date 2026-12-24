// The first-run setup's modem probe (#127 part A): `GET /api/v1/modem/ports`
// lists the serial ports the hotspot has, `POST /api/v1/modem/probe` asks the
// modem on one of them which firmware it runs and at what speed. Both are
// signed in only (auth/policy.rs); `modem_probe/` is the server side, within
// the bounds of decision 93.
import { CSRF_HEADER, csrfToken, sessionEnded } from '../auth/session.ts'
import { reportContact } from '../contact.ts'
import { bool, boundedArray, count, DecodeError, object, oneOf, optional, text, type Decoder } from '../decode.ts'
import { getJson, SIGNED_OUT_MESSAGE, UNREADABLE_MESSAGE } from '../api.ts'
import { withBase } from '../base.ts'
import { noAnswer, requestFailed } from '../httpError.ts'

export const MODEM_PORTS_PATH = '/api/v1/modem/ports'
export const MODEM_PROBE_PATH = '/api/v1/modem/probe'

/** How a port is attached (`Kind` in modem_probe/ports.rs). */
export type ModemPortKind = 'uart' | 'usb'

/** Why a listed port can't be probed now (`Refusal::code` in
 * modem_probe.rs): the running modem's port, a port the settings give the
 * screen or the GPS receiver, or every port while the station's modem port
 * or the settings file can't be read (#516). */
export type ModemRefusal = 'in_use' | 'assigned' | 'modem_port_unknown' | 'config_unreadable'

export const MODEM_REFUSALS: readonly ModemRefusal[] = ['in_use', 'assigned', 'modem_port_unknown', 'config_unreadable']

/** One port of `GET /api/v1/modem/ports` (`PortInfo` in modem_probe/http.rs). */
export interface ModemPort {
  path: string
  kind: ModemPortKind
  /** The port this one is another name for (`serial0` → `ttyAMA0`). */
  alias_of?: string
  /** The modem port of the applied settings. */
  configured: boolean
  /** The station uses it, or may; probing it is refused. */
  in_use: boolean
  /** Why, while `in_use`. */
  reason?: ModemRefusal
}

/** The speeds the server tries (`SPEEDS` in modem_probe.rs). */
export const MODEM_SPEEDS = [115_200, 460_800, 230_400, 57_600, 38_400] as const

/** Why a port couldn't be probed (`Unavailable` in modem_probe.rs). */
export type ModemUnavailable = 'permission' | 'missing' | 'not_serial' | 'in_use' | 'io'

/** What a probe found (`Outcome` in modem_probe.rs). `message` is the
 * server's plain-words explanation. */
export type ModemProbe =
  | { outcome: 'found'; port: string; speed: number; protocol: number; description: string }
  | { outcome: 'unknown_protocol'; port: string; speed: number; protocol: number; message: string }
  | { outcome: 'no_answer'; port: string; tried: number[]; message: string }
  | { outcome: 'unavailable'; port: string; reason: ModemUnavailable; message: string }

/** More than any hotspot has; a longer list breaks the server's contract. */
export const MAX_MODEM_PORTS = 64

const path = text(256)
const message = text(300)

const portDecoder = object<ModemPort>({
  path,
  kind: oneOf<ModemPortKind>(['uart', 'usb']),
  alias_of: optional(path),
  configured: bool,
  in_use: bool,
  reason: optional(oneOf(MODEM_REFUSALS)),
})

const portsDecoder = object<{ ports: ModemPort[] }>({ ports: boundedArray(portDecoder, MAX_MODEM_PORTS) })

export const decodeModemPorts = (v: unknown): ModemPort[] => portsDecoder(v, 'ports').ports

type Of<K extends ModemProbe['outcome']> = Extract<ModemProbe, { outcome: K }>

const probeDecoders: { [K in ModemProbe['outcome']]: Decoder<Of<K>> } = {
  found: object<Of<'found'>>({
    outcome: oneOf(['found']),
    port: path,
    speed: count,
    protocol: count,
    description: text(255),
  }),
  unknown_protocol: object<Of<'unknown_protocol'>>({
    outcome: oneOf(['unknown_protocol']),
    port: path,
    speed: count,
    protocol: count,
    message,
  }),
  no_answer: object<Of<'no_answer'>>({
    outcome: oneOf(['no_answer']),
    port: path,
    tried: boundedArray(count, MODEM_SPEEDS.length),
    message,
  }),
  unavailable: object<Of<'unavailable'>>({
    outcome: oneOf(['unavailable']),
    port: path,
    reason: oneOf<ModemUnavailable>(['permission', 'missing', 'not_serial', 'in_use', 'io']),
    message,
  }),
}

export function decodeModemProbe(v: unknown): ModemProbe {
  const outcome = typeof v === 'object' && v !== null ? (v as { outcome?: unknown }).outcome : undefined
  if (typeof outcome !== 'string' || !Object.hasOwn(probeDecoders, outcome)) {
    throw new DecodeError('probe.outcome', `one of ${Object.keys(probeDecoders).join(', ')}`)
  }
  return probeDecoders[outcome as ModemProbe['outcome']](v, 'probe')
}

/** The serial ports the hotspot has. */
export const getModemPorts = (signal?: AbortSignal) => getJson(MODEM_PORTS_PATH, decodeModemPorts, signal)

/** Probe `port`, one of `getModemPorts`' paths. Resolves to what the probe
 * found, or a message to show: a refusal (port not listed, used by the
 * station, the station's modem port or the settings file unreadable,
 * another probe or a settings change running) in the server's
 * words when they are plain, as every request helper words it
 * (httpError.ts). */
export async function probeModem(port: string): Promise<ModemProbe | string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' }
  const csrf = csrfToken()
  if (csrf) headers[CSRF_HEADER] = csrf
  let res: Response
  try {
    res = await fetch(withBase(MODEM_PROBE_PATH), { method: 'POST', headers, body: JSON.stringify({ port }) })
  } catch {
    reportContact(false)
    return noAnswer()
  }
  reportContact(true)
  if (res.status === 401) {
    sessionEnded()
    return SIGNED_OUT_MESSAGE
  }
  const data: unknown = await res.json().catch(() => undefined)
  if (!res.ok) return requestFailed(MODEM_PROBE_PATH, res.status, { reply: data, logs: true })
  try {
    return decodeModemProbe(data)
  } catch (err) {
    console.warn(`${MODEM_PROBE_PATH}: unreadable reply`, err)
    return UNREADABLE_MESSAGE
  }
}
