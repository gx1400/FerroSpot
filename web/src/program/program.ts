// *Program your radio* (#439, docs/ux.md "Program your radio"): what a radio
// needs to talk through this hotspot, gathered in one sheet (finding 31 of
// docs/research/hotspot-usability-2026.md). Pure and unit-tested; built only
// from what the web already has: the live snapshot (frequencies, duplex,
// colour code, slots, talkgroups heard) and, signed in, the link providers
// (`GET /api/v1/links`: the parrot and BrandMeister's statics, decision 85).
// A fact that isn't known is left out, never shown as "N/A".
import { callsOf, type Snapshot } from '../feed.ts'
import { t } from '../i18n/index.ts'
import type { Provider, StaticTalkgroup } from '../links/api.ts'
import { mhz, slotTalkgroups } from '../radioPills.ts'

export interface ProgramFact {
  id: string
  label: string
  value: string
  detail?: string
  /** Long values (talkgroup lists) take the whole row. */
  wide?: boolean
}

export interface ProgramSection {
  id: 'radio' | 'dmr' | 'ysf'
  title: string
  facts: ProgramFact[]
  note?: string
}

/** The snapshot fields the sheet reads. */
export const PROGRAM_FIELDS = ['radio', 'station', 'modes', 'last_heard', 'ysf_link'] as const
export type ProgramSnapshot = Pick<Snapshot, (typeof PROGRAM_FIELDS)[number]>

const freq = (hz: number) => t('program.radio.mhz', { mhz: mhz(hz) })

/** The radio's side: it receives where the hotspot transmits and transmits
 * where the hotspot receives. On simplex the two are the same. */
function radioSection(s: ProgramSnapshot): ProgramSection | undefined {
  const r = s.radio
  if (!r) return undefined
  const facts: ProgramFact[] = [
    { id: 'rx', label: t('program.radio.receives'), value: freq(r.tx_frequency_hz) },
    { id: 'tx', label: t('program.radio.transmits'), value: freq(r.rx_frequency_hz) },
  ]
  if (r.rx_frequency_hz === r.tx_frequency_hz) {
    facts.push({ id: 'offset', label: t('program.radio.offset'), value: t('program.radio.noOffset') })
    return { id: 'radio', title: t('program.radio.title'), facts, note: t('program.radio.simplex') }
  }
  const offsetHz = r.rx_frequency_hz - r.tx_frequency_hz
  const sign = offsetHz > 0 ? '+' : '−'
  facts.push({ id: 'offset', label: t('program.radio.offset'), value: t('program.radio.mhz', { mhz: sign + mhz(Math.abs(offsetHz)) }) })
  return {
    id: 'radio',
    title: t('program.radio.title'),
    facts,
    note: r.duplex ? t('program.radio.splitDuplex') : t('program.radio.splitSimplex'),
  }
}

const enabled = (s: ProgramSnapshot, mode: string) => s.modes?.[mode]?.enabled === true

/** The time slots a radio can use: the config's, else the rule (a duplex
 * hotspot carries both, a simplex one TS2). Undefined while DMR is off. */
export function programSlots(s: ProgramSnapshot): number[] | undefined {
  const dmr = s.station?.dmr
  if (dmr?.slots.length) return [...dmr.slots].sort((a, b) => a - b)
  if (!dmr && !enabled(s, 'DMR')) return undefined
  if (!s.radio) return undefined
  return s.radio.duplex ? [1, 2] : [2]
}

/** `TS2`, or `TS1 and TS2`. */
export function slotsText(slots: readonly number[]): string {
  const [a, b] = slots
  if (b === undefined) return t('program.dmr.slotValue', { slot: a ?? 0 })
  return t('program.dmr.slotPair', { a: a ?? 0, b })
}

const tgText = (g: StaticTalkgroup) =>
  g.name ? t('program.dmr.tgNamed', { tg: g.talkgroup, name: g.name }) : t('program.dmr.tg', { tg: g.talkgroup })

function dmrSection(s: ProgramSnapshot, dmr: Provider | undefined): ProgramSection | undefined {
  const slots = programSlots(s)
  const cc = s.station?.dmr?.color_code
  if (!slots && cc === undefined) return undefined
  const facts: ProgramFact[] = []
  if (cc !== undefined) facts.push({ id: 'cc', label: t('program.dmr.colourCode'), value: String(cc) })
  if (slots) {
    facts.push({
      id: 'slots',
      label: t('program.dmr.slot'),
      value: slotsText(slots),
      detail: slots.length === 1 ? t('program.dmr.slotSimplex') : t('program.dmr.slotDuplex'),
    })
    const heard = slotTalkgroups(callsOf(s))
    for (const slot of slots) {
      const statics = dmr?.slots.find((x) => x.slot === slot)?.statics ?? []
      const fixed = new Set(statics.map((g) => String(g.talkgroup)))
      const recent = (heard.find((h) => h.slot === slot)?.talkgroups ?? []).filter((tg) => !fixed.has(tg))
      const parts = [
        ...(statics.length ? [t('program.dmr.static', { list: statics.map(tgText).join(', ') })] : []),
        ...(recent.length ? [t('program.dmr.heard', { list: recent.map((tg) => t('program.dmr.tg', { tg })).join(', ') })] : []),
      ]
      if (parts.length) {
        facts.push({ id: `tg${slot}`, label: t('program.dmr.talkgroups', { slot }), value: parts.join(' · '), wide: true })
      }
    }
  }
  const parrot = dmr?.parrot
  if (parrot?.how === 'radio' && parrot.privateCall !== undefined) {
    const on = parrot.slots.filter((n) => !slots || slots.includes(n))
    facts.push({
      id: 'parrot',
      label: t('program.parrot'),
      value: t('program.dmr.parrotValue', { id: parrot.privateCall }),
      ...(on.length > 0 && { detail: t('program.dmr.parrotOn', { slots: slotsText(on) }) }),
    })
  }
  facts.push({ id: 'admit', label: t('program.dmr.admit'), value: t('program.dmr.admitValue') })
  return { id: 'dmr', title: t('program.dmr.title'), facts, note: t('program.dmr.advice') }
}

function ysfSection(s: ProgramSnapshot, ysf: Provider | undefined): ProgramSection | undefined {
  if (!enabled(s, 'YSF')) return undefined
  const facts: ProgramFact[] = []
  if (s.ysf_link) facts.push({ id: 'room', label: t('program.ysf.room'), value: s.ysf_link })
  const search = ysf?.parrot?.how === 'link' ? ysf.parrot.search : undefined
  if (search) {
    facts.push({
      id: 'parrot',
      label: t('program.parrot'),
      value: t('program.ysf.parrotValue'),
      detail: t('program.ysf.parrotSearch', { search }),
    })
  }
  return { id: 'ysf', title: t('program.ysf.title'), facts, note: t('program.ysf.note') }
}

/** The sheet's sections, in order; empty until the hotspot has said anything. */
export function programSections(
  s: ProgramSnapshot | undefined,
  providers: readonly Provider[] | undefined,
): ProgramSection[] {
  if (!s) return []
  const find = (mode: string) => providers?.find((p) => p.mode === mode)
  return [radioSection(s), dmrSection(s, find('dmr')), ysfSection(s, find('ysf'))].filter(
    (x): x is ProgramSection => !!x,
  )
}

/** The sheet as plain text, for a codeplug or CPS (*Copy as text*). */
export function programText(sections: readonly ProgramSection[]): string {
  const lines = [t('program.title')]
  for (const sec of sections) {
    lines.push('', sec.title)
    for (const f of sec.facts) {
      lines.push(
        f.detail
          ? t('program.textDetail', { label: f.label, value: f.value, detail: f.detail })
          : t('program.textLine', { label: f.label, value: f.value }),
      )
    }
    if (sec.note) lines.push(sec.note)
  }
  return lines.join('\n')
}
