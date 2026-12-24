// The browse view's pure part (#424): regions from name prefixes, sorting,
// filtering, the pinned current target and type-ahead.
import { describe, expect, it } from 'vitest'
import {
  browseRows,
  filtersOn,
  NO_CRITERIA,
  OTHER_REGION,
  regionFromName,
  regionName,
  regionOf,
  regionOptions,
  sortTargets,
  typeAhead,
  type Target,
} from './targets.ts'

const target = (group: string, value: string, id: string, detail = ''): Target => ({
  group,
  value,
  id,
  detail,
  key: value.toUpperCase(),
  region: regionFromName(value),
  haystack: `${value}\n${id}\n${detail}`.toLowerCase(),
})

const LIST = [
  target('ysf', 'US-KCWide', '32453', 'Kansas City'),
  target('ysf', 'DE-Germany', '27015', 'Deutschland'),
  target('ysf', 'XX-World', '00010', 'International'),
  target('ysf', 'us-alabama', '42430'),
  target('fcs', 'FCS00290', 'FCS002', 'Room 90'),
  target('ysf', 'QQ-Nowhere', '99999'),
]
const none = { favourites: new Set<string>(), recent: new Set<string>() }
const values = (rows: { target: Target }[]) => rows.map((r) => r.target.value)

describe('regions', () => {
  it('reads a two-letter prefix, not XX and not a longer word', () => {
    expect(regionFromName('US-KCWide')).toBe('US')
    expect(regionFromName('de-Germany')).toBe('DE')
    expect(regionFromName('XX-World')).toBeUndefined()
    expect(regionFromName('FCS00290')).toBeUndefined()
    expect(regionFromName('USA-Link')).toBeUndefined()
  })

  it('names a region in the locale, and nothing for a code Intl does not know', () => {
    expect(regionName('DE', 'en')).toBe('Germany')
    expect(regionName('DE', 'de')).toBe('Deutschland')
    // Asked again: from the cache.
    expect(regionName('DE', 'en')).toBe('Germany')
    expect(regionName('QQ', 'en')).toBeUndefined()
    expect(regionName('not a code', 'en')).toBeUndefined()
  })

  it('lists the regions by name with Other last, counting each', () => {
    expect(regionOptions(LIST, 'en')).toEqual([
      { code: 'DE', label: 'Germany', count: 1 },
      { code: 'US', label: 'United States', count: 2 },
      { code: OTHER_REGION, label: '', count: 3 },
    ])
    expect(regionOptions(LIST.slice(0, 2), 'en').map((r) => r.code)).toEqual(['DE', 'US'])
    expect(regionOf(LIST[5]!, 'en')).toBe(OTHER_REGION)
  })
})

describe('sorting', () => {
  it('by name, any case, numbers in order', () => {
    expect(values(sortTargets(LIST, 'name', [], 'en').map((target) => ({ target })))).toEqual([
      'DE-Germany',
      'FCS00290',
      'QQ-Nowhere',
      'us-alabama',
      'US-KCWide',
      'XX-World',
    ])
  })

  it('by ID, then name', () => {
    const twin = target('fcs', 'FCS00291', 'FCS002')
    expect(sortTargets([...LIST, twin], 'id', [], 'en').map((t) => t.id)).toEqual([
      '00010',
      '27015',
      '32453',
      '42430',
      '99999',
      'FCS002',
      'FCS002',
    ])
  })

  it('by recent use, newest first, the rest by name', () => {
    const out = sortTargets(LIST, 'recent', ['FCS00290', 'US-KCWIDE'], 'en')
    expect(out.slice(0, 3).map((t) => t.value)).toEqual(['FCS00290', 'US-KCWide', 'DE-Germany'])
  })

  it('leaves the list it was given as it was', () => {
    const before = LIST.map((t) => t.value)
    sortTargets(LIST, 'name', [], 'en')
    expect(LIST.map((t) => t.value)).toEqual(before)
  })
})

describe('browseRows', () => {
  const sorted = sortTargets(LIST, 'name', [], 'en')

  it('lists everything for no criteria', () => {
    expect(browseRows(sorted, NO_CRITERIA, none, 'en')).toHaveLength(LIST.length)
  })

  it('filters by type, region, Other and search, within each other', () => {
    expect(values(browseRows(sorted, { ...NO_CRITERIA, group: 'fcs' }, none, 'en'))).toEqual(['FCS00290'])
    expect(values(browseRows(sorted, { ...NO_CRITERIA, region: 'US' }, none, 'en'))).toEqual(['us-alabama', 'US-KCWide'])
    expect(values(browseRows(sorted, { ...NO_CRITERIA, region: OTHER_REGION }, none, 'en'))).toEqual([
      'FCS00290',
      'QQ-Nowhere',
      'XX-World',
    ])
    expect(values(browseRows(sorted, { ...NO_CRITERIA, region: 'US', query: ' KANSAS ' }, none, 'en'))).toEqual(['US-KCWide'])
    expect(browseRows(sorted, { ...NO_CRITERIA, region: 'DE', query: 'kansas' }, none, 'en')).toEqual([])
  })

  it('pins the current target at the top and marks favourites and recent ones', () => {
    const marks = { current: 'US-KCWIDE', favourites: new Set(['DE-GERMANY']), recent: new Set(['FCS00290']) }
    const rows = browseRows(sorted, NO_CRITERIA, marks, 'en')
    expect(rows[0]).toMatchObject({ current: true, favourite: false, recent: false, target: { value: 'US-KCWide' } })
    expect(rows.find((r) => r.target.value === 'DE-Germany')).toMatchObject({ favourite: true, current: false })
    expect(rows.find((r) => r.target.value === 'FCS00290')).toMatchObject({ recent: true })
    // The pin follows the filters: a filtered-out current target isn't shown.
    expect(values(browseRows(sorted, { ...NO_CRITERIA, group: 'fcs' }, marks, 'en'))).toEqual(['FCS00290'])
  })

  it('pins every target that shares the current key and drops none', () => {
    // The host files repeat a name under different numbers (ES-Madrid 02148 and 14275).
    const list = [...LIST, target('ysf', 'ES-Madrid', '02148'), target('ysf', 'ES-Madrid', '14275')]
    const all = sortTargets(list, 'name', [], 'en')
    const rows = browseRows(all, NO_CRITERIA, { ...none, current: 'ES-MADRID' }, 'en')
    expect(rows).toHaveLength(list.length)
    expect(rows.slice(0, 2).map((r) => [r.target.id, r.current])).toEqual([
      ['02148', true],
      ['14275', true],
    ])
    expect(rows.slice(2).every((r) => !r.current)).toBe(true)
  })

  it('shows only favourites or only recent targets', () => {
    const marks = { favourites: new Set(['DE-GERMANY']), recent: new Set(['FCS00290', 'XX-WORLD']) }
    expect(values(browseRows(sorted, { ...NO_CRITERIA, view: 'favourites' }, marks, 'en'))).toEqual(['DE-Germany'])
    expect(values(browseRows(sorted, { ...NO_CRITERIA, view: 'recent' }, marks, 'en'))).toEqual(['FCS00290', 'XX-World'])
  })

  it('counts the filters behind Filters', () => {
    expect(filtersOn(NO_CRITERIA)).toBe(0)
    expect(filtersOn({ ...NO_CRITERIA, query: 'x', view: 'recent' })).toBe(0)
    expect(filtersOn({ ...NO_CRITERIA, group: 'ysf', region: 'US', sort: 'id' })).toBe(3)
  })
})

describe('typeAhead', () => {
  const rows = browseRows(sortTargets(LIST, 'name', [], 'en'), NO_CRITERIA, none, 'en')

  it('finds the next name that starts with the text, wrapping, any case', () => {
    expect(typeAhead(rows, 0, 'us')).toBe(3)
    expect(typeAhead(rows, 4, 'us')).toBe(4)
    expect(typeAhead(rows, 5, 'US-A')).toBe(3)
    expect(typeAhead(rows, -1, 'd')).toBe(0)
  })

  it('finds nothing for no text, no rows or no match', () => {
    expect(typeAhead(rows, 0, '')).toBe(-1)
    expect(typeAhead([], 0, 'u')).toBe(-1)
    expect(typeAhead(rows, 0, 'zz')).toBe(-1)
  })
})
