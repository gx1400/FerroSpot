// The D-Star reflector list (#723): decoding the server's reply and loading it once.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DSTAR_REFLECTORS_PATH, decodeDstarList, loadDstarList, resetDstarList } from './dstarList.ts'

const REPLY = {
  state: 'ok',
  generated_at: '2026-12-19T03:00:00Z',
  modified: 1_766_113_200,
  entries: [
    ['XRF757', 'XRF757 Spain', 'ES', 'About it', [['A', 'ENG'], ['C', ''], ['c', 'lower'], ['AB', 'two'], [1], 'x']],
    ['DCS001', 'DCS001', '', '', []],
    ['XRF012'],
    ['', 'no name'],
    [7, 'not text'],
    'junk',
  ],
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetDstarList()
})

describe('decodeDstarList', () => {
  it('reads each reflector with its modules and drops what it does not know', () => {
    expect(decodeDstarList(REPLY)).toEqual({
      state: 'ok',
      updated: Date.parse('2026-12-19T03:00:00Z'),
      reflectors: [
        { name: 'XRF757', title: 'XRF757 Spain', country: 'ES', description: 'About it', modules: [{ letter: 'A', name: 'ENG' }, { letter: 'C', name: '' }] },
        { name: 'DCS001', title: 'DCS001', country: '', description: '', modules: [] },
        { name: 'XRF012', title: '', country: '', description: '', modules: [] },
      ],
    })
  })

  it('takes the age from the file when the list does not say when it was made', () => {
    expect(decodeDstarList({ ...REPLY, generated_at: null }).updated).toBe(1_766_113_200_000)
    expect(decodeDstarList({ state: 'ok', entries: [] })).toEqual({ state: 'ok', reflectors: [] })
  })

  it('keeps the file states and reads anything else as missing', () => {
    expect(decodeDstarList({ state: 'unreadable', entries: [] }).state).toBe('unreadable')
    expect(decodeDstarList({ state: 'missing' })).toEqual({ state: 'missing', reflectors: [] })
    expect(decodeDstarList({ state: 'other', entries: 'x' })).toEqual({ state: 'missing', reflectors: [] })
    expect(decodeDstarList(null)).toEqual({ state: 'missing', reflectors: [] })
  })
})

describe('loadDstarList', () => {
  it('asks once, and again after a failure or when forced', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 500 }))
      .mockImplementation(async () => new Response(JSON.stringify(REPLY), { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(loadDstarList()).rejects.toThrow('ran into a problem')
    const a = await loadDstarList()
    expect(await loadDstarList()).toBe(a)
    expect(a.reflectors).toHaveLength(3)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]![0]).toBe(DSTAR_REFLECTORS_PATH)
    await loadDstarList(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('keeps a forced request when the one it replaced fails later', async () => {
    let fail: (r: Response) => void = () => {}
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (fail = resolve)))
      .mockImplementation(async () => new Response(JSON.stringify(REPLY), { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const first = loadDstarList()
    const forced = await loadDstarList(true)
    fail(new Response('', { status: 500 }))
    await expect(first).rejects.toThrow('ran into a problem')
    expect(await loadDstarList()).toBe(forced)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
