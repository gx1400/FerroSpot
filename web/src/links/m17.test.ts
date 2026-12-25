// The M17 link control's rules (#704, UI criteria lines 5, 10, 11 and 19).
import { describe, expect, it } from 'vitest'
import type { M17GatewayLink } from '../feed.ts'
import { alreadyLinked, checkTarget, failedFor, isModule, linkedTo, listedReflector, M17_MAX_RESULTS, matchReflectors, notLinked, ownEntry, splitTarget } from './m17.ts'

const LIST = ['M17-DEMO', 'M17-M17', 'M17-XOR', 'M17-USA', 'XLX-M17']

describe('what was typed', () => {
  it('splits a reflector and a module letter, in any case', () => {
    expect(splitTarget(' m17-xor  c ')).toEqual({ reflector: 'M17-XOR', module: 'C' })
    expect(splitTarget('M17-XOR')).toEqual({ reflector: 'M17-XOR' })
    // Two letters aren't a module: the whole text is looked up, and isn't listed.
    expect(splitTarget('m17-xor cc')).toEqual({ reflector: 'M17-XOR CC' })
    expect(splitTarget('')).toEqual({ reflector: '' })
  })

  it('finds an exact listed name in any case', () => {
    expect(listedReflector(LIST, ' m17-xor ')).toBe('M17-XOR')
    expect(listedReflector(LIST, 'M17-X')).toBeUndefined()
    expect(listedReflector(LIST, '')).toBeUndefined()
  })
})

describe('matches', () => {
  it('lists names containing the text, those starting with it first', () => {
    expect(matchReflectors(LIST, 'm17')).toEqual({ shown: ['M17-DEMO', 'M17-M17', 'M17-XOR', 'M17-USA', 'XLX-M17'], total: 5 })
    expect(matchReflectors(LIST, 'xor')).toEqual({ shown: ['M17-XOR'], total: 1 })
    expect(matchReflectors(LIST, 'x')).toEqual({ shown: ['XLX-M17', 'M17-XOR'], total: 2 })
  })

  it('shows at most the limit and counts them all', () => {
    expect(matchReflectors(LIST, 'M17', 2)).toEqual({ shown: ['M17-DEMO', 'M17-M17'], total: 5 })
    const many = Array.from({ length: 20 }, (_, i) => `M17-${String(i).padStart(3, '0')}`)
    expect(matchReflectors(many, 'm17-')).toMatchObject({ total: 20, shown: { length: 8 } })
  })

  it('finds one of yours by its address too, in list order with the rest (#740)', () => {
    const own = [
      { name: 'M17-USA', address: 'm17.example.org', replaces: true },
      { name: 'XLX-M17', address: '192.0.2.44', replaces: false },
    ]
    const match = (q: string) => matchReflectors(LIST, q, M17_MAX_RESULTS, own)
    expect(match('example.ORG')).toEqual({ shown: ['M17-USA'], total: 1 })
    expect(match('192.0.2')).toEqual({ shown: ['XLX-M17'], total: 1 })
    // A name match stays where the list has it: yours aren't put first.
    expect(match('m17')).toEqual(matchReflectors(LIST, 'm17'))
    // A name that starts with the text and an address that holds it: once.
    expect(match('m17-')).toEqual({ shown: ['M17-DEMO', 'M17-M17', 'M17-XOR', 'M17-USA'], total: 4 })
    expect(ownEntry(own, 'M17-USA')?.address).toBe('m17.example.org')
    expect(ownEntry(own, 'M17-DEMO')).toBeUndefined()
  })

  it('lists nothing for no text or no match', () => {
    expect(matchReflectors(LIST, '  ')).toEqual({ shown: [], total: 0 })
    expect(matchReflectors(LIST, 'ysf')).toEqual({ shown: [], total: 0 })
  })
})

describe('what can be sent', () => {
  it('takes a listed reflector and one letter', () => {
    expect(checkTarget(LIST, 'm17-xor', 'a')).toEqual({ ok: true, reflector: 'M17-XOR', module: 'A', target: 'M17-XOR A' })
  })

  it('names the first field that is wrong, the reflector first', () => {
    expect(checkTarget(LIST, 'M17-NOPE', '')).toEqual({ ok: false, field: 'reflector', problem: 'notListed' })
    expect(checkTarget(LIST, '', 'A')).toEqual({ ok: false, field: 'reflector', problem: 'notListed' })
    for (const module of ['', 'AB', '1', '-', 'é']) {
      expect(checkTarget(LIST, 'M17-XOR', module)).toEqual({ ok: false, field: 'module', problem: 'badModule' })
    }
    expect(isModule(' z ')).toBe(true)
  })

  it('knows the link the config already has', () => {
    const current = { reflector: 'M17-DEMO', module: 'C' }
    expect(alreadyLinked(current, 'm17-demo', 'c')).toBe(true)
    expect(alreadyLinked(current, 'M17-DEMO', 'D')).toBe(false)
    expect(alreadyLinked(current, 'M17-XOR', 'C')).toBe(false)
    expect(alreadyLinked({ reflector: 'M17-DEMO' }, 'M17-DEMO', 'C')).toBe(false)
    expect(alreadyLinked(undefined, 'M17-DEMO', 'C')).toBe(false)
  })
})

describe('what the stream says afterwards', () => {
  const link = (over: Partial<M17GatewayLink>): M17GatewayLink => ({
    action: 'linking',
    reason: 'established',
    reflector: 'M17-XOR',
    module: 'A',
    since: '2026-12-23T20:00:00Z',
    ...over,
  })

  it('is linked once the reflector accepted that module', () => {
    expect(linkedTo(link({}), 'm17-xor', 'a')).toBe(true)
    expect(linkedTo(link({ reason: 'startup' }), 'M17-XOR', 'A')).toBe(false)
    expect(linkedTo(link({ action: 'failed' }), 'M17-XOR', 'A')).toBe(false)
    expect(linkedTo(link({ module: 'C' }), 'M17-XOR', 'A')).toBe(false)
    expect(linkedTo(link({ reflector: 'M17-M17' }), 'M17-XOR', 'A')).toBe(false)
    expect(linkedTo(link({ reflector: undefined, module: undefined }), 'M17-XOR', 'A')).toBe(false)
    expect(linkedTo(undefined, 'M17-XOR', 'A')).toBe(false)
  })

  it('failed only for this reflector and module, after the report from before', () => {
    const before = '2026-12-23T19:00:00Z'
    const failed = (over: Partial<M17GatewayLink>) => link({ action: 'failed', reason: 'rejected', ...over })
    expect(failedFor(failed({}), 'm17-xor', 'a', before)).toBe(true)
    // The same report as before the request: a resend to a failed link.
    expect(failedFor(failed({ since: before }), 'M17-XOR', 'A', before)).toBe(false)
    // The old link failing again meanwhile.
    expect(failedFor(failed({ reflector: 'M17-DEMO', module: 'C' }), 'M17-XOR', 'A', before)).toBe(false)
    expect(failedFor(failed({ module: 'C' }), 'M17-XOR', 'A', before)).toBe(false)
    expect(failedFor(failed({ module: undefined }), 'M17-XOR', 'A', before)).toBe(false)
    // No reflector named: only `since` tells.
    expect(failedFor(failed({ reflector: undefined, module: undefined }), 'M17-XOR', 'A', before)).toBe(true)
    expect(failedFor(failed({ reflector: undefined, since: before }), 'M17-XOR', 'A', before)).toBe(false)
    expect(failedFor(link({}), 'M17-XOR', 'A', before)).toBe(false)
    expect(failedFor(undefined, 'M17-XOR', 'A', undefined)).toBe(false)
  })

  it('is not linked without a report or once unlinked', () => {
    expect(notLinked(undefined)).toBe(true)
    expect(notLinked(link({ action: 'unlinked', reason: 'shutdown' }))).toBe(true)
    expect(notLinked(link({}))).toBe(false)
    expect(notLinked(link({ action: 'relinking' }))).toBe(false)
  })
})
