// Call history for the Activity page and the heartbeat bar (#39). Everything
// that shows past calls reads them through `CallHistory` and a
// `HistorySource`, so the live stream's server-side history (#146) can
// replace the source below without touching the screens.
//
// The source is the live stream (#146): its `snapshot` event carries the
// server's history (the last hour of calls, `feed.history`), and each change
// after that updates the most recent calls (`last_heard`). This keeps both,
// with the calls that scroll out of `last_heard` while the app is open, up
// to `HISTORY_CAP`. Nothing is written to disk in the browser.
import { feedSource } from '../connection.ts'
import { DASHBOARD_HISTORY_CALLS, MAX_CALLS, MAX_HISTORY_CALLS } from '../decode.ts'
import type { Call, MinuteCounts, StreamState } from '../feed.ts'
import { createStore, useStore, type Store } from '../store.ts'

export interface CallHistory {
  /** Newest first. */
  calls: readonly Call[]
  /** Whether any data has arrived yet (otherwise the page is loading). */
  ready: boolean
  stream: StreamState
  /** When `calls` start to be whole, in ms since the epoch: a call that
   * started earlier may be missing (#383). Absent or `-Infinity`: whole as
   * far back as they go. */
  knownSince?: number
  /** The server's minute counters (#130), for the heartbeat bar. */
  counts?: MinuteCounts
}

/** Where history comes from: a store of `CallHistory`. */
export type HistorySource = Pick<Store<CallHistory>, 'get' | 'subscribe'>

/** Calls kept in the browser: bounded, so a kiosk left open for days stays
 * small (a few hundred bytes a call). */
export const HISTORY_CAP = 500

const EMPTY: CallHistory = { calls: [], ready: false, stream: 'connecting' }

const startOf = (c: Call) => Date.parse(c.started)

/** The newest calls (`latest`, newest first, as a snapshot sends them)
 * followed by the calls from `kept` that started before the oldest of them:
 * a snapshot is the whole truth for the time it covers, so a call that ended
 * or changed there replaces its older copy. An empty `latest` (a restarted
 * server) keeps everything. Calls without a readable start time are only
 * kept while the snapshot has them. At most `cap` calls. */
export function mergeHistory(kept: readonly Call[], latest: readonly Call[], cap = HISTORY_CAP): Call[] {
  const oldest = Math.min(Infinity, ...latest.map(startOf).filter(Number.isFinite))
  const older = kept.filter((c) => startOf(c) < oldest)
  return [...latest, ...older].slice(0, cap)
}

/** The oldest readable start among `calls`, or `Infinity`. */
const oldest = (calls: readonly Call[]) => Math.min(Infinity, ...calls.map(startOf).filter(Number.isFinite))

/** The cap of a snapshot's `history` of `n` calls: the dashboard's view
 * holds at most `DASHBOARD_HISTORY_CALLS`, so a longer one is the whole hour.
 * A whole hour of exactly that many counts as cut short, which can only grey
 * out minutes that were known, never claim unknown ones. */
export const historyCap = (n: number): number =>
  n > DASHBOARD_HISTORY_CALLS ? MAX_HISTORY_CALLS : DASHBOARD_HISTORY_CALLS

/** `knownSince` after merging `lists` (each a list the server sent, newest
 * first, with its cap) into `kept`, giving `merged`. A list below its cap is
 * everything the server had; one at its cap starts to be whole at its oldest
 * call. That joins on to what was known when it reaches back to the newest
 * kept call, else there may be a gap (a reconnect after a busy spell). A
 * `merged` at `cap` starts to be whole at its oldest call at the latest. */
export function knownSince(
  prev: number,
  kept: readonly Call[],
  lists: readonly (readonly [calls: readonly Call[], cap: number])[],
  merged: readonly Call[],
  cap = HISTORY_CAP,
): number {
  let from = Infinity
  for (const [calls, max] of lists) from = Math.min(from, calls.length < max ? -Infinity : oldest(calls))
  // Lists at their cap without a readable start say nothing.
  if (from === Infinity) from = prev
  const newestKept = Math.max(-Infinity, ...kept.map(startOf).filter(Number.isFinite))
  let known = from <= newestKept ? Math.min(prev, from) : from
  const first = oldest(merged)
  if (merged.length >= cap && first !== Infinity) known = Math.max(known, first)
  return known
}

/** History from the status feed, kept while anything is subscribed. */
function feedHistory(): HistorySource {
  let kept: readonly Call[] = []
  let seen: readonly Call[] | undefined
  let seenHistory: readonly Call[] | undefined
  let known = -Infinity
  const store: Store<CallHistory> = createStore(EMPTY, () => {
    const sync = () => {
      const feed = feedSource.get()
      const before = kept
      const lists: [readonly Call[], number][] = []
      // The server's history first: it is the whole truth for its hour.
      if (feed.history && feed.history !== seenHistory) {
        seenHistory = feed.history
        kept = mergeHistory(kept, feed.history)
        seen = undefined
        lists.push([feed.history, historyCap(feed.history.length)])
      }
      const latest = feed.snapshot?.last_heard
      // `share` keeps the list's identity while it is unchanged (connection.ts).
      if (latest && latest !== seen) {
        seen = latest
        kept = mergeHistory(kept, latest)
        lists.push([latest, MAX_CALLS])
      }
      if (lists.length > 0) known = knownSince(known, before, lists, kept)
      const cur = store.get()
      const ready = cur.ready || latest !== undefined
      const counts = feed.minutes
      if (cur.calls !== kept || cur.ready !== ready || cur.stream !== feed.stream || cur.counts !== counts) {
        store.set({ calls: kept, ready, stream: feed.stream, knownSince: known, ...(counts && { counts }) })
      }
    }
    const stop = feedSource.subscribe(sync)
    sync()
    return () => {
      stop()
      kept = []
      known = -Infinity
      seen = seenHistory = undefined
      store.set(EMPTY)
    }
  })
  return store
}

/** The app's history source; see the top of this file. */
export const callHistory: HistorySource = feedHistory()

const whole = (h: CallHistory) => h
const nothing = () => 0

/** The call history; re-renders when it changes. */
export function useCallHistory(source: HistorySource = callHistory): CallHistory {
  return useStore(source, whole)
}

/** Keeps the history recording on every page without re-rendering the
 * caller (the app shell), so the Activity page opens with what was heard
 * while another page was shown. */
export function useKeepHistory(source: HistorySource = callHistory): void {
  useStore(source, nothing)
}
