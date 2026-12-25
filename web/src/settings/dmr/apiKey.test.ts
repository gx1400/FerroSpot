// The key check line's state for a BrandMeister API key (#508): one per
// server status, and none where the line would say nothing true.
import { describe, expect, it } from 'vitest'
import { PLACEHOLDER } from '../model.ts'
import type { Doc } from '../toml.ts'
import { keyCheck } from './apiKey.ts'

const bm = (extra: Doc = {}): Doc => ({ name: 'BM', address: 'master.brandmeister.network', api_key: PLACEHOLDER, ...extra })
const config = (networks: Doc[], enabled = true): Doc => ({ dmr: { enabled, networks } })
const at = (i: number) => ['dmr', 'networks', i, 'api_key']

describe('the key check line', () => {
  it('says each status the server reports about this network', () => {
    const c = config([bm()])
    expect(keyCheck(c, c, at(0), { network: 'BM', status: 'valid' })).toBe('valid')
    expect(keyCheck(c, c, at(0), { network: 'BM', status: 'refused' })).toBe('refused')
    expect(keyCheck(c, c, at(0), { network: 'BM', status: 'unreachable' })).toBe('unreachable')
    // Not set on the hotspot yet, no report (withdrawn after a change), or
    // one about another network: the check is still to come.
    expect(keyCheck(c, c, at(0), { network: 'BM', status: 'not_set' })).toBe('notChecked')
    expect(keyCheck(c, c, at(0))).toBe('notChecked')
    expect(keyCheck(c, c, at(0), { network: 'TGIF', status: 'valid' })).toBe('notChecked')
  })

  it('says nothing about a key that isn’t saved, or is being changed or removed', () => {
    const saved = config([bm()])
    expect(keyCheck(config([bm({ api_key: undefined })]), config([bm({ api_key: undefined })]), at(0))).toBeUndefined()
    expect(keyCheck(saved, config([bm({ api_key: 'typed' })]), at(0))).toBeUndefined()
    expect(keyCheck(saved, config([bm({ api_key: undefined })]), at(0))).toBeUndefined()
  })

  it('speaks only for the network the hotspot checks: the first enabled BrandMeister one, while DMR is on', () => {
    const two = config([bm({ enabled: false }), { name: 'TGIF', address: 'tgif.network' }, bm({ name: 'BM2' })])
    expect(keyCheck(two, two, at(0))).toBeUndefined()
    expect(keyCheck(two, two, at(2), { network: 'BM2', status: 'valid' })).toBe('valid')
    const off = config([bm()], false)
    expect(keyCheck(off, off, at(0))).toBeUndefined()
    const none: Doc = { dmr: { enabled: true } }
    expect(keyCheck(none, none, at(0))).toBeUndefined()
    expect(keyCheck({}, {}, at(0))).toBeUndefined()
  })
})
