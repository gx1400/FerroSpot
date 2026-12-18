import { describe, expect, it } from 'vitest'
import { demoResponse } from './install.ts'
import { MODEM_DROPOUT, PERIOD_S, SCRIPT, YSF_REFLECTOR, snapshotAt } from './scenario.ts'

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
    expect(s.last_heard.length).toBe(SCRIPT.length)
    const starts = s.last_heard.map((c) => Date.parse(c.started))
    expect([...starts].sort((x, y) => y - x)).toEqual(starts)
    expect(s.last_heard.length).toBeLessThanOrEqual(20)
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

  it('drops the modem and recovers within each loop', () => {
    const down = snapshotAt(at(MODEM_DROPOUT.from + 1))
    expect(down.modem_open).toBe(false)
    expect(down.mode).toBe('error')
    expect(down.modem_problem).toMatch(/simulated/)

    const up = snapshotAt(at(MODEM_DROPOUT.to + 1))
    expect(up.modem_open).toBe(true)
    expect(up.modem_problem).toBeUndefined()
  })

  it('unlinks YSF for a while and relinks', () => {
    const states = Array.from({ length: PERIOD_S }, (_, s) => snapshotAt(at(s)).ysf_link)
    expect(states).toContain(undefined)
    expect(states).toContain(YSF_REFLECTOR)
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
    const status = (await demoResponse('GET', '/api/v1/status', at(5)).json()) as { connected: boolean }
    expect(status.connected).toBe(true)
    const https = (await demoResponse('GET', '/api/v1/https').json()) as { state: string }
    expect(https.state).toBe('off')
  })

  it('never pretends to save, and 404s everything else', () => {
    expect(demoResponse('PUT', '/api/v1/config').status).toBe(403)
    expect(demoResponse('PUT', '/api/v1/https/settings').status).toBe(403)
    expect(demoResponse('POST', '/api/v1/https/retry').status).toBe(403)
    expect(demoResponse('PUT', '/api/v1/https/dns-secret').status).toBe(403)
    expect(demoResponse('GET', '/api/v1/config').status).toBe(404)
    expect(demoResponse('DELETE', '/api/v1/health').status).toBe(404)
  })
})
