import { describe, expect, it, vi } from 'vitest'
import type { Call } from './feed.ts'
import {
  age,
  callBer,
  callDuration,
  callKeys,
  callLoss,
  callMode,
  callNote,
  callerHint,
  callRssi,
  callSource,
  clock,
  logClock,
  CLOCK_OPTIONS,
  MAX_EXTRA_SERVICES,
  HIDDEN_WHEN_OFF,
  OPTIONAL_SERVICES,
  rssiNotReported,
  seconds,
  serviceList,
} from './format.ts'

const T0 = Date.parse('2026-12-16T16:40:00.000Z')
const call = (over: Partial<Call>): Call => ({
  mode: 'DMR',
  source: 'rf',
  from: 'N0CALL',
  to: 'TG 91',
  started: '2026-12-16T16:40:00.000Z',
  state: 'end',
  ...over,
})

describe('format', () => {
  it('ages', () => {
    expect(age('2026-12-16T16:40:00.000Z', T0 + 500)).toBe('just now')
    expect(age('2026-12-16T16:40:00.000Z', T0 + 12_000)).toBe('12 s ago')
    expect(age('2026-12-16T16:40:00.000Z', T0 + 185_000)).toBe('3 min ago')
    expect(age('2026-12-16T16:40:00.000Z', T0 + 7_300_000)).toBe('2 h ago')
    expect(age('2026-12-16T16:40:00.000Z', T0 + 4 * 86_400_000)).toBe('4 d ago')
    expect(age('garbage', T0)).toBe('unknown')
  })

  it('durations, including a running call', () => {
    expect(seconds(4.24)).toBe('4.2 s')
    expect(seconds(65)).toBe('1:05')
    expect(callDuration(call({ duration_s: 5.1 }), T0)).toBe('5.1 s')
    expect(callDuration(call({ state: 'start' }), T0 + 3_000)).toBe('3.0 s')
    expect(callDuration(call({}), T0)).toBe('—')
  })

  it('call columns', () => {
    expect(callMode(call({ slot: 2 }))).toBe('DMR TS2')
    expect(callMode(call({ mode: 'YSF' }))).toBe('YSF')
    // One word for each source, everywhere (#130): never "Net".
    expect(callSource({ source: 'rf' })).toBe('RF')
    expect(callSource({ source: 'network' })).toBe('Network')
    expect(callRssi(call({ rssi_dbm: -55 }))).toBe('\u221255 dBm')
    expect(callRssi(call({}))).toBe('—')
    expect(callLoss(call({ loss_pct: 1.25 }))).toBe('1.3 %')
    expect(callLoss(call({}))).toBe('—')
    expect(callBer(call({ ber_pct: 0.4 }))).toBe('0.4 %')
    expect(callNote(call({ state: 'lost' }))).toBe('Lost')
    expect(callNote(call({ state: 'end' }))).toBeUndefined()
  })

  it('knows M17 calls never report RSSI (#275)', () => {
    expect(rssiNotReported(call({ mode: 'M17' }))).toBe(true)
    // Network calls have no RSSI in any mode; a reading, if one came, shows.
    expect(rssiNotReported(call({ mode: 'M17', source: 'network' }))).toBe(false)
    expect(rssiNotReported(call({ mode: 'M17', rssi_dbm: -70 }))).toBe(false)
    // Other modes' missing RSSI stays a plain gap.
    expect(rssiNotReported(call({}))).toBe(false)
  })

  it('lists m17-gateway as an optional service, hidden while off (#275)', () => {
    expect(OPTIONAL_SERVICES.has('m17-gateway')).toBe(true)
    expect(HIDDEN_WHEN_OFF.has('m17-gateway')).toBe(true)
    expect(serviceList({ services: { 'm17-gateway': 't1' } }).rows).toContainEqual(['m17-gateway', 'm17-gateway', 't1'])
  })
})

describe('callerHint (#184)', () => {
  it('says why a DMR caller has no name', () => {
    expect(callerHint(call({ from_id: 1, lookup: 'not_found' }))).toBe('Not in the RadioID.net database')
    expect(callerHint(call({ from_id: 1 }))).toMatch(/once the hotspot has downloaded/)
    expect(callerHint(call({ from_id: 1, lookup: 'found' }))).toBeUndefined()
    expect(callerHint(call({}))).toBeUndefined()
  })
})

describe('format hardening (#62)', () => {
  it('copes with a start time it cannot read', () => {
    expect(clock('garbage')).toBe('—')
    expect(callDuration(call({ state: 'start', started: 'garbage' }), T0)).toBe('active')
  })

  it('shows a dash for a negative or non-finite time', () => {
    expect(seconds(-5)).toBe('—')
    expect(seconds(Number.NaN)).toBe('—')
    expect(seconds(Number.POSITIVE_INFINITY)).toBe('—')
    expect(seconds(0)).toBe('0.0 s')
    expect(callDuration(call({ duration_s: -1 }), T0)).toBe('—')
  })

  it('finds no note for inherited names', () => {
    for (const state of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(callNote(call({ state }))).toBeUndefined()
    }
  })

  it('gives every call a unique key, even for identical calls', () => {
    const a = call({ slot: 2 })
    const keys = callKeys([a, { ...a }, call({ slot: 1 }), { ...a }])
    expect(new Set(keys).size).toBe(4)
    expect(keys[0]).toBe('2026-12-16T16:40:00.000Z|DMR|2|N0CALL')
    expect(keys[1]).toBe(`${keys[0]}|1`)
    expect(keys[3]).toBe(`${keys[0]}|2`)
  })

  it('lists known services first, then a capped, sorted list of others', () => {
    expect(serviceList(undefined)).toEqual({
      rows: [
        ['mmdvm-host', 'MMDVM-Host', undefined],
        ['dmr-gateway', 'DMRGateway', undefined],
        ['ysf-gateway', 'YSFGateway', undefined],
        ['mmdvm-display', 'Display', undefined],
        ['m17-gateway', 'm17-gateway', undefined],
        ['dstar-gateway', 'DStarGateway', undefined],
      ],
      hidden: 0,
    })
    const services: Record<string, string> = { 'ysf-gateway': 't0' }
    for (let i = 0; i < MAX_EXTRA_SERVICES + 5; i++) services[`svc-${String(i).padStart(2, '0')}`] = 't'
    const { rows, hidden } = serviceList({ services })
    expect(rows).toHaveLength(6 + MAX_EXTRA_SERVICES)
    expect(rows[2]).toEqual(['ysf-gateway', 'YSFGateway', 't0'])
    expect(rows[6]?.[0]).toBe('svc-00')
    expect(hidden).toBe(5)
  })

  it('reads services by own key only', () => {
    const services = JSON.parse('{"__proto__":"t1"}') as Record<string, string>
    const { rows } = serviceList({ services })
    expect(rows.map(([id]) => id)).toContain('__proto__')
    expect(rows.find(([id]) => id === 'mmdvm-host')?.[2]).toBeUndefined()
    const { rows: plain } = serviceList({ services: {} })
    expect(plain.map(([id]) => id)).not.toContain('constructor')
  })
})

describe('clock in UTC and log times (#28)', () => {
  it('shows UTC when asked, with milliseconds for log lines', () => {
    expect(clock('2026-12-19T15:04:05Z', false, true)).toBe('15:04:05')
    expect(logClock(Date.parse('2026-12-19T15:04:05.007Z'), false, true)).toBe('15:04:05.007')
    expect(logClock(Date.parse('2026-12-19T15:04:05.007Z'), true, true)).toMatch(/^3:04:05\.007\sPM$/i)
    expect(logClock(Number.NaN)).toBe('—')
  })
})

describe('clock (#154)', () => {
  it('shows a 12-hour clock when asked (#178)', () => {
    const iso = '2026-12-18T09:05:07Z'
    expect(clock(iso, true)).toBe(
      new Date(iso).toLocaleTimeString([], { ...CLOCK_OPTIONS, hour12: true, hour: 'numeric' }),
    )
    expect(clock(iso, true)).toMatch(/[AP]M/i)
    expect(clock('junk', true)).toBe('—')
  })

  it('shows the same text as toLocaleTimeString', () => {
    for (const iso of ['2026-12-18T00:00:00Z', '2026-12-18T09:05:07Z', '2026-12-18T23:59:59.900Z']) {
      expect(clock(iso)).toBe(new Date(iso).toLocaleTimeString([], CLOCK_OPTIONS))
    }
  })

  it('reuses one formatter instead of making one per call', () => {
    clock('2026-12-18T09:05:07Z')
    const made = vi.spyOn(Intl, 'DateTimeFormat')
    for (let i = 0; i < 10; i++) clock(`2026-12-18T09:05:0${i}Z`)
    expect(made).not.toHaveBeenCalled()
    made.mockRestore()
  })
})
