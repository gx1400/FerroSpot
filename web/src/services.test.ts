import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  serviceRuns,
  serviceStatus,
  shownServices,
  SERVICES_TIMEOUT_MS,
  streamRuns,
  useServiceRuns,
  type ServiceRun,
} from './services.ts'
import { reportContact } from './contact.ts'
import { SERVICES_KEY, setStreamUp } from './queries.ts'
import { clearQueries, invalidate, setQueryData } from './query.ts'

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

  it("keeps a back-off's next try (as ms) and a reflector wait's name (#742)", () => {
    expect(
      serviceRuns(
        {
          services: [
            { name: 'm17-gateway', state: 'backing_off', next_try: 1_800_000_000, delay_secs: 64 },
            { name: 'm17-gateway', state: 'waiting_for_reflector', reflector: 'M17-SEC' },
          ],
        },
        NOW,
      ),
    ).toEqual([
      { name: 'm17-gateway', state: 'backing_off', nextTry: 1_800_000_000_000, delaySecs: 64 },
      { name: 'm17-gateway', state: 'waiting_for_reflector', reflector: 'M17-SEC' },
    ])
    expect(streamRuns([{ name: 'ysfgateway', state: 'backing_off', since: 10, next_try: 20, delay_secs: 2 }])).toEqual([
      { name: 'ysfgateway', state: 'backing_off', since: 10_000, nextTry: 20_000, delaySecs: 2 },
    ])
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

  it('reads a short back-off as a restart, a long one as Keeps stopping (#742)', () => {
    const backingOff = (delaySecs?: number, nextTry?: number): ServiceRun => ({
      name: 'm17-gateway',
      state: 'backing_off',
      ...(delaySecs === undefined ? {} : { delaySecs }),
      ...(nextTry === undefined ? {} : { nextTry }),
    })
    const restart = { tone: 'pending', text: 'Restarting', detail: 'Starting again in a moment' }
    expect(serviceStatus(backingOff(16, NOW + 16_000), undefined, NOW, false)).toEqual(restart)
    expect(serviceStatus(backingOff(), undefined, NOW, false)).toEqual(restart)
    const next = NOW + 32_000
    const time = new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(next)
    expect(serviceStatus(backingOff(32, next), undefined, NOW, false)).toEqual({
      tone: 'warn',
      text: 'Keeps stopping',
      detail: `Next try at ${time}`,
    })
    // No next try known: nothing to promise.
    expect(serviceStatus(backingOff(300), undefined, NOW, false)).toEqual(restart)
  })

  it('names the reflector m17-gateway waits for (#742)', () => {
    const waiting = (reflector?: string): ServiceRun => ({
      name: 'm17-gateway',
      state: 'waiting_for_reflector',
      ...(reflector === undefined ? {} : { reflector }),
    })
    expect(serviceStatus(waiting('M17-SEC'), undefined, NOW, false)).toEqual({
      tone: 'warn',
      text: 'Waiting for a reflector',
      detail: "M17-SEC isn't in the M17 reflector list. Checks again every minute.",
    })
    expect(serviceStatus(waiting(), undefined, NOW, false)).toEqual({
      tone: 'warn',
      text: 'Waiting for a reflector',
      detail: undefined,
    })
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

  it('leaves DStarGateway out while D-Star is off, and shows it when it runs (decision 79)', () => {
    const dstar = [rows[0], ['dstar-gateway', 'DStarGateway', undefined]] as const
    const state =
      (s: ServiceRun['state']) =>
      (id: string): ServiceRun | undefined =>
        id === 'dstar-gateway' ? { name: 'dstargateway', state: s } : undefined
    expect(shownServices(dstar, state('off')).map(([id]) => id)).toEqual(['mmdvm-host'])
    expect(shownServices(dstar, none).map(([id]) => id)).toEqual(['mmdvm-host'])
    expect(shownServices(dstar, state('running')).map(([id]) => id)).toEqual([
      'mmdvm-host',
      'dstar-gateway',
    ])
  })

  it('leaves m17-gateway out while it is off (#274)', () => {
    const m17 = [rows[0], ['m17-gateway', 'm17-gateway', undefined]] as const
    const off = (id: string): ServiceRun | undefined =>
      id === 'm17-gateway' ? { name: 'm17-gateway', state: 'off' } : undefined
    expect(shownServices(m17, off).map(([id]) => id)).toEqual(['mmdvm-host'])
  })
})

describe('shownServices, m17-gateway (#275)', () => {
  const rows = [
    ['mmdvm-host', 'MMDVM-Host', undefined],
    ['m17-gateway', 'm17-gateway', undefined],
  ] as const
  const state =
    (s: ServiceRun['state']) =>
    (id: string): ServiceRun | undefined =>
      id === 'm17-gateway' ? { name: 'm17-gateway', state: s } : undefined

  it('leaves it out while off: every hotspot without an SX1255 radio', () => {
    expect(shownServices(rows, state('off')).map(([id]) => id)).toEqual(['mmdvm-host'])
    // Even with an old message from it.
    const heard = [rows[0], ['m17-gateway', 'm17-gateway', LAST]] as const
    expect(shownServices(heard, state('off')).map(([id]) => id)).toEqual(['mmdvm-host'])
  })

  it('shows it while it runs', () => {
    expect(shownServices(rows, state('running')).map(([id]) => id)).toEqual(['mmdvm-host', 'm17-gateway'])
  })
})

describe('streamRuns', () => {
  it('turns the stream run state into card rows, since in ms', () => {
    expect(
      streamRuns([
        { name: 'mosquitto', state: 'running', since: 1_800_000_000 },
        { name: 'mmdvm-display', state: 'off' },
      ]),
    ).toEqual([
      { name: 'mosquitto', state: 'running', since: 1_800_000_000_000 },
      { name: 'mmdvm-display', state: 'off' },
    ])
    expect(streamRuns([])).toEqual([])
  })
})

describe('useServiceRuns', () => {
  afterEach(() => {
    setStreamUp(() => false)
    clearQueries()
    reportContact(true)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)))
  const RUNNING = { services: [{ name: 'mosquitto', state: 'running' }] }
  /** Advance fake time and let settled fetches run their callbacks. */
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  const focus = () =>
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })

  it('while the stream is down: fetches on mount, focus, visible and contact back, never on a timer', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(() => ok(RUNNING))
    vi.stubGlobal('fetch', fetchMock)
    const { result, unmount } = renderHook(() => useServiceRuns())
    expect(result.current).toEqual([])
    await tick(0)
    expect(result.current).toEqual([{ name: 'mosquitto', state: 'running' }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]).toEqual(['/api/v1/services', expect.anything()])

    // No interval: a minute passes without a request.
    await tick(60_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Hidden tab: a focus asks nothing.
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    focus()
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

    // Focus asks again.
    fetchMock.mockImplementation(() => ok(RUNNING))
    focus()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await tick(0)
    expect(result.current).toHaveLength(1)

    // Contact lost and back: asks again.
    act(() => reportContact(false))
    act(() => reportContact(true))
    expect(fetchMock).toHaveBeenCalledTimes(4)
    await tick(0)

    unmount()
    await tick(60_000)
    focus()
    expect(fetchMock).toHaveBeenCalledTimes(4)
    hidden.mockRestore()
  })

  it('while the stream is up: shows what it sends and asks REST only after an apply', async () => {
    vi.useFakeTimers()
    setStreamUp(() => true)
    const fetchMock = vi.fn(() => ok(RUNNING))
    vi.stubGlobal('fetch', fetchMock)
    const { result, unmount } = renderHook(() => useServiceRuns())
    await tick(0)
    // Not on mount, on focus, on contact back nor over time.
    expect(result.current).toEqual([])
    focus()
    act(() => reportContact(false))
    act(() => reportContact(true))
    await tick(60_000)
    expect(fetchMock).not.toHaveBeenCalled()

    // The snapshot's run state, then a `service` event's (connection.ts).
    act(() => setQueryData(SERVICES_KEY, streamRuns([{ name: 'mosquitto', state: 'running', since: 100 }])))
    expect(result.current).toEqual([{ name: 'mosquitto', state: 'running', since: 100_000 }])
    act(() => setQueryData(SERVICES_KEY, streamRuns([{ name: 'mosquitto', state: 'stopped', since: 200 }])))
    expect(result.current).toEqual([{ name: 'mosquitto', state: 'stopped', since: 200_000 }])
    await tick(60_000)
    expect(fetchMock).not.toHaveBeenCalled()

    // An apply (or the stream going down) invalidates: one request.
    act(() => invalidate(SERVICES_KEY))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await tick(0)
    expect(result.current).toEqual([{ name: 'mosquitto', state: 'running' }])
    await tick(60_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    unmount()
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
    focus()
    await tick(0)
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
    const hang = ((_: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      return new Promise<Response>(() => {})
    }) as () => Promise<Response>
    fetchMock.mockImplementation(hang)
    focus() // starts the hanging request
    expect(fetchMock).toHaveBeenCalledTimes(2)
    // A focus while it is in flight: skipped, not stacked.
    focus()
    await tick(SERVICES_TIMEOUT_MS - 1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.current).toHaveLength(1)
    // Timeout: the state clears and the request is aborted.
    await tick(1)
    expect(result.current).toEqual([])
    expect(signals[0]?.aborted).toBe(true)

    // The next focus tries again; a late answer from it still counts.
    fetchMock.mockImplementation(() => ok(RUNNING))
    focus()
    await tick(0)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(result.current).toHaveLength(1)

    // Unmounting with a request in flight aborts it and sets nothing.
    fetchMock.mockImplementation(hang)
    focus()
    unmount()
    expect(signals[1]?.aborted).toBe(true)
    await tick(SERVICES_TIMEOUT_MS)
  })
})
