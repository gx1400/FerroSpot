// The simple view's display rules (#36): which call the hero shows, the
// stats that were measured, and which calls go to Recent.
import { describe, expect, it } from 'vitest'
import { makeCall } from '../activity/test-feed.ts'
import type { Call } from '../feed.ts'
import { heroStats, MAX_RECENT, simpleView } from './model.ts'

const NOW = Date.parse('2026-12-19T10:00:00Z')
const call = (secondsAgo: number, over: Partial<Call> = {}) => makeCall(secondsAgo, over, NOW)
const active = (over: Partial<Call> = {}) => call(7, { state: 'start', duration_s: undefined, ...over })

describe('simpleView', () => {
  it('is loading before the first snapshot and empty when nothing was heard', () => {
    expect(simpleView(undefined, 1.5)).toEqual({ hero: { state: 'loading' }, recent: [] })
    expect(simpleView([], 1.5)).toEqual({ hero: { state: 'empty' }, recent: [] })
  })

  it('puts the call on air in the hero, even when a newer entry is listed first', () => {
    const onAir = active({ from: 'AB0SIM' })
    const calls = [call(2, { from: 'K0NEW' }), onAir, call(60, { from: 'K0OLD' })]
    const view = simpleView(calls, 1.5)
    expect(view.hero).toEqual({ state: 'active', call: onAir })
    expect(view.recent.map((c) => c.from)).toEqual(['K0NEW', 'K0OLD'])
  })

  it('shows the last caller while idle and leaves that call out of Recent', () => {
    const last = call(20, { from: 'N0CALL' })
    const view = simpleView([last, call(90, { from: 'K0DEMO' })], 1.5)
    expect(view.hero).toEqual({ state: 'idle', call: last })
    expect(view.recent.map((c) => c.from)).toEqual(['K0DEMO'])
  })

  it('hides short key-ups by the Activity setting, and shows them when it is off', () => {
    const calls = [call(5), call(30, { from: 'K0KERCH', duration_s: 0.4 }), call(60, { from: 'K0LATE', duration_s: 0.4, late_entry: true })]
    expect(simpleView(calls, 1.5).recent.map((c) => c.from)).toEqual(['K0LATE'])
    expect(simpleView(calls, 0).recent.map((c) => c.from)).toEqual(['K0KERCH', 'K0LATE'])
  })

  it('caps the rows', () => {
    const calls = Array.from({ length: 40 }, (_, i) => call(10 + i))
    expect(simpleView(calls, 1.5).recent).toHaveLength(MAX_RECENT)
    expect(simpleView(calls, 1.5, 3).recent).toHaveLength(3)
  })
})

describe('heroStats', () => {
  const ids = (c: Call, live = true) => heroStats(c, NOW, live).map((s) => [s.id, s.label, s.value])

  it('lists on air, RSSI and BER for an RF call', () => {
    expect(ids(active({ rssi_dbm: -63, ber_pct: 0.4 }))).toEqual([
      ['on-air', 'On air', '7.0 s'],
      ['rssi', 'RSSI', '\u221263 dBm'],
      ['ber', 'BER', '0.4 %'],
    ])
  })

  it('lists on air and packet loss for a network call, never RSSI or BER', () => {
    const c = active({ source: 'network', loss_pct: 0.2, ber_pct: 0, rssi_dbm: -70 })
    expect(ids(c)).toEqual([
      ['on-air', 'On air', '7.0 s'],
      ['loss', 'Packet loss', '0.2 %'],
    ])
  })

  it('leaves out a stat that was not measured instead of showing a dash (#178)', () => {
    expect(ids(active({ mode: 'M17', slot: undefined, ber_pct: 0.1 })).map(([id]) => id)).toEqual(['on-air', 'ber'])
    expect(ids(active()).map(([id]) => id)).toEqual(['on-air'])
    expect(ids(active({ source: 'network' })).map(([id]) => id)).toEqual(['on-air'])
    expect(JSON.stringify(ids(active()))).not.toContain('—')
  })

  it('stops the timer once the stream is not open', () => {
    expect(ids(active({ rssi_dbm: -63 }), false)[0]).toEqual(['on-air', 'On air', 'Was on air when contact was lost'])
  })
})
