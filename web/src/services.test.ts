import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  serviceRuns,
  serviceStatus,
  shownServices,
  SERVICES_REFRESH_MS,
  SERVICES_TIMEOUT_MS,
  useServiceRuns,
  type ServiceRun,
} from './services.ts'

const NOW = Date.parse('2026-12-17T12:00:00Z')
const LAST = new Date(NOW - 12_000).toISOString()

describe('serviceRuns', () => {
  it('keeps each entry and turns for_secs into a time', () => {
    expect(
      serviceRuns(
        {
          services: [
            { name: 'mosquitto', state: 'running', for_secs: 300 },
            { name: 'mmdvm-host', state: 'waiting_for_config' },
          ],
        },
        NOW,
      ),
    ).toEqual([
      { name: 'mosquitto', state: 'running', since: NOW - 300_000 },
      { name: 'mmdvm-host', state: 'waiting_for_config' },
    ])
    expect(serviceRuns({ services: [] }, NOW)).toEqual([])
  })
})

describe('serviceStatus', () => {
  const run = (state: ServiceRun['state'], secs?: number): ServiceRun => ({
    name: 'x',
    state,
    ...(secs === undefined ? {} : { since: NOW - secs * 1000 }),
  })

  it('shows the supervisor state first, the last message as detail', () => {
    expect(serviceStatus(run('running', 300), LAST, NOW)).toEqual({
      tone: 'ok',
      text: 'Running',
      detail: 'Up 5 min · Last message 12 s ago',
    })
    // Running and idle: the case #115 is about.
    expect(serviceStatus(run('running', 0), undefined, NOW)).toEqual({
      tone: 'ok',
      text: 'Running',
      detail: 'Up 1 s · No messages yet',
    })
    expect(serviceStatus(run('running'), undefined, NOW).detail).toBe('No messages yet')
    expect(serviceStatus(run('running', 7200), undefined, NOW, false)).toEqual({
      tone: 'ok',
      text: 'Running',
      detail: 'Up 2 h',
    })
    expect(serviceStatus(run('running'), undefined, NOW, false).detail).toBeUndefined()
  })

  it('names every other state in words', () => {
    const text = (s: ServiceRun['state']) => {
      const st = serviceStatus(run(s, 3), undefined, NOW)
      return [st.tone, st.text, st.detail]
    }
    expect(text('starting')).toEqual(['pending', 'Starting', 'No messages yet'])
    expect(text('waiting_for_config')).toEqual([
      'warn',
      'Waiting for setup',
      'Starts when you save a configuration',
    ])
    expect(text('off')).toEqual(['ok', 'Off', 'Turned off in your configuration'])
    expect(text('waiting_for_network')).toEqual([
      'warn',
      'Waiting for network',
      'Starts when the hotspot can look up reflector servers (DNS)',
    ])
    expect(text('restarting')).toEqual(['pending', 'Restarting', 'Starting again in a moment'])
    expect(text('stopping')).toEqual(['pending', 'Stopping', undefined])
    expect(text('stopped')).toEqual([
      'error',
      'Stopped',
      'Not running. Restart the FerroSpot container to start it again',
    ])
  })

  it('falls back to the feed when the state is unknown', () => {
    expect(serviceStatus(undefined, LAST, NOW)).toEqual({
      tone: 'ok',
      text: 'Reporting',
      detail: 'Last message 12 s ago',
    })
    expect(serviceStatus(run('unknown'), undefined, NOW)).toEqual({
      tone: 'pending',
      text: 'No messages yet',
    })
    expect(serviceStatus(run('unknown'), undefined, NOW, false)).toEqual({
      tone: 'pending',
      text: 'Unknown',
    })
  })
})

describe('shownServices', () => {
  const rows = [
    ['mmdvm-host', 'MMDVM-Host', undefined],
    ['mmdvm-display', 'Display', undefined],
  ] as const
  const none = () => undefined

  it('leaves out the display until something reports it (#217)', () => {
    expect(shownServices(rows, none).map(([id]) => id)).toEqual(['mmdvm-host'])
    const unknown = (): ServiceRun => ({ name: 'mmdvm-display', state: 'unknown' })
    expect(shownServices(rows, unknown).map(([id]) => id)).toEqual(['mmdvm-host'])
  })

  it('shows it once the supervisor knows it, or it has sent a message', () => {
    const off = (id: string): ServiceRun | undefined =>
      id === 'mmdvm-display' ? { name: 'mmdvm-display', state: 'off' } : undefined
    expect(shownServices(rows, off).map(([id]) => id)).toEqual(['mmdvm-host', 'mmdvm-display'])
    const heard = [rows[0], ['mmdvm-display', 'Display', LAST]] as const
    expect(shownServices(heard, none).map(([id]) => id)).toEqual(['mmdvm-host', 'mmdvm-display'])
  })
})

describe('useServiceRuns', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)))
  const RUNNING = { services: [{ name: 'mosquitto', state: 'running' }] }
  /** Advance fake time and let settled fetches run their callbacks. */
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

  it('polls while visible, skips while hidden, clears on failure', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(() => ok(RUNNING))
    vi.stubGlobal('fetch', fetchMock)
    const { result, unmount } = renderHook(() => useServiceRuns())
    expect(result.current).toEqual([])
    await tick(0)
    expect(result.current).toEqual([{ name: 'mosquitto', state: 'running' }])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Hidden tab: no requests.
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await tick(SERVICES_REFRESH_MS)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    hidden.mockReturnValue('visible')

    // Visible again, and the backend fails: the stale state goes.
    fetchMock.mockImplementation(() => Promise.resolve(new Response('', { status: 500 })))
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await tick(0)
    expect(result.current).toEqual([])

    await tick(SERVICES_REFRESH_MS)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(fetchMock).toHaveBeenCalledTimes(4)
    unmount()
    await tick(SERVICES_REFRESH_MS * 2)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    hidden.mockRestore()
  })

  it('clears the state when the reply does not decode', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchMock = vi.fn(() => ok(RUNNING))
    vi.stubGlobal('fetch', fetchMock)
    const { result, unmount } = renderHook(() => useServiceRuns())
    await tick(0)
    expect(result.current).toHaveLength(1)
    fetchMock.mockImplementation(() => ok({ services: [{ name: 'mosquitto', state: 'exploded' }] }))
    await tick(SERVICES_REFRESH_MS)
    expect(result.current).toEqual([])
    expect(warn).toHaveBeenCalledWith('/api/v1/services: unreadable reply', expect.anything())
    unmount()
    warn.mockRestore()
  })

  it('never stacks requests, and clears the state when one hangs', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(() => ok(RUNNING))
    vi.stubGlobal('fetch', fetchMock)
    const { result, unmount } = renderHook(() => useServiceRuns())
    await tick(0)
    expect(result.current).toHaveLength(1)

    // A backend that never answers (and ignores the abort).
    const signals: AbortSignal[] = []
    fetchMock.mockImplementation(((_: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      return new Promise<Response>(() => {})
    }) as () => Promise<Response>)
    await tick(SERVICES_REFRESH_MS) // starts the hanging request
    expect(fetchMock).toHaveBeenCalledTimes(2)
    // Further ticks and focus while it is in flight: skipped, not stacked.
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await tick(SERVICES_TIMEOUT_MS - 1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.current).toHaveLength(1)
    // Timeout: the state clears and the request is aborted.
    await tick(1)
    expect(result.current).toEqual([])
    expect(signals[0]?.aborted).toBe(true)

    // The next tick tries again; a late answer from it still counts.
    fetchMock.mockImplementation(() => ok(RUNNING))
    await tick(SERVICES_REFRESH_MS)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(result.current).toHaveLength(1)

    // Unmounting with a request in flight aborts it and sets nothing.
    fetchMock.mockImplementation(((_: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      return new Promise<Response>(() => {})
    }) as () => Promise<Response>)
    await tick(SERVICES_REFRESH_MS)
    unmount()
    expect(signals[1]?.aborted).toBe(true)
    await tick(SERVICES_TIMEOUT_MS)
  })
})
