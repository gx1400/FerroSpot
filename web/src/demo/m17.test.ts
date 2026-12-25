// The demo's M17 hotspot (#275, `?demo-m17`): calls, the reflector link and
// the SPI radio, as `ferrospot-sim --scenario m17` publishes them.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeServiceRuns, decodeServices, decodeSnapshot } from '../decode.ts'
import { serviceList } from '../format.ts'
import { S6_NAME, serviceRuns, shownServices, streamRuns } from '../services.ts'
import {
  demoEvents,
  demoResponse,
  demoRun,
  demoStreamSnapshot,
  installDemo,
  setDemoAuth,
  setDemoHotspot,
} from './install.ts'
import { demoDstarLinks } from './dstarLinks.ts'
import { M17_MODULE, M17_REFLECTOR, M17_RELINKING, M17_SCRIPT, m17HourAt, m17SnapshotAt } from './m17.ts'
import { DEMO_RADIO_ID, PERIOD_S, snapshotAt } from './scenario.ts'

const LOOP = PERIOD_S * 1000
const T0 = Math.ceil(Date.UTC(2026, 11, 19) / LOOP) * LOOP
const at = (s: number) => T0 + s * 1000

describe('demo M17 hotspot', () => {
  it('is deterministic, full from the first second, and passes the feed checks', () => {
    expect(m17SnapshotAt(at(42))).toEqual(m17SnapshotAt(at(42)))
    const next = m17SnapshotAt(at(42 + PERIOD_S))
    expect(next.last_heard.map((c) => c.from)).toEqual(m17SnapshotAt(at(42)).last_heard.map((c) => c.from))
    const s = m17SnapshotAt(at(0))
    expect(s.last_heard).toHaveLength(50)
    expect(decodeSnapshot(structuredClone(s))).toEqual(s)
  })

  it('hears M17 calls from the radio and the network, never with RSSI', () => {
    const calls = m17SnapshotAt(at(PERIOD_S - 1)).last_heard
    expect(new Set(calls.map((c) => c.mode))).toEqual(new Set(['M17']))
    expect(new Set(calls.map((c) => c.source))).toEqual(new Set(['rf', 'network']))
    expect(calls.every((c) => c.rssi_dbm === undefined)).toBe(true)
    // BER only for RF calls, measured on the radio.
    expect(calls.filter((c) => c.ber_pct !== undefined).every((c) => c.source === 'rf')).toBe(true)
    expect(calls.some((c) => c.late_entry)).toBe(true)
    expect(calls.some((c) => c.state === 'lost')).toBe(true)
  })

  it('shows an active call in M17 mode, then idle', () => {
    const first = M17_SCRIPT[0]!
    const live = m17SnapshotAt(at(first.at + 1))
    expect(live.mode).toBe('M17')
    expect(live.last_heard[0]).toMatchObject({ from: first.from, state: 'start' })
    expect(live.last_heard[0]).not.toHaveProperty('ber_pct')
    expect(m17SnapshotAt(at(first.at + first.dur + 1)).mode).toBe('idle')
  })

  it('links to its reflector, relinks for a while, and links again', () => {
    const linked = m17SnapshotAt(at(10)).m17_gateway
    expect(linked).toEqual({
      action: 'linking',
      reason: 'established',
      reflector: M17_REFLECTOR,
      module: M17_MODULE,
      since: new Date(at(0)).toISOString(),
    })
    expect(m17SnapshotAt(at(M17_RELINKING.from + 1)).m17_gateway).toMatchObject({
      action: 'relinking',
      reason: 'timer',
      since: new Date(at(M17_RELINKING.from)).toISOString(),
    })
    expect(m17SnapshotAt(at(M17_RELINKING.to + 1)).m17_gateway?.since).toBe(new Date(at(M17_RELINKING.to)).toISOString())
  })

  it('has an SPI radio, M17 alone on, and only m17-gateway reporting', () => {
    const s = m17SnapshotAt(at(5))
    expect(s.modem).toMatchObject({ connection: 'spi', modes: ['M17'], port: '/dev/spidev0.0' })
    expect(s.modes).toEqual({ DMR: { enabled: false }, YSF: { enabled: false }, M17: { enabled: true, supported: true } })
    expect(Object.keys(s.services)).toEqual(['m17-gateway'])
  })
})

describe('?demo-m17', () => {
  afterEach(() => {
    setDemoHotspot('mmdvm')
    setDemoAuth('signed-in')
    window.history.replaceState(null, '', '/')
  })

  it('switches the demo to the M17 hotspot; the default stays as it was', async () => {
    // The default hotspot, with its simulated D-Star link (#723).
    expect(await demoResponse('GET', '/api/v1/status', at(5)).json()).toEqual({ ...snapshotAt(at(5)), dstar_links: demoDstarLinks(at(5)) })
    vi.stubGlobal('EventSource', class {})
    vi.stubGlobal('fetch', vi.fn())
    window.history.replaceState(null, '', '/?demo-m17')
    installDemo()
    vi.unstubAllGlobals()
    document.getElementById('ferrospot-demo-build')?.remove()
    expect(await demoResponse('GET', '/api/v1/status', at(5)).json()).toEqual(m17SnapshotAt(at(5)))
  })

  it('has the broker running and the MMDVM services off', async () => {
    setDemoHotspot('m17')
    const services = decodeServices(await demoResponse('GET', '/api/v1/services').json()).services
    expect(services.map((s) => [s.name, s.state])).toEqual([
      ['mosquitto', 'running'],
      ['mmdvm-host', 'off'],
      ['dmrgateway', 'off'],
      ['ysfgateway', 'off'],
      ['mmdvm-display', 'off'],
      ['m17-gateway', 'running'],
    ])
  })

  it('shows no restart waiting for a DMR call, which the M17 hotspot has none of', async () => {
    // At 90 s the default demo's MMDVM-Host restart waits for a DMR call.
    expect((await demoResponse('GET', '/api/v1/services', at(90)).json()).waiting).toHaveLength(1)
    setDemoHotspot('m17')
    expect((await demoResponse('GET', '/api/v1/services', at(90)).json()).waiting).toEqual([])
    const snapshot = demoStreamSnapshot(m17SnapshotAt(at(90)), undefined, at(90)) as { services: { waiting: unknown } }
    expect(snapshot.services.waiting).toEqual([])
  })

  it('shows m17-gateway on the Services card as running', async () => {
    setDemoHotspot('m17')
    const runs = serviceRuns(decodeServices(await demoResponse('GET', '/api/v1/services').json()), 0)
    const run = (id: string) => runs.find((r) => r.name === S6_NAME[id])
    const rows = shownServices(serviceList({ services: {} }).rows, run)
    expect(rows.map(([id]) => id)).toContain('m17-gateway')
    expect(run('m17-gateway')?.state).toBe('running')
  })

  it('streams the same run state, m17-gateway running (#146)', async () => {
    setDemoHotspot('m17')
    const rest = decodeServices(await demoResponse('GET', '/api/v1/services', at(5)).json()).services
    const run = demoRun(at(5))
    expect(run.map((s) => [s.name, s.state])).toEqual(rest.map((s) => [s.name, s.state]))
    const snapshot = demoStreamSnapshot(m17SnapshotAt(at(5)), undefined, at(5)) as { services: { run: unknown } }
    expect(snapshot.services.run).toEqual(run)
    const rows = streamRuns(decodeServiceRuns(run))
    expect(rows.find((r) => r.name === 'm17-gateway')).toMatchObject({ state: 'running' })
    expect(rows.find((r) => r.name === 'mmdvm-host')).toMatchObject({ state: 'off' })
  })

  it('shows a viewer no SPI device, as the server does (decision 53)', async () => {
    setDemoHotspot('m17')
    setDemoAuth('signed-out')
    const seen = await demoResponse('GET', '/api/v1/status', at(5)).json()
    expect(seen.modem).toEqual({ firmware: 'SX1255 (demo)', modes: ['M17'], connection: 'spi' })
    // The reflector link names no address: a viewer sees it whole.
    expect(seen.m17_gateway.reflector).toBe(M17_REFLECTOR)
  })

  it("sends the whole hour of M17 calls with the history topic, and the demo radio's id", () => {
    setDemoHotspot('m17')
    const now = at(PERIOD_S * 25 + 34)
    const s = m17SnapshotAt(now)
    expect(s.radio_id).toBe(DEMO_RADIO_ID)
    const whole = demoStreamSnapshot(s, undefined, now, true) as {
      history: { calls: { mode: string; started: string }[]; minutes: { calls: number; modes: Record<string, number> }[] }
    }
    const calls = whole.history.calls
    // The minute counters behind the activity chart count the same M17 calls.
    const minutes = whole.history.minutes
    expect(minutes.reduce((n, m) => n + m.calls, 0)).toBe(calls.length)
    expect(new Set(minutes.flatMap((m) => Object.keys(m.modes)))).toEqual(new Set(['M17']))
    expect(calls).toEqual(m17HourAt(now))
    expect(new Set(calls.map((c) => c.mode))).toEqual(new Set(['M17']))
    expect(calls).toHaveLength(20 * M17_SCRIPT.length)
    expect(Date.parse(calls.at(-1)!.started)).toBeGreaterThan(now - 3_600_000)
  })

  it('sends the M17 link in link events when it changes', () => {
    const before = m17SnapshotAt(at(M17_RELINKING.from - 1))
    const after = m17SnapshotAt(at(M17_RELINKING.from + 1))
    const link = demoEvents(before, after).find((e) => e.name === 'link')
    expect(link?.data).toMatchObject({ m17_gateway: { action: 'relinking' }, ysf_gateway: null })
  })
})
