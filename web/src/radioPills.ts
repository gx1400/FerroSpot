// The status bar's radio pills (#186, docs/ux.md "Status bar"): which hotspot
// this is (host), where it is on the air (frequency) and the values an
// operator checks first per mode (DMR colour code and talkgroups, YSF room).
// Pure and unit-tested; StatusBar.tsx draws them.
import { callsOf, type Call, type Radio, type Snapshot } from './feed.ts'
import { dmrNetworkStatus, type Status } from './status.ts'

/** One row of a pill's detail sheet. */
export type DetailRow = readonly [label: string, value: string]

export interface RadioPill {
  id: 'host' | 'freq'
  /** Desktop text. */
  text: string
  /** Phone and tablet text (the frequency pill's short form). */
  short: string
  /** Accessible name: "Hotspot ferro-pi5". */
  label: string
  title: string
  rows: DetailRow[]
  note?: string
}

/** MHz with at least three decimals (`438.750`), four for 12.5 kHz steps
 * (`438.8125`). */
export function mhz(hz: number): string {
  const s = (hz / 1e6).toFixed(4)
  return s.endsWith('0') ? s.slice(0, -1) : s
}

/** The hotspot's name: the current radio's display name once it has one
 * (decision 32, #181), else the host name from the snapshot. */
export function hostPill(name: string | undefined): RadioPill | undefined {
  if (!name) return undefined
  return {
    id: 'host',
    text: name,
    short: name,
    label: `Hotspot ${name}`,
    title: 'This hotspot',
    rows: [['Name', name]],
    note: 'The host name of the computer FerroSpot runs on. The browser tab shows it too.',
  }
}

/** Simplex `438.750 MHz`; split `TX 433.650 · RX 438.650 MHz` (the hotspot's
 * side, as in the config). The sheet adds what to program in a radio. */
export function freqPill(radio: Radio | undefined): RadioPill | undefined {
  if (!radio) return undefined
  const tx = mhz(radio.tx_frequency_hz)
  const rx = mhz(radio.rx_frequency_hz)
  if (radio.rx_frequency_hz === radio.tx_frequency_hz) {
    return {
      id: 'freq',
      text: `${tx} MHz`,
      short: tx,
      label: `Frequency ${tx} MHz`,
      title: 'Frequency',
      rows: [
        ['Hotspot', `${tx} MHz (simplex)`],
        ['Your radio', `${tx} MHz, no offset`],
      ],
    }
  }
  // The radio transmits where the hotspot listens, and the other way round.
  const offsetHz = radio.rx_frequency_hz - radio.tx_frequency_hz
  const offset = `${offsetHz > 0 ? '+' : '−'}${mhz(Math.abs(offsetHz))} MHz`
  return {
    id: 'freq',
    text: `TX ${tx} · RX ${rx} MHz`,
    short: `${tx} ↔ ${rx}`,
    label: `Transmit ${tx} MHz, receive ${rx} MHz`,
    title: 'Frequency',
    rows: [
      ['Hotspot transmits', `${tx} MHz`],
      ['Hotspot receives', `${rx} MHz`],
      ['Your radio receives', `${tx} MHz`],
      ['Your radio transmits', `${rx} MHz`],
      ['Radio offset', offset],
    ],
    note: radio.duplex ? 'Duplex: both time slots.' : 'Split frequency, simplex.',
  }
}

/** A talkgroup heard on one time slot. */
export interface SlotTalkgroups {
  slot: number
  /** Newest first, without repeats (`313136`, without `TG`). */
  talkgroups: string[]
}

const TG = /^TG\s*(\d+)$/

/** The talkgroups heard per time slot in the last-heard list, newest first.
 * The hotspot doesn't learn the network's static talkgroups (BrandMeister
 * keeps them), so this is what traffic shows. */
export function slotTalkgroups(calls: readonly Call[]): SlotTalkgroups[] {
  const bySlot = new Map<number, string[]>()
  for (const c of calls) {
    if (c.mode !== 'DMR' || !c.slot) continue
    const tg = TG.exec(c.to)?.[1]
    if (!tg) continue
    const list = bySlot.get(c.slot) ?? []
    if (!list.includes(tg)) list.push(tg)
    bySlot.set(c.slot, list)
  }
  return [...bySlot.entries()]
    .sort(([a], [b]) => a - b)
    .map(([slot, talkgroups]) => ({ slot, talkgroups }))
}

export interface ModePill {
  id: 'dmr' | 'ysf'
  /** The mode, shown first: `DMR`. */
  label: string
  /** The link state; its tone colours the pill. */
  status: Status
  /** Values after the state: `CC1 · TS2 313136 +1`. */
  values: string[]
  /** Accessible name. */
  name: string
  rows: DetailRow[]
  note?: string
}

const enabled = (s: Snapshot | undefined, mode: string) => s?.modes?.[mode]?.enabled !== false

/** DMR: the network login state, the colour code and the talkgroups heard
 * per slot (`TS2 313136 +1`: one more heard). `undefined` when DMR is off. */
export function dmrPill(snapshot: Snapshot | undefined, waiting: Status): ModePill | undefined {
  if (!enabled(snapshot, 'DMR')) return undefined
  const status = snapshot ? dmrNetworkStatus({ stream: 'open', snapshot }, true) : waiting
  const cc = snapshot?.radio?.dmr_color_code
  const slots = slotTalkgroups(callsOf(snapshot))
  const values = [
    ...(cc === undefined ? [] : [`CC${cc}`]),
    ...slots.map(({ slot, talkgroups: [first, ...rest] }) =>
      rest.length ? `TS${slot} ${first} +${rest.length}` : `TS${slot} ${first}`,
    ),
  ]
  const nets = Object.keys(snapshot?.dmr_networks ?? {})
  const rows: DetailRow[] = [
    [
      'Network',
      status.tone === 'ok' && nets.length ? `${nets.join(', ')}, logged in` : status.text,
    ],
    ['Colour code', cc === undefined ? 'Not known' : String(cc)],
    ...(slots.length
      ? slots.map(({ slot, talkgroups }): DetailRow => [
          `Time slot ${slot}`,
          talkgroups.map((t) => `TG ${t}`).join(', '),
        ])
      : [['Talkgroups', 'None heard yet'] as const]),
  ]
  const nameParts = [
    `DMR ${status.text}`,
    ...(cc === undefined ? [] : [`colour code ${cc}`]),
    ...slots.map(({ slot, talkgroups }) => `time slot ${slot} talkgroup ${talkgroups.join(', ')}`),
  ]
  return {
    id: 'dmr',
    label: 'DMR',
    status,
    values,
    name: nameParts.join(', '),
    rows,
    note:
      'Talkgroups are the ones heard recently, newest first. Static talkgroups set at the network ' +
      '(BrandMeister SelfCare) show once traffic arrives on them.',
  }
}

/** YSF: the linked room (`US-KCWide`), or *Unlinked*. `undefined` when YSF is off. */
export function ysfPill(snapshot: Snapshot | undefined, waiting: Status): ModePill | undefined {
  if (!enabled(snapshot, 'YSF')) return undefined
  const room =
    snapshot?.ysf_link ??
    (snapshot?.ysf_gateway?.action === 'linking' ? snapshot.ysf_gateway.reflector : undefined)
  const status: Status = !snapshot
    ? waiting
    : room
      ? { tone: 'ok', text: room }
      : { tone: 'pending', text: 'Unlinked' }
  const protocol = snapshot?.ysf_gateway?.protocol?.toUpperCase()
  return {
    id: 'ysf',
    label: 'YSF',
    status,
    values: [],
    name: room ? `YSF linked to ${room}` : `YSF ${status.text}`,
    rows: [['Room', room ?? 'Not linked'], ...(protocol ? [['Protocol', protocol] as const] : [])],
  }
}
