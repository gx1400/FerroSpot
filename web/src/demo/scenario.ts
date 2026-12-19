// Public demo (decision 21): a scripted, looping hotspot whose state is a pure
// function of wall-clock time, so every visitor sees the same thing and tests
// can ask for any moment. Only built into `vite build --mode demo`.
//
// Callsigns and IDs are made up for the demo. Any match with a real station is
// a coincidence.
import type { Call, Snapshot } from '../feed.ts'

/** One loop of the scenario, in seconds. */
export const PERIOD_S = 180

/** The YSF reflector the demo links to, and when the link drops and returns. */
export const YSF_REFLECTOR = 'DEMO-REFLECTOR'
const YSF_UNLINKED = { from: 118, to: 132 }

/** The DMR network the demo is logged in to (the server's `dmr_networks`,
 * #193), logged in since the page's day began. */
export const DMR_NETWORK = 'BM'

/** The demo hotspot's name and radio (#186): a duplex hotspot on made-up
 * frequencies, DMR colour code 1. */
export const DEMO_HOST = 'demo-hotspot'
export const DEMO_RADIO = {
  rx_frequency_hz: 438_650_000,
  tx_frequency_hz: 433_650_000,
  duplex: true,
  dmr_color_code: 1,
} as const

/** The simulated modem dropout: MMDVM-Host loses its modem, then recovers. */
export const MODEM_DROPOUT = { from: 150, to: 166 }

interface Scripted {
  at: number
  dur: number
  mode: 'DMR' | 'YSF'
  source: 'rf' | 'network'
  from: string
  from_id?: number
  to: string
  slot?: number
  ber: number
  loss?: number
  rssi?: number
  end: Call['state']
}

/** Calls in one loop, by start offset in seconds. */
export const SCRIPT: readonly Scripted[] = [
  { at: 4, dur: 9, mode: 'DMR', source: 'rf', from: 'N0CALL', from_id: 1234567, to: 'TG 91', slot: 2, ber: 0.4, rssi: -63, end: 'end' },
  { at: 17, dur: 14, mode: 'DMR', source: 'network', from: 'K0DEMO', from_id: 2345678, to: 'TG 91', slot: 2, ber: 0, loss: 0.2, end: 'end' },
  { at: 36, dur: 6, mode: 'DMR', source: 'network', from: 'W0SIM', from_id: 3456789, to: 'TG 3100', slot: 2, ber: 0, loss: 3.1, end: 'lost' },
  { at: 50, dur: 11, mode: 'YSF', source: 'network', from: 'KD0SIM', to: YSF_REFLECTOR, ber: 0.1, end: 'end' },
  { at: 66, dur: 7, mode: 'YSF', source: 'rf', from: 'N0CALL', to: YSF_REFLECTOR, ber: 1.2, rssi: -71, end: 'end' },
  { at: 78, dur: 22, mode: 'DMR', source: 'network', from: 'AB0SIM', from_id: 4567890, to: 'TG 91', slot: 2, ber: 0, loss: 0, end: 'end' },
  { at: 104, dur: 5, mode: 'DMR', source: 'rf', from: 'N0CALL', from_id: 1234567, to: 'TG 9', slot: 2, ber: 6.8, rssi: -98, end: 'end' },
  { at: 134, dur: 12, mode: 'YSF', source: 'network', from: 'KC0DEMO', to: YSF_REFLECTOR, ber: 0.3, end: 'end' },
  { at: 168, dur: 8, mode: 'DMR', source: 'network', from: 'K0DEMO', from_id: 2345678, to: 'TG 3100', slot: 2, ber: 0, loss: 0.5, end: 'end' },
]

/** The server's last-heard list holds 50 calls (`LAST_HEARD_MAX` in
 * `crates/ferrospot/src/feed.rs`); the demo fills it the same way. */
export const HISTORY = 50
/** Loops replayed into the history: enough to fill it. */
const LOOPS = Math.ceil(HISTORY / SCRIPT.length) + 1
const SERVICES = ['mmdvm-host', 'dmr-gateway', 'ysf-gateway'] as const

const iso = (ms: number) => new Date(ms).toISOString()
const round1 = (n: number) => Math.round(n * 10) / 10

function inWindow(phase: number, w: { from: number; to: number }): boolean {
  return phase >= w.from && phase < w.to
}

function toCall(s: Scripted, startMs: number, nowMs: number): Call {
  const active = nowMs < startMs + s.dur * 1000
  return {
    mode: s.mode,
    source: s.source,
    ...(s.slot !== undefined && { slot: s.slot }),
    from: s.from,
    ...(s.from_id !== undefined && { from_id: s.from_id }),
    to: s.to,
    started: iso(startMs),
    ...(!active && { duration_s: s.dur }),
    ber_pct: s.ber,
    ...(s.loss !== undefined && { loss_pct: s.loss }),
    ...(s.rssi !== undefined && { rssi_dbm: s.rssi }),
    state: active ? 'start' : s.end,
  }
}

/** The hotspot's state at `nowMs` (milliseconds since the epoch). */
export function snapshotAt(nowMs: number): Snapshot {
  const periodMs = PERIOD_S * 1000
  const loopStart = Math.floor(nowMs / periodMs) * periodMs
  const phase = (nowMs - loopStart) / 1000
  const dropout = inWindow(phase, MODEM_DROPOUT)

  // This loop and enough earlier ones that the list is full from the first
  // second (and the heartbeat bar has something to show).
  const calls: Call[] = []
  for (let n = LOOPS - 1; n >= 0; n--) {
    const base = loopStart - n * periodMs
    for (const s of SCRIPT) {
      const start = base + s.at * 1000
      if (start <= nowMs) calls.push(toCall(s, start, nowMs))
    }
  }
  calls.sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
  const last_heard = calls.slice(0, HISTORY)

  const active = last_heard.find((c) => c.state === 'start')
  const mode = dropout ? 'error' : active ? active.mode : 'idle'

  const services: Record<string, string> = {}
  for (const [i, name] of SERVICES.entries()) {
    // Each program reports every few seconds, staggered.
    const ageMs = ((nowMs / 1000 + i * 2) % 5) * 1000
    services[name] = iso(nowMs - round1(ageMs))
  }

  return {
    connected: true,
    host: DEMO_HOST,
    mode,
    modem_open: !dropout,
    ...(dropout && { modem_problem: 'No reply from the modem (simulated fault)' }),
    ...(!inWindow(phase, YSF_UNLINKED) && { ysf_link: YSF_REFLECTOR }),
    dmr_networks: {
      [DMR_NETWORK]: {
        action: 'linking',
        state: 'logged_in',
        reason: 'network',
        since: iso(Math.floor(nowMs / 86_400_000) * 86_400_000),
      },
    },
    radio: DEMO_RADIO,
    // During the dropout every enabled mode is faulted, as the server does.
    modes: Object.fromEntries(
      (['DMR', 'YSF'] as const).map((m) => [
        m,
        { enabled: true, supported: true, ...(dropout && { fault: 'modem_closed' }) },
      ]),
    ),
    services,
    last_heard,
  }
}
