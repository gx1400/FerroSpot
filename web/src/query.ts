// REST reads through one small cache (#35), in place of a query library
// (TanStack Query would add about 10.6 KB gzipped, past decision 22's 10 %
// ratchet on its own). Per key: one request in flight at a time (a second
// caller or a timer tick joins it instead of stacking), the last answer kept
// for the next page that needs it, a refresh on an interval while the page is
// visible, on window focus, when the page becomes visible again and when
// contact with the hotspot comes back; a timeout; and an abort when the last
// component that reads the key goes away. Replies are still checked by the
// decoders in api.ts / decode.ts: this layer only stores what they return.
import { useMemo, useSyncExternalStore } from 'react'
import { isReachable, subscribeContact } from './contact.ts'
import type { Load } from './status.ts'

export interface QueryOptions {
  /** Refresh this often while someone reads the key and the page is
   * visible. Omit for no polling. */
  refetchMs?: number
  /** A request slower than this fails with `timeoutMessage`. Omit to rely on
   * api.ts's own timeout. */
  timeoutMs?: number
  timeoutMessage?: string
  /** How long the last answer is kept after the last reader goes away, so
   * the next page shows it at once while it refreshes. 0: forget at once
   * (for state that must never be shown stale). */
  cacheMs?: number
}

/** Kept after the last reader leaves, by default. */
export const CACHE_MS = 5 * 60_000

type Fetcher<T> = (signal: AbortSignal) => Promise<T>

interface Entry {
  key: string
  fetcher: Fetcher<unknown>
  options: QueryOptions
  state: Load<unknown>
  listeners: Set<() => void>
  ctrl?: AbortController
  /** Settles when the request in flight does. */
  pending?: Promise<void>
  poll?: ReturnType<typeof setInterval>
  gc?: ReturnType<typeof setTimeout>
}

const LOADING: Load<never> = { state: 'loading' }
const cache = new Map<string, Entry>()

const visible = () => document.visibilityState !== 'hidden'

/** When a query sets `timeoutMs` without its own message. */
export const TIMEOUT_TEXT = 'The hotspot did not answer in time.'

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

function setState(e: Entry, state: Load<unknown>) {
  e.state = state
  e.listeners.forEach((fn) => fn())
}

/** Fetch `e` now unless a request for it is already in flight. The last
 * answer stays on screen meanwhile. */
function run(e: Entry): Promise<void> {
  if (e.ctrl && e.pending) return e.pending
  const ctrl = new AbortController()
  e.ctrl = ctrl
  /** Store the outcome unless this request was superseded (unmount,
   * `invalidate`, the timeout) in the meantime. */
  const settle = (state: Load<unknown>) => {
    clearTimeout(timer)
    if (e.ctrl !== ctrl) return
    e.ctrl = undefined
    e.pending = undefined
    setState(e, state)
  }
  // The timeout fails the request even if the fetcher ignores the abort.
  const ms = e.options.timeoutMs
  const timer =
    ms === undefined
      ? undefined
      : setTimeout(() => {
          settle({ state: 'error', message: e.options.timeoutMessage ?? TIMEOUT_TEXT })
          ctrl.abort()
        }, ms)
  const pending = e.fetcher(ctrl.signal).then(
    (data) => settle({ state: 'ok', data }),
    (err: unknown) => settle({ state: 'error', message: errorText(err) }),
  )
  // Settle() may already have dropped this request (a timeout of 0).
  if (e.ctrl === ctrl) e.pending = pending
  return pending
}

function cancel(e: Entry) {
  e.ctrl?.abort()
  e.ctrl = undefined
  e.pending = undefined
}

/** Forget `e` after `cacheMs` unless someone reads it again by then. */
function scheduleGc(e: Entry) {
  clearTimeout(e.gc)
  const keep = e.options.cacheMs ?? CACHE_MS
  if (keep <= 0) cache.delete(e.key)
  else e.gc = setTimeout(() => cache.delete(e.key), keep)
}

/** Refresh every key someone reads (focus, visible again, contact back). */
function refreshActive() {
  if (!visible()) return
  for (const e of cache.values()) if (e.listeners.size > 0) run(e)
}

let wasReachable = true
const onContact = () => {
  const now = isReachable()
  if (now && !wasReachable) refreshActive()
  wasReachable = now
}

let stopGlobal: (() => void) | undefined
let active = 0

/** The window and contact listeners, on while any key has a reader. */
function startGlobal() {
  wasReachable = isReachable()
  window.addEventListener('focus', refreshActive)
  document.addEventListener('visibilitychange', refreshActive)
  window.addEventListener('online', refreshActive)
  const offContact = subscribeContact(onContact)
  stopGlobal = () => {
    window.removeEventListener('focus', refreshActive)
    document.removeEventListener('visibilitychange', refreshActive)
    window.removeEventListener('online', refreshActive)
    offContact()
  }
}

/** The entry for `key`. A reader with nobody else reading sets how it is
 * fetched (`own`); a one-off fetch only does when it creates the entry. */
function entry(key: string, fetcher: Fetcher<unknown>, options: QueryOptions, own: boolean): Entry {
  let e = cache.get(key)
  if (!e) {
    e = { key, fetcher, options, state: LOADING, listeners: new Set() }
    cache.set(key, e)
  } else if (own && e.listeners.size === 0) {
    e.fetcher = fetcher
    e.options = options
  }
  return e
}

function subscribe(e: Entry, fn: () => void): () => void {
  e.listeners.add(fn)
  if (e.listeners.size === 1) {
    // Dropped while nobody read it (cacheMs 0, a quick unmount and remount).
    if (!cache.has(e.key)) cache.set(e.key, e)
    clearTimeout(e.gc)
    e.gc = undefined
    if (active++ === 0) startGlobal()
    if (visible()) run(e)
    const ms = e.options.refetchMs
    if (ms !== undefined) {
      e.poll = setInterval(() => {
        if (visible()) run(e)
      }, ms)
    }
  }
  return () => {
    if (!e.listeners.delete(fn) || e.listeners.size > 0) return
    clearInterval(e.poll)
    e.poll = undefined
    cancel(e)
    if (--active === 0) {
      stopGlobal?.()
      stopGlobal = undefined
    }
    scheduleGc(e)
  }
}

/** The state of `key`, fetched with `fetcher`: `loading` until the first
 * answer, then `ok` with the data or `error` with a message. Several
 * components may read the same key; they share one request and one answer.
 * The first reader's `fetcher` and `options` are the ones used. */
export function useQuery<T>(key: string, fetcher: Fetcher<T>, options: QueryOptions = {}): Load<T> {
  const e = entry(key, fetcher as Fetcher<unknown>, options, true)
  const sub = useMemo(() => (fn: () => void) => subscribe(e, fn), [e])
  return useSyncExternalStore(sub, () => e.state) as Load<T>
}

/** Fetch `key` now, outside any component (the contact probe in
 * connection.ts): joins a request already in flight, and the answer lands in
 * the cache for every reader. Settles when the request does, never rejects:
 * the outcome is the key's state. */
export function fetchQuery<T>(key: string, fetcher: Fetcher<T>): Promise<void> {
  const e = entry(key, fetcher as Fetcher<unknown>, {}, false)
  const pending = run(e)
  if (e.listeners.size === 0) {
    clearTimeout(e.gc)
    void pending.then(() => {
      if (e.listeners.size === 0) scheduleGc(e)
    })
  }
  return pending
}

/** After a change on the hotspot (a mutation): refetch `key` now if
 * something shows it, else forget it so the next reader fetches afresh. A
 * request already in flight is dropped: it may predate the change. */
export function invalidate(key: string): void {
  const e = cache.get(key)
  if (!e) return
  cancel(e)
  if (e.listeners.size > 0) run(e)
  else {
    clearTimeout(e.gc)
    cache.delete(key)
  }
}

/** Put `data` in the cache for `key` (the live stream sent it, #146): every
 * reader shows it at once. A request in flight is dropped, as it may be
 * older. With no reader the data is kept for the next one, which still
 * fetches when it mounts. */
export function setQueryData<T>(key: string, data: T): void {
  let e = cache.get(key)
  if (!e) {
    e = { key, fetcher: () => Promise.resolve(data), options: {}, state: LOADING, listeners: new Set() }
    cache.set(key, e)
    scheduleGc(e)
  }
  cancel(e)
  setState(e, { state: 'ok', data })
}

/** Forget everything and stop every request and timer (tests). */
export function clearQueries(): void {
  for (const e of cache.values()) {
    cancel(e)
    clearInterval(e.poll)
    clearTimeout(e.gc)
  }
  cache.clear()
  stopGlobal?.()
  stopGlobal = undefined
  active = 0
}
