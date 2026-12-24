import { describe, expect, it } from 'vitest'
import { sameValues, sparkLevel, sparkPath, sparkRange, sparkSummary } from './sparkline.ts'

describe('sparkRange', () => {
  it('is undefined with no finite readings', () => {
    expect(sparkRange([])).toBeUndefined()
    expect(sparkRange([null, Number.NaN, Infinity])).toBeUndefined()
  })

  it('spans the finite readings, skipping gaps', () => {
    expect(sparkRange([3, null, -1, 7])).toEqual({ min: -1, max: 7 })
  })

  it('widens to a fixed min and max, never narrows', () => {
    expect(sparkRange([3, 5], 0, 10)).toEqual({ min: 0, max: 10 })
    expect(sparkRange([3, 5], 4, 4)).toEqual({ min: 3, max: 5 })
  })
})

describe('sparkPath', () => {
  it('is empty when there is nothing to draw', () => {
    expect(sparkPath([], 100, 24)).toBe('')
    expect(sparkPath([null], 100, 24)).toBe('')
  })

  it('maps the lowest reading to the bottom and the highest to the top, oldest left', () => {
    // 2 px padding top and bottom.
    expect(sparkPath([0, 10], 100, 24)).toBe('M0 22L100 2')
    expect(sparkPath([10, 5, 0], 100, 24)).toBe('M0 2L50 12L100 22')
  })

  it('draws a flat series along the middle', () => {
    expect(sparkPath([4, 4, 4], 100, 24)).toBe('M0 12L50 12L100 12')
  })

  it('draws a single reading as a centred dot', () => {
    expect(sparkPath([7], 100, 24)).toBe('M50 12h0')
  })

  it('breaks the line at gaps and dots isolated readings', () => {
    expect(sparkPath([0, 10, null, 5, null, 0, 10], 60, 24)).toBe(
      'M0 22L10 2M30 12h0M50 22L60 2',
    )
    expect(sparkPath([null, 5, null], 100, 24)).toBe('M50 12h0')
  })

  it('uses the given range', () => {
    expect(sparkPath([5], 100, 24, { min: 0, max: 10 })).toBe('M50 12h0')
    expect(sparkPath([0, 5], 100, 24, { min: 0, max: 10 })).toBe('M0 22L100 12')
  })

  it('rounds coordinates to two decimals', () => {
    expect(sparkPath([0, 1, 2, 3], 100, 24)).toBe('M0 22L33.33 15.33L66.67 8.67L100 2')
  })
})

describe('sparkSummary', () => {
  it('says when there is nothing yet', () => {
    expect(sparkSummary([])).toBe('no readings yet')
    expect(sparkSummary([null])).toBe('no readings yet')
  })

  it('reads out one reading', () => {
    expect(sparkSummary([null, 4])).toBe('1 reading, 4')
  })

  it('reads out the latest, lowest and highest, formatted', () => {
    expect(sparkSummary([-90, null, -80, -85], (n) => `${n} dBm`)).toBe(
      '3 readings, latest -85 dBm, lowest -90 dBm, highest -80 dBm',
    )
  })
})

describe('sameValues', () => {
  it('compares element by element', () => {
    const a = [1, null, 3]
    expect(sameValues(a, a)).toBe(true)
    expect(sameValues(a, [1, null, 3])).toBe(true)
    expect(sameValues(a, [1, null])).toBe(false)
    expect(sameValues(a, [1, 2, 3])).toBe(false)
    expect(sameValues([Number.NaN], [Number.NaN])).toBe(true)
  })
})

describe('sparkLevel', () => {
  it('places a value in the box: 2 units of padding, a flat range along the middle', () => {
    expect(sparkLevel(10, 24, { min: 0, max: 10 })).toBe(2)
    expect(sparkLevel(0, 24, { min: 0, max: 10 })).toBe(22)
    expect(sparkLevel(5, 24, { min: 5, max: 5 })).toBe(12)
  })
})
