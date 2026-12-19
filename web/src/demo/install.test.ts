// The demo transport (decision 21): fake API responses, the fake status
// stream, and what installDemo changes in the page.
import { waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STREAM_URL, type Call, type Snapshot } from '../feed.ts'
import {
  DEMO_MARKER,
  DemoEventSource,
  demoEvents,
  demoSnapshot,
  HEARTBEAT_MS,
  STALL_AFTER_MS,
  demoResponse,
  installDemo,
  markTitle,
  setDemoAuth,
  setDemoStall,
} from './install.ts'

describe('demo sign-in (#10)', () => {
  afterEach(() => setDemoAuth('signed-in'))

  it('starts signed in, and signing out and in works with anything', async () => {
    const session = async () => demoResponse('GET', '/api/v1/auth/session').json()
    expect(await session()).toEqual({
      authenticated: true,
      user: { username: 'demo', role: 'admin' },
      csrf_token: 'demo',
    })
    expect(demoResponse('POST', '/api/v1/auth/logout').status).toBe(204)
    expect(await session()).toEqual({ authenticated: false, setup_required: false })
    expect((await demoResponse('POST', '/api/v1/auth/login').json()).authenticated).toBe(true)
    setDemoAuth('setup')
    expect(await session()).toEqual({ authenticated: false, setup_required: true })
    expect(demoResponse('POST', '/api/v1/auth/setup').status).toBe(200)
    expect((await session()).authenticated).toBe(true)
  })

  it('opens on the sign-in or setup page from the URL', async () => {
    vi.stubGlobal('EventSource', class {})
    vi.stubGlobal('fetch', vi.fn())
    for (const [query, setup] of [
      ['?demo-login', false],
      ['?demo-setup', true],
    ] as const) {
      history.replaceState(null, '', query)
      installDemo()
      const body = await (await window.fetch('/api/v1/auth/session')).json()
      expect(body).toEqual({ authenticated: false, setup_required: setup })
      setDemoAuth('signed-in')
    }
    history.replaceState(null, '', '/')
    document.getElementById(DEMO_MARKER)?.remove()
    vi.unstubAllGlobals()
  })
})

describe('demoResponse', () => {
  it('answers the read endpoints the UI uses', async () => {
    expect(await demoResponse('get', '/api/v1/health').json()).toEqual({
      status: 'ok',
      version: 'demo',
    })
    expect(await demoResponse('GET', '/api/v1/config/status').json()).toEqual({
      present: true,
      valid: true,
    })
    const status = await demoResponse('GET', '/api/v1/status', 0).json()
    expect(status).toHaveProperty('last_heard')
  })

  it('accepts validation, refuses to save, and 404s everything else', async () => {
    const valid = demoResponse('POST', '/api/v1/config/validate')
    expect(valid.status).toBe(200)
    expect(await valid.json()).toEqual({ valid: true, errors: [] })
    const put = demoResponse('PUT', '/api/v1/config')
    expect(put.status).toBe(403)
    expect(demoResponse('GET', '/api/v1/config').status).toBe(404)
    expect(demoResponse('DELETE', '/api/v1/health').status).toBe(404)
  })
})

describe('DemoEventSource', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens, sends a snapshot, and sends again only when it changes', () => {
    const es = new DemoEventSource(new URL('http://localhost/api/v1/stream'))
    expect(es.url).toBe('http://localhost/api/v1/stream')
    expect(es.readyState).toBe(es.CONNECTING)
    const onopen = vi.fn()
    es.onopen = onopen
    const seen: string[] = []
    es.addEventListener('snapshot', (ev) => seen.push((ev as MessageEvent<string>).data))

    vi.advanceTimersByTime(150)
    expect(es.readyState).toBe(DemoEventSource.OPEN)
    expect(onopen).toHaveBeenCalledOnce()
    expect(seen).toHaveLength(1)
    expect(JSON.parse(seen[0]!).status).toHaveProperty('services')
    expect(es.lastEventId).toBe('demo-1')

    // After close, no more ticks.
    const count = seen.length
    es.close()
    expect(es.readyState).toBe(es.CLOSED)
    vi.advanceTimersByTime(60_000)
    expect(seen.length).toBe(count)
  })

  it('ticks every second while open', () => {
    const es = new DemoEventSource('/api/v1/stream')
    const tick = vi.spyOn(es as unknown as { tick: () => void }, 'tick')
    vi.advanceTimersByTime(150)
    expect(tick).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(3000)
    expect(tick).toHaveBeenCalledTimes(4)
    es.close()
  })

  it('never opens when closed before the first tick', () => {
    const es = new DemoEventSource('/api/v1/stream')
    const onopen = vi.fn()
    es.onopen = onopen
    es.close()
    vi.advanceTimersByTime(1000)
    expect(onopen).not.toHaveBeenCalled()
    expect(es.readyState).toBe(DemoEventSource.CLOSED)
  })

  it('sends a heartbeat every 5 s, and nothing once stalled (#187)', () => {
    const es = new DemoEventSource('/api/v1/stream')
    const beats: string[] = []
    const frames = vi.fn()
    es.addEventListener('heartbeat', (ev) => beats.push((ev as MessageEvent<string>).data))
    for (const name of ['snapshot', 'call', 'modem', 'link']) es.addEventListener(name, frames)
    vi.advanceTimersByTime(150 + HEARTBEAT_MS * 2)
    expect(beats).toHaveLength(2)
    expect(JSON.parse(beats[0]!)).toMatchObject({ interval_ms: HEARTBEAT_MS, version: 'demo' })
    setDemoStall(Date.now())
    const seen = frames.mock.calls.length
    vi.advanceTimersByTime(HEARTBEAT_MS * 3)
    expect(beats).toHaveLength(2)
    expect(frames).toHaveBeenCalledTimes(seen)
    setDemoStall(Infinity)
    vi.advanceTimersByTime(HEARTBEAT_MS)
    expect(beats).toHaveLength(3)
    es.close()
    vi.advanceTimersByTime(HEARTBEAT_MS * 3)
    expect(beats).toHaveLength(3)
  })

  it('suppresses repeats of an unchanged snapshot', () => {
    vi.setSystemTime(Date.UTC(2026, 11, 17))
    const es = new DemoEventSource('/api/v1/stream')
    const seen = vi.fn()
    for (const name of ['snapshot', 'call', 'modem', 'link']) es.addEventListener(name, seen)
    vi.advanceTimersByTime(150)
    expect(seen).toHaveBeenCalledTimes(1)
    // Tick again at the same wall-clock time: identical data, no event.
    vi.setSystemTime(Date.UTC(2026, 11, 17))
    ;(es as unknown as { tick: () => void }).tick()
    expect(seen).toHaveBeenCalledTimes(1)
    const onerror = vi.fn()
    es.onerror = onerror
    ;(es as unknown as { dispatch: (ev: Event) => void }).dispatch(new Event('error'))
    expect(onerror).toHaveBeenCalledOnce()
    es.close()
  })
})

/** Stand-in for the browser EventSource (jsdom has none). */
class RealEventSource {
  readonly url: string
  constructor(url: string | URL) {
    this.url = String(url)
  }
}

describe('installDemo', () => {
  const realFetch = vi.fn(() => Promise.resolve(new Response('real')))

  beforeEach(() => {
    vi.stubGlobal('fetch', realFetch)
    vi.stubGlobal('EventSource', RealEventSource)
    document.title = 'FerroSpot'
    installDemo()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.getElementById(DEMO_MARKER)?.remove()
    realFetch.mockClear()
  })

  it('answers same-origin API requests locally', async () => {
    const res = await window.fetch('/api/v1/health')
    expect(await res.json()).toEqual({ status: 'ok', version: 'demo' })
    const url = new URL('/api/v1/config', location.href)
    const put = await window.fetch(new Request(url, { method: 'PUT' }))
    expect(put.status).toBe(403)
    const post = await window.fetch('/api/v1/config/validate', { method: 'POST' })
    expect(await post.json()).toEqual({ valid: true, errors: [] })
    expect(realFetch).not.toHaveBeenCalled()
  })

  it('passes other requests through', async () => {
    await window.fetch('/favicon.svg')
    await window.fetch('https://example.org/api/v1/health')
    expect(realFetch).toHaveBeenCalledTimes(2)
  })

  it('fakes only the status stream', () => {
    vi.useFakeTimers()
    const stream = new window.EventSource(STREAM_URL)
    expect(stream).toBeInstanceOf(DemoEventSource)
    stream.close()
    vi.useRealTimers()
    const other = new window.EventSource('/elsewhere')
    expect(other).toBeInstanceOf(RealEventSource)
  })

  it('marks the page as a demo with a link to the project', () => {
    expect(document.title).toBe('FerroSpot (demo)')
    const banner = document.getElementById(DEMO_MARKER)
    expect(banner?.getAttribute('role')).toBe('note')
    expect(banner?.textContent).toMatch(/simulated data/)
    expect(banner?.querySelector('a')?.href).toBe('https://github.com/gx1400/FerroSpot')
  })

  it('keeps the demo mark when the app changes the title later', async () => {
    document.title = 'Configuration · FerroSpot'
    await waitFor(() => expect(document.title).toBe('Configuration · FerroSpot (demo)'))
  })

  it('stalls the stream a few seconds after load with ?demo-stall', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    window.history.replaceState(null, '', '/?demo-stall')
    installDemo()
    const es = new DemoEventSource('/api/v1/stream')
    const frames = vi.fn()
    for (const name of ['snapshot', 'call', 'modem', 'link']) es.addEventListener(name, frames)
    vi.advanceTimersByTime(150)
    expect(frames).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(STALL_AFTER_MS + 10_000)
    const seen = frames.mock.calls.length
    vi.advanceTimersByTime(10_000)
    expect(frames).toHaveBeenCalledTimes(seen)
    es.close()
    setDemoStall(Infinity)
    window.history.replaceState(null, '', '/')
    vi.useRealTimers()
  })

  it('marks the title only once', () => {
    markTitle()
    markTitle()
    expect(document.title).toBe('FerroSpot (demo)')
  })
})

describe('demo stream events (#146)', () => {
  const CALL: Call = {
    mode: 'DMR',
    source: 'network',
    slot: 2,
    from: 'K0DEMO',
    to: 'TG 91',
    started: '2026-12-19T10:00:00Z',
    state: 'start',
  }
  const BASE: Snapshot = { connected: true, services: {}, last_heard: [] }

  it('sends a call as it starts, changes and ends, oldest first', () => {
    const second = { ...CALL, from: 'K1ABC', started: '2026-12-19T10:00:05Z' }
    const started = demoEvents(BASE, { ...BASE, last_heard: [second, CALL] })
    expect(started.map((e) => (e.data as { call: Call }).call.from)).toEqual(['K0DEMO', 'K1ABC'])
    expect(started.map((e) => (e.data as { action: string }).action)).toEqual(['start', 'start'])

    const a = { ...BASE, last_heard: [CALL] }
    expect(demoEvents(a, a)).toEqual([])
    const louder = { ...CALL, rssi_dbm: -60 }
    expect(demoEvents(a, { ...BASE, last_heard: [louder] })).toEqual([
      { name: 'call', data: { action: 'update', call: louder } },
    ])
    const ended = { ...CALL, state: 'end', duration_s: 4 }
    expect(demoEvents(a, { ...BASE, last_heard: [ended] })).toEqual([
      { name: 'call', data: { action: 'end', call: ended } },
    ])
    // A call first seen already over (it was short) is an `end`.
    expect(demoEvents(BASE, { ...BASE, last_heard: [ended] })[0]?.data).toMatchObject({
      action: 'end',
    })
    // An ended call that changes again is an `update`.
    const fixed = { ...ended, duration_s: 5 }
    expect(
      demoEvents({ ...BASE, last_heard: [ended] }, { ...BASE, last_heard: [fixed] })[0]?.data,
    ).toMatchObject({ action: 'update' })
  })

  it('sends modem, link and health only when they change', () => {
    const next: Snapshot = { ...BASE, connected: false, mode: 'DMR', ysf_link: 'FCS00290' }
    const events = demoEvents(BASE, next)
    expect(events.map((e) => e.name)).toEqual(['modem', 'link', 'health'])
    expect(events[0]?.data).toMatchObject({ mode: 'DMR', radio: null })
    expect(events[1]?.data).toMatchObject({ ysf_link: 'FCS00290', ysf_gateway: null })
    expect(events[2]?.data).toEqual({ status: 'ok', version: 'demo', broker_connected: false })
  })

  it('starts with the status, its calls as history and the REST status', () => {
    const status = { ...BASE, last_heard: [CALL] }
    expect(demoSnapshot(status)).toEqual({
      status,
      history: { calls: [CALL], minutes: [], samples: [] },
      health: { status: 'ok', version: 'demo', broker_connected: true },
      config: { present: true, valid: true },
      services: null,
    })
  })
})
