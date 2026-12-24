// *Program your radio* (#439, docs/ux.md "Program your radio"): what a radio
// needs to talk through this hotspot, gathered in one sheet (finding 31 of
// docs/research/hotspot-usability-2026.md). Pure and unit-tested; built only
// from what the web already has: the live snapshot (frequencies, duplex,
// colour code, slots, talkgroups heard) and the link providers, read by
// someone signed in or an anonymous viewer (`GET /api/v1/links`: the parrot
// and BrandMeister's statics, decisions 85 and 98).
// A fact that isn't known is left out, never shown as "N/A".
import { callsOf, type Snapshot } from '../feed.ts'
import { t } from '../i18n/index.ts'
import type { Provider, StaticTalkgroup } from '../links/api.ts'
import { exactMhz, radioOffset, slotTalkgroups } from '../radioPills.ts'

export interface ProgramFact {
  id: string
  label: string
  value: string
  detail?: string
  /** Long values (talkgroup lists, the offset in words) take the whole row. */
  wide?: boolean
  /** Figures to match against the programming software: the Radio card's
   * mono digits, never translated. */
  mono?: boolean
}

export interface ProgramSection {
  id: 'radio' | 'dmr' | 'ysf'
  title: string
  facts: ProgramFact[]
  /** One line under the facts on why some are missing (the links call
   * failed: DMR's statics and parrot, YSF's parrot); `warn` adds the warning
   * icon. */
  notice?: { text: string; warn?: boolean }
  /** Lines under the facts, before the note (DMR: a slot on *Radio and web*). */
  hints?: string[]
  note?: string
  /** The note is about the hotspot's side: on screen, not in the copied text. */
  noteOnScreenOnly?: boolean
}

/** Why the statics and the parrot are missing, when they are: the links
 * call failed. Anyone who sees the sheet can read the links (decision 98). */
export type LinksGap = 'failed' | undefined

/** The gap for what the links call gave; while it loads there is none, the
 * rows arrive below the frequencies. */
export function linksGap(links: { providers?: unknown; error?: string }): LinksGap {
  return links.error && !links.providers ? 'failed' : undefined
}

/** The talkgroup a radio keys on a *Radio and web* slot (#510): replies come
 * back on it too, so it belongs in the channel's RX group list. */
const WEB_TG = 9

/** The snapshot fields the sheet reads. */
export const PROGRAM_FIELDS = ['radio', 'station', 'modes', 'last_heard', 'ysf_link'] as const
export type ProgramSnapshot = Pick<Snapshot, (typeof PROGRAM_FIELDS)[number]>

const freq = (hz: number) => t('program.radio.mhz', { mhz: exactMhz(hz) })

/** The radio's side: it receives where the hotspot transmits and transmits
 * where the hotspot receives. On simplex the two are the same. The offset is
 * the radio's (transmit minus receive), with its direction in words. */
function radioSection(s: ProgramSnapshot): ProgramSection | undefined {
  const r = s.radio
  if (!r) return undefined
  const facts: ProgramFact[] = [
    { id: 'rx', label: t('program.radio.receives'), value: freq(r.tx_frequency_hz), mono: true },
    { id: 'tx', label: t('program.radio.transmits'), value: freq(r.rx_frequency_hz), mono: true },
  ]
  const title = t('program.radio.title')
  const offset = radioOffset(r)
  if (!offset) {
    facts.push({ id: 'offset', label: t('program.radio.offset'), value: t('program.radio.noOffset'), wide: true })
    return { id: 'radio', title, facts, note: t('program.radio.simplex') }
  }
  facts.push({
    id: 'offset',
    label: t('program.radio.offset'),
    value: t('program.radio.mhz', { mhz: offset.mhz }),
    detail: offset.words,
    wide: true,
    mono: true,
  })
  const hotspot = { tx: exactMhz(r.tx_frequency_hz), rx: exactMhz(r.rx_frequency_hz) }
  return { id: 'radio', title, facts, note: t('program.radio.reverse', hotspot), noteOnScreenOnly: true }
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

function dmrSection(s: ProgramSnapshot, dmr: Provider | undefined, gap: LinksGap): ProgramSection | undefined {
  const slots = programSlots(s)
  const cc = s.station?.dmr?.color_code
  if (!slots && cc === undefined) return undefined
  const facts: ProgramFact[] = []
  const hints: string[] = []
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
      const cap = dmr?.slots.find((x) => x.slot === slot)
      const statics = cap?.statics ?? []
      const web = cap?.how === 'live' && cap.key === WEB_TG
      if (web) hints.push(t('program.dmr.adviceWeb', { slot }))
      const fixed = new Set([...statics.map((g) => String(g.talkgroup)), ...(web ? [String(WEB_TG)] : [])])
      const recent = (heard.find((h) => h.slot === slot)?.talkgroups ?? []).filter((tg) => !fixed.has(tg))
      const parts = [
        ...(web ? [t('program.dmr.web', { tg: WEB_TG })] : []),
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
  // The advice points at the talkgroup rows only when there are some.
  const listed = facts.some((f) => f.id.startsWith('tg'))
  const note = listed ? t('program.dmr.advice') : t('program.dmr.adviceYours')
  return {
    id: 'dmr',
    title: t('program.dmr.title'),
    facts,
    note,
    ...(gap && { notice: { text: t('program.dmr.linksFailed'), warn: true } }),
    ...(hints.length > 0 && { hints }),
  }
}

function ysfSection(s: ProgramSnapshot, ysf: Provider | undefined, gap: LinksGap): ProgramSection | undefined {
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
  return {
    id: 'ysf',
    title: t('program.ysf.title'),
    facts,
    note: t('program.ysf.note'),
    ...(gap && { notice: { text: t('program.ysf.linksFailed'), warn: true } }),
  }
}

/** The sheet's sections, in order; empty until the hotspot has said anything. */
export function programSections(
  s: ProgramSnapshot | undefined,
  providers: readonly Provider[] | undefined,
  gap?: LinksGap,
): ProgramSection[] {
  if (!s) return []
  const find = (mode: string) => providers?.find((p) => p.mode === mode)
  return [radioSection(s), dmrSection(s, find('dmr'), gap), ysfSection(s, find('ysf'), gap)].filter(
    (x): x is ProgramSection => !!x,
  )
}

/** The sheet as plain text for a notes app beside the programming software
 * (*Copy as text*): one fact per line, a blank line between sections. The
 * first line names the hotspot; the note with its own frequencies stays out,
 * as only the radio's belong there. */
export function programText(sections: readonly ProgramSection[], hotspot?: string): string {
  const lines = [hotspot ? t('program.textTitle', { name: hotspot }) : t('program.title')]
  for (const sec of sections) {
    lines.push('', sec.title)
    for (const f of sec.facts) {
      lines.push(
        f.detail
          ? t('program.textDetail', { label: f.label, value: f.value, detail: f.detail })
          : t('program.textLine', { label: f.label, value: f.value }),
      )
    }
    if (sec.notice) lines.push(sec.notice.text)
    lines.push(...(sec.hints ?? []))
    if (sec.note && !sec.noteOnScreenOnly) lines.push(sec.note)
  }
  return lines.join('\n')
}
