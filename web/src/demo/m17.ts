// The public demo's M17 hotspot (#275, decision 51), opened with `?demo-m17`:
// m17-gateway drives an SX1255 radio on SPI instead of MMDVM-Host, links to
// a reflector and hears M17 calls from the radio and the network. It mirrors
// `ferrospot-sim --scenario m17`. Like the default demo, the state is a pure
// function of wall-clock time.
//
// Callsigns are made up for the demo. Any match with a real station is a
// coincidence.
import type { Call, Snapshot } from '../feed.ts'
import { DEMO_ADDRESSES, DEMO_HOST, DEMO_NOT_PACKAGED, DEMO_RADIO_ID, PERIOD_S } from './scenario.ts'

/** The reflector and module the demo links to, and when it stops answering. */
export const M17_REFLECTOR = 'M17-DEMO'
export const M17_MODULE = 'C'
export const M17_RELINKING = { from: 118, to: 132 }

/** The SX1255 radio as m17-gateway reports it: no MMDVM firmware. */
export const M17_MODEM: NonNullable<Snapshot['modem']> = {
  firmware: 'SX1255 (demo)',
  modes: ['M17'],
  connection: 'spi',
  port: '/dev/spidev0.0',
}

/** What the SX1255 shield can run (#419): M17 only. */
const NOT_SX1255 = { status: 'unsupported_by_modem', radio: 'sx1255' }
export const M17_CAPABILITIES: NonNullable<Snapshot['capabilities']> = {
  'D-Star': NOT_SX1255,
  DMR: NOT_SX1255,
  YSF: NOT_SX1255,
  M17: { status: 'supported' },
  ...DEMO_NOT_PACKAGED,
}

/** A simplex hotspot on 70 cm. */
export const M17_RADIO = { rx_frequency_hz: 433_475_000, tx_frequency_hz: 433_475_000, duplex: false }

interface M17Scripted {
  at: number
  dur: number
  source: 'rf' | 'network'
  from: string
  to: string
  /** RF calls only: m17-gateway measures BER on the radio. */
  ber?: number
  end: 'end' | 'lost'
  late?: true
}

const ROOM = `${M17_REFLECTOR} ${M17_MODULE}`

/** Calls in one loop. RF calls have BER but, as with m17-gateway, never an
 * RSSI; one network call is a late entry, one RF call is lost. */
export const M17_SCRIPT: readonly M17Scripted[] = [
  { at: 6, dur: 8, source: 'rf', from: 'N0CALL', to: ROOM, ber: 0.6, end: 'end' },
  { at: 20, dur: 12, source: 'network', from: 'K0DEMO', to: ROOM, end: 'end' },
  { at: 40, dur: 0.6, source: 'rf', from: 'N0CALL', to: 'ALL', ber: 0, end: 'end' },
  { at: 48, dur: 15, source: 'network', from: 'KD0SIM', to: ROOM, end: 'end', late: true },
  { at: 72, dur: 9, source: 'rf', from: 'KC0DEMO', to: ROOM, ber: 2.4, end: 'lost' },
  { at: 92, dur: 11, source: 'network', from: 'AB0SIM', to: 'ALL', end: 'end' },
  { at: 140, dur: 7, source: 'rf', from: 'N0CALL', to: ROOM, ber: 0.3, end: 'end' },
  { at: 158, dur: 13, source: 'network', from: 'K0DEMO', to: ROOM, end: 'end' },
]

/** Enough loops that the 50-call list is full from the first second. */
const HISTORY = 50
const LOOPS = Math.ceil(HISTORY / M17_SCRIPT.length) + 1

const iso = (ms: number) => new Date(ms).toISOString()

function toCall(s: M17Scripted, startMs: number, nowMs: number): Call {
  const active = nowMs < startMs + s.dur * 1000
  return {
    mode: 'M17',
    source: s.source,
    from: s.from,
    to: s.to,
    started: iso(startMs),
    ...(!active && { duration_s: s.dur }),
    ...(s.ber !== undefined && !active && { ber_pct: s.ber }),
    state: active ? 'start' : s.end,
    ...(s.late && { late_entry: true }),
  }
}

/** Every M17 call that started in the hour up to `nowMs`, newest first: the
 * `history` topic's whole hour, as `hourAt` is for the default demo. */
export function m17HourAt(nowMs: number): Call[] {
  const periodMs = PERIOD_S * 1000
  const from = nowMs - 60 * 60_000
  const calls: Call[] = []
  for (let base = Math.floor(nowMs / periodMs) * periodMs; base + periodMs > from; base -= periodMs) {
    for (const s of M17_SCRIPT) {
      const start = base + s.at * 1000
      if (start > from && start <= nowMs) calls.push(toCall(s, start, nowMs))
    }
  }
  return calls.sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
}

/** The M17 hotspot's state at `nowMs` (milliseconds since the epoch). */
export function m17SnapshotAt(nowMs: number): Snapshot {
  const periodMs = PERIOD_S * 1000
  const loopStart = Math.floor(nowMs / periodMs) * periodMs
  const phase = (nowMs - loopStart) / 1000
  const calls: Call[] = []
  for (let n = LOOPS - 1; n >= 0; n--) {
    const base = loopStart - n * periodMs
    for (const s of M17_SCRIPT) {
      const start = base + s.at * 1000
      if (start <= nowMs) calls.push(toCall(s, start, nowMs))
    }
  }
  calls.sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
  const last_heard = calls.slice(0, HISTORY)
  const active = last_heard.find((c) => c.state === 'start')
  const relinking = phase >= M17_RELINKING.from && phase < M17_RELINKING.to
  const loopIso = (s: number) => iso(loopStart + s * 1000)
  const off = { enabled: false }
  return {
    connected: true,
    host: DEMO_HOST,
    addresses: DEMO_ADDRESSES,
    radio_id: DEMO_RADIO_ID,
    radio_name: DEMO_HOST,
    mode: active ? 'M17' : 'idle',
    modem_open: true,
    modem: M17_MODEM,
    m17_gateway: {
      action: relinking ? 'relinking' : 'linking',
      reason: relinking ? 'timer' : 'established',
      reflector: M17_REFLECTOR,
      module: M17_MODULE,
      since: relinking ? loopIso(M17_RELINKING.from) : phase < M17_RELINKING.from ? loopIso(0) : loopIso(M17_RELINKING.to),
    },
    radio: M17_RADIO,
    modes: { DMR: off, YSF: off, M17: { enabled: true, supported: true } },
    capabilities: M17_CAPABILITIES,
    // m17-gateway reports every few seconds.
    services: { 'm17-gateway': iso(nowMs - (Math.floor(nowMs / 1000) % 5) * 1000) },
    last_heard,
  }
}
