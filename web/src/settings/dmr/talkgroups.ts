// How each DMR slot of a BrandMeister network picks its talkgroups (#510,
// decision 107): *Radio only* (the slot passes every talkgroup, `pass_all_tg`)
// or *Radio and web* (that, plus the preset `TGDynRewrite` rule, so TG 9 from
// the radio talks on the talkgroup set on the Networks page). Any other rule
// on the slot is the user's own: *Custom rule*, kept as it is.
import { isTable, type Doc, type Value } from '../toml.ts'

/** The preset rule after its slot; the same as `WEB_SWITCH_RULE` in
 * crates/ferrospot-config/src/model.rs: from TG 1, disconnect PC 4000,
 * status PC 5000, to TG 9, range 9999999, excluding 9990 (the parrot, which
 * the rule would otherwise take as a talkgroup) and 4000. */
export const WEB_SWITCH_RULE: readonly number[] = [1, 4000, 5000, 9, 9_999_999, 9990, 4000]

export type SlotChoice = 'radio' | 'web' | 'custom'

const rules = (entry: Doc): Value[] => (Array.isArray(entry.tg_dyn_rewrite) ? entry.tg_dyn_rewrite : [])
const onSlot = (rule: Value, slot: number) => Array.isArray(rule) && rule[0] === slot
const isPreset = (rule: Value, slot: number) =>
  Array.isArray(rule) && rule.length === WEB_SWITCH_RULE.length + 1 && rule[0] === slot && WEB_SWITCH_RULE.every((v, i) => rule[i + 1] === v)

/** The slots the hotspot carries: both in duplex, slot 2 in simplex
 * (MMDVM-Host's simplex DMR slot; `slots` in links/dmr.rs). */
export function carriedSlots(doc: Doc): number[] {
  return isTable(doc.station) && doc.station.duplex === true ? [1, 2] : [2]
}

/** What `slot` of the network `entry` does now. */
export function slotChoice(entry: Doc, slot: number): SlotChoice {
  const own = rules(entry).filter((r) => onSlot(r, slot))
  if (own.length === 0) return 'radio'
  return own.every((r) => isPreset(r, slot)) ? 'web' : 'custom'
}

/** The network `entry` with `slot` set to `choice`: *Radio and web* adds the
 * preset rule once and the slot to `pass_all_tg`; *Radio only* removes only
 * the preset rule. Every other rule and slot stays as it is. A slot on
 * *Custom rule* is never changed. */
export function withSlotChoice(entry: Doc, slot: number, choice: 'radio' | 'web'): Doc {
  if (slotChoice(entry, slot) === 'custom') return entry
  const kept = rules(entry).filter((r) => !isPreset(r, slot))
  if (choice === 'radio') {
    // No rule left: the key goes, as in a config that never had one.
    const { tg_dyn_rewrite: _gone, ...rest } = entry
    return kept.length ? { ...rest, tg_dyn_rewrite: kept } : rest
  }
  const pass = Array.isArray(entry.pass_all_tg) ? entry.pass_all_tg : []
  return {
    ...entry,
    tg_dyn_rewrite: [...kept, [slot, ...WEB_SWITCH_RULE]],
    pass_all_tg: pass.includes(slot) ? pass : [...pass, slot].sort((a, b) => Number(a) - Number(b)),
  }
}
