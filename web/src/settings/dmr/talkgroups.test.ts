// A slot's talkgroup choice in the config (#510): what each choice writes,
// and that a hand-written rule is never touched.
import { describe, expect, it } from 'vitest'
import type { Change } from '../api.ts'
import type { Doc } from '../toml.ts'
import { talkgroupRows } from '../words.ts'
import { carriedSlots, slotChoice, WEB_SWITCH_RULE, withSlotChoice } from './talkgroups.ts'

const PRESET2 = [2, 1, 4000, 5000, 9, 9_999_999, 9990, 4000]
const CUSTOM = [2, 1, 4000, 5000, 9, 999_999]
const net = (extra: Doc = {}): Doc => ({ name: 'BM', address: 'bm.brandmeister.network', pass_all_tg: [1, 2], ...extra })

describe('a slot’s talkgroup choice', () => {
  it('is the issue’s preset: exclusions 9990 (parrot) and 4000', () => {
    expect(WEB_SWITCH_RULE).toEqual([1, 4000, 5000, 9, 9_999_999, 9990, 4000])
  })

  it('reads Radio only, Radio and web, and a custom rule', () => {
    expect(slotChoice(net(), 2)).toBe('radio')
    expect(slotChoice(net({ tg_dyn_rewrite: [PRESET2] }), 2)).toBe('web')
    expect(slotChoice(net({ tg_dyn_rewrite: [PRESET2] }), 1)).toBe('radio')
    expect(slotChoice(net({ tg_dyn_rewrite: [CUSTOM] }), 2)).toBe('custom')
    // The preset beside a rule of the user's own: still custom.
    expect(slotChoice(net({ tg_dyn_rewrite: [PRESET2, CUSTOM] }), 2)).toBe('custom')
    // The preset with one more exclusion is not the preset.
    expect(slotChoice(net({ tg_dyn_rewrite: [[...PRESET2, 7]] }), 2)).toBe('custom')
  })

  it('Radio and web writes the preset once and keeps the slot in pass_all_tg', () => {
    const web = withSlotChoice(net({ pass_all_tg: [1] }), 2, 'web')
    expect(web.tg_dyn_rewrite).toEqual([PRESET2])
    expect(web.pass_all_tg).toEqual([1, 2])
    expect(withSlotChoice(web, 2, 'web')).toEqual(web)
    expect(withSlotChoice(net(), 2, 'web').pass_all_tg).toEqual([1, 2])
  })

  it('Radio only removes only the preset rule', () => {
    const slot1 = [1, 1, 4000, 5000, 9, 9_999_999, 9990, 4000]
    const both = net({ tg_dyn_rewrite: [slot1, PRESET2] })
    expect(withSlotChoice(both, 2, 'radio')).toEqual(net({ tg_dyn_rewrite: [slot1] }))
    // No rule left: no key, as before the change; pass_all_tg stays.
    expect(withSlotChoice(net({ tg_dyn_rewrite: [PRESET2] }), 2, 'radio')).toEqual(net())
  })

  it('never changes a slot with a custom rule, nor another slot’s', () => {
    const custom = net({ tg_dyn_rewrite: [CUSTOM] })
    expect(withSlotChoice(custom, 2, 'web')).toBe(custom)
    expect(withSlotChoice(custom, 2, 'radio')).toBe(custom)
    expect(withSlotChoice(custom, 1, 'web').tg_dyn_rewrite).toEqual([CUSTOM, [1, ...WEB_SWITCH_RULE]])
  })

  it('carries both slots in duplex, slot 2 in simplex', () => {
    expect(carriedSlots({ station: { duplex: true } })).toEqual([1, 2])
    expect(carriedSlots({ station: { duplex: false } })).toEqual([2])
    expect(carriedSlots({})).toEqual([2])
  })
})

describe('a slot’s talkgroup choice in the review', () => {
  const change: Change = { path: 'dmr.networks[0].tg_dyn_rewrite', kind: 'added', secret: false }
  const doc = (n: Doc): Doc => ({ station: { duplex: true }, dmr: { networks: [n] } })

  it('says each changed slot’s choice in words', () => {
    expect(talkgroupRows(change, doc(net()), doc(net({ tg_dyn_rewrite: [PRESET2] })))).toEqual([
      { name: 'BM: Slot 2 talkgroups', value: 'Radio only → Radio and web' },
    ])
    expect(talkgroupRows(change, doc(net({ tg_dyn_rewrite: [PRESET2] })), doc(net({ tg_dyn_rewrite: [CUSTOM] })))).toEqual([
      { name: 'BM: Slot 2 talkgroups', value: 'Radio and web → Custom rule' },
    ])
  })

  it('leaves other changes, and ones no carried slot shows, to the plain row', () => {
    expect(talkgroupRows({ ...change, path: 'dmr.networks[0].pass_all_tg' }, doc(net()), doc(net()))).toBeUndefined()
    // Simplex: a change on slot 1 isn't one the form shows.
    const simplex = (n: Doc): Doc => ({ dmr: { networks: [n] } })
    expect(talkgroupRows(change, simplex(net()), simplex(net({ tg_dyn_rewrite: [[1, ...WEB_SWITCH_RULE]] })))).toBeUndefined()
    // A new network: every slot was on Radio only; unnamed by its number.
    expect(talkgroupRows(change, { dmr: { networks: [] } }, doc({ tg_dyn_rewrite: [PRESET2] }))).toEqual([
      { name: '1: Slot 2 talkgroups', value: 'Radio only → Radio and web' },
    ])
    expect(talkgroupRows(change, doc(net()), { dmr: { networks: [] } })).toBeUndefined()
  })
})
