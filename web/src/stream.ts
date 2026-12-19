// The live feed's connection: one EventSource on the typed stream (#146,
// decision 44), events applied to the last snapshot (events.ts) and checked
// by the decoders, and a reconnect of our own when the browser gives up.
//
// The server sends a `snapshot` first, then only what changed (`call`,
// `modem`, `link`, `health`, `service`, `config`, `apply`) and a `heartbeat`
// every 5 s. Changes are applied as they come and decoded once per animation
// frame, so a burst of RSSI updates costs one render. When the browser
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
  decodeSnapshot,
} from './decode.ts'
import { applyEvent, STATUS_EVENTS, type RawStatus } from './events.ts'
import type { Call, Heartbeat, Snapshot, StreamState } from './feed.ts'

export interface StreamHandlers {
  /** The status after a `snapshot` event, or after the changes of one frame,
   * once it passed the checks. */
  snapshot(s: Snapshot): void
  /** The call history a `snapshot` event carries (#146), newest first. */
  history?(calls: Call[]): void
  /** The hotspot's health, from a `snapshot` or `health` event. */
  health?(h: Health): void
  /** The config status, from a `snapshot` or `config` event. */
  config?(c: ConfigStatus): void
  /** A config apply finished (`apply` event): REST data may have changed. */
  apply?(): void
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

/** Run `fn` before the next paint; a hidden tab runs it when shown again. */
export type FrameScheduler = (fn: () => void) => void

const nextFrame: FrameScheduler = (fn) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn)
  else setTimeout(fn, 16)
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
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Open the stream at `url`. `frame` batches changes (tests pass their own). */
export function openStatusStream(
  url: string,
  on: StreamHandlers,
  frame: FrameScheduler = nextFrame,
): StreamControl {
  let es: EventSource | undefined
  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  /** The status as last checked, and with the changes since. */
  let good: RawStatus | undefined
  let latest: RawStatus | undefined
  let scheduled = false

  const unreadable = (what: string, err: unknown) => {
    console.warn(`live feed: unreadable ${what}`, err)
    on.unreadable()
  }

  /** Decode the status with this frame's changes; on failure keep the last
   * good one and drop the changes. */
  const flush = () => {
    scheduled = false
    if (stopped || latest === undefined || latest === good) return
    let snapshot: Snapshot
    try {
      snapshot = decodeSnapshot(latest)
    } catch (err) {
      latest = good
      unreadable('event', err)
      return
    }
    good = latest
    on.snapshot(snapshot)
  }

  const onSnapshot = (data: unknown) => {
    if (!isObject(data)) throw new TypeError('snapshot: expected an object')
    const snapshot = decodeSnapshot(data.status)
    // Checked: from now on events apply to this.
    good = latest = data.status as RawStatus
    attempt = 0
    on.snapshot(snapshot)
    const history = isObject(data.history) ? data.history.calls : undefined
    if (history !== undefined) on.history?.(decodeHistoryCalls(history))
    if (isObject(data.health)) on.health?.(decodeHealth(data.health))
    if (isObject(data.config)) on.config?.(decodeConfigStatus(data.config))
  }

  const connect = () => {
    timer = undefined
    const source = new EventSource(url)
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
        latest = applyEvent(latest, name, data)
        if (name === 'health' && isObject(data)) on.health?.(decodeHealth(data))
        if (!scheduled && latest !== good) {
          scheduled = true
          frame(flush)
        }
      })
    }
    listen('config', (data) => on.config?.(decodeConfigStatus(data)))
    listen('apply', () => on.apply?.())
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
  }
}
