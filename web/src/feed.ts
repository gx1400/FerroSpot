// Live status feed: `/api/v1/stream` (Server-Sent Events, decision 44). The
// server sends a snapshot first and then typed events for what changed;
// stream.ts applies them to the snapshot (events.ts), checks the result and
// reconnects; connection.ts shares one stream with the whole app
// (`useStatusFeed`).

import type { LookupSite } from './lookup.ts'

/** The DMR ID database's answer for a caller. */
export type CallerLookup = 'found' | 'not_found'

/** One call, from its start to its end (`crates/ferrospot/src/feed.rs`). */
export interface Call {
  mode: string
  /** `rf` (heard on the radio) or `network`. */
  source: string
  slot?: number
  from: string
  from_id?: number
  /** First name, from the DMR ID database (`crates/ferrospot/src/dmrid.rs`). */
  name?: string
  /** City, state and country, from the DMR ID database. */
  location?: string
  /** Whether the DMR ID database knows the caller; absent while the
   * hotspot has no database yet. */
  lookup?: CallerLookup
  to: string
  started: string
  /** Absent while the call is active. */
  duration_s?: number
  ber_pct?: number
  loss_pct?: number
  rssi_dbm?: number
  /** `start` (active), `end`, `lost`, `timeout`, `rejected`, `superseded`. */
  state: string
  /** Heard from the middle (no header): the duration is short of the
   * transmission, so it is never a kerchunk (#178). Absent when not late. */
  late_entry?: boolean
}

/** Overflow counts from MMDVM-Host's latest report (`feed/station.rs`). */
export interface Overflows {
  adc: number
  dac: number
  rx: number
  tx: number
  /** Status replies the counts are out of. */
  polls?: number
  /** Timestamp of the report. */
  at: string
}

/** The modem, as MMDVM-Host's `Modem` message describes it. */
export interface ModemInfo {
  /** MMDVM protocol version (1 or 2). */
  protocol?: number
  /** Firmware description (upstream `description`). */
  firmware?: string
  cpu?: string
  /** Modes the firmware supports; absent until a full report. */
  modes?: string[]
  /** `uart`, `udp`, `i2c` or `null`. */
  connection?: string
  /** Device path, I2C bus or UDP port. */
  port?: string
  speed?: number
  address?: string
  /** Protocol version MMDVM-Host doesn't know (`modem_problem` = `protocol`). */
  unknown_protocol?: number
  overflows?: Overflows
}

/** A `DMRGateway` network's latest `link` message. */
export interface NetworkLink {
  /** Upstream's action: `linking` (logged in), `unlinked` or `failed`. */
  action: string
  /** The login state (#193): `logged_in`, `unlinked`, `failed` or `unknown`.
   * Read it through `networkState`, which also covers a server without it. */
  state?: string
  /** For `failed`: `login`, `auth` (wrong password), `config`, `session`, `closed`, `timeout`… */
  reason?: string
  /** XLX module, if linked. */
  module?: string
  since: string
}

/** `YSFGateway`'s latest `link` message. */
export interface YsfGatewayLink {
  /** `linking`, `relinking`, `unlinked` or `failed`. */
  action: string
  reason?: string
  reflector?: string
  /** `fcs` or `ysf`. */
  protocol?: string
  since: string
}

/** One of `DStarGateway`'s links (decision 79), from its remote control. */
export interface DstarLink {
  /** Reflector and module, e.g. `XRF757 C`. */
  reflector: string
  /** `dextra`, `dplus`, `dcs` or `ccs`. */
  protocol: string
  /** The reflector answered; `false` while still linking. */
  linked: boolean
  /** The hotspot started it. */
  outgoing: boolean
}

/** Radio settings from the applied config. */
export interface Radio {
  rx_frequency_hz: number
  tx_frequency_hz: number
  duplex: boolean
}

/** One mode's state: enabled in the config, supported and faults from MMDVM-Host. */
export interface ModeState {
  enabled: boolean
  /** Whether the modem's firmware supports it; absent until it says. */
  supported?: boolean
  /** Modem `problem`, `modem_closed`, `unsupported` or `error`. */
  fault?: string
  /** Paused at runtime without a config change (#41); not sent yet. */
  paused?: boolean
}

/** Whether the radio can run a mode (#419, `capabilities.rs`). */
export interface Capability {
  /** `supported`, `unsupported_by_modem`, `unsupported_by_software` or
   * `unknown`; the decoder refuses anything else. */
  status: string
  /** Protocol 1 firmware lists no modes: MMDVM-Host's assumption. */
  assumed?: boolean
  /** `unsupported_by_modem`: `mmdvm` (with firmware and protocol when known) or `sx1255`. */
  radio?: string
  firmware?: string
  protocol?: number
  /** `unsupported_by_software`: what is missing, e.g. `p25_gateway` or `m17_on_mmdvm`. */
  needs?: string
}

/** One DMR network from the applied config and its master server. */
export interface DmrMaster {
  /** The name DMRGateway reports it by (the key in `dmr_networks`). */
  name: string
  enabled: boolean
  /** Master server and port; absent for an anonymous viewer (decision 53). */
  address?: string
  port?: number
  /** The ID it logs in with when not the station's DMR ID (an ESSID). */
  id?: number
}

/** The network an RF private call to the parrot reaches on one slot
 * (#446, `parrot_routes` in links/dmr.rs). */
export interface ParrotRoute {
  slot: number
  /** The private-call ID (BrandMeister's 9990). */
  private_call: number
  /** The key in `dmr_networks`. */
  network: string
}

/** DMR settings from the applied config, while DMR is on. */
export interface DmrSettings {
  color_code: number
  /** Timeslots carried: `[1, 2]` duplex, `[2]` simplex. */
  slots: number[]
  networks: DmrMaster[]
  /** Absent when no slot's parrot call has a known network. */
  parrot?: ParrotRoute[]
}

/** One ID the station logs in with, as RadioID lists it (#441, `dmrid/check.rs`). */
export interface IdResult {
  /** The ID looked up: the login ID without its ESSID. */
  id: number
  /** The first DMR network that logs in with it; absent for the station's DMR ID, which comes first. */
  network?: string
  /** `ok`, `missing` (not in RadioID) or `other` (listed for another callsign). */
  result: 'ok' | 'missing' | 'other'
  /** For `other`: the callsign RadioID has for the ID. */
  listed?: string
}

/** The station's IDs against RadioID's database. */
export interface IdCheck {
  /** The station's callsign they were checked against. */
  callsign: string
  ids: IdResult[]
}

/** Station facts from the applied config (`StationSettings`, feed/station.rs). */
export interface StationSettings {
  dmr_id: number
  /** The configured modem: `serial` or `null`. */
  modem: string
  modem_port?: string
  dmr?: DmrSettings
  /** `[web] lookup` (#304): where callsign lookup links go for a browser
   * that hasn't chosen in Display settings. */
  lookup?: LookupSite
  /** Absent while unknown (no database yet, the download or DMR off) and
   * for an anonymous viewer (decision 53). */
  radioid?: IdCheck
}

export interface Snapshot {
  /** Whether the server's feed is connected to the MQTT broker. */
  connected: boolean
  /** The hotspot's host name (#186): the host pill and the page title. */
  host?: string
  mode?: string
  modem_open?: boolean
  modem_problem?: string
  ysf_link?: string
  modem?: ModemInfo
  /** `DMRGateway` network name → its link (login) state. */
  dmr_networks?: Record<string, NetworkLink>
  ysf_gateway?: YsfGatewayLink
  /** `DStarGateway`'s links while D-Star is on (decision 79). */
  dstar_links?: DstarLink[]
  radio?: Radio
  /** MMDVM mode name (`DMR`, `YSF`) → its state. */
  modes?: Record<string, ModeState>
  /** Every mode FerroSpot knows → whether the radio can run it (#419). */
  capabilities?: Record<string, Capability>
  /** Station facts from the applied config. */
  station?: StationSettings
  /** Service name → timestamp of its last message. */
  services: Record<string, string>
  /** Newest first. */
  last_heard: Call[]
}

export type StreamState = 'connecting' | 'open' | 'error'

/** The stream's `heartbeat` event (#187), every `interval_ms` (5 s), so the
 * page can tell a quiet hotspot from one that has stopped sending. */
export interface Heartbeat {
  interval_ms: number
  /** The hotspot's clock, ms since the epoch. */
  server_ms: number
  /** FerroSpot version on the hotspot. */
  version: string
}

export interface Feed {
  stream: StreamState
  snapshot?: Snapshot
  /** The last frame failed the checks; `snapshot` is the last good one. */
  unreadable?: boolean
  /** The server's call history from the last `snapshot` event (#146),
   * newest first: older than `snapshot.last_heard` goes back. */
  history?: readonly Call[]
}

/** The feed with only the snapshot fields `K`: what one card reads
 * (`useFeedSlice` in connection.ts). A whole `Feed` fits it too. */
export type FeedOf<K extends keyof Snapshot> = Omit<Feed, 'snapshot'> & {
  snapshot?: Pick<Snapshot, K>
}

export const STREAM_URL = '/api/v1/stream'
/** The same events plus the whole last hour of calls in the `snapshot`
 * (decision 44's `history` topic, #234), for the Activity page. Without it
 * the snapshot carries only what the dashboard draws, so its first paint
 * doesn't wait for the history. */
export const HISTORY_STREAM_URL = `${STREAM_URL}?topics=calls,modem,links,services,health,config,apply,history`

/** The calls in a snapshot, or none before the first one. */
export function callsOf(snapshot: Pick<Snapshot, 'last_heard'> | undefined): Call[] {
  return snapshot?.last_heard ?? []
}
