// Restart one service from the System page (#126): the requests, and the
// confirm dialog's words. The hotspot holds a restart "when idle" back until
// no call it would cut off is on air and lists it in `waiting`
// (app/restart.rs), so a reload or a second tab sees the same wait. No
// screen here: the row, its dialog and its buttons build on this.
import { SIGNED_OUT_MESSAGE } from '../api.ts'
import { CSRF_HEADER, csrfToken, sessionEnded } from '../auth/session.ts'
import { withBase } from '../base.ts'
import { reportContact } from '../contact.ts'
import type { RestartWait } from '../decode.ts'
import { getLocale } from '../i18n/locale.ts'
import { noAnswer, requestFailed } from '../httpError.ts'
import { t } from '../i18n/index.ts'
import { carries, interrupted, type CarriedMode } from '../serviceModes.ts'

/** The `job` of one service's restart in `waiting`. */
export const RESTART_JOB = 'restart'

/** A restart that doesn't wait takes up to 10 s on the hotspot. */
export const RESTART_TIMEOUT_MS = 30_000

export const restartPath = (service: string) => `/api/v1/services/${encodeURIComponent(service)}/restart`

export type RestartAnswer =
  | { kind: 'restarted' }
  /** Held back until the call on `modes` ends (202). */
  | { kind: 'waiting'; modes: string[] }
  /** The supervisor refused (the hotspot's own 502). */
  | { kind: 'failed' }
  | { kind: 'error'; message: string }

export type StopAnswer =
  /** `stopped: false`: nothing waited any more (restarted, given up, or
   * stopped from another tab), which is no error. */
  { kind: 'stopped'; stopped: boolean } | { kind: 'error'; message: string }

/** `DMR and YSF`, as the apply's review sheet lists modes. */
const list = (items: string[]) => new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(items)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** One request to the restart route: the reply and its JSON, or the words
 * for a request that got no usable answer. */
async function send(service: string, method: 'POST' | 'DELETE', query = ''): Promise<{ res: Response; data: unknown } | string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const csrf = csrfToken()
  if (csrf) headers[CSRF_HEADER] = csrf
  let res: Response
  try {
    res = await fetch(withBase(restartPath(service) + query), { method, headers, signal: AbortSignal.timeout(RESTART_TIMEOUT_MS) })
  } catch {
    reportContact(false)
    return noAnswer()
  }
  let data: unknown
  try {
    data = await res.json()
  } catch {
    data = undefined
  }
  // A 502 with the hotspot's own words is its answer; a bare one is a proxy
  // that couldn't reach it.
  reportContact(res.status !== 504 && (res.status !== 502 || isObj(data)))
  if (res.status === 401) {
    sessionEnded()
    return SIGNED_OUT_MESSAGE
  }
  return { res, data }
}

const failure = (service: string, { res, data }: { res: Response; data: unknown }) =>
  requestFailed(restartPath(service), res.status, { reply: data, logs: true })

/** Ask the hotspot to restart `service`: `idle` waits for a call it would
 * cut off to end (and for the hang time when none is), `now` interrupts it
 * and replaces a wait. */
export async function requestRestart(service: string, when: 'idle' | 'now'): Promise<RestartAnswer> {
  const reply = await send(service, 'POST', `?when=${when}`)
  if (typeof reply === 'string') return { kind: 'error', message: reply }
  const { res, data } = reply
  if (res.status === 202) {
    const modes = isObj(data) && Array.isArray(data.modes) ? data.modes.filter((m): m is string => typeof m === 'string') : []
    return { kind: 'waiting', modes: modes.slice(0, 8).map((m) => m.slice(0, 16)) }
  }
  if (res.ok) return { kind: 'restarted' }
  if (res.status === 502 && isObj(data)) return { kind: 'failed' }
  return { kind: 'error', message: failure(service, reply) }
}

/** Stop `service`'s restart that waits for a call (*Stop waiting*). */
export async function stopRestart(service: string): Promise<StopAnswer> {
  const reply = await send(service, 'DELETE')
  if (typeof reply === 'string') return { kind: 'error', message: reply }
  if (!reply.res.ok) return { kind: 'error', message: failure(service, reply) }
  return { kind: 'stopped', stopped: isObj(reply.data) && reply.data.stopped === true }
}

/** The confirm dialog's one line on what the restart cuts (`isOn`: the mode
 * is on in the running config): the modes go off the air (MMDVM-Host), lose
 * their network (a gateway), or nothing does. */
export function impactText(service: string, isOn: (mode: CarriedMode) => boolean): string {
  const modes = interrupted([service], isOn)
  if (modes.length === 0) return t('system.restart.noAir')
  return t(carries(service) === 'network' ? 'system.restart.offNetwork' : 'system.restart.offAir', {
    modes: list(modes),
    count: modes.length,
  })
}

/** The modes `service`'s restart would cut that have a call on air now. */
export const callOnAir = (service: string, busy: readonly string[]): string[] =>
  interrupted([service], (m) => busy.includes(m.name))

/** `service`'s own restart waiting for a call, if the report lists one. */
export const restartWait = (waiting: readonly RestartWait[] | undefined, service: string): RestartWait | undefined =>
  waiting?.find((w) => w.job === RESTART_JOB && w.services.includes(service))
