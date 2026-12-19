// The REST query layer (#35): cache, dedupe, refresh on interval, focus,
// visibility and reconnect, errors, timeouts, abort on unmount, invalidation.
import { act, renderHook } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reportContact } from './contact.ts'
import {
  CACHE_MS,
  clearQueries,
  fetchQuery,
  invalidate,
  setQueryData,
  TIMEOUT_TEXT,
  useQuery,
  type QueryOptions,
} from './query.ts'

/** A fetcher whose requests the test answers by hand. */
function manual() {
  const calls: { signal: AbortSignal; resolve: (v: string) => void; reject: (e: unknown) => void }[] = []
  const fetcher = vi.fn(
    (signal: AbortSignal) =>
      new Promise<string>((resolve, reject) => {
        calls.push({ signal, resolve, reject })
      }),
  )
  return { fetcher, calls }
}

let hidden = false
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  })
  reportContact(true)
})

afterEach(() => {
  clearQueries()
  vi.useRealTimers()
  delete (document as { visibilityState?: unknown }).visibilityState
  reportContact(true)
})

const mount = (key: string, fetcher: (s: AbortSignal) => Promise<string>, options?: QueryOptions) =>
  renderHook(() => useQuery(key, fetcher, options))

describe('useQuery', () => {
  it('is loading until the answer, then ok', async () => {
    const { fetcher, calls } = manual()
    const { result } = mount('k', fetcher)
    expect(result.current).toEqual({ state: 'loading' })
    await act(async () => calls[0]?.resolve('one'))
    expect(result.current).toEqual({ state: 'ok', data: 'one' })
  })

  it('shares one request between readers of the same key (dedupe)', async () => {
    const { fetcher, calls } = manual()
    const a = mount('k', fetcher)
    const b = mount('k', fetcher)
    expect(fetcher).toHaveBeenCalledTimes(1)
    await act(async () => calls[0]?.resolve('shared'))
    expect(a.result.current).toEqual({ state: 'ok', data: 'shared' })
    expect(b.result.current).toBe(a.result.current)
  })

  it('reports an error with its message, also for a non-Error', async () => {
    const { fetcher, calls } = manual()
    const { result } = mount('k', fetcher, { refetchMs: 1000 })
    await act(async () => calls[0]?.reject(new Error('HTTP 500')))
    expect(result.current).toEqual({ state: 'error', message: 'HTTP 500' })
    await advance(1000)
    await act(async () => calls[1]?.reject('plain'))
    expect(result.current).toEqual({ state: 'error', message: 'plain' })
    // The next good answer replaces the error.
    await advance(1000)
    await act(async () => calls[2]?.resolve('back'))
    expect(result.current).toEqual({ state: 'ok', data: 'back' })
  })

  it('keeps the last answer on screen while a refresh is in flight', async () => {
    const { fetcher, calls } = manual()
    const { result } = mount('k', fetcher, { refetchMs: 1000 })
    await act(async () => calls[0]?.resolve('one'))
    await advance(1000)
    expect(calls).toHaveLength(2)
    expect(result.current).toEqual({ state: 'ok', data: 'one' })
  })

  it('polls while visible, skips ticks while hidden or in flight', async () => {
    const { fetcher, calls } = manual()
    mount('k', fetcher, { refetchMs: 1000 })
    await advance(3000)
    expect(calls).toHaveLength(1) // in flight: ticks skipped, not stacked
    await act(async () => calls[0]?.resolve('a'))
    hidden = true
    await advance(3000)
    expect(calls).toHaveLength(1)
    hidden = false
    await advance(1000)
    expect(calls).toHaveLength(2)
  })

  it('does not fetch on mount while the page is hidden; fetches when it shows', async () => {
    hidden = true
    const { fetcher, calls } = manual()
    const { result } = mount('k', fetcher)
    expect(calls).toHaveLength(0)
    expect(result.current.state).toBe('loading')
    hidden = false
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(calls).toHaveLength(1)
  })

  it('refreshes on focus and when back online, not while hidden', async () => {
    const { fetcher, calls } = manual()
    mount('k', fetcher)
    await act(async () => calls[0]?.resolve('a'))
    act(() => window.dispatchEvent(new Event('focus')))
    expect(calls).toHaveLength(2)
    await act(async () => calls[1]?.resolve('b'))
    act(() => window.dispatchEvent(new Event('online')))
    expect(calls).toHaveLength(3)
    await act(async () => calls[2]?.resolve('c'))
    hidden = true
    act(() => window.dispatchEvent(new Event('focus')))
    expect(calls).toHaveLength(3)
  })

  it('refreshes every shown key when contact with the hotspot comes back', async () => {
    const a = manual()
    const b = manual()
    mount('a', a.fetcher)
    mount('b', b.fetcher)
    await act(async () => {
      a.calls[0]?.resolve('a')
      b.calls[0]?.resolve('b')
    })
    act(() => reportContact(false))
    expect(a.calls).toHaveLength(1)
    act(() => reportContact(true))
    expect(a.calls).toHaveLength(2)
    expect(b.calls).toHaveLength(2)
  })

  it('fails a slow request with the timeout message and aborts it', async () => {
    const { fetcher, calls } = manual()
    const { result } = mount('k', fetcher, { timeoutMs: 500, timeoutMessage: 'Too slow.', refetchMs: 1000 })
    await advance(500)
    expect(result.current).toEqual({ state: 'error', message: 'Too slow.' })
    expect(calls[0]?.signal.aborted).toBe(true)
    // Its late answer is ignored.
    await act(async () => calls[0]?.resolve('late'))
    expect(result.current.state).toBe('error')
    // A timeout frees the slot: the next tick asks again.
    await advance(500)
    expect(calls).toHaveLength(2)
    await act(async () => calls[1]?.resolve('ok'))
    expect(result.current).toEqual({ state: 'ok', data: 'ok' })
  })

  it('has a default timeout message', async () => {
    const { fetcher } = manual()
    const { result } = mount('k', fetcher, { timeoutMs: 10 })
    await advance(10)
    expect(result.current).toEqual({ state: 'error', message: TIMEOUT_TEXT })
  })

  it('aborts the request when the last reader unmounts, and ignores its answer', async () => {
    const { fetcher, calls } = manual()
    const a = mount('k', fetcher)
    const b = mount('k', fetcher)
    a.unmount()
    expect(calls[0]?.signal.aborted).toBe(false)
    b.unmount()
    expect(calls[0]?.signal.aborted).toBe(true)
    await act(async () => calls[0]?.resolve('late'))
    const again = mount('k', fetcher)
    expect(again.result.current.state).toBe('loading')
    expect(calls).toHaveLength(2)
  })

  it('stops polling and listening once nobody reads', async () => {
    const { fetcher, calls } = manual()
    const { unmount } = mount('k', fetcher, { refetchMs: 1000 })
    await act(async () => calls[0]?.resolve('a'))
    unmount()
    await advance(5000)
    act(() => window.dispatchEvent(new Event('focus')))
    act(() => {
      reportContact(false)
      reportContact(true)
    })
    expect(calls).toHaveLength(1)
  })

  it('a focus refreshes only keys someone shows, not cached ones', async () => {
    const shown = manual()
    const cached = manual()
    mount('cached', cached.fetcher).unmount()
    mount('shown', shown.fetcher)
    await act(async () => shown.calls[0]?.resolve('a'))
    act(() => window.dispatchEvent(new Event('focus')))
    expect(shown.calls).toHaveLength(2)
    expect(cached.calls).toHaveLength(1)
  })

  it('caches the answer for the next reader, then forgets it', async () => {
    const { fetcher, calls } = manual()
    const first = mount('k', fetcher)
    await act(async () => calls[0]?.resolve('cached'))
    first.unmount()
    const second = mount('k', fetcher)
    // Shown at once, refreshed behind it.
    expect(second.result.current).toEqual({ state: 'ok', data: 'cached' })
    expect(calls).toHaveLength(2)
    await act(async () => calls[1]?.resolve('fresh'))
    second.unmount()
    await advance(CACHE_MS)
    expect(mount('k', fetcher).result.current.state).toBe('loading')
  })

  it('with cacheMs 0, forgets the answer as soon as nobody reads', async () => {
    const { fetcher, calls } = manual()
    const first = mount('k', fetcher, { cacheMs: 0 })
    await act(async () => calls[0]?.resolve('gone'))
    first.unmount()
    expect(mount('k', fetcher, { cacheMs: 0 }).result.current.state).toBe('loading')
  })

  it('a new first reader sets how the key is fetched', async () => {
    const old = manual()
    const first = mount('k', old.fetcher)
    first.unmount()
    const next = manual()
    mount('k', next.fetcher, { refetchMs: 1000 })
    expect(next.calls).toHaveLength(1)
    await act(async () => next.calls[0]?.resolve('x'))
    await advance(1000)
    expect(next.calls).toHaveLength(2)
    expect(old.calls).toHaveLength(1)
  })

  it('survives StrictMode mounting twice, even with cacheMs 0', async () => {
    const { fetcher, calls } = manual()
    const { result } = renderHook(() => useQuery('k', fetcher, { cacheMs: 0 }), { wrapper: StrictMode })
    await act(async () => calls.forEach((c) => c.resolve('one')))
    expect(result.current).toEqual({ state: 'ok', data: 'one' })
    // Still in the cache: invalidating it refetches.
    const n = calls.length
    act(() => invalidate('k'))
    expect(calls).toHaveLength(n + 1)
  })
})

describe('invalidate', () => {
  it('drops a request in flight and refetches a shown key', async () => {
    const { fetcher, calls } = manual()
    const { result } = mount('k', fetcher)
    act(() => invalidate('k'))
    expect(calls[0]?.signal.aborted).toBe(true)
    expect(calls).toHaveLength(2)
    await act(async () => {
      calls[1]?.resolve('new')
      calls[0]?.resolve('old')
    })
    expect(result.current).toEqual({ state: 'ok', data: 'new' })
  })

  it('forgets a key nobody shows, and ignores an unknown one', async () => {
    const { fetcher, calls } = manual()
    const first = mount('k', fetcher)
    await act(async () => calls[0]?.resolve('a'))
    first.unmount()
    invalidate('k')
    invalidate('never-read')
    expect(mount('k', fetcher).result.current.state).toBe('loading')
  })
})

describe('setQueryData (#146)', () => {
  it('shows pushed data at once and drops an older request in flight', async () => {
    const { fetcher, calls } = manual()
    const { result } = mount('k', fetcher)
    act(() => setQueryData('k', 'pushed'))
    expect(result.current).toEqual({ state: 'ok', data: 'pushed' })
    expect(calls[0]?.signal.aborted).toBe(true)
    await act(async () => calls[0]?.resolve('stale'))
    expect(result.current).toEqual({ state: 'ok', data: 'pushed' })
  })

  it('keeps data nobody reads for the next reader, then forgets it', async () => {
    setQueryData('k', 'pushed')
    const { fetcher, calls } = manual()
    const { result, unmount } = mount('k', fetcher)
    // Shown at once; the reader still fetches its own copy.
    expect(result.current).toEqual({ state: 'ok', data: 'pushed' })
    await act(async () => calls[0]?.resolve('fresh'))
    expect(result.current).toEqual({ state: 'ok', data: 'fresh' })
    unmount()
    setQueryData('other', 1)
    await advance(CACHE_MS)
    const late = manual()
    const again = mount('other', late.fetcher)
    expect(again.result.current).toEqual({ state: 'loading' })
  })
})

describe('fetchQuery', () => {
  it('joins a request in flight and settles with it', async () => {
    const { fetcher, calls } = manual()
    const { result } = mount('k', fetcher)
    const done = vi.fn()
    void fetchQuery('k', fetcher).then(done)
    expect(calls).toHaveLength(1)
    await act(async () => calls[0]?.resolve('a'))
    expect(done).toHaveBeenCalled()
    expect(result.current).toEqual({ state: 'ok', data: 'a' })
  })

  it('settles (not rejects) on failure; the outcome is the state', async () => {
    const { fetcher, calls } = manual()
    const p = fetchQuery('k', fetcher)
    await act(async () => calls[0]?.reject(new Error('down')))
    await expect(p).resolves.toBeUndefined()
  })

  it('caches the answer for a later reader, then forgets it', async () => {
    const { fetcher, calls } = manual()
    void fetchQuery('k', fetcher)
    await act(async () => calls[0]?.resolve('probe'))
    expect(mount('k', fetcher).result.current).toEqual({ state: 'ok', data: 'probe' })
    clearQueries()
    void fetchQuery('k', fetcher)
    await act(async () => calls[2]?.resolve('probe 2'))
    await advance(CACHE_MS)
    expect(mount('k', fetcher).result.current.state).toBe('loading')
  })

  it('keeps a reader that arrived meanwhile from being forgotten', async () => {
    const { fetcher, calls } = manual()
    void fetchQuery('k', fetcher)
    const { result } = mount('k', fetcher)
    await act(async () => calls[0]?.resolve('a'))
    await advance(CACHE_MS)
    expect(result.current).toEqual({ state: 'ok', data: 'a' })
  })

  it('does not change how a shown key is fetched', async () => {
    const reader = manual()
    mount('k', reader.fetcher, { refetchMs: 1000 })
    await act(async () => reader.calls[0]?.resolve('a'))
    const other = manual()
    void fetchQuery('k', other.fetcher)
    expect(other.calls).toHaveLength(0)
    expect(reader.calls).toHaveLength(2)
  })
})

describe('clearQueries', () => {
  it('stops requests and timers', async () => {
    const { fetcher, calls } = manual()
    mount('k', fetcher, { refetchMs: 1000 })
    const timers = vi.getTimerCount()
    clearQueries()
    expect(calls[0]?.signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBeLessThan(timers)
  })
})
