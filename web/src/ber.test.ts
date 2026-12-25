// BER levels (#447): worked out from the figure as shown.
import { describe, expect, it } from 'vitest'
import { BER_HIGH_PCT, BER_POOR_PCT, BER_TONE, berShown, berVerdict } from './ber.ts'

describe('berVerdict', () => {
  it.each([
    [0, 'good'],
    [0.9, 'good'],
    [0.94, 'good'],
    [0.96, 'usable'],
    [1, 'usable'],
    [2.9, 'usable'],
    [2.96, 'poor'],
    [3, 'poor'],
    [12.5, 'poor'],
  ] as const)('%s %% is %s', (pct, verdict) => {
    expect(berVerdict(pct)).toBe(verdict)
  })

  it('judges the figure as it reads, so a shown 1.0 % is never good', () => {
    expect(berShown(0.96)).toBe(1)
    expect(berVerdict(0.96)).toBe('usable')
  })

  it('keeps the levels at 1 % and 3 %, with a tone for each', () => {
    expect([BER_HIGH_PCT, BER_POOR_PCT]).toEqual([1, 3])
    expect(BER_TONE).toEqual({ good: 'ok', usable: 'warn', poor: 'error' })
  })
})
