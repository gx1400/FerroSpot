import { describe, expect, it } from 'vitest'
import { MAX_CALLS } from './decode.ts'
import { applyEvent, isStatusEvent, sameCall } from './events.ts'
import type { Call, Snapshot } from './feed.ts'

const CALL: Call = { mode: 'DMR', slot: 2, from: 'N0CALL', to: 'TG 91', started: 'T1', state: 'start', source: 'rf' }
const STATUS: Snapshot = { connected: true, services: {}, last_heard: [] }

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
    // The calls that didn't change keep their identity.
    expect(c.last_heard[0]).toBe(b.last_heard[0])
  })

  it("checks the call's radio id, absent from an older server (#181)", () => {
    const radio_id = '0DEM0RAD10000000000000000Z'
    expect(applyEvent(STATUS, 'call', { action: 'start', call: CALL, radio_id }).last_heard).toEqual([CALL])
    expect(() => applyEvent(STATUS, 'call', { action: 'start', call: CALL, radio_id: 'local' })).toThrow(
      'call.radio_id: expected a radio id',
    )
  })

  it('keeps at most as many calls as the server', () => {
    let s = STATUS
    for (let i = 0; i < MAX_CALLS + 3; i++) {
      s = applyEvent(s, 'call', { action: 'end', call: { ...CALL, started: `T${i}` } })
    }
    expect(s.last_heard).toHaveLength(MAX_CALLS)
    expect(s.last_heard[0]?.started).toBe(`T${MAX_CALLS + 2}`)
  })

  it('checks a call as the snapshot decoder does: text from the air is cleaned', () => {
    const s = applyEvent(STATUS, 'call', { action: 'start', call: { ...CALL, from: 'N0\u001bCALL', extra: 1 } })
    expect(s.last_heard[0]).toEqual(CALL)
  })

  it('merges modem and link fields, a null removing one, other fields ignored', () => {
    const before: Snapshot = { ...STATUS, mode: 'YSF', radio: { tx_hz: 1 } as unknown as Snapshot['radio'] }
    const s = applyEvent(before, 'modem', {
      mode: 'DMR',
      radio: null,
      modem_open: true,
      connected: false,
      last_heard: 'not for a modem event',
    })
    expect(s).toEqual({ ...STATUS, mode: 'DMR', modem_open: true })
    expect(applyEvent(s, 'link', { ysf_link: 'FCS00290', mode: 'YSF' })).toEqual({ ...s, ysf_link: 'FCS00290' })
  })

  it('takes the CW ID hold-off and cut from a modem event (#485)', () => {
    const s = applyEvent(STATUS, 'modem', { id_holdoff: true, id_cut: false })
    expect(s).toEqual({ ...STATUS, id_holdoff: true, id_cut: false })
    expect(() => applyEvent(STATUS, 'modem', { id_cut: 'yes' })).toThrow()
  })

  it('takes m17-gateway\'s link from link events, null meaning none (#275)', () => {
    const m17 = { action: 'linking', reason: 'established', reflector: 'M17-M17', module: 'C', since: 't' }
    const linked = applyEvent(STATUS, 'link', { ysf_link: null, dmr_networks: null, ysf_gateway: null, m17_gateway: m17 })
    expect(linked).toEqual({ ...STATUS, m17_gateway: m17 })
    expect(applyEvent(linked, 'link', { m17_gateway: null })).toEqual(STATUS)
    expect(() => applyEvent(STATUS, 'link', { m17_gateway: { since: 't' } })).toThrow('m17_gateway.action')
  })

  it('takes the D-Star links from a link event (decision 79)', () => {
    const link = { reflector: 'XRF757 C', protocol: 'dextra', linked: true, outgoing: true }
    const s = applyEvent(STATUS, 'link', { dstar_links: [link] })
    expect(s.dstar_links).toEqual([link])
    expect(applyEvent(s, 'link', { dstar_links: null })).toEqual(STATUS)
  })

  it('takes DStarGateway\'s report from a link event, null removing it (#634)', () => {
    const ro = { ref_hosts: 0, dplus_reply: 'OKRO' }
    const s = applyEvent(STATUS, 'link', { dstar_gateway: ro })
    expect(s).toEqual({ ...STATUS, dstar_gateway: ro })
    const rw = { ref_hosts: 12, dplus_reply: 'OKRW' }
    expect(applyEvent(s, 'link', { dstar_gateway: rw })).toEqual({ ...STATUS, dstar_gateway: rw })
    expect(applyEvent(s, 'link', { dstar_gateway: null })).toEqual(STATUS)
    expect(() => applyEvent(STATUS, 'link', { dstar_gateway: { ref_hosts: -1 } })).toThrow()
  })

  it('takes the ignored D-Star header from a modem event, null clearing it (#633)', () => {
    const ignored = { kind: 'wrong_repeater', call: 'NZ0P', rpt1: 'NZ0P  B ', at: '2026-12-22T10:00:00Z' }
    const s = applyEvent(STATUS, 'modem', { dstar_ignored: ignored })
    expect(s.dstar_ignored).toEqual(ignored)
    expect(applyEvent(s, 'modem', { dstar_ignored: null })).toEqual(STATUS)
  })

  it('takes the broker connection from health', () => {
    expect(applyEvent(STATUS, 'health', { broker_connected: true })).toBe(STATUS)
    expect(applyEvent(STATUS, 'health', { broker_connected: false }).connected).toBe(false)
  })

  it('takes the checked last-seen times from service, if any', () => {
    const seen = { 'mmdvm-host': '2026-12-19T10:00:00Z' }
    expect(applyEvent(STATUS, 'service', { run: [], last_seen: seen }).services).toEqual(seen)
    expect(applyEvent(STATUS, 'service', { run: [] })).toBe(STATUS)
    expect(() => applyEvent(STATUS, 'service', { last_seen: { 'mmdvm-host': 5 } })).toThrow()
  })

  it('leaves the status alone for other events', () => {
    for (const name of ['config', 'apply', 'log', 'heartbeat', 'snapshot']) {
      expect(isStatusEvent(name)).toBe(false)
      expect(applyEvent(STATUS, name, { anything: 1 })).toBe(STATUS)
    }
  })

  it('rejects data that fails the decoders', () => {
    expect(() => applyEvent(STATUS, 'call', 'x')).toThrow(TypeError)
    expect(() => applyEvent(STATUS, 'call', { action: 'start' })).toThrow(/call/)
    expect(() => applyEvent(STATUS, 'call', { call: { ...CALL, from: 42 } })).toThrow()
    expect(() => applyEvent(STATUS, 'modem', { modem_open: 'yes' })).toThrow()
    expect(() => applyEvent(STATUS, 'health', { status: 'ok' })).toThrow(/broker_connected/)
  })
})
