import { describe, expect, it } from 'vitest'
import type { Call } from '../feed.ts'
import { heartbeat } from './heartbeat.ts'

const NOW = Date.parse('2026-12-17T12:00:00.000Z')

/** A call that started `min` minutes (and `s` seconds) before NOW. */
const call = (mode: string, min: number, s = 0): Call => ({
  mode,
  source: 'rf',
  from: 'N0CALL',
  to: 'TG 91',
  started: new Date(NOW - min * 60_000 - s * 1000).toISOString(),
  state: 'end',
})

describe('heartbeat', () => {
  it('has 60 empty one-minute slots when quiet', () => {
    const hb = heartbeat([], NOW)
    expect(hb.slots).toHaveLength(60)
    expect(hb.slots.every((s) => s === null)).toBe(true)
    expect(hb.total).toBe(0)
    expect(hb.summary).toBe('No calls in the last hour')
  })

  it('puts each call in its minute, newest at the end', () => {
    const hb = heartbeat([call('DMR', 0, 10), call('YSF', 5), call('DMR', 59, 30)], NOW)
    expect(hb.slots[59]).toBe('DMR')
    expect(hb.slots[54]).toBe('YSF')
    expect(hb.slots[0]).toBe('DMR')
    expect(hb.slots.filter(Boolean)).toHaveLength(3)
  })

  it('skips calls older than the window, in the future or with a bad time', () => {
    const bad = { ...call('DMR', 1), started: 'nope' }
    const hb = heartbeat([call('DMR', 60), call('DMR', -1), bad], NOW)
    expect(hb.total).toBe(0)
  })

  it('colours a minute by its most frequent mode, the newest call winning a tie', () => {
    // Newest first, as in the snapshot.
    const tie = heartbeat([call('YSF', 3, 5), call('DMR', 3, 40)], NOW)
    expect(tie.slots[56]).toBe('YSF')
    const most = heartbeat([call('YSF', 3, 5), call('DMR', 3, 20), call('DMR', 3, 40)], NOW)
    expect(most.slots[56]).toBe('DMR')
  })

  it('summarises the hour for screen readers, most used mode first', () => {
    const calls = [
      ...Array.from({ length: 9 }, (_, i) => call('DMR', i * 2)),
      ...Array.from({ length: 3 }, (_, i) => call('YSF', i * 2 + 1)),
    ]
    const hb = heartbeat(calls, NOW)
    expect(hb.summary).toBe('12 calls in the last hour, 9 DMR, 3 YSF')
    expect(hb.byMode).toEqual([
      ['DMR', 9],
      ['YSF', 3],
    ])
    expect(heartbeat([call('M17', 1)], NOW).summary).toBe('1 call in the last hour, 1 M17')
    expect(heartbeat([call('YSF', 1), call('DMR', 2)], NOW).byMode.map(([m]) => m)).toEqual(['DMR', 'YSF'])
  })

  it('supports other window lengths', () => {
    const hb = heartbeat([call('DMR', 2)], NOW, 10)
    expect(hb.slots).toHaveLength(10)
    expect(hb.summary).toBe('1 call in the last 10 minutes, 1 DMR')
  })

  it('dims minutes that had only kerchunks and still counts them (#178)', () => {
    const short = (c: Call) => (c.duration_s ?? 99) < 1.5
    const k = (min: number) => ({ ...call('DMR', min), duration_s: 0.3 })
    const hb = heartbeat([k(0), { ...call('DMR', 0, 20), duration_s: 5 }, k(3), k(3)], NOW, 60, short)
    expect(hb.slots[59]).toBe('DMR')
    expect(hb.dim[59]).toBe(false)
    expect(hb.dim[56]).toBe(true)
    expect(hb.dim[0]).toBe(false)
    expect(hb.total).toBe(4)
    expect(hb.short).toBe(3)
    expect(hb.summary).toBe('4 calls in the last hour, 4 DMR (3 short key-ups)')
    expect(heartbeat([k(1)], NOW, 60, short).summary).toBe('1 call in the last hour, 1 DMR (1 short key-up)')
    expect(heartbeat([k(1)], NOW).dim[58]).toBe(false)
  })
})

describe('heartbeat, with only the latest calls known (#383)', () => {
  // 50 calls, one every 23 s: what a busy reflector leaves in the server's
  // last 50, reaching back 18 min 47 s, i.e. into the 19th minute.
  const busy = Array.from({ length: 50 }, (_, i) => call(i % 5 === 0 ? 'YSF' : 'DMR', 0, i * 23))
  const knownSince = Date.parse(busy.at(-1)!.started)

  it('says how many minutes it knows, and marks the earlier ones not known', () => {
    const hb = heartbeat(busy, NOW, 60, () => false, knownSince)
    expect(hb.unknown).toBe(41)
    expect(hb.summary).toBe('50 calls in the last 19 minutes, 40 DMR, 10 YSF; earlier minutes not known')
    expect(hb.slots.slice(0, 41).every((s) => s === null)).toBe(true)
    expect(hb.slots[41]).not.toBeNull()
    expect(hb.total).toBe(50)
  })

  it('leaves out calls before the minute it knows from (a gap after a reconnect)', () => {
    const old = call('M17', 50)
    const hb = heartbeat([...busy, old], NOW, 60, () => false, knownSince)
    expect(hb.total).toBe(50)
    expect(hb.byMode.map(([m]) => m)).toEqual(['DMR', 'YSF'])
    expect(hb.slots[9]).toBeNull()
  })

  it('keeps the counts of short key-ups and the window length in the partial summary', () => {
    const short = (c: Call) => c.mode === 'YSF'
    expect(heartbeat(busy, NOW, 60, short, knownSince).summary).toBe(
      '50 calls in the last 19 minutes, 40 DMR, 10 YSF (10 short key-ups); earlier minutes not known',
    )
    const hb = heartbeat([call('DMR', 1)], NOW, 10, () => false, NOW - 2 * 60_000)
    expect(hb.unknown).toBe(7)
    expect(hb.summary).toBe('1 call in the last 3 minutes, 1 DMR; earlier minutes not known')
  })

  it('knows at least the current minute, even from a hotspot clock ahead', () => {
    const hb = heartbeat([call('DMR', 0)], NOW, 60, () => false, NOW + 5 * 60_000)
    expect(hb.unknown).toBe(59)
    expect(hb.summary).toBe('1 call in the last minute, 1 DMR; earlier minutes not known')
  })

  it('reads as before once the known calls reach back past the window', () => {
    const plain = heartbeat(busy, NOW)
    expect(plain.unknown).toBe(0)
    expect(plain.summary).toBe('50 calls in the last hour, 40 DMR, 10 YSF')
    for (const since of [NOW - 60 * 60_000, NOW - 59 * 60_000 - 30_000, -Infinity]) {
      expect(heartbeat(busy, NOW, 60, () => false, since)).toEqual(plain)
    }
  })
})

describe('heartbeat, with the server minute counters (#130)', () => {
  const busy = Array.from({ length: 50 }, (_, i) => call(i % 5 === 0 ? 'YSF' : 'DMR', 0, i * 23))
  const knownSince = Date.parse(busy.at(-1)!.started)
  /** A counter for the minute `min` minutes before NOW. */
  const minute = (min: number, modes: Record<string, number>) => ({ t: NOW - min * 60_000, modes })

  it('fills the minutes before the calls from the counters: the whole hour is known', () => {
    const counts = { at: NOW, minutes: [minute(45, { M17: 2 }), minute(30, { DMR: 1, YSF: 3 })] }
    const hb = heartbeat(busy, NOW, 60, () => false, knownSince, counts)
    expect(hb.unknown).toBe(0)
    expect(hb.slots[14]).toBe('M17')
    expect(hb.stacks[29]).toEqual([
      ['YSF', 3],
      ['DMR', 1],
    ])
    expect(hb.total).toBe(56)
    expect(hb.summary).toBe('56 calls in the last hour, 41 DMR, 13 YSF, 2 M17')
  })

  it('takes, per mode, the larger of the calls and the counter, so nothing counts twice', () => {
    const calls = [call('DMR', 2), call('DMR', 2, 10), call('YSF', 2, 20)]
    const counts = { at: NOW, minutes: [minute(2, { DMR: 1, YSF: 2 }), minute(70, { DMR: 9 }), minute(-1, { DMR: 9 })] }
    const hb = heartbeat(calls, NOW, 60, () => false, -Infinity, counts)
    expect(hb.stacks[57]).toEqual([
      ['DMR', 2],
      ['YSF', 2],
    ])
    // Counters outside the window (older, or from a clock ahead) are left out.
    expect(hb.total).toBe(4)
    expect(hb.peak).toBe(4)
  })

  it('stacks every mode of a minute, the most heard first, and finds the busiest minute', () => {
    const hb = heartbeat([call('YSF', 1), call('DMR', 1, 5), call('YSF', 1, 9), call('DMR', 3)], NOW)
    expect(hb.stacks[58]).toEqual([
      ['YSF', 2],
      ['DMR', 1],
    ])
    expect(hb.stacks[56]).toEqual([['DMR', 1]])
    expect(hb.stacks[0]).toEqual([])
    expect(hb.peak).toBe(3)
    expect(heartbeat([], NOW).peak).toBe(0)
  })

  it('does not dim a minute the counter adds calls to, only one with nothing but key-ups', () => {
    const short = () => true
    const counts = { at: NOW, minutes: [minute(4, { DMR: 3 }), minute(5, { DMR: 1 })] }
    const hb = heartbeat([call('DMR', 4), call('DMR', 5)], NOW, 60, short, -Infinity, counts)
    expect(hb.dim[55]).toBe(false)
    expect(hb.dim[54]).toBe(true)
  })

  it('keeps minutes after the counters arrived not known, if the calls start later still', () => {
    const counts = { at: knownSince - 60_000, minutes: [minute(45, { M17: 2 })] }
    const hb = heartbeat(busy, NOW, 60, () => false, knownSince, counts)
    expect(hb.unknown).toBe(41)
    expect(hb.slots[14]).toBeNull()
    expect(hb.total).toBe(50)
  })
})
