// A DMR network's login choice (#622): what a stored entry opens as, the
// login it gives, what a choice writes, and the custom login's warning.
import { describe, expect, it } from 'vitest'
import type { Change } from '../api.ts'
import type { Doc } from '../toml.ts'
import { loginRows } from '../words.ts'
import { customWarning, loginChoice, loginOf, stationBase, suffixText, withLogin } from './loginId.ts'

const BASE = { id: 1234567, repeater: false }
const REPEATER = { id: 123456, repeater: true }
const BM = { name: 'BM', address: 'master.brandmeister.network' }

describe('the station ID a login builds on', () => {
  it('takes 7 digits, and 6 as a repeater', () => {
    expect(stationBase({ station: { dmr_id: 1234567 } })).toEqual(BASE)
    expect(stationBase({ station: { dmr_id: 123456 } })).toEqual(REPEATER)
  })
  it('has none while the draft holds no valid ID', () => {
    expect(stationBase({})).toBeUndefined()
    expect(stationBase({ station: { dmr_id: 12345 } })).toBeUndefined()
    expect(stationBase({ station: { dmr_id: 123456789 } })).toBeUndefined()
    expect(stationBase({ station: { dmr_id: 1234567.5 } })).toBeUndefined()
  })
})

describe('what a network opens as', () => {
  it('a stored essid as that suffix', () => {
    expect(loginChoice({ essid: 3 }, BASE)).toBe(3)
    expect(loginOf({ essid: 3 }, BASE)).toBe(123456703)
  })
  it('no login as None, logging in with the station ID', () => {
    expect(loginChoice({}, BASE)).toBe('none')
    expect(loginOf({}, BASE)).toBe(1234567)
    expect(loginOf({}, REPEATER)).toBe(123456)
    expect(loginOf({}, undefined)).toBeUndefined()
  })
  it('a stored id of the station ID plus 01-99 as that suffix, kept as stored', () => {
    expect(loginChoice({ id: 123456701 }, BASE)).toBe(1)
    expect(loginChoice({ id: 123456799 }, BASE)).toBe(99)
    expect(loginOf({ id: 123456799 }, BASE)).toBe(123456799)
  })
  it('any other stored id as Other login ID, unchanged', () => {
    for (const id of [123456700, 765432101, 1234567, 12345670, 'x']) expect(loginChoice({ id }, BASE)).toBe('custom')
    expect(loginOf({ id: 765432101 }, BASE)).toBe(765432101)
    expect(loginOf({ id: 'x' }, BASE)).toBeUndefined()
    // A 6-digit ID takes no suffix: an 8-digit login on it is its own.
    expect(loginChoice({ id: 12345601 }, REPEATER)).toBe('custom')
    expect(loginChoice({ id: 123456701 }, undefined)).toBe('custom')
  })
})

describe('what a choice writes', () => {
  it('a suffix replaces the stored id with essid', () => {
    expect(withLogin({ ...BM, id: 765432101 }, { ...BM, id: 765432101 }, BASE, 3)).toEqual({ ...BM, essid: 3 })
  })
  it('None removes both', () => {
    expect(withLogin({ ...BM, essid: 3 }, undefined, BASE, 'none')).toEqual(BM)
  })
  it('Other login ID starts from the login the network has now', () => {
    expect(withLogin({ ...BM, essid: 3 }, undefined, BASE, 'custom')).toEqual({ ...BM, id: 123456703 })
    expect(withLogin(BM, undefined, undefined, 'custom')).toEqual(BM)
  })
  it('back to the saved choice brings the saved fields back', () => {
    const saved = { ...BM, id: 765432101 }
    expect(withLogin({ ...BM, essid: 4 }, saved, BASE, 'custom')).toEqual(saved)
    // The stored 9-digit id stays as it is, not rewritten as essid.
    const asId = { ...BM, id: 123456703 }
    expect(withLogin({ ...BM, essid: 4 }, asId, BASE, 3)).toEqual(asId)
    expect(withLogin({ ...BM, id: 1 }, { ...BM, essid: 5 }, BASE, 5)).toEqual({ ...BM, essid: 5 })
  })
})

describe('the warning under a login of its own', () => {
  it('names a login on another DMR ID first', () => {
    expect(customWarning({ ...BM, id: 765432101 }, BASE)).toBe("This login doesn't start with your DMR ID 1234567. Pick a suffix to use your DMR ID.")
    expect(customWarning({ ...BM, id: 765432100 }, BASE)).toMatch(/^This login doesn't start/)
  })
  it('then suffix 00 on BrandMeister only', () => {
    expect(customWarning({ ...BM, id: 123456700 }, BASE)).toBe('BrandMeister refuses suffix 00. Pick a suffix from 01 to 99.')
    expect(customWarning({ name: 'TGIF', address: 'tgif.network', id: 123456700 }, BASE)).toBeUndefined()
  })
  it('says nothing for a login on the station ID, or without one', () => {
    expect(customWarning({ ...BM, id: 123456703 }, BASE)).toBeUndefined()
    expect(customWarning(BM, BASE)).toBeUndefined()
    expect(customWarning({ ...BM, id: 765432101 }, undefined)).toBeUndefined()
  })
  it('shows a suffix as two digits', () => {
    expect([1, 9, 10, 99].map(suffixText)).toEqual(['01', '09', '10', '99'])
  })
})

describe('the review row', () => {
  const doc = (n: Doc, dmr_id = 1234567): Doc => ({ station: { dmr_id }, dmr: { networks: [n] } })
  const change = (field: string, kind: Change['kind'] = 'changed'): Change => ({ path: `dmr.networks[0].${field}`, kind, secret: false })

  it('says the change as the login, once when id gives way to essid', () => {
    const saved = doc({ ...BM, id: 765432101 })
    const draft = doc({ ...BM, essid: 3 })
    expect(loginRows(change('id', 'removed'), saved, draft)).toEqual([{ name: 'BM: Login ID', value: '765432101 → 123456703' }])
    expect(loginRows(change('essid', 'added'), saved, draft)).toEqual([])
  })
  it('on an essid change alone, and for a login newly set', () => {
    expect(loginRows(change('essid'), doc({ ...BM, essid: 3 }), doc({ ...BM, essid: 4 }))).toEqual([{ name: 'BM: Login ID', value: '123456703 → 123456704' }])
    expect(loginRows(change('essid', 'added'), { dmr: { networks: [] } }, doc({ essid: 4 }))).toEqual([{ name: '1: Login ID', value: 'Not set → 123456704' }])
  })
  it('leaves other changes to the plain row', () => {
    expect(loginRows(change('name'), doc(BM), doc(BM))).toBeUndefined()
    expect(loginRows(change('id'), doc(BM), { dmr: { networks: [] } })).toBeUndefined()
  })
})
