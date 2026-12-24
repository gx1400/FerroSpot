// The live feed's connection: one EventSource on the typed stream (#146,
// decision 44), events applied to the last snapshot (events.ts) and checked
// by the decoders, and a reconnect of our own when the browser gives up.
//
// The server sends a `snapshot` first, then only what changed (`call`,
// `modem`, `link`, `health`, `service`, `config`, `apply`) and a `heartbeat`
// every 5 s. Each change is decoded on its own as it comes (only its fields,
// events.ts) and applied to the last checked status; the page gets the
// result once per batch of about a frame, in a task of its own, so a burst
// of RSSI updates costs one render and no full decode (#234). When the browser
// reconnects by itself it sends the last event id back (`Last-Event-ID`) and
// the server replays what was missed, or sends a fresh snapshot.
//
// Browsers retry an EventSource by themselves after a network drop, but not
// after an error reply (a proxy's 502, a 503 while the Pi starts): then the
// source is CLOSED for good. Without a retry here, the page would say
// "Reconnecting" forever (#62). That new source starts with a fresh snapshot.
import type { ConfigStatus, Health } from './api.ts'
import {
  decodeConfigStatus,
  decodeHealth,
  decodeHeartbeat,
  decodeHistoryCalls,
  decodeHistoryMinutes,
  decodeRadioId,
  decodeRestartWaits,
  decodeServiceRuns,
  decodeSnapshot,
  type RestartWait,
  type StreamServiceRun,
} from './decode.ts'
import { applyEvent, STATUS_EVENTS } from './events.ts'
import type { Call, Heartbeat, MinuteCount, Snapshot, StreamState } from './feed.ts'
import { withBase } from './base.ts'

export interface StreamHandlers {
  /** The status after a `snapshot` event, or after the changes of one frame,
   * once it passed the checks. */
  snapshot(s: Snapshot): void
  /** The call history a `snapshot` event carries (#146), newest first, and
   * its minute counters when it has them. */
  history?(calls: Call[], minutes?: MinuteCount[]): void
  /** The hotspot's health, from a `snapshot` or `health` event. */
  health?(h: Health): void
  /** The config status, from a `snapshot` or `config` event. */
  config?(c: ConfigStatus): void
  /** A config apply finished (`apply` event): REST data may have changed. */
  apply?(): void
  /** The restarts waiting for a call to end (#179), from a `snapshot` or
   * `service` event that lists them. */
  waits?(w: RestartWait[]): void
  /** The services' run state, from a `service` event that carries it or from
   * every `snapshot`: `undefined` when the snapshot had none. */
  services?(run: StreamServiceRun[] | undefined): void
  /** The GPS state (#284), from a `snapshot` or `gps` event, unchecked
   * (gps/gps.ts checks it); `null` without a config. */
  gps?(data: unknown): void
  /** A `heartbeat` event (#187); `undefined` when its data failed the
   * checks: it still shows the stream is alive. */
  heartbeat?(b: Heartbeat | undefined): void
  /** A frame that did not; the caller keeps the last good snapshot. */
  unreadable(): void
  state(s: StreamState): void
}

/** `EventSource.OPEN` and `.CLOSED`, written out: test doubles may lack them. */
const OPEN = 1
const CLOSED = 2

export const RETRY_MIN_MS = 1_000
/** Short enough that the page is live again soon after the Pi is back. */
export const RETRY_MAX_MS = 15_000

/** Delay before reconnect `attempt` (0, 1, …): doubling from 1 s up to 15 s,
 * with up to 20 % taken off at random so many open pages don't all retry at
 * once. */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(attempt, 16))
  return Math.round(base * (1 - 0.2 * random()))
}

/** Run `fn` a little later, once for every change that came meanwhile. */
export type BatchScheduler = (fn: () => void) => void

/** How long changes are gathered before they go to the page: about a frame. */
export const BATCH_MS = 16

/** A task of its own, not `requestAnimationFrame`: a render there would join
 * the frame's own rendering work (the layout of a page that just loaded) in
 * one long task (#234). */
const nextBatch: BatchScheduler = (fn) => {
  setTimeout(fn, BATCH_MS)
}

export interface StreamControl {
  /** Close for good. */
  close(): void
  /** Reconnect now instead of waiting (the user pressed "Try now").
   * `force`: also when the stream looks open (it has gone silent). */
  retryNow(force?: boolean): void
  /** The stream is open but has gone silent (#187): close it and reconnect
   * with backoff, as after an error reply. */
  stall(): void
  /** Reconnect now to the URL as it is now (other topics), without saying
   * `connecting`: the page goes on showing what it has meanwhile. */
  reopen(): void
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Open the stream at `url`, read again on each connect. `batch` gathers
 * changes (tests pass their own). */
export function openStatusStream(
  url: string | (() => string),
  on: StreamHandlers,
  batch: BatchScheduler = nextBatch,
): StreamControl {
  let es: EventSource | undefined
  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  /** The status as last handed on, and with the changes since. Both are
   * checked: each event is decoded as it comes (events.ts). */
  let shown: Snapshot | undefined
  let latest: Snapshot | undefined
  let scheduled = false

  const unreadable = (what: string, err: unknown) => {
    console.warn(`live feed: unreadable ${what}`, err)
    on.unreadable()
  }

  /** Hand on the status with this batch's changes. */
  const flush = () => {
    scheduled = false
    if (stopped || latest === undefined || latest === shown) return
    shown = latest
    on.snapshot(latest)
  }

  const onSnapshot = (data: unknown) => {
    if (!isObject(data)) throw new TypeError('snapshot: expected an object')
    const snapshot = decodeSnapshot(data.status)
    // The history's radio (#181) is checked like the status's, before
    // anything is applied, so a bad one leaves the frame wholly unread.
    if (isObject(data.history)) decodeRadioId(data.history.radio_id, 'history.radio_id')
    // From now on events apply to this.
    shown = latest = snapshot
    attempt = 0
    on.snapshot(snapshot)
    const history = isObject(data.history) ? data.history : undefined
    if (history?.calls !== undefined) {
      const minutes = history.minutes === undefined ? undefined : decodeHistoryMinutes(history.minutes)
      on.history?.(decodeHistoryCalls(history.calls), minutes)
    }
    if (isObject(data.health)) on.health?.(decodeHealth(data.health))
    if (isObject(data.config)) on.config?.(decodeConfigStatus(data.config))
    if (isObject(data.services) && 'waiting' in data.services) {
      on.waits?.(decodeRestartWaits(data.services.waiting))
    }
    const run = isObject(data.services) && 'run' in data.services ? data.services.run : undefined
    on.services?.(run === undefined ? undefined : decodeServiceRuns(run))
    if ('gps' in data) on.gps?.(data.gps)
  }

  const connect = () => {
    timer = undefined
    const source = new EventSource(withBase(typeof url === 'function' ? url() : url))
    es = source
    const listen = (name: string, handle: (data: unknown) => void) =>
      source.addEventListener(name, (ev) => {
        if (source !== es) return
        try {
          handle(JSON.parse((ev as MessageEvent<string>).data))
        } catch (err) {
          unreadable(name, err)
        }
      })
    listen('snapshot', onSnapshot)
    for (const name of STATUS_EVENTS) {
      listen(name, (data) => {
        // Before the first snapshot there is nothing to apply it to; the
        // server always sends one first.
        if (latest === undefined) return
        // A change that fails the decoders throws here: dropped, and the
        // status stays as it was (listen reports it unreadable).
        latest = applyEvent(latest, name, data)
        if (name === 'health' && isObject(data)) on.health?.(decodeHealth(data))
        if (name === 'service' && isObject(data) && 'waiting' in data) {
          on.waits?.(decodeRestartWaits(data.waiting))
        }
        if (name === 'service' && isObject(data) && 'run' in data) {
          on.services?.(decodeServiceRuns(data.run))
        }
        if (!scheduled && latest !== shown) {
          scheduled = true
          batch(flush)
        }
      })
    }
    listen('config', (data) => on.config?.(decodeConfigStatus(data)))
    listen('apply', () => on.apply?.())
    listen('gps', (data) => on.gps?.(data))
    source.addEventListener('heartbeat', (ev) => {
      let beat: Heartbeat | undefined
      try {
        beat = decodeHeartbeat(JSON.parse((ev as MessageEvent<string>).data))
      } catch (err) {
        console.warn('live feed: unreadable heartbeat', err)
      }
      on.heartbeat?.(beat)
    })
    source.addEventListener('open', () => {
      attempt = 0
      on.state('open')
    })
    source.addEventListener('error', () => {
      on.state('error')
      if (source.readyState === CLOSED && !stopped && timer === undefined) {
        source.close()
        timer = setTimeout(connect, retryDelay(attempt++))
      }
    })
  }

  connect()
  return {
    close() {
      stopped = true
      clearTimeout(timer)
      es?.close()
    },
    retryNow(force = false) {
      if (stopped || (es?.readyState === OPEN && !force)) return
      clearTimeout(timer)
      es?.close()
      on.state('connecting')
      connect()
    },
    stall() {
      if (stopped) return
      clearTimeout(timer)
      es?.close()
      on.state('error')
      timer = setTimeout(connect, retryDelay(attempt++))
    },
    reopen() {
      if (stopped) return
      clearTimeout(timer)
      es?.close()
      connect()
    },
  }
}
