// The app's one connection to the hotspot (#111): the live feed, shared by
// every component that shows it, and whether the hotspot can be reached at
// all. The site shell subscribes on every page, so the "lost contact" banner
// works everywhere and the dashboard finds the feed already open.
//
// The state lives in a small external store (store.ts, #35): components read
// it through selectors, so a dashboard card re-renders only when the fields
// it reads change (`useFeedSlice`), not on every frame.
import { setGps } from './gps/gps.ts'
import { currentPath } from './location.ts'
import { recheckSession } from './auth/session.ts'
import { isReachable, reportContact, subscribeContact } from './contact.ts'
import { CONFIG_STATUS_KEY, fetchHealth, HEALTH_KEY, SERVICES_KEY, setStreamUp } from './queries.ts'
import { invalidate, setQueryData } from './query.ts'
import { HISTORY_STREAM_URL, STREAM_URL, type Feed, type FeedOf, type Heartbeat, type Snapshot } from './feed.ts'
import { setStationLookup } from './lookupSite.ts'
import { setRestartWaits } from './serviceActivity.ts'
import { streamRuns } from './services.ts'
import { shareSnapshot } from './share.ts'
import { createStore, useStore } from './store.ts'
import { openStatusStream, retryDelay, type StreamControl } from './stream.ts'

/** How long contact must be lost before the banner shows, so a blip on the
 * Wi-Fi doesn't flash it. */
export const GRACE_MS = 2_000
/** The page that shows the whole history (routes.ts). */
const ACTIVITY_PATH = '/activity'

/** The server's heartbeat interval until its first heartbeat says (#187). */
export const DEFAULT_INTERVAL_MS = 5_000
/** Stale after this many intervals without an event on the stream. */
export const STALE_INTERVALS = 2
/** Offline after this long without an event: the stream is reopened. */
export const OFFLINE_MS = 30_000

/** The stream's liveness (#187): what the Live pill shows. Kept apart from
 * `feed`, so a heartbeat re-renders the pill, not the cards. */
export interface Link {
  /** Heartbeats received; each one pulses the Live pill. */
  beats: number
  /** Browser time of the last event on the stream (snapshot or heartbeat). */
  lastEvent?: number
  /** Browser time of the last heartbeat. */
  lastBeat?: number
  intervalMs: number
  /** Browser time the stream last opened. */
  since?: number
  /** Times the stream opened again after the first time. */
  reconnects: number
  /** The hotspot's clock minus this browser's, at the last heartbeat. */
  skewMs?: number
  /** FerroSpot version on the hotspot, from the heartbeat. */
  version?: string
  /** Its commit, from the heartbeat (#420). */
  revision?: string
  /** No event for `STALE_INTERVALS` intervals: values may be out of date. */
  stale: boolean
  /** No event for `OFFLINE_MS`: the stream is being reopened, contact is lost
   * until an event arrives (an `open` alone doesn't count). */
  silent: boolean
}

interface State {
  feed: Feed
  /** Contact lost for at least `GRACE_MS`. */
  lost: boolean
  link: Link
}

const INITIAL_LINK: Link = {
  beats: 0,
  intervalMs: DEFAULT_INTERVAL_MS,
  reconnects: 0,
  stale: false,
  silent: false,
}
const INITIAL: State = { feed: { stream: 'connecting' }, lost: false, link: INITIAL_LINK }

const store = createStore<State>(INITIAL, () => {
  start()
  return stop
})
let stream: StreamControl | undefined
let stopContact: (() => void) | undefined
let graceTimer: ReturnType<typeof setTimeout> | undefined
let probeTimer: ReturnType<typeof setTimeout> | undefined
let staleTimer: ReturnType<typeof setTimeout> | undefined
let offlineTimer: ReturnType<typeof setTimeout> | undefined
let probing = false
let probeAttempt = 0
/** Someone wants the whole history in the snapshot (the Activity page,
 * #234); the dashboard alone doesn't. */
let fullHistory = false
/** The next `open` is a planned reopen, not a reconnect. */
let reopening = false
/** The feed failed and has not opened since. A reconnect attempt
 * (`connecting`) does not clear it: only `open` or a frame does. */
let feedDown = false

function set(next: Partial<State>) {
  store.set({ ...store.get(), ...next })
}

const contactLost = () => feedDown || store.get().link.silent || !isReachable()

const setLink = (next: Partial<Link>) => set({ link: { ...store.get().link, ...next } })

/** (Re)start the stale and offline timers from now. */
function armWatchdog() {
  clearTimeout(staleTimer)
  clearTimeout(offlineTimer)
  staleTimer = setTimeout(
    () => setLink({ stale: true }),
    STALE_INTERVALS * store.get().link.intervalMs,
  )
  offlineTimer = setTimeout(() => {
    setLink({ stale: true, silent: true })
    // EventSource doesn't notice a server that stopped sending: reopen it.
    stream?.stall()
    update()
  }, OFFLINE_MS)
}

/** The longest interval taken from a heartbeat: one that claims more would
 * make the page wait minutes before calling it stale. */
const MAX_INTERVAL_MS = 15_000

/** The link after an event on the stream (`beat` for a heartbeat). */
function touched(link: Link, beat?: Heartbeat | null): Link {
  const now = Date.now()
  const next: Link = { ...link, lastEvent: now, stale: false, silent: false }
  if (beat !== undefined) {
    next.beats = link.beats + 1
    next.lastBeat = now
    if (beat) {
      next.intervalMs = Math.min(MAX_INTERVAL_MS, Math.max(1_000, beat.interval_ms))
      next.skewMs = beat.server_ms - now
      next.version = beat.version
      next.revision = beat.revision
    }
  }
  return next
}

/** Show the banner once contact has been lost for `GRACE_MS`; hide it as
 * soon as contact is back. */
function update() {
  if (!contactLost()) {
    clearTimeout(graceTimer)
    graceTimer = undefined
    if (store.get().lost) set({ lost: false })
  } else if (!store.get().lost && graceTimer === undefined) {
    // update() runs on every change and clears this when contact is back.
    graceTimer = setTimeout(() => {
      graceTimer = undefined
      set({ lost: true })
    }, GRACE_MS)
  }
  if (isReachable()) {
    clearTimeout(probeTimer)
    probeTimer = undefined
    probeAttempt = 0
  } else {
    scheduleProbe()
  }
}

/** While the API can't be reached, ask for its health with backoff until it
 * answers (the feed has its own reconnect in stream.ts). */
function scheduleProbe(delay = retryDelay(probeAttempt)) {
  if (probing || probeTimer !== undefined || stream === undefined) return
  probeTimer = setTimeout(probe, delay)
}

function probe() {
  probeTimer = undefined
  probing = true
  probeAttempt++
  // Through the query cache: joins the Health card's request if one is in
  // flight, and its answer updates the card.
  void fetchHealth().finally(() => {
    probing = false
    // api.ts reported the outcome; still unreachable means try again later.
    if (!isReachable()) scheduleProbe()
  })
}

/** The stream is up, or still opening for the first time: it sends health
 * and config status, so REST needn't ask (#234). */
const streamUp = () => stream !== undefined && !feedDown

/** The stream failed: the REST fallback fetches health, config status and
 * the services' run state again for whoever shows them. */
function streamDown() {
  invalidate(HEALTH_KEY)
  invalidate(CONFIG_STATUS_KEY)
  invalidate(SERVICES_KEY)
}

function start() {
  // A late reply from before the last stop may have left this false.
  reportContact(true)
  stopContact = subscribeContact(update)
  // A page opened on the Activity page asks for the history at once.
  fullHistory ||= currentPath().startsWith(ACTIVITY_PATH)
  setStreamUp(streamUp)
  stream = openStatusStream(() => (fullHistory ? HISTORY_STREAM_URL : STREAM_URL), {
    snapshot: (snapshot) => {
      feedDown = false
      reportContact(true)
      // Keep the identity of every part that did not change, so selectors
      // over unchanged parts see no change; calls are matched by start time
      // and caller, not position (share.ts, #154).
      const prev = store.get().feed
      const next = shareSnapshot(prev.snapshot, snapshot)
      setStationLookup(next.station?.lookup)
      const link = touched(store.get().link)
      // A frame equal to the last one, on an open feed, changes the feed
      // nothing (only the link's last-event time).
      if (prev.stream !== 'open' || prev.snapshot !== next || prev.unreadable) {
        const feed: Feed = { stream: 'open', snapshot: next }
        if (prev.history) feed.history = prev.history
        if (prev.minutes) feed.minutes = prev.minutes
        set({ feed, link })
      } else {
        set({ link })
      }
      armWatchdog()
      update()
    },
    history: (calls, minutes) => {
      const feed: Feed = { ...store.get().feed, history: calls }
      if (minutes) feed.minutes = { at: Date.now(), minutes }
      set({ feed })
    },
    health: (h) => setQueryData(HEALTH_KEY, h),
    config: (c) => setQueryData(CONFIG_STATUS_KEY, c),
    // Restarts change the run state at once; the next `service` check is up
    // to 5 s away (decision 44).
    apply: () => invalidate(SERVICES_KEY),
    waits: (w) => setRestartWaits(w),
    // A snapshot without the run state (another stream is still filling it
    // in on the server) asks REST once instead.
    services: (run) => (run ? setQueryData(SERVICES_KEY, streamRuns(run)) : invalidate(SERVICES_KEY)),
    gps: setGps,
    heartbeat: (beat) => {
      feedDown = false
      reportContact(true)
      set({ link: touched(store.get().link, beat ?? null) })
      armWatchdog()
      update()
    },
    unreadable: () => set({ feed: { ...store.get().feed, unreadable: true } }),
    state: (s) => {
      if (s === 'error') {
        const wasDown = feedDown
        feedDown = true
        if (!wasDown) streamDown()
        // EventSource hides the status: a 401 (session ended, #10) looks
        // like any other failure, so ask the session endpoint.
        void recheckSession()
      }
      if (s === 'open') {
        feedDown = false
        reportContact(true)
        const link = store.get().link
        setLink({
          since: reopening ? link.since : Date.now(),
          reconnects:
            link.since === undefined || reopening ? link.reconnects : link.reconnects + 1,
        })
        reopening = false
        armWatchdog()
      }
      set({ feed: { ...store.get().feed, stream: s } })
      update()
    },
  })
}

function stop() {
  stream?.close()
  stream = undefined
  stopContact?.()
  clearTimeout(graceTimer)
  clearTimeout(probeTimer)
  clearTimeout(staleTimer)
  clearTimeout(offlineTimer)
  graceTimer = probeTimer = staleTimer = offlineTimer = undefined
  probing = false
  probeAttempt = 0
  feedDown = false
  fullHistory = reopening = false
  setStreamUp(() => false)
  // Nobody is subscribed now, so nobody needs telling.
  store.set(INITIAL)
}

/** This browser has a new session (a password change, #701), and the server
 * ends the old one's stream: open it again now on the new session, as a
 * planned reopen, so no lost-contact banner shows meanwhile. */
export function reopenStream(): void {
  if (stream === undefined) return
  reopening = store.get().feed.stream === 'open'
  stream.reopen()
}

/** The Activity page needs the whole last hour of calls: reopen the stream
 * with the `history` topic, once (#234). The page goes on showing what it
 * has meanwhile; the fresh snapshot brings the rest. */
export function wantFullHistory(): void {
  if (fullHistory) return
  fullHistory = true
  if (stream === undefined) return
  reopening = store.get().feed.stream === 'open'
  stream.reopen()
}

/** Try to reach the hotspot now instead of waiting for the next retry. */
export function retryNow(): void {
  // A silent stream looks open to the browser: reopen it anyway.
  stream?.retryNow(store.get().link.silent)
  if (!isReachable() && !probing) {
    clearTimeout(probeTimer)
    probeTimer = undefined
    scheduleProbe(0)
  }
}

const selectFeed = (s: State) => s.feed
const selectLost = (s: State) => s.lost
const selectLink = (s: State) => s.link
const selectNotLive = (s: State) => s.lost || s.link.stale

/** The whole live feed (status stream), shared by the whole app. Re-renders
 * on every frame: cards use `useFeedSlice` instead. */
export function useStatusFeed(): Feed {
  return useStore(store, selectFeed)
}

/** The live feed for code outside React (activity/history.ts). Subscribing
 * keeps the shared connection open, as a mounted component does. */
export const feedSource = {
  get: (): Feed => store.get().feed,
  subscribe: (fn: () => void): (() => void) => store.subscribe(fn),
}

/** The hotspot's clock now, ms since the epoch: this browser's, corrected by
 * the last heartbeat's skew (#446). Not a hook: it doesn't re-render. */
export const hotspotNow = (): number => Date.now() + (store.get().link.skewMs ?? 0)

/** Whether contact with the hotspot has been lost (after the grace period). */
export function useConnectionLost(): boolean {
  return useStore(store, selectLost)
}

/** The stream's liveness: heartbeats, last event, reconnects (#187). */
export function useLink(): Link {
  return useStore(store, selectLink)
}

/** Whether values on screen may be out of date: contact lost, or no event
 * for two heartbeat intervals (the cards' *Not live* styling). */
export function useNotLive(): boolean {
  return useStore(store, selectNotLive)
}

/** The selector and equality of a slice. Build it once, at module level. */
export interface FeedSlice<K extends keyof Snapshot> {
  select(state: State): FeedOf<K>
  equal(a: FeedOf<K>, b: FeedOf<K>): boolean
}

/** A slice of the feed: the stream state and these snapshot fields. Equal
 * while each field is the same object, which `share` keeps for unchanged
 * parts, so a frame that changes another card's field leaves this one be. */
export function feedSlice<K extends keyof Snapshot>(...keys: K[]): FeedSlice<K> {
  return {
    select({ feed: { snapshot, ...rest } }) {
      if (!snapshot) return rest
      const picked = {} as Pick<Snapshot, K>
      for (const k of keys) if (Object.hasOwn(snapshot, k)) picked[k] = snapshot[k]
      return { ...rest, snapshot: picked }
    },
    equal(a, b) {
      return (
        a.stream === b.stream &&
        a.unreadable === b.unreadable &&
        (a.snapshot === undefined) === (b.snapshot === undefined) &&
        keys.every((k) => Object.is(a.snapshot?.[k], b.snapshot?.[k]))
      )
    },
  }
}

/** The fields of the feed that `slice` names; re-renders only when they
 * (or the stream state) change. */
export function useFeedSlice<K extends keyof Snapshot>(slice: FeedSlice<K>): FeedOf<K> {
  return useStore(store, slice.select, slice.equal)
}
