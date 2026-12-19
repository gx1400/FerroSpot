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
import type { Call, StreamState } from '../feed.ts'
import { createStore, useStore, type Store } from '../store.ts'

export interface CallHistory {
  /** Newest first. */
  calls: readonly Call[]
  /** Whether any data has arrived yet (otherwise the page is loading). */
  ready: boolean
  stream: StreamState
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

/** History from the status feed, kept while anything is subscribed. */
function feedHistory(): HistorySource {
  let kept: readonly Call[] = []
  let seen: readonly Call[] | undefined
  let seenHistory: readonly Call[] | undefined
  const store: Store<CallHistory> = createStore(EMPTY, () => {
    const sync = () => {
      const feed = feedSource.get()
      // The server's history first: it is the whole truth for its hour.
      if (feed.history && feed.history !== seenHistory) {
        seenHistory = feed.history
        kept = mergeHistory(kept, feed.history)
        seen = undefined
      }
      const latest = feed.snapshot?.last_heard
      // `share` keeps the list's identity while it is unchanged (connection.ts).
      if (latest && latest !== seen) {
        seen = latest
        kept = mergeHistory(kept, latest)
      }
      const cur = store.get()
      const ready = cur.ready || latest !== undefined
      if (cur.calls !== kept || cur.ready !== ready || cur.stream !== feed.stream) {
        store.set({ calls: kept, ready, stream: feed.stream })
      }
    }
    const stop = feedSource.subscribe(sync)
    sync()
    return () => {
      stop()
      kept = []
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
