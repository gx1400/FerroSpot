// The visible-space call field's logic (#637 line 7, #633 line 8).
import { describe, expect, it } from 'vitest'
import { dotted, repeaterField, rpt1, rpt2, runs, spelled } from './callField.ts'

describe('RPT1 and RPT2', () => {
  it('pad calls of 3 to 7 characters to 7, then the letter', () => {
    expect(
      ['W1A', 'N0CA', 'W0ABC', 'KD0ABC', 'KD0ABCD'].map((c) => dotted(rpt1(c, 'B'))),
    ).toEqual(['W1A····B', 'N0CA···B', 'W0ABC··B', 'KD0ABC·B', 'KD0ABCDB'])
    expect(rpt2('NZ0P')).toBe('NZ0P   G')
    // Byte for byte what a radio must send, real spaces.
    expect([...rpt1('NZ0P', 'B')].map((c) => c.charCodeAt(0))).toEqual([78, 90, 48, 80, 32, 32, 32, 66])
  })

  it('never makes a field longer than 8', () => {
    expect(repeaterField('KD0ABCDE', 'BC')).toBe('KD0ABCDB')
  })
})

describe('the spelled line', () => {
  it('counts each run of spaces', () => {
    expect(spelled('NZ0P   B')).toBe('NZ0P + 3 spaces + B')
    expect(spelled('NZ0P  B ')).toBe('NZ0P + 2 spaces + B + 1 space')
    expect(spelled('       E')).toBe('7 spaces + E')
    expect(spelled('W0ABC  C')).toBe('W0ABC + 2 spaces + C')
    expect(spelled('KD0ABC B')).toBe('KD0ABC + 1 space + B')
    // As received, a full 8 is one run: nothing says place 8 is a letter.
    expect(spelled('KD0ABCDB')).toBe('KD0ABCDB')
    // A wrong module letter reads as itself.
    expect(spelled('NZ0P   C')).toBe('NZ0P + 3 spaces + C')
  })

  it('spells the 8th apart when the caller says it is the letter (#637 line 3)', () => {
    const letter = { letter: true }
    // 0, 1 and 3 spaces (#637 line 7).
    expect(spelled(rpt1('KD0ABCD', 'B'), letter)).toBe('KD0ABCD + B')
    expect(spelled(rpt1('KD0ABC', 'B'), letter)).toBe('KD0ABC + 1 space + B')
    expect(spelled(rpt1('NZ0P', 'B'), letter)).toBe('NZ0P + 3 spaces + B')
    expect(spelled(rpt2('KD0ABCD'), letter)).toBe('KD0ABCD + G')
    expect(spelled('       E', letter)).toBe('7 spaces + E')
    expect(spelled('REF030CL', letter)).toBe('REF030C + L')
    // Place 8 a space, or not 8 long: nothing to split, plain runs.
    expect(spelled('CQCQCQ  ', letter)).toBe('CQCQCQ + 2 spaces')
    expect(spelled('NZ0P B', letter)).toBe('NZ0P + 1 space + B')
    // The as-received value keeps its runs without the flag.
    expect(spelled('NZ0P  B ')).toBe('NZ0P + 2 spaces + B + 1 space')
  })

  it('counts what is there, whatever the length', () => {
    expect(spelled('NZ0P B')).toBe('NZ0P + 1 space + B')
    expect(spelled('')).toBe('0 spaces')
    expect(runs('A  B')).toEqual([{ text: 'A' }, { spaces: 2 }, { text: 'B' }])
  })
})
