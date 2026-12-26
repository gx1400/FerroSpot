// The picker's list (#353): decoding the server's reply, matching a value as
// YSFGateway does, filtering and the cap.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ageDays, arrivedReflectors, decodeReflectors, filterEntries, findEntry, loadReflectors, MAX_PER_GROUP, resetReflectors, targetKey, type Reflectors } from './reflectors.ts'

const REPLY = {
  ysf: {
    state: 'ok',
    generated_at: '2026-12-18T03:00:00Z',
    modified: 1_766_000_000,
    entries: [
      ['32453', 'US-KCWide', 'Kansas City Wide'],
      ['42430', 'US-KCWIDE-CW', ''],
      ['27015', 'DE-Germany', 'Deutschland'],
      ['44444', 'US-A-very-long-reflector', 'Long'],
    ],
  },
  fcs: { state: 'ok', entries: [['FCS00290', 'Room 90'], ['FCS00100', 'Repeater']] },
}

const list = () => decodeReflectors(REPLY)

afterEach(() => {
  vi.unstubAllGlobals()
  resetReflectors()
})

describe('decodeReflectors', () => {
  it('reads both lists, with what each stores and shows', () => {
    const r = list()
    expect(r.ysfState).toBe('ok')
    expect(r.ysf[0]).toMatchObject({ group: 'ysf', value: 'US-KCWide', id: '32453', detail: 'Kansas City Wide' })
    // An FCS room: stored as the room, shown with its server.
    expect(r.fcs[0]).toMatchObject({ group: 'fcs', value: 'FCS00290', id: 'FCS002', detail: 'Room 90' })
    // GENERATED_AT wins over the file's time.
    expect(r.updated).toBe(Date.parse('2026-12-18T03:00:00Z'))
  })

  it('gives each entry its browse key and the region its name starts with (#424)', () => {
    const r = list()
    expect(r.ysf[0]).toMatchObject({ key: 'US-KCWIDE', region: 'US' })
    expect(r.ysf[3]!.key).toBe('US-A-VERY-LONG-R')
    expect(r.fcs[0]).toMatchObject({ key: 'FCS00290', region: undefined })
    // The stream's spelling of a name is the same target.
    expect(targetKey('us-kcwide ')).toBe('US-KCWIDE')
    expect(targetKey('FCS00290')).toBe('FCS00290')
  })

  it('falls back to the file time, then to nothing', () => {
    expect(decodeReflectors({ ysf: { ...REPLY.ysf, generated_at: null } }).updated).toBe(1_766_000_000_000)
    expect(decodeReflectors({ ysf: { ...REPLY.ysf, generated_at: 'soon', modified: null } }).updated).toBeUndefined()
  })

  it('leaves out what it cannot read', () => {
    const r = decodeReflectors({
      ysf: { state: 'unreadable', entries: [['1'], ['2', 'XX-Two'], [3, 'n', 'd'], 'row', ['4', 'US-Four', 'd', 'extra']] },
      fcs: { state: 'weird', entries: 'none' },
    })
    expect(r.ysfState).toBe('unreadable')
    expect(r.fcsState).toBe('missing')
    expect(r.ysf.map((e) => [e.value, e.detail])).toEqual([
      ['XX-Two', ''],
      ['US-Four', 'd'],
    ])
    expect(r.fcs).toEqual([])
    for (const v of [null, 'x', 7, {}]) {
      expect(decodeReflectors(v)).toMatchObject({ ysf: [], fcs: [], ysfState: 'missing', fcsState: 'missing' })
    }
  })
})

describe('findEntry', () => {
  it('matches a YSF name as YSFGateway does, an FCS room exactly', () => {
    const r = list()
    expect(findEntry(r, 'US-KCWide')?.id).toBe('32453')
    expect(findEntry(r, 'us-kcwide')?.id).toBe('32453')
    // Cut to 16 characters on both sides.
    expect(findEntry(r, 'US-A-very-long-rXYZ')?.id).toBe('44444')
    expect(findEntry(r, 'KCWide')).toBeUndefined()
    expect(findEntry(r, '32453')).toBeUndefined()
    expect(findEntry(r, 'FCS00290')?.detail).toBe('Room 90')
    expect(findEntry(r, 'FCS00299')).toBeUndefined()
    expect(findEntry(r, '')).toBeUndefined()
    expect(findEntry(undefined, 'US-KCWide')).toBeUndefined()
  })
})

describe('filterEntries', () => {
  it('searches name, ID and description, starts first', () => {
    const r = list()
    expect(filterEntries(r, 'kcwide').ysf.map((e) => e.value)).toEqual(['US-KCWide', 'US-KCWIDE-CW'])
    // By ID, and by description.
    expect(filterEntries(r, '2701').ysf.map((e) => e.value)).toEqual(['DE-Germany'])
    expect(filterEntries(r, 'deutsch').ysf.map((e) => e.value)).toEqual(['DE-Germany'])
    // A name that starts with it ranks before one that only contains it.
    const m = filterEntries(r, 'de')
    expect(m.ysf[0]!.value).toBe('DE-Germany')
    // FCS rooms by room, server or name.
    expect(filterEntries(r, 'fcs001').fcs.map((e) => e.value)).toEqual(['FCS00100'])
    expect(filterEntries(r, 'room 9').fcs.map((e) => e.value)).toEqual(['FCS00290'])
    expect(filterEntries(r, '  ROOM 90 ').total).toBe(1)
    expect(filterEntries(r, 'nowhere')).toEqual({ ysf: [], fcs: [], total: 0, capped: false })
  })

  it('draws at most a cap per group and says how many there are', () => {
    const many: Reflectors = decodeReflectors({
      ysf: { state: 'ok', entries: Array.from({ length: 1000 }, (_, i) => [String(i).padStart(5, '0'), `US-R${i}`, 'Place']) },
      fcs: { state: 'ok', entries: Array.from({ length: 3001 }, (_, i) => [`FCS${String(i).padStart(5, '0')}`, `Room ${i}`]) },
    })
    const all = filterEntries(many, '')
    expect(all.ysf).toHaveLength(MAX_PER_GROUP)
    expect(all.fcs).toHaveLength(MAX_PER_GROUP)
    expect(all).toMatchObject({ total: 4001, capped: true })
    const some = filterEntries(many, 'us-r99')
    expect(some).toMatchObject({ total: 11, capped: false })
    expect(filterEntries(many, 'room', 5)).toMatchObject({ total: 3001, capped: true })
    // Quick on a slow phone: one keystroke over 4,000 entries.
    const t0 = performance.now()
    for (const q of ['f', 'fc', 'fcs', 'fcs0', 'fcs00', 'fcs002']) filterEntries(many, q)
    expect(performance.now() - t0).toBeLessThan(250)
  })
})

describe('ageDays', () => {
  it('counts whole days, unknown without a time', () => {
    const r = list()
    expect(ageDays(r, Date.parse('2026-12-18T03:00:00Z'))).toBe(0)
    expect(ageDays(r, Date.parse('2026-12-20T04:00:00Z'))).toBe(2)
    expect(ageDays(r, 0)).toBe(0)
    expect(ageDays({ ...r, updated: undefined }, 0)).toBeUndefined()
  })
})

describe('loadReflectors', () => {
  it('asks once, and again after a failure or when forced', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 500 }))
      .mockImplementation(async () => new Response(JSON.stringify(REPLY), { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(loadReflectors()).rejects.toThrow('ran into a problem')
    const a = await loadReflectors()
    const b = await loadReflectors()
    expect(a).toBe(b)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/v1/hostfiles/ysf-reflectors')
    await loadReflectors(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('keeps the list that arrived, and when, for a picker drawn later (#571)', async () => {
    resetReflectors()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(REPLY), { headers: { 'Content-Type': 'application/json' } })))
    expect(arrivedReflectors()).toBeUndefined()
    const asked = loadReflectors()
    // Asked for, not arrived yet.
    expect(arrivedReflectors()).toBeUndefined()
    const list = await asked
    expect(arrivedReflectors()).toEqual({ list, at: expect.any(Number) })
    resetReflectors()
    expect(arrivedReflectors()).toBeUndefined()
  })
})
