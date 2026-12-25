// What a folded card shows in its header row (#260, docs/ux.md "Card
// anatomy"): a few small pills, built from the same values and status rules
// as the open card, so they follow the live feed. Pure, unit-tested.
import type { Radio } from '../feed.ts'
import { isDegraded, summaryStatus, type Status, type Tone } from '../status.ts'
import type { ModeChip, NetworkRow } from './tiles.ts'
import { dstarSummary } from '../dstarStatus.ts'

export interface SummaryPill {
  /** Stable key and test id suffix. */
  id: string
  tone?: Tone
  /** Short, as shown. */
  text: string
  /** In words, for hover and screen readers. */
  state: string
}

/** Short names for the services pills: `host dmrgw ysfgw mqtt`, `m17gw`. */
const SHORT_SERVICE: Record<string, string> = {
  'mqtt-broker': 'mqtt',
  'mmdvm-host': 'host',
  'dmr-gateway': 'dmrgw',
  'ysf-gateway': 'ysfgw',
  'mmdvm-display': 'display',
  'm17-gateway': 'm17gw',
  'dstar-gateway': 'dstargw',
}

export interface ServiceState {
  id: string
  name: string
  status: Status
}

/** One pill per service: its tone and a short name. */
export const servicePills = (services: readonly ServiceState[]): SummaryPill[] =>
  services.map(({ id, name, status }) => ({
    id,
    tone: status.tone,
    text: SHORT_SERVICE[id] ?? id,
    state: `${name}: ${status.text}`,
  }))

const withDetail = (s: Status) => (s.detail ? `${s.text}. ${s.detail}` : s.text)

/** One pill per network: `BM`, `YSF US-KCWide`, and the state in words when
 * it needs a look (`BM Auth failed`). */
export function networkPills(rows: readonly NetworkRow[]): SummaryPill[] {
  // D-Star is one pill: its row's state, or its REF rows' trouble (#634).
  const dstar = dstarSummary(rows)
  const shown = rows.filter((r) => !r.id.startsWith('dstar-ref'))
  return shown.map(({ id, label, status: own }) => {
    const status = id === 'dstar' && dstar ? dstar : own
    let text = label.startsWith('DMR ') ? label.slice(4) : label
    const linked = /^Linked to (.+)$/.exec(status.text)
    if (status.tone === 'ok' && linked) text = `${text} ${linked[1]}`
    else if (isDegraded(status)) text = `${text} ${status.text}`
    return { id, tone: status.tone, text, state: `${label}: ${withDetail(status)}` }
  })
}

/** The modes that are on (`DMR`, `YSF`) with their state's tone. */
export function modePills(chips: readonly ModeChip[]): SummaryPill[] {
  const on = chips.filter((c) => c.state !== 'disabled')
  if (on.length === 0) return [{ id: 'none', tone: 'pending', text: 'None on', state: 'No modes are on' }]
  return on.map((c) => ({
    id: c.key,
    tone: c.tone,
    text: c.mode,
    state: `${c.mode}: ${c.state === 'fault' && c.detail ? `${c.text}. ${c.detail}` : c.text}`,
  }))
}

/** System health in one pill: `OK`, `Checking`, or how many rows need a look. */
export function healthPill(rows: readonly (readonly [label: string, status: Status])[]): SummaryPill {
  const summary = summaryStatus(rows.map(([, s]) => s))
  if (!isDegraded(summary)) {
    return { id: 'health', tone: summary.tone, text: summary.tone === 'ok' ? 'OK' : summary.text, state: summary.text }
  }
  const bad = rows.filter(([, s]) => isDegraded(s)).map(([label]) => label)
  return { id: 'health', tone: summary.tone, text: String(bad.length), state: `${summary.text}: ${bad.join(', ')}` }
}

/** MHz the short way: three decimals, four for a 12.5 kHz step (`438.8125`). */
export function shortMhz(hz: number): string {
  const s = (hz / 1e6).toFixed(4)
  return s.endsWith('0') ? s.slice(0, -1) : s
}

/** The radio in a few words: `438.650/433.650 · duplex` (RX/TX) or
 * `438.650 · simplex`, and the same in full for screen readers. */
export function radioLine(radio: Radio | undefined): { text: string; state: string } | undefined {
  if (!radio) return undefined
  const rx = shortMhz(radio.rx_frequency_hz)
  const tx = shortMhz(radio.tx_frequency_hz)
  return rx === tx && !radio.duplex
    ? { text: `${rx} · simplex`, state: `${rx} MHz, simplex` }
    : { text: `${rx}/${tx} · ${radio.duplex ? 'duplex' : 'split'}`, state: `RX ${rx} MHz, TX ${tx} MHz, ${radio.duplex ? 'duplex' : 'split'}` }
}
