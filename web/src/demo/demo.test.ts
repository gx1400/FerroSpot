import { describe, expect, it } from 'vitest'
import { decodeServices } from '../decode.ts'
import { demoResponse } from './install.ts'
import { DMR_NETWORK, HISTORY, MODEM_DROPOUT, PERIOD_S, SCRIPT, YSF_REFLECTOR, snapshotAt } from './scenario.ts'

const LOOP = PERIOD_S * 1000
// Start of some loop, well after the epoch.
const T0 = Math.ceil(Date.UTC(2026, 11, 17) / LOOP) * LOOP
const at = (s: number) => T0 + s * 1000

describe('demo scenario', () => {
  it('is deterministic and repeats every period', () => {
    expect(snapshotAt(at(42))).toEqual(snapshotAt(at(42)))
    const a = snapshotAt(at(42))
    const b = snapshotAt(at(42 + PERIOD_S))
    expect(b.mode).toBe(a.mode)
    expect(b.ysf_link).toBe(a.ysf_link)
    expect(b.last_heard.map((c) => c.from)).toEqual(a.last_heard.map((c) => c.from))
  })

  it('has a full, newest-first history from the first second of a loop', () => {
    const s = snapshotAt(at(0))
    // As many calls as the server keeps, like a hotspot that has been on a while.
    expect(s.last_heard.length).toBe(HISTORY)
    const starts = s.last_heard.map((c) => Date.parse(c.started))
    expect([...starts].sort((x, y) => y - x)).toEqual(starts)
    expect(snapshotAt(at(PERIOD_S - 1)).last_heard.length).toBe(HISTORY)
  })

  it('shows an active call with its mode, then the ended call', () => {
    const first = SCRIPT[0]!
    const live = snapshotAt(at(first.at + 1))
    expect(live.mode).toBe(first.mode)
    expect(live.last_heard[0]).toMatchObject({ from: first.from, state: 'start' })
    expect(live.last_heard[0]!.duration_s).toBeUndefined()

    const done = snapshotAt(at(first.at + first.dur + 1))
    expect(done.last_heard[0]).toMatchObject({ from: first.from, state: 'end', duration_s: first.dur })
  })

  it('has kerchunks, a late entry and a YSF station with and without a suffix (#178)', () => {
    const calls = snapshotAt(at(PERIOD_S - 1)).last_heard
    expect(calls.filter((c) => (c.duration_s ?? 99) < 1.5).length).toBeGreaterThanOrEqual(2)
    expect(calls.find((c) => c.late_entry)).toMatchObject({ from: 'AB0SIM', state: 'end' })
    expect(calls.filter((c) => !c.late_entry).every((c) => !('late_entry' in c))).toBe(true)
    const ysf = new Set(calls.filter((c) => c.mode === 'YSF').map((c) => `${c.from} ${c.source}`))
    expect(ysf).toContain('KC0DEMO-ANN rf')
    expect(ysf).toContain('KC0DEMO network')
  })

  it('drops the modem and recovers within each loop', () => {
    const down = snapshotAt(at(MODEM_DROPOUT.from + 1))
    expect(down.modem_open).toBe(false)
    expect(down.mode).toBe('error')
    expect(down.modem_problem).toMatch(/simulated/)

    const up = snapshotAt(at(MODEM_DROPOUT.to + 1))
    expect(up.modem_open).toBe(true)
    expect(up.modem_problem).toBeUndefined()
  })

  it('is logged in to its DMR network (#193)', () => {
    expect(snapshotAt(at(10)).dmr_networks?.[DMR_NETWORK]).toMatchObject({ action: 'linking', state: 'logged_in' })
  })

  it('unlinks YSF for a while and relinks', () => {
    const states = Array.from({ length: PERIOD_S }, (_, s) => snapshotAt(at(s)).ysf_link)
    expect(states).toContain(undefined)
    expect(states).toContain(YSF_REFLECTOR)
    const links = Array.from({ length: PERIOD_S }, (_, s) => snapshotAt(at(s)).ysf_gateway)
    expect(links).toContainEqual(expect.objectContaining({ action: 'unlinked', reason: 'timer' }))
    expect(links).toContainEqual(expect.objectContaining({ action: 'linking', reason: 'established', reflector: YSF_REFLECTOR }))
    // The link's age: since the loop began, or since it came back.
    expect(snapshotAt(at(10)).ysf_gateway?.since).toBe(new Date(at(0)).toISOString())
    expect(snapshotAt(at(PERIOD_S - 5)).ysf_gateway?.since).not.toBe(new Date(at(0)).toISOString())
  })

  it('has the Radio card facts and faults the modes while the modem is gone (#38)', () => {
    const s = snapshotAt(at(10))
    expect(s.radio?.duplex).toBe(true)
    expect(s.modem?.firmware).toMatch(/14\.7456MHz/)
    expect(s.station?.dmr?.networks[0]?.name).toBe(DMR_NETWORK)
    expect(s.modes?.DMR).toEqual({ enabled: true, supported: true })
    expect(snapshotAt(at(MODEM_DROPOUT.from + 1)).modes?.DMR?.fault).toBe('modem_closed')
  })

  it('reports every service as recently seen', () => {
    const s = snapshotAt(at(10))
    for (const seen of Object.values(s.services)) {
      expect(at(10) - Date.parse(seen)).toBeLessThan(10_000)
    }
  })
})

describe('demo API', () => {
  it('answers the endpoints the UI reads', async () => {
    expect(await demoResponse('GET', '/api/v1/health').json()).toEqual({ status: 'ok', version: 'demo' })
    expect(await demoResponse('GET', '/api/v1/config/status').json()).toEqual({ present: true, valid: true })
    // The fake passes the same decoder as the real reply.
    const services = decodeServices(await demoResponse('GET', '/api/v1/services').json())
    expect(services.services.map((s) => s.state)).toEqual(['running', 'running', 'running', 'running', 'off'])
    // No display fitted (#217): off, with no uptime to report.
    expect(services.services.at(-1)).toEqual({ name: 'mmdvm-display', state: 'off' })
    const status = (await demoResponse('GET', '/api/v1/status', at(5)).json()) as { connected: boolean }
    expect(status.connected).toBe(true)
  })

  it('never pretends to save, and 404s everything else', () => {
    expect(demoResponse('PUT', '/api/v1/config').status).toBe(403)
    expect(demoResponse('GET', '/api/v1/config').status).toBe(404)
    expect(demoResponse('DELETE', '/api/v1/health').status).toBe(404)
  })
})
