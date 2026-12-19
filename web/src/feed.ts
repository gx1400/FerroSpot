// Live status feed: `/api/v1/status/stream` (Server-Sent Events). The server
// sends the full snapshot first and again after every change, so the client
// only ever replaces its state. stream.ts checks each frame and reconnects;
// connection.ts shares one stream with the whole app (`useStatusFeed`).

/** One call, from its start to its end (`crates/ferrospot/src/feed.rs`). */
export interface Call {
  mode: string
  /** `rf` (heard on the radio) or `network`. */
  source: string
  slot?: number
  from: string
  from_id?: number
  to: string
  started: string
  /** Absent while the call is active. */
  duration_s?: number
  ber_pct?: number
  loss_pct?: number
  rssi_dbm?: number
  /** `start` (active), `end`, `lost`, `timeout`, `rejected`, `superseded`. */
  state: string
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

/** Radio settings from the applied config. */
export interface Radio {
  rx_frequency_hz: number
  tx_frequency_hz: number
  duplex: boolean
  /** The DMR colour code, while DMR is enabled (#186). */
  dmr_color_code?: number
}

/** One mode's state: enabled in the config, supported and faults from MMDVM-Host. */
export interface ModeState {
  enabled: boolean
  /** Whether the modem's firmware supports it; absent until it says. */
  supported?: boolean
  /** Modem `problem`, `modem_closed`, `unsupported` or `error`. */
  fault?: string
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
  radio?: Radio
  /** MMDVM mode name (`DMR`, `YSF`) → its state. */
  modes?: Record<string, ModeState>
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
}

/** The feed with only the snapshot fields `K`: what one card reads
 * (`useFeedSlice` in connection.ts). A whole `Feed` fits it too. */
export type FeedOf<K extends keyof Snapshot> = Omit<Feed, 'snapshot'> & {
  snapshot?: Pick<Snapshot, K>
}

export const STREAM_URL = '/api/v1/status/stream'

/** The calls in a snapshot, or none before the first one. */
export function callsOf(snapshot: Pick<Snapshot, 'last_heard'> | undefined): Call[] {
  return snapshot?.last_heard ?? []
}
