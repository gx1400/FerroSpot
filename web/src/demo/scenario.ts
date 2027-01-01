// Public demo (decision 21): a scripted, looping hotspot whose state is a pure
// function of wall-clock time, so every visitor sees the same thing and tests
// can ask for any moment. Only built into `vite build --mode demo`.
//
// Callsigns and IDs are made up for the demo. Any match with a real station is
// a coincidence.
import type { RestartWait } from '../decode.ts'
import type { Call, Snapshot } from '../feed.ts'

/** One loop of the scenario, in seconds. */
export const PERIOD_S = 180

/** The YSF reflector the demo links to, and when the link drops and returns. */
export const YSF_REFLECTOR = 'DEMO-REFLECTOR'
const YSF_UNLINKED = { from: 118, to: 132 }

/** The DMR network the demo is logged in to (the server's `dmr_networks`,
 * #193), logged in since the page's day began. */
export const DMR_NETWORK = 'BM'

/** The demo's modem, as MMDVM-Host reports an MMDVM_HS duplex hat. */
export const DEMO_MODEM: NonNullable<Snapshot['modem']> = {
  protocol: 1,
  firmware: 'MMDVM_HS_Dual_Hat-v1.6.1 20231115 14.7456MHz dual ADF7021 FW by CA6JAU (demo)',
  modes: ['D-Star', 'DMR', 'YSF', 'P25', 'NXDN', 'POCSAG'],
  connection: 'uart',
  port: '/dev/ttyAMA0',
  speed: 115200,
}

/** A duplex hotspot, UHF with a 5 MHz split. */
export const DEMO_RADIO = { rx_frequency_hz: 438_800_000, tx_frequency_hz: 433_800_000, duplex: true }

/** The applied config's station facts (`StationSettings` in feed/station.rs). */
export const DEMO_STATION: NonNullable<Snapshot['station']> = {
  dmr_id: 1234567,
  modem: 'serial',
  modem_port: '/dev/ttyAMA0',
  dmr: {
    color_code: 1,
    slots: [1, 2],
    networks: [{ name: DMR_NETWORK, enabled: true, address: 'demo.master.example', port: 62031, id: 123456701 }],
  },
}

/** The modes no radio runs yet: their gateways aren't packaged (`capabilities.rs`). */
export const DEMO_NOT_PACKAGED: NonNullable<Snapshot['capabilities']> = {
  P25: { status: 'unsupported_by_software', needs: 'p25_gateway' },
  NXDN: { status: 'unsupported_by_software', needs: 'nxdn_gateway' },
  POCSAG: { status: 'unsupported_by_software', needs: 'dapnet_gateway' },
}

/** What the demo's modem can run (#419): protocol 1 firmware lists no modes,
 * so MMDVM-Host's assumption; nothing runs M17 on an MMDVM modem yet (#421). */
export const DEMO_CAPABILITIES: NonNullable<Snapshot['capabilities']> = {
  'D-Star': { status: 'supported', assumed: true },
  DMR: { status: 'supported', assumed: true },
  YSF: { status: 'supported', assumed: true },
  M17: { status: 'unsupported_by_software', needs: 'm17_on_mmdvm' },
  ...DEMO_NOT_PACKAGED,
}

/** The demo hotspot's name (#186), made up. */
export const DEMO_HOST = 'demo-hotspot'

/** The demo hotspot's addresses (#972): wired with IPv6, and Wi-Fi.
 * Private and documentation addresses (RFC 3849), never a real one. */
export const DEMO_ADDRESSES: NonNullable<Snapshot['addresses']> = [
  { name: 'eth0', ipv4: '192.168.1.20', ipv6: '2001:db8:a1b2:10::20' },
  { name: 'wlan0', ipv4: '192.168.1.31' },
]
/** The demo radio's id (#181), made up, in the server's form. */
export const DEMO_RADIO_ID = '0DEM0RAD10000000000000000Z'

/** The simulated modem dropout: MMDVM-Host loses its modem, then recovers. */
export const MODEM_DROPOUT = { from: 150, to: 166 }

/** A DMR ID database update that waits for the DMR calls from 78 s to end
 * (the call at 104 s keeps it waiting; each ends 5 s of hang time later),
 * as the server's restart gate holds it (#179). Offsets in the loop. */
export const DMR_IDS_WAIT = { from: 82, to: 114 }

/** The restarts the server would list as `waiting` at `nowMs`. */
export function waitsAt(nowMs: number): RestartWait[] {
  const phase = (nowMs / 1000) % PERIOD_S
  if (phase < DMR_IDS_WAIT.from || phase >= DMR_IDS_WAIT.to) return []
  const since = Math.floor(nowMs / 1000 - (phase - DMR_IDS_WAIT.from))
  return [{ job: 'dmr_ids', services: ['mmdvm-host'], modes: ['DMR'], since, until: since + 600 }]
}

interface Scripted {
  at: number
  dur: number
  mode: 'DMR' | 'YSF'
  source: 'rf' | 'network'
  from: string
  from_id?: number
  /** Fake DMR ID database entries; no real person's data. */
  name?: string
  location?: string
  lookup?: Call['lookup']
  to: string
  slot?: number
  ber: number
  loss?: number
  rssi?: number
  end: Call['state']
  /** Heard from the middle (#178). */
  late?: true
}

/** A fake DMR ID database entry. */
function caller(name: string, location: string) {
  return { name, location, lookup: 'found' as const }
}

const DEMO_OPERATOR = caller('Demo', 'Kansas City, Missouri, United States')
const DANA = caller('Dana', 'Springfield, Missouri, United States')

/** Calls in one loop, by start offset in seconds. It has what the Activity
 * noise filters are for (#178): two kerchunks (key-ups under 1.5 s), a late
 * entry, and one YSF station heard on RF with a suffix (`KC0DEMO-ANN`) and
 * from the network without (`KC0DEMO`). */
export const SCRIPT: readonly Scripted[] = [
  { at: 4, dur: 9, mode: 'DMR', source: 'rf', from: 'N0CALL', from_id: 1234567, ...DEMO_OPERATOR, to: 'TG 91', slot: 2, ber: 0.4, rssi: -63, end: 'end' },
  { at: 17, dur: 14, mode: 'DMR', source: 'network', from: 'K0DEMO', from_id: 2345678, ...DANA, to: 'TG 91', slot: 2, ber: 0, loss: 0.2, end: 'end' },
  { at: 32, dur: 0.4, mode: 'DMR', source: 'rf', from: 'N0CALL', from_id: 1234567, ...DEMO_OPERATOR, to: 'TG 91', slot: 2, ber: 0, rssi: -64, end: 'end' },
  // An ID the database doesn't know stays a number.
  { at: 36, dur: 6, mode: 'DMR', source: 'network', from: '3456789', from_id: 3456789, lookup: 'not_found', to: 'TG 3100', slot: 2, ber: 0, loss: 3.1, end: 'lost' },
  { at: 50, dur: 11, mode: 'YSF', source: 'network', from: 'KD0SIM', ...caller('Kim', 'Omaha, Nebraska, United States'), to: YSF_REFLECTOR, ber: 0.1, end: 'end' },
  { at: 66, dur: 7, mode: 'YSF', source: 'rf', from: 'KC0DEMO-ANN', lookup: 'not_found', to: YSF_REFLECTOR, ber: 1.2, rssi: -71, end: 'end' },
  { at: 78, dur: 22, mode: 'DMR', source: 'network', from: 'AB0SIM', from_id: 4567890, ...caller('Alex', 'Wichita, Kansas, United States'), to: 'TG 91', slot: 2, ber: 0, loss: 0, end: 'end', late: true },
  { at: 104, dur: 5, mode: 'DMR', source: 'rf', from: 'N0CALL', from_id: 1234567, ...DEMO_OPERATOR, to: 'TG 9', slot: 2, ber: 6.8, rssi: -98, end: 'end' },
  { at: 120, dur: 0.3, mode: 'DMR', source: 'network', from: 'K0DEMO', from_id: 2345678, ...DANA, to: 'TG 3100', slot: 2, ber: 0, loss: 0, end: 'end' },
  { at: 134, dur: 12, mode: 'YSF', source: 'network', from: 'KC0DEMO', lookup: 'not_found', to: YSF_REFLECTOR, ber: 0.3, end: 'end' },
  { at: 168, dur: 8, mode: 'DMR', source: 'network', from: 'K0DEMO', from_id: 2345678, ...DANA, to: 'TG 3100', slot: 2, ber: 0, loss: 0.5, end: 'end' },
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
    ...(s.name !== undefined && { name: s.name }),
    ...(s.location !== undefined && { location: s.location }),
    ...(s.lookup !== undefined && { lookup: s.lookup }),
    to: s.to,
    started: iso(startMs),
    ...(!active && { duration_s: s.dur }),
    ber_pct: s.ber,
    ...(s.loss !== undefined && { loss_pct: s.loss }),
    ...(s.rssi !== undefined && { rssi_dbm: s.rssi }),
    state: active ? 'start' : s.end,
    ...(s.late && { late_entry: true }),
  }
}

/** Every call that started in the hour up to `nowMs`, newest first: the
 * server's whole history (the `history` topic, #146), as the Activity page
 * gets it. */
export function hourAt(nowMs: number): Call[] {
  const periodMs = PERIOD_S * 1000
  const from = nowMs - 60 * 60_000
  const calls: Call[] = []
  for (let base = Math.floor(nowMs / periodMs) * periodMs; base + periodMs > from; base -= periodMs) {
    for (const s of SCRIPT) {
      const start = base + s.at * 1000
      if (start > from && start <= nowMs) calls.push(toCall(s, start, nowMs))
    }
  }
  return calls.sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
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

  const ysfUnlinked = inWindow(phase, YSF_UNLINKED)
  const loopIso = (s: number) => iso(loopStart + s * 1000)
  // Each mode is faulted while the modem is gone, as the server reports it.
  const modeState = { enabled: true, supported: true, ...(dropout && { fault: 'modem_closed' }) }

  return {
    connected: true,
    host: DEMO_HOST,
    addresses: DEMO_ADDRESSES,
    radio_id: DEMO_RADIO_ID,
    radio_name: DEMO_HOST,
    mode,
    modem_open: !dropout,
    ...(dropout && { modem_problem: 'No reply from the modem (simulated fault)' }),
    ...(!ysfUnlinked && { ysf_link: YSF_REFLECTOR }),
    modem: DEMO_MODEM,
    ysf_gateway: ysfUnlinked
      ? { action: 'unlinked', reason: 'timer', since: loopIso(YSF_UNLINKED.from) }
      : {
          action: 'linking',
          reason: 'established',
          reflector: YSF_REFLECTOR,
          protocol: 'ysf',
          since: phase < YSF_UNLINKED.from ? loopIso(0) : loopIso(YSF_UNLINKED.to),
        },
    radio: DEMO_RADIO,
    modes: { DMR: modeState, YSF: modeState },
    capabilities: DEMO_CAPABILITIES,
    station: DEMO_STATION,
    dmr_networks: {
      [DMR_NETWORK]: {
        action: 'linking',
        state: 'logged_in',
        reason: 'network',
        since: iso(Math.floor(nowMs / 86_400_000) * 86_400_000),
      },
    },
    services,
    last_heard,
  }
}
