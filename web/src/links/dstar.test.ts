// The D-Star link control's rules (#723): what counts as typed whole, which
// reflectors match, what can be sent and what the gateway's links say.
import { describe, expect, it } from 'vitest'
import { checkDstar, exactName, linkFor, matchDstar, moduleOn, splitDstar, unlisted } from './dstar.ts'
import type { DstarReflector } from './dstarList.ts'

const r = (name: string, title = '', country = ''): DstarReflector => ({ name, title, country, description: '', modules: [] })
const LIST = [r('XRF757', 'XRF757 Spain', 'ES'), r('XRF012', 'Demo'), r('DCS001', 'DCS001 Germany', 'DE'), r('DCS757', 'Seven five seven')]
const ALL = ['XRF', 'DCS', 'XLX']

describe('splitDstar', () => {
  it('takes a whole target apart, with or without the space, in any case', () => {
    expect(splitDstar('xrf757c')).toEqual({ reflector: 'XRF757', module: 'C' })
    expect(splitDstar(' XLX020  a ')).toEqual({ reflector: 'XLX020', module: 'A' })
    expect(splitDstar('REF001 C')).toEqual({ reflector: 'REF001', module: 'C' })
  })

  it('leaves anything else as typed: a search word is not a target', () => {
    expect(splitDstar('Germany')).toEqual({ reflector: 'Germany' })
    expect(splitDstar('xrf757')).toEqual({ reflector: 'xrf757' })
    expect(splitDstar('XRF757 CC')).toEqual({ reflector: 'XRF757 CC' })
  })
})

describe('exactName', () => {
  it('is a whole name of a kind the hotspot links to', () => {
    expect(exactName(ALL, ' xlx020 ')).toBe('XLX020')
    expect(exactName(ALL, 'XRFABC')).toBe('XRFABC')
    expect(exactName(ALL, 'REF001')).toBeUndefined()
    expect(exactName([...ALL, 'REF'], 'REF001')).toBe('REF001')
    expect(exactName(ALL, 'XRF75')).toBeUndefined()
    expect(exactName(ALL, 'XRF7575')).toBeUndefined()
  })
})

describe('matchDstar', () => {
  it('finds by name, listed title or country, names that start with it first', () => {
    expect(matchDstar(LIST, '757').shown.map((x) => x.name)).toEqual(['XRF757', 'DCS757'])
    expect(matchDstar(LIST, 'dcs').shown.map((x) => x.name)).toEqual(['DCS001', 'DCS757'])
    expect(matchDstar(LIST, 'germany').shown.map((x) => x.name)).toEqual(['DCS001'])
    expect(matchDstar(LIST, 'es').shown.map((x) => x.name)).toEqual(['XRF757'])
  })

  it('lists at most max and still counts the rest; nothing for an empty query', () => {
    expect(matchDstar(LIST, 'x', 1)).toEqual({ shown: [LIST[0]], total: 2 })
    expect(matchDstar(LIST, '  ')).toEqual({ shown: [], total: 0 })
  })
})

describe('unlisted', () => {
  it('is an XRF or DCS name a loaded list lacks', () => {
    expect(unlisted(LIST, 'XRF999')).toBe(true)
    expect(unlisted(LIST, 'XRF757')).toBe(false)
    expect(unlisted(LIST, 'XLX020')).toBe(false)
    expect(unlisted(LIST, 'REF001')).toBe(false)
    expect(unlisted([], 'XRF999')).toBe(false)
  })
})

describe('checkDstar', () => {
  it('passes a name and a module letter, as the target the server takes', () => {
    expect(checkDstar(ALL, 'xrf757', 'c')).toEqual({ ok: true, reflector: 'XRF757', module: 'C', target: 'XRF757 C' })
  })

  it('names the first field that is wrong', () => {
    expect(checkDstar(ALL, '', 'C')).toEqual({ ok: false, field: 'reflector', problem: 'badName' })
    expect(checkDstar(ALL, 'ABC123', 'C')).toEqual({ ok: false, field: 'reflector', problem: 'badName' })
    expect(checkDstar(ALL, 'ref001', 'C')).toEqual({ ok: false, field: 'reflector', problem: 'refOff' })
    expect(checkDstar(ALL, 'XRF757', '')).toEqual({ ok: false, field: 'module', problem: 'badModule' })
    expect(checkDstar(ALL, 'XRF757', '7')).toEqual({ ok: false, field: 'module', problem: 'badModule' })
  })
})

describe("the gateway's links", () => {
  const links = [{ reflector: 'XRF757  C', protocol: 'dextra', linked: true, outgoing: true }]

  it('finds the link to a target however the gateway spaces it', () => {
    expect(linkFor(links, 'XRF757 C')).toBe(links[0])
    expect(linkFor(links, 'XRF757 A')).toBeUndefined()
    expect(linkFor(undefined, 'XRF757 C')).toBeUndefined()
  })

  it('knows the module linked on a reflector', () => {
    expect(moduleOn(links, 'XRF757')).toBe('C')
    expect(moduleOn(links, 'DCS001')).toBeUndefined()
    expect(moduleOn(undefined, 'XRF757')).toBeUndefined()
  })
})
