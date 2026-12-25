import { describe, expect, it } from 'vitest'
import type { ConfigDiagnostic, ListLine } from '../../api.ts'
import { checkLines, entryCount, localErrors, ownErrors, toLines } from './own.ts'
import { HOSTFILE_ROWS } from './rows.ts'

const m17 = HOSTFILE_ROWS.find((r) => r.id === 'm17')!.own!
const on = (list_line?: ListLine, message = 'line 9: the hotspot’s own words'): ConfigDiagnostic => ({ path: m17.path, message, list_line })

describe('your own entries, as lines (#740)', () => {
  it('holds one line each, without the empty lines at the end', () => {
    expect(toLines('')).toEqual([])
    expect(toLines(' \n\n')).toEqual([])
    expect(toLines('M17-ABC a.example 17000\r\n\n# note\n  \n')).toEqual(['M17-ABC a.example 17000', '', '# note'])
  })

  it('counts the entries, not the notes or the empty lines', () => {
    expect(entryCount([])).toBe(0)
    expect(entryCount(['M17-ABC a.example 17000', '', '  # note', ' M17-DEF b.example 17000'])).toBe(2)
  })
})

// The cases of own_hosts.rs's tests: the browser's check must agree with
// the hotspot's on each, kind for kind.
describe('the browser’s own check of the lines, by the hotspot’s rules (#740 part B2b)', () => {
  const kinds = (...lines: string[]) => checkLines(lines).map((f) => f.kind)

  it('passes entries, notes, empty lines and a note after the port', () => {
    expect(
      checkLines([
        'M17-ABC m17.example.org 17000',
        '',
        '   ',
        '# a note',
        '  #M17-BAD',
        'URF987\t192.0.2.10   17000 # mine',
        'M17-DEF 2001:db8::1 +017000 #x',
        'M17-GHI ::ffff:192.0.2.1 1',
        'M-----7 a-b.c 65535',
      ]),
    ).toEqual([])
  })

  it('finds a line that doesn’t have the three fields, or has more', () => {
    expect(checkLines(['M17-ABC', 'M17-ABC a.example', 'M17-ABC a.example 17000 extra'])).toEqual([
      { kind: 'shape', line: 1 },
      { kind: 'shape', line: 2 },
      { kind: 'shape', line: 3 },
    ])
  })

  it('finds a name m17-gateway can’t link to, with the name as typed', () => {
    expect(checkLines(['m17-abc a.example 17000'])).toEqual([{ kind: 'name', line: 1, value: 'm17-abc' }])
    expect(kinds('M17-A a 1', 'M17-ABCD a 1', '1M7-ABC a 1', '-17-ABC a 1', 'M17_ABC a 1', 'M17-ÄBC a 1')).toEqual(Array(6).fill('name'))
  })

  it('finds what is neither an IP address nor a hostname', () => {
    expect(checkLines(['M17-ABC bad_host 17000'])).toEqual([{ kind: 'address', line: 1, value: 'bad_host' }])
    const bad = ['0.0.0.0', '::', '0::0', '::0.0.0.0', '192.0.2.999', '192.0.2', '192.0.2.01', 'a..b', '-a.example', 'a-.example', 'example.123', `${'a'.repeat(64)}.example`, '1:2:3:4:5:6:7:8:9', '1::2::3', '12345::1', 'fe80::1%eth0', '[::1]', '1:2:3:4:5:6:7::8', 'x:y', 'http://a.example', 'a.example:17000', '1:2:3:4:5:6::192.0.2.1', '1:2.3.4.5::6']
    expect(kinds(...bad.map((a) => `M17-ABC ${a} 17000`))).toEqual(Array(bad.length).fill('address'))
    const good = ['192.0.2.10', '0.0.0.1', '::1', '1::', '1:2:3:4:5:6:7:8', '1:2:3:4:5:6:192.0.2.1', '1:2:3:4:5:6:7::', 'localhost', 'A.Example', '1a.example', `${'a'.repeat(63)}.example`]
    expect(kinds(...good.map((a, i) => `M17-A${String(i).padStart(2, '0')} ${a} 17000`))).toEqual([])
  })

  it('finds a port that isn’t a number from 1 to 65535', () => {
    expect(checkLines(['M17-ABC a.example 70000'])).toEqual([{ kind: 'port', line: 1, value: '70000' }])
    expect(kinds('M17-ABC a 0', 'M17-ABC a 65536', 'M17-ABC a -1', 'M17-ABC a 17e3', 'M17-ABC a 0x10', 'M17-ABC a 1.0')).toEqual(Array(6).fill('port'))
  })

  it('finds a name that is already on an earlier good line, in the hotspot’s order of checks', () => {
    expect(checkLines(['M17-ABC a.example 17000', '# note', 'M17-ABC b.example 17000', 'M17-ABC c.example 17000'])).toEqual([
      { kind: 'repeat', line: 3, value: 'M17-ABC', other_line: 1 },
      { kind: 'repeat', line: 4, value: 'M17-ABC', other_line: 1 },
    ])
    // A bad line isn't an entry, so the next line with its name is the first.
    expect(checkLines(['M17-ABC a.example 0', 'M17-ABC a.example 17000'])).toEqual([{ kind: 'port', line: 1, value: '0' }])
    // The name is looked at before the address, the address before the port.
    expect(kinds('m17 bad_host 0', 'M17-ABC bad_host 0')).toEqual(['name', 'address'])
  })

  it('finds a line that is too long in bytes or holds a control character, even in a note', () => {
    expect(kinds(`# ${'a'.repeat(198)}`, `# ${'a'.repeat(199)}`, `# ${'é'.repeat(100)}`, '# a\u0007b', '# a\u0085b', 'M17-ABC\ta.example\t17000')).toEqual(['size', 'size', 'size', 'size'])
    expect(checkLines(['', `# ${'a'.repeat(199)}`])).toEqual([{ kind: 'size', line: 2 }])
  })

  it('finds a list with more lines than it takes, as the one finding', () => {
    expect(checkLines(Array(200).fill('# note'))).toEqual([])
    expect(checkLines(Array(201).fill('bad'))).toEqual([{ kind: 'too_many', count: 200 }])
  })

  it('words its findings like the hotspot’s, all of them, and leaves out the line being typed in', () => {
    const lines = ['M17-ABC a.example 17000', 'M17-DEF', 'M17-ABC b.example 17000']
    expect(localErrors(lines, m17)).toEqual({
      items: [
        { line: 2, text: 'Line 2: expected name, address, port.' },
        { line: 3, text: 'Line 3: M17-ABC is already on line 1.' },
      ],
      total: 2,
    })
    expect(localErrors(lines, m17, 2).items.map((e) => e.line)).toEqual([3])
    expect(localErrors(Array(12).fill('bad'), m17).total).toBe(12)
    expect(localErrors(Array(201).fill('bad'), m17, 1)).toEqual({ items: [{ line: undefined, text: 'Too many entries: this list takes at most 200.' }], total: 1 })
  })
})

describe('the hotspot’s findings on a box, in the page’s words (#740)', () => {
  it('words each kind with its line, from the fields beside the message', () => {
    const found = ownErrors(
      [
        on({ kind: 'shape', line: 1 }),
        on({ kind: 'name', line: 2, value: 'm17-abc' }),
        on({ kind: 'address', line: 3, value: 'bad_host' }),
        on({ kind: 'port', line: 4, value: '70000' }),
        on({ kind: 'repeat', line: 5, value: 'M17-ABC', other_line: 2 }),
        on({ kind: 'size', line: 1200 }),
      ],
      m17,
    )
    expect(found.total).toBe(6)
    expect(found.items).toEqual([
      { line: 1, text: 'Line 1: expected name, address, port.' },
      { line: 2, text: 'Line 2: “m17-abc” can\'t be used as a name here. Use a capital letter, then 5 or 6 capital letters, digits or hyphens, like M17-ABC.' },
      { line: 3, text: 'Line 3: “bad_host” isn\'t an address. Use a hostname or an IP address.' },
      { line: 4, text: 'Line 4: the port must be a number from 1 to 65535.' },
      { line: 5, text: 'Line 5: M17-ABC is already on line 2.' },
      { line: 1200, text: 'Line 1,200: too long.' },
    ])
  })

  it('counts the lines the hotspot only counted, and words the whole list', () => {
    expect(ownErrors([on({ kind: 'port', line: 1 }), on({ kind: 'more', count: 3 })], m17)).toEqual({
      items: [{ line: 1, text: 'Line 1: the port must be a number from 1 to 65535.' }],
      total: 4,
    })
    expect(ownErrors([on({ kind: 'too_many', count: 200 })], m17)).toEqual({
      items: [{ line: undefined, text: 'Too many entries: this list takes at most 200.' }],
      total: 1,
    })
    expect(ownErrors([], m17)).toEqual({ items: [], total: 0 })
  })

  it('words a line with a control character as that, not as too long', () => {
    const lines = ['M17-ABC a.example 17000', 'M17-DEF b.example\f17000']
    expect(ownErrors([on({ kind: 'size', line: 2 })], m17, lines).items).toEqual([
      { line: 2, text: 'Line 2: has a hidden character that can\'t be used. Delete the line and type it again.' },
    ])
    expect(localErrors(lines, m17).items[0]!.text).toMatch(/^Line 2: has a hidden character/)
  })

  it('keeps the hotspot’s sentence for a kind it doesn’t know, or a finding without a line', () => {
    expect(ownErrors([on({ kind: 'module', line: 9 }), on(undefined, 'must be a list')], m17).items).toEqual([
      { line: 9, text: 'line 9: the hotspot’s own words.' },
      { text: 'must be a list.' },
    ])
  })
})
