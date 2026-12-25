// Run state of the supervised services (#115): is each program running, not
// only has it sent an MQTT message. Pure mapping plus one hook on the shared
// query cache (query.ts); the Services card shows it. While the live stream
// is up it sends the run state itself (`snapshot` and `service` events, #146;
// connection.ts), so nothing polls; otherwise `GET /api/v1/services` is
// fetched when the card mounts, on focus and when contact comes back.
import { getServices, type RunState, type ServicePause, type ServicesReply } from './api.ts'
import type { StreamServiceRun } from './decode.ts'
import { age, HIDDEN_WHEN_OFF, OPTIONAL_SERVICES, shortTime } from './format.ts'
import { t } from './i18n/index.ts'
import { PUSHED, SERVICES_KEY } from './queries.ts'
import { useQuery } from './query.ts'
import { summaryStatus, type Status } from './status.ts'

export interface ServiceRun {
  /** s6 service name. */
  name: string
  state: RunState
  /** When the service last went up or down (ms since epoch), if known. */
  since?: number
  /** `backing_off`: the next start (ms since epoch) and the delay between
   * starts (seconds); `waiting_for_reflector`: the reflector (#742). */
  nextTry?: number
  delaySecs?: number
  reflector?: string
}

/** A back-off this long or longer reads as a problem; a shorter one, as
 * after a single crash, reads as an ordinary restart (#742 UI criteria). */
export const KEEPS_STOPPING_SECS = 30

/** The pause fields of a reply or stream entry as card-row fields. */
export function pauseOf(p: ServicePause): Pick<ServiceRun, 'nextTry' | 'delaySecs' | 'reflector'> {
  return {
    ...(p.next_try === undefined ? {} : { nextTry: p.next_try * 1000 }),
    ...(p.delay_secs === undefined ? {} : { delaySecs: p.delay_secs }),
    ...(p.reflector === undefined ? {} : { reflector: p.reflector }),
  }
}

/** s6 service name for each Services card row (feed ids differ). */
export const S6_NAME: Record<string, string> = {
  'mqtt-broker': 'mosquitto',
  'mmdvm-host': 'mmdvm-host',
  'dmr-gateway': 'dmrgateway',
  'ysf-gateway': 'ysfgateway',
  'mmdvm-display': 'mmdvm-display',
  'dstar-gateway': 'dstargateway',
  'm17-gateway': 'm17-gateway',
}

/** The rows to show: optional services (`OPTIONAL_SERVICES`, #217) only once
 * the supervisor knows them or they have sent a message. */
export function shownServices<R extends readonly [string, string, string | undefined]>(
  rows: readonly R[],
  run: (id: string) => ServiceRun | undefined,
): R[] {
  return rows.filter(([id, , last]) => {
    const state = run(id)?.state ?? 'unknown'
    if (HIDDEN_WHEN_OFF.has(id) && state === 'off') return false
    return !OPTIONAL_SERVICES.has(id) || last !== undefined || state !== 'unknown'
  })
}

/** The decoded reply as card rows. `fetchedAt` turns the relative
 * `for_secs` into a point in time. */
export function serviceRuns(reply: ServicesReply, fetchedAt: number): ServiceRun[] {
  return reply.services.map((s) => {
    const { name, state, for_secs } = s
    const row = { name, state, ...pauseOf(s) }
    return for_secs === undefined ? row : { ...row, since: fetchedAt - for_secs * 1000 }
  })
}

/** The stream's run state as card rows: its `since` is Unix seconds. */
export function streamRuns(run: readonly StreamServiceRun[]): ServiceRun[] {
  return run.map((s) => {
    const { name, state, since } = s
    const row = { name, state, ...pauseOf(s) }
    return since === undefined ? row : { ...row, since: since * 1000 }
  })
}

/** `8 s`, `5 min`, `3 h`, `2 d`: `age()` without the "ago". */
function span(since: number, now: number): string {
  const a = age(new Date(since).toISOString(), now)
  return a === 'just now' ? '1 s' : a.replace(/ ago$/, '')
}

/** What the feed says: secondary detail once the supervisor state is known. */
function lastMessage(last: string | undefined, now: number): string {
  return last ? `Last message ${age(last, now)}` : 'No messages yet'
}

/** Status of one Services row. Without a supervisor state (not under s6, an
 * older backend, the API unreachable) it falls back to the feed alone.
 * `reports`: the program publishes MQTT status (the broker doesn't). */
export function serviceStatus(
  run: ServiceRun | undefined,
  last: string | undefined,
  now: number,
  reports = true,
): Status {
  const feed = reports ? lastMessage(last, now) : undefined
  const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ') || undefined
  const since = run?.since
  switch (run?.state) {
    case 'running':
      return {
        tone: 'ok',
        text: 'Running',
        detail: join(since === undefined ? undefined : `Up ${span(since, now)}`, feed),
      }
    case 'starting':
      return { tone: 'pending', text: 'Starting', detail: feed }
    case 'waiting_for_config':
      return {
        tone: 'warn',
        text: 'Waiting for setup',
        detail: 'Starts when you save a configuration',
      }
    case 'off':
      return { tone: 'ok', text: 'Off', detail: 'Turned off in your configuration' }
    case 'waiting_for_network':
      // wait-for-dns (#143): the gateway can't start until DNS answers.
      return {
        tone: 'warn',
        text: 'Waiting for network',
        detail: 'Starts when the hotspot can look up reflector servers (DNS)',
      }
    case 'backing_off':
      // backoff-finish (#742): one crash reads as a restart; a program
      // that keeps exiting, with its next try.
      if (run.delaySecs !== undefined && run.delaySecs >= KEEPS_STOPPING_SECS && run.nextTry !== undefined) {
        return {
          tone: 'warn',
          text: t('system.service.keepsStopping'),
          detail: t('system.service.nextTry', { time: shortTime(run.nextTry) }),
        }
      }
      return { tone: 'pending', text: 'Restarting', detail: 'Starting again in a moment' }
    case 'waiting_for_reflector':
      // m17-gateway's run script (#742): its reflector isn't listed.
      return {
        tone: 'warn',
        text: t('system.service.waitReflector'),
        detail: run.reflector ? t('system.service.waitReflectorDetail', { reflector: run.reflector }) : undefined,
      }
    case 'restarting':
      return { tone: 'pending', text: 'Restarting', detail: 'Starting again in a moment' }
    case 'stopping':
      return { tone: 'pending', text: 'Stopping' }
    case 'stopped':
      return {
        tone: 'error',
        text: 'Stopped',
        detail: 'Not running. Restart the FerroSpot container to start it again',
      }
    case 'unknown':
    case undefined:
      if (!reports) return { tone: 'pending', text: 'Unknown' }
      return last
        ? { tone: 'ok', text: 'Reporting', detail: lastMessage(last, now) }
        : { tone: 'pending', text: 'No messages yet' }
  }
}

/** The Services header: how many run once the supervisor has answered (the
 * worst state sets the tone); until then how many report over MQTT. */
export function servicesSummary(rows: readonly (readonly [string, string, string | undefined])[], runs: ServiceRun[]): Status {
  if (runs.length > 0) {
    const up = runs.filter((r) => r.state === 'running' || r.state === 'off').length
    const worst = summaryStatus(runs.map((r) => serviceStatus(r, undefined, 0)))
    return { tone: worst.tone, text: `${up}/${runs.length} running` }
  }
  const reporting = rows.filter(([, , last]) => last).length
  return { tone: reporting === rows.length ? 'ok' : 'pending', text: `${reporting}/${rows.length} reporting` }
}

/** A request slower than this counts as failed: the card stops claiming a
 * state it can no longer confirm. */
export const SERVICES_TIMEOUT_MS = 5_000

const SERVICES_TIMEOUT_MESSAGE = 'The hotspot did not report its services in time.'

/** The run state as card rows, timed from when the answer came. */
const fetchRuns = (signal: AbortSignal) =>
  getServices(signal).then((reply) => serviceRuns(reply, Date.now()))

const NO_RUNS: ServiceRun[] = []

/** The run state: from the stream while it is up, else fetched on mount, on
 * focus and when contact comes back (query.ts), one request at a time. `[]`
 * until the first answer and after a failed or timed-out one, so a stale
 * "Running" never stays on screen (the card then falls back to the feed);
 * a fetched answer is not cached once the card is gone, for the same reason
 * (the stream's is kept until the stream goes down, connection.ts). */
export function useServiceRuns(): ServiceRun[] {
  const runs = useQuery(SERVICES_KEY, fetchRuns, {
    ...PUSHED,
    timeoutMs: SERVICES_TIMEOUT_MS,
    timeoutMessage: SERVICES_TIMEOUT_MESSAGE,
    cacheMs: 0,
  })
  return runs.state === 'ok' ? runs.data : NO_RUNS
}
