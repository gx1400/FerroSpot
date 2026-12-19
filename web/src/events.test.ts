import { describe, expect, it } from 'vitest'
import { MAX_CALLS } from './decode.ts'
import { applyEvent, isStatusEvent, sameCall } from './events.ts'

const CALL = { mode: 'DMR', slot: 2, from: 'N0CALL', to: 'TG 91', started: 'T1', state: 'start' }
const STATUS = { connected: true, services: {}, last_heard: [] as unknown[] }

describe('sameCall', () => {
  it('matches mode, slot, start and caller only', () => {
    expect(sameCall(CALL, { ...CALL, state: 'end', to: 'TG 9' })).toBe(true)
    for (const k of ['mode', 'slot', 'started', 'from'] as const) {
      expect(sameCall(CALL, { ...CALL, [k]: 'other' })).toBe(false)
    }
    expect(sameCall(CALL, null)).toBe(false)
    expect(sameCall([], CALL)).toBe(false)
  })
})

describe('applyEvent', () => {
  it('puts a new call in front and replaces its older copy', () => {
    const a = applyEvent(STATUS, 'call', { action: 'start', call: CALL })
    expect(a.last_heard).toEqual([CALL])
    const other = { ...CALL, from: 'K1ABC', started: 'T2' }
    const b = applyEvent(a, 'call', { action: 'start', call: other })
    const ended = { ...CALL, state: 'end', duration_s: 3 }
    const c = applyEvent(b, 'call', { action: 'end', call: ended })
    expect(c.last_heard).toEqual([other, ended])
    expect(b.last_heard).toEqual([other, CALL])
  })

  it('keeps at most as many calls as the server', () => {
    let s = { ...STATUS, last_heard: undefined as unknown }
    for (let i = 0; i < MAX_CALLS + 3; i++) {
      s = applyEvent(s, 'call', { action: 'end', call: { ...CALL, started: `T${i}` } }) as typeof s
    }
    const list = s.last_heard as { started: string }[]
    expect(list).toHaveLength(MAX_CALLS)
    expect(list[0]?.started).toBe(`T${MAX_CALLS + 2}`)
  })

  it('merges modem and link fields, a null removing one', () => {
    const s = applyEvent({ ...STATUS, mode: 'YSF', radio: { x: 1 } }, 'modem', {
      mode: 'DMR',
      radio: null,
      modem_open: true,
    })
    expect(s).toEqual({ ...STATUS, mode: 'DMR', modem_open: true })
    expect(applyEvent(s, 'link', { ysf_link: 'FCS00290' }).ysf_link).toBe('FCS00290')
  })

  it('takes the broker connection from health', () => {
    expect(applyEvent(STATUS, 'health', { broker_connected: true })).toBe(STATUS)
    expect(applyEvent(STATUS, 'health', { broker_connected: false }).connected).toBe(false)
  })

  it('takes the last-seen times from service, if any', () => {
    const seen = { 'mmdvm-host': '2026-12-19T10:00:00Z' }
    expect(applyEvent(STATUS, 'service', { run: [], last_seen: seen }).services).toBe(seen)
    expect(applyEvent(STATUS, 'service', { run: [] })).toBe(STATUS)
  })

  it('leaves the status alone for other events', () => {
    for (const name of ['config', 'apply', 'log', 'heartbeat', 'snapshot']) {
      expect(isStatusEvent(name)).toBe(false)
      expect(applyEvent(STATUS, name, { anything: 1 })).toBe(STATUS)
    }
  })

  it('rejects data of the wrong shape', () => {
    expect(() => applyEvent(STATUS, 'call', 'x')).toThrow(TypeError)
    expect(() => applyEvent(STATUS, 'call', { action: 'start' })).toThrow(/call/)
    expect(() => applyEvent(STATUS, 'health', { status: 'ok' })).toThrow(/broker_connected/)
  })
})
