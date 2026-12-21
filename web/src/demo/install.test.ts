// The demo transport (decision 21): fake API responses, the fake status
// stream, and what installDemo changes in the page.
import { waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STREAM_URL, type Call, type Snapshot } from '../feed.ts'
import {
  DEMO_MARKER,
  DemoEventSource,
  demoEvents,
  demoRun,
  demoStreamSnapshot,
  HEARTBEAT_MS,
  STALL_AFTER_MS,
  demoResponse,
  installDemo,
  markTitle,
  resetDemoLayout,
  setDemoAuth,
  setDemoStall,
} from './install.ts'
import { decodeServiceRuns, decodeServices } from '../decode.ts'
import { serviceRuns, streamRuns } from '../services.ts'
import { DMR_IDS_WAIT, PERIOD_S } from './scenario.ts'

describe('demo reflector list (#353)', () => {
  it('answers the YSF startup picker with a fixture, its own reflector in it', async () => {
    const now = Date.parse('2026-12-20T12:00:00Z')
    const r = await demoResponse('GET', '/api/v1/hostfiles/ysf-reflectors', now).json()
    expect(r.ysf.state).toBe('ok')
    expect(r.ysf.generated_at).toBe('2026-12-18T12:00:00Z')
    expect(r.ysf.entries).toContainEqual(['12345', 'DEMO-REFLECTOR', 'FerroSpot demo (made up)'])
    expect(r.fcs.entries).toContainEqual(['FCS00290', 'Room 90'])
  })
})

describe('demo modem probe (#127)', () => {
  afterEach(() => setDemoAuth('signed-in'))

  it('lists the ports and answers a probe of each as a hotspot would', async () => {
    const ports = await demoResponse('GET', '/api/v1/modem/ports').json()
    expect(ports.ports.map((p: { path: string }) => p.path)).toEqual([
      '/dev/serial0',
      '/dev/ttyAMA0',
      '/dev/ttyACM0',
      '/dev/ttyUSB0',
    ])
    const probe = (port: unknown) => demoResponse('POST', '/api/v1/modem/probe', 0, JSON.stringify({ port }))
    expect(probe('/dev/ttyAMA0').status).toBe(409)
    expect(probe('/etc/passwd').status).toBe(400)
    expect(demoResponse('POST', '/api/v1/modem/probe', 0, 'nonsense').status).toBe(400)
    expect(await probe('/dev/ttyACM0').json()).toMatchObject({ outcome: 'no_answer' })
    expect(await probe('/dev/ttyUSB0').json()).toMatchObject({ outcome: 'found', speed: 460_800, protocol: 2 })
  })

  it('is signed in only', () => {
    setDemoAuth('signed-out', false)
    expect(demoResponse('GET', '/api/v1/modem/ports').status).toBe(401)
    expect(demoResponse('POST', '/api/v1/modem/probe', 0, '{}').status).toBe(401)
  })
})

describe('demo About page (#259)', () => {
  it('answers the build facts and an up-to-date check', async () => {
    const about = await demoResponse('GET', '/api/v1/about').json()
    expect(about.build.ref).toBe('main')
    expect(about.build.upstream.map((u: { name: string }) => u.name)).toEqual([
      'MMDVM-Host',
      'DMRGateway',
      'YSFGateway',
      'MMDVM-Display',
    ])
    const check = await demoResponse('POST', '/api/v1/about/check-update', 5_000).json()
    expect(check).toMatchObject({ checked_at: 5, status: 'up_to_date', branch: { newer: false } })
  })
})

describe('demo dashboard layouts (#296)', () => {
  afterEach(() => {
    setDemoAuth('signed-in')
    resetDemoLayout()
  })

  it('keeps the demo account’s layout in this tab and has no station default', async () => {
    expect(await demoResponse('GET', '/api/v1/me/layout').json()).toBeNull()
    expect(await demoResponse('GET', '/api/v1/layout/default').json()).toBeNull()
    const layout = { version: 1, desktop: { order: ['activity'], hidden: [] } }
    expect(demoResponse('PUT', '/api/v1/me/layout', 0, JSON.stringify(layout)).status).toBe(204)
    expect(await demoResponse('GET', '/api/v1/me/layout').json()).toEqual(layout)
    expect(demoResponse('PUT', '/api/v1/me/layout', 0, '{').status).toBe(400)
    // A viewer has no account layout.
    setDemoAuth('signed-out')
    expect(demoResponse('GET', '/api/v1/me/layout').status).toBe(401)
    expect(demoResponse('PUT', '/api/v1/me/layout', 0, '{}').status).toBe(404)
    expect(await demoResponse('GET', '/api/v1/layout/default').json()).toBeNull()
  })
})

describe('demo sign-in (#10)', () => {
  afterEach(() => setDemoAuth('signed-in'))

  it('shows a viewer what the server would (decision 53)', async () => {
    const full = await demoResponse('GET', '/api/v1/status', 0).json()
    expect(full.station.modem_port).toBeDefined()
    expect(full.station.dmr.networks[0].address).toBeDefined()
    expect((await demoResponse('GET', '/api/v1/about').json()).updates).toBeDefined()
    setDemoAuth('signed-out')
    const seen = await demoResponse('GET', '/api/v1/status', 0).json()
    expect(seen.station.modem_port).toBeUndefined()
    expect(seen.modem.port).toBeUndefined()
    expect(seen.modem.connection).toBe(full.modem.connection)
    expect(seen.station.dmr.networks[0]).toEqual({ name: full.station.dmr.networks[0].name, enabled: true, id: full.station.dmr.networks[0].id })
    expect(seen.station.dmr_id).toBe(full.station.dmr_id)
    expect((await demoResponse('GET', '/api/v1/about').json()).updates).toBeUndefined()
  })

  it('keeps Settings → Security in the tab', async () => {
    const get = async () => demoResponse('GET', '/api/v1/auth/settings').json()
    expect(await get()).toEqual({ anonymous_view: true })
    expect(demoResponse('PUT', '/api/v1/auth/settings', 0, '{"anonymous_view":false}').status).toBe(200)
    expect(await get()).toEqual({ anonymous_view: false })
    expect(demoResponse('PUT', '/api/v1/auth/settings', 0, 'nonsense').status).toBe(422)
    expect(demoResponse('PUT', '/api/v1/auth/settings').status).toBe(422)
    demoResponse('PUT', '/api/v1/auth/settings', 0, '{"anonymous_view":true}')
    expect(await get()).toEqual({ anonymous_view: true })
  })

  it('answers the GPS as a simulated gpsd would (#284)', async () => {
    const gps = await demoResponse('GET', '/api/v1/gps', 0).json()
    expect(gps).toMatchObject({ enabled: true, sky_card: true, fix: { mode: '3d', used: 10, visible: 14 } })
    expect(gps.location.locator).toBe('EM48vp')
    expect(await demoResponse('GET', '/api/v1/gps/settings').json()).toMatchObject({ enabled: true, port: 2947 })
    expect(await demoResponse('POST', '/api/v1/gps/test').json()).toMatchObject({ ok: true, devices: ['/dev/ttyACM0'] })
    expect(demoResponse('PUT', '/api/v1/gps/settings', 0, '{}').status).toBe(403)
  })

  it('starts signed in, and signing out and in works with anything', async () => {
    const session = async () => demoResponse('GET', '/api/v1/auth/session').json()
    expect(await session()).toEqual({
      authenticated: true,
      user: { username: 'demo', role: 'admin' },
      csrf_token: 'demo',
    })
    expect(demoResponse('POST', '/api/v1/auth/logout').status).toBe(204)
    // Signed out, the anonymous view is on (decision 53).
    expect(await session()).toEqual({ authenticated: false, setup_required: false, anonymous_view: true })
    expect((await demoResponse('POST', '/api/v1/auth/login').json()).authenticated).toBe(true)
    setDemoAuth('setup')
    expect(await session()).toEqual({ authenticated: false, setup_required: true, anonymous_view: false })
    expect(demoResponse('POST', '/api/v1/auth/setup').status).toBe(200)
    expect((await session()).authenticated).toBe(true)
  })

  it('opens on the sign-in or setup page from the URL', async () => {
    vi.stubGlobal('EventSource', class {})
    vi.stubGlobal('fetch', vi.fn())
    for (const [query, setup, anonymous] of [
      ['?demo-login', false, false],
      ['?demo-setup', true, false],
      ['?demo-viewer', false, true],
    ] as const) {
      history.replaceState(null, '', query)
      installDemo()
      const body = await (await window.fetch('/api/v1/auth/session')).json()
      expect(body).toEqual({ authenticated: false, setup_required: setup, anonymous_view: anonymous })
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

  it('sends the run state in the snapshot and each service event, as the server does (#146)', async () => {
    // A whole number of scenario periods after a real date.
    const at = (sec: number) => (Math.ceil(Date.UTC(2026, 11, 17) / 1000 / PERIOD_S) * PERIOD_S + sec) * 1000
    vi.setSystemTime(at(DMR_IDS_WAIT.from - 2))
    const es = new DemoEventSource('/api/v1/stream')
    const snapshots: string[] = []
    const services: string[] = []
    es.addEventListener('snapshot', (ev) => snapshots.push((ev as MessageEvent<string>).data))
    es.addEventListener('service', (ev) => services.push((ev as MessageEvent<string>).data))
    vi.advanceTimersByTime(150)
    const first = JSON.parse(snapshots[0]!) as { services: { run: unknown } }
    const now = Date.now()
    // What the card shows from it is what `GET /api/v1/services` gives,
    // to the 10 s the server rounds `since` to.
    const rest = serviceRuns(decodeServices(await demoResponse('GET', '/api/v1/services', now).json()), now)
    const pushed = streamRuns(decodeServiceRuns(first.services.run))
    expect(pushed.map(({ name, state }) => ({ name, state }))).toEqual(rest.map(({ name, state }) => ({ name, state })))
    pushed.forEach((r, i) => {
      const since = rest[i]?.since
      if (since === undefined) expect(r.since).toBeUndefined()
      else expect(since - r.since!).toBeGreaterThanOrEqual(0)
      if (since !== undefined) expect(since - r.since!).toBeLessThan(10_000)
    })
    // The restart held for a call starts: a `service` event, with the run state.
    vi.advanceTimersByTime(5_000)
    expect(services).toHaveLength(1)
    const event = JSON.parse(services[0]!) as { run: unknown; waiting: unknown[] }
    expect(event.waiting).toHaveLength(1)
    expect(decodeServiceRuns(event.run)).toEqual(decodeServiceRuns(demoRun(Date.now())))
    es.close()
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
    // The settings pages' config API (demo/config.ts): an empty config is refused.
    const put = await window.fetch(new Request(url, { method: 'PUT' }))
    expect(put.status).toBe(422)
    const post = await window.fetch('/api/v1/config/validate', { method: 'POST' })
    expect((await post.json()).valid).toBe(false)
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
    expect(banner?.tagName).toBe('ASIDE')
    expect(banner?.getAttribute('aria-label')).toBe('Demo')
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

  it("sends the server's history views: the latest few, or with the topic the whole hour (#383)", () => {
    const now = Date.parse('2026-12-20T12:00:00Z')
    const calls = Array.from({ length: 50 }, (_, i) => ({ ...CALL, started: new Date(now - i * 20_000).toISOString() }))
    const few = demoStreamSnapshot({ ...BASE, last_heard: calls }, undefined, now) as { history: { calls: Call[] } }
    expect(few.history.calls).toEqual(calls.slice(0, 8))
    const whole = demoStreamSnapshot({ ...BASE, last_heard: calls }, undefined, now, true) as { history: { calls: Call[] } }
    const starts = whole.history.calls.map((c) => Date.parse(c.started))
    expect(starts.length).toBeGreaterThan(200)
    expect(Math.min(...starts)).toBeGreaterThan(now - 3_600_000)
    expect(Math.max(...starts)).toBeLessThanOrEqual(now)
    expect([...starts].sort((a, b) => b - a)).toEqual(starts)
  })

  it('asks for the whole history only with the history topic', () => {
    vi.useFakeTimers()
    try {
      const sent = (url: string) => {
        const es = new DemoEventSource(url)
        let calls = 0
        es.addEventListener('snapshot', (ev) => {
          calls = (JSON.parse((ev as MessageEvent<string>).data) as { history: { calls: unknown[] } }).history.calls.length
        })
        vi.advanceTimersByTime(150)
        es.close()
        return calls
      }
      expect(sent(STREAM_URL)).toBe(8)
      expect(sent(`${STREAM_URL}?topics=calls,history`)).toBeGreaterThan(50)
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts with the status, its calls as history and the REST status', () => {
    const status = { ...BASE, last_heard: [CALL] }
    expect(demoStreamSnapshot(status, undefined, 0)).toEqual({
      status,
      history: { calls: [CALL], minutes: [], samples: [] },
      health: { status: 'ok', version: 'demo', broker_connected: true },
      config: { present: true, valid: true },
      services: { run: demoRun(0), waiting: [] },
      gps: expect.objectContaining({ enabled: true, sky_card: true }),
    })
  })

  it("gives a viewer's snapshot no config status, as the server does (decision 53)", () => {
    setDemoAuth('signed-out')
    try {
      const snap = demoStreamSnapshot({ ...BASE, last_heard: [CALL] }) as { gps: { fix: object; connection: object; location: { locator: string; alt_m?: number } } }
      expect(snap).not.toHaveProperty('config')
      // The grid square only, as `gps::redact` gives a viewer (#284).
      expect(snap.gps.fix).not.toHaveProperty('lat')
      expect(snap.gps.connection).not.toHaveProperty('device')
      expect(snap.gps.location).toEqual({ source: 'gps', lat: 38.645833, lon: -90.208333, locator: 'EM48vp' })
    } finally {
      setDemoAuth('signed-in')
    }
  })
})
