// The status bar's radio pills (#186, docs/ux.md "Status bar"): which hotspot
// this is (host), where it is on the air (frequency) and the values an
// operator checks first per mode (DMR colour code and talkgroups, YSF room,
// M17 reflector and module).
// Pure and unit-tested; StatusBar.tsx draws them.
import { callsOf, type Call, type Radio, type Snapshot } from './feed.ts'
import { dstarRows, dstarSummary } from './dstarStatus.ts'
import { t } from './i18n/index.ts'
import { dmrNetworkStatus, m17On, m17RowStatus, m17Target, modeEnabled as enabled, ysfLinkState, type Status } from './status.ts'

/** One row of a pill's detail sheet. */
export type DetailRow = readonly [label: string, value: string]

export interface RadioPill {
  id: 'host' | 'freq'
  /** Desktop text. */
  text: string
  /** Phone and tablet text (the frequency pill's short form). */
  short: string
  /** A word read out before the visible text (not shown): the accessible
   * name is "Hotspot ferro-pi5", which contains what is on screen. */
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

/** MHz exactly as configured, never rounded (#439): at least three decimals
 * (`438.800`), more when the config has them (`438.8125`, `438.80625`). */
export function exactMhz(hz: number): string {
  return (hz / 1e6).toFixed(6).replace(/0{1,3}$/, '')
}

/** The radio's offset, transmit minus receive (the hotspot's frequencies
 * swapped): `+5.000`, and its direction in words, which a screen reader
 * doesn't skip the way it skips "−". Undefined on simplex. */
export function radioOffset(radio: Radio): { mhz: string; words: string } | undefined {
  const hz = radio.rx_frequency_hz - radio.tx_frequency_hz
  if (hz === 0) return undefined
  const size = exactMhz(Math.abs(hz))
  return hz > 0
    ? { mhz: `+${size}`, words: t('program.radio.above', { mhz: size }) }
    : { mhz: `−${size}`, words: t('program.radio.below', { mhz: size }) }
}

/** The hotspot's name: the current radio's display name once it has one
 * (decision 32, #181), else the host name from the snapshot. */
export function hostPill(name: string | undefined): RadioPill | undefined {
  if (!name) return undefined
  return {
    id: 'host',
    text: name,
    short: name,
    label: 'Hotspot',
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
  // The sheet gives every frequency exactly, like the radio rows below it
  // (6.25 kHz steps need five decimals); the pill itself stays short.
  const txExact = exactMhz(radio.tx_frequency_hz)
  const rxExact = exactMhz(radio.rx_frequency_hz)
  // The radio's side in the Program your radio sheet's order and words (#439):
  // it receives where the hotspot transmits, and the other way round.
  const offset = radioOffset(radio)
  const radioRows: DetailRow[] = [
    [t('program.radio.receives'), t('program.radio.mhz', { mhz: exactMhz(radio.tx_frequency_hz) })],
    [t('program.radio.transmits'), t('program.radio.mhz', { mhz: exactMhz(radio.rx_frequency_hz) })],
    [
      'Radio offset',
      offset
        ? t('program.radio.offsetWords', { offset: offset.mhz, words: offset.words })
        : t('program.radio.noOffset'),
    ],
  ]
  if (!offset) {
    return {
      id: 'freq',
      text: `${tx} MHz`,
      short: tx,
      label: 'Frequency',
      title: 'Frequency',
      rows: [['Hotspot', `${txExact} MHz (simplex)`], ...radioRows],
    }
  }
  return {
    id: 'freq',
    text: `TX ${tx} · RX ${rx} MHz`,
    short: `${tx} ↔ ${rx}`,
    label: 'Frequency',
    title: 'Frequency',
    rows: [['Hotspot transmits', `${txExact} MHz`], ['Hotspot receives', `${rxExact} MHz`], ...radioRows],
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
  id: 'dstar' | 'dmr' | 'ysf' | 'm17'
  /** The mode, shown first: `DMR`. */
  label: string
  /** The link state; its tone colours the pill. */
  status: Status
  /** Values after the state: `CC1 · TS2 313136 +1`. */
  values: string[]
  /** The whole state in words: the pill's tooltip. */
  name: string
  rows: DetailRow[]
  note?: string
}

/** D-Star (#634, criteria line 15): the Networks card's D-Star row in tone
 * and words, or its REF rows' trouble; the sheet lists those rows.
 * `undefined` while D-Star is off. */
export function dstarPill(snapshot: Snapshot | undefined, time?: (iso: string) => string): ModePill | undefined {
  const rows = dstarRows(snapshot, time)
  const status = dstarSummary(rows)
  if (!status) return undefined
  const said = (s: Status) => (s.detail ? `${s.text}. ${s.detail}` : s.text)
  return {
    id: 'dstar',
    label: 'D-Star',
    status,
    values: [],
    name: `D-Star ${said(status)}`,
    rows: rows.map((r): DetailRow => [r.label, said(r.status)]),
  }
}

/** DMR: the network login state, the colour code and the talkgroups heard
 * per slot (`TS2 313136 +1`: one more heard). `undefined` when DMR is off. */
export function dmrPill(snapshot: Snapshot | undefined, waiting: Status): ModePill | undefined {
  if (!enabled(snapshot, 'DMR')) return undefined
  const status = snapshot ? dmrNetworkStatus({ stream: 'open', snapshot }, true) : waiting
  const cc = snapshot?.station?.dmr?.color_code
  const slots = slotTalkgroups(callsOf(snapshot))
  const nets = Object.keys(snapshot?.dmr_networks ?? {})
  const loggedIn = status.tone === 'ok' && nets.length > 0
  const values = [
    ...(loggedIn ? nets : []),
    ...(cc === undefined ? [] : [`CC${cc}`]),
    ...slots.map(({ slot, talkgroups: [first, ...rest] }) =>
      rest.length ? `TS${slot} ${first} +${rest.length}` : `TS${slot} ${first}`,
    ),
  ]
  const rows: DetailRow[] = [
    [
      'Network',
      loggedIn ? `${nets.join(', ')}, logged in` : status.text,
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
    loggedIn ? `DMR ${status.text} to ${nets.join(', ')}` : `DMR ${status.text}`,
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

/** YSF: *Linked* and the room (`US-KCWide`), or *Unlinked*. `undefined` when YSF is off. */
export function ysfPill(snapshot: Snapshot | undefined, waiting: Status): ModePill | undefined {
  if (!enabled(snapshot, 'YSF')) return undefined
  const link = snapshot ? ysfLinkState(snapshot) : undefined
  const room = link?.room
  const status: Status = link?.status ?? waiting
  const protocol = snapshot?.ysf_gateway?.protocol?.toUpperCase()
  return {
    id: 'ysf',
    label: 'YSF',
    status,
    values: room ? [room] : [],
    name: snapshot?.ysf_link
      ? `YSF linked to ${room}`
      : room
        ? `YSF ${t('dashboard.ysf.linking', { reflector: room })}`
        : `YSF ${status.text}`,
    rows: [['Room', room ?? 'Not linked'], ...(protocol ? [['Protocol', protocol] as const] : [])],
  }
}

/** M17 (#275): *Linked* and the reflector and module (`M17-M17 C`),
 * *Linking*, *Unlinked* (amber, as for YSF: M17's calls go nowhere), or the
 * link's trouble in words. `undefined` on a hotspot without M17: it shows
 * only while the config turns M17 on (`m17On`; m17-gateway's reports count
 * only from an older server with no `modes`). */
export function m17Pill(snapshot: Snapshot | undefined): ModePill | undefined {
  if (!snapshot || !m17On(snapshot)) return undefined
  const link = snapshot.m17_gateway
  const target = m17Target(link)
  const reported = Boolean(snapshot.services['m17-gateway'])
  const row = m17RowStatus(link, reported)
  const linked = row.tone === 'ok'
  const linking = !linked && link?.action === 'linking'
  // Before m17-gateway reports at all, the pill says what the Networks row says.
  const status: Status = linked
    ? { tone: 'ok', text: t('statusBar.state.linked') }
    : linking
      ? { tone: 'pending', text: t('dashboard.m17.linking', { reflector: 'none' }) }
      : reported && (!link || link.action === 'unlinked')
        ? { tone: 'warn', text: t('statusBar.state.unlinked') }
        : row
  const state = linking && target ? t('dashboard.m17.linking', { reflector: target }) : status.text
  return {
    id: 'm17',
    label: 'M17',
    status,
    values: target && (linked || linking) ? [target] : [],
    name:
      linked && target ? t('statusBar.m17.linkedName', { reflector: target }) : t('statusBar.m17.stateName', { state }),
    rows: [[t('statusBar.m17.reflector'), target ?? t('statusBar.m17.notLinked')]],
  }
}
