// Restart one service from the System page (#126): the requests, and what a
// Services row says about them. The hotspot holds a restart "when idle" back
// until no call it would cut off is on air, lists it in `waiting`, and
// records how it ended in the row's `last_restart` (app/restart.rs), so a
// reload or a second tab shows the same. No screen here: the row, its dialog
// and its buttons build on this.
import { SIGNED_OUT_MESSAGE } from '../api.ts'
import { CSRF_HEADER, csrfToken, sessionEnded } from '../auth/session.ts'
import { withBase } from '../base.ts'
import { reportContact } from '../contact.ts'
import type { RestartWait } from '../decode.ts'
import { getLocale } from '../i18n/locale.ts'
import { noAnswer, requestFailed } from '../httpError.ts'
import { t } from '../i18n/index.ts'
import { carries, interrupted, type CarriedMode } from '../serviceModes.ts'
import type { LastRestart, SystemService } from './api.ts'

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

/** What a row shows about a restart. */
export type RowState =
  | { kind: 'idle' }
  | { kind: 'waiting'; modes: string[] }
  | { kind: 'running' }
  /** `at`: Unix seconds. */
  | { kind: 'done'; at: number }
  | { kind: 'stillBusy'; modes: string[] }
  | { kind: 'cancelled' }
  | { kind: 'failed' }
  | { kind: 'error'; message: string }

/** What this page did or saw on a row since it opened. Nothing: the row
 * shows only a wait, never an old result (it "stays until the user leaves
 * the page"). */
export type Local =
  /** A request of this page is on its way. */
  | { phase: 'sending' }
  /** A wait this page started or saw. `before` is the row's `last_restart`
   * from then: a different one is the wait's result. `reported`: a report
   * has listed the wait, so its absence means it ended. */
  | { phase: 'watching'; modes: string[]; before?: LastRestart; reported: boolean }
  /** How this page's own request ended. */
  | { phase: 'ended'; state: RowState }

const IDLE: RowState = { kind: 'idle' }

const sameLast = (a: LastRestart | undefined, b: LastRestart | undefined) => a?.at === b?.at && a?.result === b?.result

function fromLast(last: LastRestart): RowState {
  switch (last.result) {
    case 'restarted':
      return { kind: 'done', at: last.at }
    case 'failed':
      return { kind: 'failed' }
    case 'busy':
      return { kind: 'stillBusy', modes: last.modes ?? [] }
    case 'cancelled':
      return { kind: 'cancelled' }
  }
}

/** The row's state from the hotspot's report and what this page did. */
export function rowState(service: SystemService, waiting: readonly RestartWait[] | undefined, local?: Local): RowState {
  if (local?.phase === 'sending') return { kind: 'running' }
  const wait = restartWait(waiting, service.name)
  if (wait) return { kind: 'waiting', modes: wait.modes }
  if (!local) return IDLE
  if (local.phase === 'ended') return local.state
  if (!sameLast(service.last_restart, local.before)) return service.last_restart ? fromLast(service.last_restart) : IDLE
  // No result yet: the report is older than the wait, or the wait ended
  // without one (the hotspot shut down).
  return local.reported ? IDLE : { kind: 'waiting', modes: local.modes }
}

/** `local` after a new report: a wait the report lists is watched from then
 * on (another tab's too), so its result shows here. The same object when
 * nothing changes. */
export function observe(service: SystemService, waiting: readonly RestartWait[] | undefined, local?: Local): Local | undefined {
  const wait = restartWait(waiting, service.name)
  if (!wait || local?.phase === 'sending') return local
  if (local?.phase === 'watching') return local.reported ? local : { ...local, reported: true }
  return { phase: 'watching', modes: wait.modes, before: service.last_restart, reported: true }
}

/** `local` after this page's request was answered; `nowSecs` is this
 * device's clock, for *Restarted at*. */
export function afterRestart(answer: RestartAnswer, before: LastRestart | undefined, nowSecs: number): Local {
  switch (answer.kind) {
    case 'restarted':
      return { phase: 'ended', state: { kind: 'done', at: nowSecs } }
    case 'waiting':
      return { phase: 'watching', modes: answer.modes, before, reported: false }
    case 'failed':
      return { phase: 'ended', state: { kind: 'failed' } }
    case 'error':
      return { phase: 'ended', state: answer }
  }
}

/** `local` after *Stop waiting* was answered. Nothing stopped: the wait had
 * ended already, and the next report says how, so `watching` goes on. */
export function afterStop(answer: StopAnswer, watching: Local): Local {
  if (answer.kind === 'error') return { phase: 'ended', state: answer }
  return answer.stopped ? { phase: 'ended', state: { kind: 'cancelled' } } : watching
}

/** A row's status line: its words, how it looks and what it offers. */
export interface StatusLine {
  text: string
  /** Unset: plain text. `warn` and `error` get their edge and icon. */
  tone?: 'warn' | 'error'
  /** `role="alert"` instead of `role="status"`. */
  alert?: boolean
  /** The part of `text` that links to the row's log. */
  log?: string
  /** The buttons after the text. */
  actions: ('now' | 'stop')[]
  /** No Restart button may be used: one is waiting or running. */
  busy?: boolean
}

/** What the row's status line says in `state`; nothing while idle. `name`
 * is the program's name, `clock` formats a time in the user's style. */
export function statusLine(state: RowState, name: string, clock: (iso: string) => string): StatusLine | undefined {
  switch (state.kind) {
    case 'idle':
      return undefined
    case 'waiting':
      return {
        text: state.modes.length > 0 ? t('system.restart.waiting', { modes: list(state.modes) }) : t('system.restart.waitingAny'),
        actions: ['now', 'stop'],
        busy: true,
      }
    case 'running':
      return { text: t('system.restart.running'), actions: [], busy: true }
    case 'done':
      return { text: t('system.restart.done', { time: clock(new Date(state.at * 1000).toISOString()) }), actions: [] }
    case 'stillBusy':
      return {
        text:
          state.modes.length > 0
            ? t('system.restart.stillBusy', { modes: list(state.modes), name })
            : t('system.restart.stillBusyAny', { name }),
        tone: 'warn',
        actions: ['now'],
      }
    case 'cancelled':
      return { text: t('system.restart.cancelled'), actions: [] }
    case 'failed': {
      const log = t('system.restart.failedLog')
      return { text: t('system.restart.failed', { name, log }), tone: 'error', alert: true, log, actions: [] }
    }
    case 'error':
      return { text: state.message, tone: 'error', alert: true, actions: [] }
  }
}
