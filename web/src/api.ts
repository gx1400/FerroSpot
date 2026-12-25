// Typed client for the FerroSpot JSON API (`/api/v1`). Every reply is checked
// at runtime (decode.ts) before the UI sees it.
import { sessionEnded } from './auth/session.ts'
import { isGatewayError, reportContact } from './contact.ts'
import { decodeConfigStatus, decodeHealth, decodeServices } from './decode.ts'
import { withBase } from './base.ts'
import { requestFailed } from './httpError.ts'
import { noAnswer } from './httpError.ts'

export interface Health {
  status: string
  version: string
  /** Under-voltage on a Raspberry Pi since FerroSpot started (#443); absent
   * where the hotspot can't tell (not a Pi) or doesn't say (no sign-in). */
  under_voltage?: 'ok' | 'seen'
}

/** One config mistake: where it is and how to fix it (NFR-11). `path` and
 * `message` are always there; the rest only when known. */
export interface ConfigDiagnostic {
  path: string
  message: string
  kind?: string
  /** 1-based. */
  line?: number
  /** 1-based, in characters. */
  column?: number
  /** The line, secret values masked. Only from `POST /config/validate`. */
  excerpt?: string
  /** One sentence on how to fix it. */
  hint?: string
  /** On `hostfiles.own.<list>` only: the line of the list and the kind. */
  list_line?: ListLine
}

/** One mistake in a host-file list of your own (#740), as `LineDetail` in
 * `own_hosts.rs` serialises it, so the page places and words the error
 * without reading `message`. */
export interface ListLine {
  /** `shape`, `name`, `address`, `port`, `repeat`, `size`, or for the whole
   * list `too_many` and `more`; a kind this build doesn't know falls back
   * to `message`. */
  kind: string
  /** The line of the list, from 1; none for the whole list. */
  line?: number
  /** The name, address or port as typed. */
  value?: string
  /** `repeat`: the earlier line with the same name. */
  other_line?: number
  /** `too_many`: the most lines the list takes; `more`: how many more
   * lines have errors. */
  count?: number
}

export interface ConfigStatus {
  present: boolean
  valid: boolean
  error?: string
  errors?: ConfigDiagnostic[]
  /** Mistakes left out of `errors` (the server sends at most 20). */
  more?: number
  /** Allowed but probably unintended settings of a valid config, e.g.
   * station identification turned off (#191). */
  warnings?: ConfigWarning[]
}

/** A setting that is valid but needs the operator's attention. */
export interface ConfigWarning {
  path: string
  message: string
}

/** What a managed service is doing, as `RunState` in `supervise.rs`
 * serialises it (#115). */
export type RunState =
  | 'running'
  | 'starting'
  | 'waiting_for_config'
  | 'off'
  | 'waiting_for_network'
  | 'backing_off'
  | 'waiting_for_reflector'
  | 'restarting'
  | 'stopping'
  | 'stopped'
  | 'unknown'

/** Why a service s6 sees as up isn't running its program (`Pause` in
 * `supervise.rs`, #742). */
export interface ServicePause {
  /** `backing_off`: when the next start comes, Unix seconds. */
  next_try?: number
  /** `backing_off`: the current delay between starts, seconds. */
  delay_secs?: number
  /** `waiting_for_reflector`: the M17 reflector that isn't listed. */
  reflector?: string
}

/** One entry of `GET /api/v1/services` (`Service` in `supervise.rs`). */
export interface ServiceState extends ServicePause {
  /** s6 service name. */
  name: string
  state: RunState
  /** Seconds since the last up/down change; absent when unknown. */
  for_secs?: number
}

/** Body of `GET /api/v1/services` (`Report` in `supervise.rs`). */
export interface ServicesReply {
  services: ServiceState[]
}

/** How long a request may take before it counts as failed. A weak phone link
 * to the Pi can be slow, but a page should never wait forever. */
export const REQUEST_TIMEOUT_MS = 10_000

export const TIMEOUT_MESSAGE =
  'The hotspot did not answer in time. Check it is powered and on the network.'
export const SIGNED_OUT_MESSAGE = 'Your session ended. Sign in again.'
export const UNREADABLE_MESSAGE =
  'The hotspot sent a reply this page could not read. Reload the page; if this keeps happening, update FerroSpot.'

export async function getJson<T>(
  path: string,
  decode: (v: unknown) => T,
  signal?: AbortSignal,
): Promise<T> {
  const ctrl = new AbortController()
  const abort = () => ctrl.abort()
  if (signal?.aborted) abort()
  signal?.addEventListener('abort', abort, { once: true })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    abort()
  }, REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(withBase(path), { signal: ctrl.signal, headers: { Accept: 'application/json' } })
    reportContact(!isGatewayError(res.status))
    if (res.status === 401) {
      // The session ended (#10): the sign-in page replaces the app.
      sessionEnded()
      throw new Error(SIGNED_OUT_MESSAGE)
    }
    if (!res.ok) {
      throw new Error(requestFailed(path, res.status))
    }
    try {
      return decode(await res.json())
    } catch (err) {
      if (ctrl.signal.aborted) throw err
      console.warn(`${path}: unreadable reply`, err)
      throw new Error(UNREADABLE_MESSAGE)
    }
  } catch (err) {
    if (timedOut) {
      reportContact(false)
      throw new Error(TIMEOUT_MESSAGE)
    }
    // No answer at all (not an abort by the caller): the Pi is out of reach.
    // The browser's own text ("Failed to fetch") is for the console.
    if (err instanceof TypeError && !signal?.aborted) {
      reportContact(false)
      console.warn(`${path}: no answer`, err)
      throw new Error(noAnswer())
    }
    throw err
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

export const getHealth = (signal?: AbortSignal) =>
  getJson('/api/v1/health', decodeHealth, signal)

export const getConfigStatus = (signal?: AbortSignal) =>
  getJson('/api/v1/config/status', decodeConfigStatus, signal)

export const getServices = (signal?: AbortSignal) =>
  getJson('/api/v1/services', decodeServices, signal)
