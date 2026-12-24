import { describe, expect, it } from 'vitest'
import type { Call } from '../feed.ts'
import {
  callFilter,
  filterOptions,
  filtersQuery,
  isFiltered,
  isNarrowed,
  moreFiltersOn,
  matchesCall,
  MAX_FILTER_LENGTH,
  NO_FILTERS,
  parseFilters,
  resultSummary,
  type Filters,
} from './filters.ts'

const NOW = Date.parse('2026-12-18T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

function call(over: Partial<Call>): Call {
  return { mode: 'DMR', source: 'rf', from: 'N0CALL', from_id: 1234567, to: 'TG 91', started: ago(1), state: 'end', ...over }
}

const CALLS: Call[] = [
  call({ from: 'N0CALL', started: ago(1) }),
  call({ from: 'K0DEMO', from_id: 2345678, source: 'network', to: 'TG 3100', started: ago(30) }),
  call({ mode: 'YSF', from: 'KD0SIM', from_id: undefined, source: 'network', to: 'DEMO', started: ago(120) }),
  call({ from: 'W0SIM', from_id: 3456789, started: ago(60 * 30) }),
]

const only = (f: Partial<Filters>, now = NOW) => CALLS.filter(callFilter({ ...NO_FILTERS, ...f }, now)).map((c) => c.from)

describe('parseFilters / filtersQuery', () => {
  it('round-trips every filter in a fixed order', () => {
    const f: Filters = {
      call: 'n0',
      mode: 'DMR',
      to: 'TG 91',
      source: 'rf',
      range: '1h',
      kerchunks: true,
      stations: true,
    }
    const q = filtersQuery(f)
    expect(q).toBe('?call=n0&mode=DMR&to=TG+91&source=rf&range=1h&kerchunks=show&view=stations')
    expect(parseFilters(q)).toEqual(f)
  })

  it('is empty with nothing filtered, and ignores unknown values', () => {
    expect(filtersQuery(NO_FILTERS)).toBe('')
    expect(parseFilters('')).toEqual(NO_FILTERS)
    expect(parseFilters('?source=moon&range=week&x=1&kerchunks=yes&view=map')).toEqual(NO_FILTERS)
  })

  it('cuts overlong text from the URL', () => {
    expect(parseFilters(`?call=${'A'.repeat(200)}`).call).toHaveLength(MAX_FILTER_LENGTH)
  })

  it('knows whether anything is filtered', () => {
    expect(isFiltered(NO_FILTERS)).toBe(false)
    expect(isFiltered({ ...NO_FILTERS, range: '15m' })).toBe(true)
    expect(isFiltered({ ...NO_FILTERS, stations: true })).toBe(true)
  })

  it('tells narrowing filters from view options', () => {
    expect(moreFiltersOn(NO_FILTERS)).toBe(0)
    expect(moreFiltersOn({ ...NO_FILTERS, call: 'N0CALL' })).toBe(0)
    expect(
      moreFiltersOn({ call: 'X', mode: 'DMR', to: 'TG 9', source: 'rf', range: '1h', kerchunks: true, stations: true }),
    ).toBe(6)
    expect(isNarrowed(NO_FILTERS)).toBe(false)
    expect(isNarrowed({ ...NO_FILTERS, kerchunks: true, stations: true })).toBe(false)
    for (const f of [{ call: 'N0' }, { mode: 'YSF' }, { to: 'TG 9' }, { source: 'rf' }, { range: '1h' }] as const) {
      expect(isNarrowed({ ...NO_FILTERS, ...f })).toBe(true)
    }
  })
})

describe('matchesCall', () => {
  it('matches part of the callsign in any case, or the start of the DMR ID', () => {
    expect(matchesCall(CALLS[0]!, ' n0c ')).toBe(true)
    expect(matchesCall(CALLS[0]!, 'CALL')).toBe(true)
    expect(matchesCall(CALLS[0]!, '1234')).toBe(true)
    expect(matchesCall(CALLS[0]!, '4567')).toBe(false)
    expect(matchesCall(CALLS[2]!, '1')).toBe(false)
    expect(matchesCall(CALLS[2]!, '   ')).toBe(true)
  })
})

describe('callFilter', () => {
  it('filters by source, mode, target and callsign', () => {
    expect(only({})).toEqual(['N0CALL', 'K0DEMO', 'KD0SIM', 'W0SIM'])
    expect(only({ source: 'rf' })).toEqual(['N0CALL', 'W0SIM'])
    expect(only({ source: 'network' })).toEqual(['K0DEMO', 'KD0SIM'])
    expect(only({ mode: 'YSF' })).toEqual(['KD0SIM'])
    expect(only({ to: 'TG 3100' })).toEqual(['K0DEMO'])
    expect(only({ call: 'sim' })).toEqual(['KD0SIM', 'W0SIM'])
    expect(only({ call: 'sim', source: 'rf' })).toEqual(['W0SIM'])
  })

  it('filters by time range, counting from now', () => {
    expect(only({ range: '15m' })).toEqual(['N0CALL'])
    expect(only({ range: '1h' })).toEqual(['N0CALL', 'K0DEMO'])
    expect(only({ range: '24h' })).toEqual(['N0CALL', 'K0DEMO', 'KD0SIM'])
    expect(only({ range: 'all' })).toHaveLength(4)
  })

  it('keeps a call with an unreadable start only for any time', () => {
    const odd = call({ started: 'not a time' })
    expect(callFilter({ ...NO_FILTERS, range: '24h' }, NOW)(odd)).toBe(false)
    expect(callFilter(NO_FILTERS, NOW)(odd)).toBe(true)
  })
})

describe('filterOptions', () => {
  it('lists modes and targets, most heard first, then by name', () => {
    expect(filterOptions(CALLS, NO_FILTERS)).toEqual({
      modes: ['DMR', 'YSF'],
      targets: ['TG 91', 'DEMO', 'TG 3100'],
    })
  })

  it('keeps a selected value no call has', () => {
    expect(filterOptions(CALLS, { mode: 'M17', to: 'TG 9' })).toEqual({
      modes: ['DMR', 'YSF', 'M17'],
      targets: ['TG 91', 'DEMO', 'TG 3100', 'TG 9'],
    })
  })
})

describe('resultSummary', () => {
  it('says how many calls show', () => {
    expect(resultSummary(4, 4, false)).toBe('Showing all 4 calls')
    expect(resultSummary(1, 1, false)).toBe('Showing the only call')
    expect(resultSummary(2, 4, true)).toBe('Showing 2 of 4 calls')
    expect(resultSummary(1, 1, true)).toBe('Showing 1 of 1 call')
  })

  it('counts hidden kerchunks and stations', () => {
    expect(resultSummary(3, 4, false, { hidden: 1 })).toBe('Showing 3 of 4 calls · 1 short key-up hidden')
    expect(resultSummary(2, 4, true, { hidden: 2 })).toBe('Showing 2 of 4 calls · 2 short key-ups hidden')
    expect(resultSummary(4, 4, false, { stations: 2 })).toBe('Showing all 4 calls, from 2 stations')
    expect(resultSummary(1, 1, false, { stations: 1 })).toBe('Showing the only call, from 1 station')
  })

  it('names the span only for the 1h window, the one the page holds all of, in one line (#575)', () => {
    expect(resultSummary(41, 50, false, { hidden: 9, window: '1h' })).toBe(
      'Showing 41 of 50 calls in the last hour · 9 short key-ups hidden',
    )
    // The hotspot keeps one hour; a longer window has only what this tab heard.
    expect(resultSummary(4, 4, false, { window: '24h', stations: 2 })).toBe('Showing all 4 calls, from 2 stations')
    expect(resultSummary(41, 50, false, { hidden: 9, window: '24h' })).toBe('Showing 41 of 50 calls · 9 short key-ups hidden')
    expect(resultSummary(1, 1, false, { window: '7d' })).toBe('Showing the only call')
    expect(resultSummary(2, 4, true, { window: 'all' })).toBe('Showing 2 of 4 calls')
  })
})
