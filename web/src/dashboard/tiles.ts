// What the Modes, Networks and Radio cards show (#38), from the live
// snapshot: pure functions, unit-tested (tiles.test.ts). The cards in
// cards.tsx only lay these out.
import { callsOf, type DmrMaster, type NetworkLink, type Snapshot, type YsfGatewayLink } from '../feed.ts'
import { isActive } from '../format.ts'
import { t } from '../i18n/index.ts'
import { dmrNetworkStatus, m17On, m17RowStatus, NETWORK_REASONS, networkState, SEE_NETWORKS, type Status, type Tone } from '../status.ts'
import { exactMhz } from '../radioPills.ts'
import { dstarRows, type DstarHelp } from '../dstarStatus.ts'
import { direction, modeKey, type Direction } from '../statusBar.ts'

// --- Modes -------------------------------------------------------------------

export type ModeChipState = 'enabled' | 'disabled' | 'paused' | 'fault'

export interface ModeChip {
  mode: string
  /** Lower-case key for the mode's hue (`dmr`). */
  key: string
  state: ModeChipState
  tone: Tone
  /** The state in words: the chip never relies on colour. */
  text: string
  /** Why, for a fault; "In use" while MMDVM-Host is in this mode. */
  detail?: string
}

/** Why an enabled mode can't work (`ModeState.fault`), with what to do. */
const FAULTS: Record<string, string> = {
  no_version: 'The modem does not answer. Check that it is seated and on the right port.',
  protocol: 'The modem speaks a protocol MMDVM-Host does not know. Update the modem firmware.',
  config: 'The modem refused its settings. Check Settings → Radio.',
  freq: 'The modem refused the frequency. Check Settings → Radio.',
  modem_closed: 'The modem is closed: nothing goes on the air.',
  unsupported: 'The modem firmware does not support this mode.',
  error: 'MMDVM-Host stopped in its error state. Check System → Services.',
}

/** Modes in the order hams list them; others after, by name. */
export const MODE_ORDER = ['D-Star', 'DMR', 'YSF', 'P25', 'NXDN', 'M17', 'POCSAG']

const rank = (m: string) => {
  const i = MODE_ORDER.indexOf(m)
  return i < 0 ? MODE_ORDER.length : i
}

/** One chip per mode FerroSpot configures: enabled, disabled, paused or fault. */
export function modeChips(s: Pick<Snapshot, 'modes' | 'mode'> | undefined): ModeChip[] {
  const modes = Object.entries(s?.modes ?? {})
  modes.sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
  return modes.map(([mode, m]) => {
    const key = modeKey(mode)
    if (m.enabled && m.fault) {
      return { mode, key, state: 'fault', tone: 'error', text: 'Fault', detail: FAULTS[m.fault] ?? m.fault }
    }
    if (!m.enabled) return { mode, key, state: 'disabled', tone: 'pending', text: 'Disabled' }
    if (m.paused) return { mode, key, state: 'paused', tone: 'warn', text: 'Paused' }
    const inUse = s?.mode === mode
    return { mode, key, state: 'enabled', tone: 'ok', text: 'Enabled', ...(inUse && { detail: 'In use' }) }
  })
}

// --- Networks ----------------------------------------------------------------

export interface NetworkRow {
  /** Stable id for tests and keys: `dmr-<name>`, `dmr`, `ysf`, `m17`,
   * `dstar` or `dstar-ref-…` (#634). */
  id: string
  label: string
  status: Status
  /** A D-Star REF row's docs link (#634). */
  help?: DstarHelp
}

/** A DMR network's row from its latest `link` report (#193). A BrandMeister
 * network that refused the login adds that a new account waits for approval. */
export function dmrRowStatus(link: NetworkLink | undefined, gatewayUp: boolean, brandmeister = false): Status {
  if (!link) {
    return gatewayUp
      ? { tone: 'pending', text: 'Waiting', detail: 'No login report yet' }
      : { tone: 'pending', text: 'No report', detail: 'DMRGateway has not reported yet' }
  }
  const reason = (link.reason && NETWORK_REASONS[link.reason]) || SEE_NETWORKS
  switch (networkState(link)) {
    case 'logged_in':
      return link.module
        ? { tone: 'ok', text: 'Linked', detail: t('dashboard.dmr.xlxModule', { module: link.module }) }
        : { tone: 'ok', text: 'Logged in' }
    case 'failed':
      if (link.reason === 'auth') return { tone: 'error', text: 'Auth failed', detail: reason }
      return {
        tone: 'error',
        text: 'Login failed',
        detail: brandmeister && link.reason === 'login' ? `${reason} ${t('dashboard.dmr.bmApproval')}` : reason,
      }
    case 'unlinked':
      // Logging in again after a restart is expected, not a fault.
      return link.reason === 'starting'
        ? { tone: 'pending', text: 'Logging in', detail: reason }
        : { tone: 'warn', text: 'Not logged in', detail: reason }
    default:
      return { tone: 'pending', text: 'Unknown', detail: t('dashboard.gatewayReports', { gateway: 'DMRGateway', action: link.action }) }
  }
}

const YSF_UNLINK_REASONS: Record<string, string> = {
  timer: 'Unlinked after a time without traffic.',
  user: 'Unlinked from a radio.',
  remote: 'Unlinked by a remote command.',
}

/** The YSF reflector from `YSFGateway`'s latest `link` report. Upstream's
 * `linking` means asked for, until the reflector answers (`established`). */
export function ysfRowStatus(
  link: YsfGatewayLink | undefined,
  linked: string | undefined,
  gatewayUp: boolean,
): Status {
  const reflector = link?.reflector || 'none'
  if (!link) {
    if (linked) return { tone: 'ok', text: t('dashboard.ysf.linked', { reflector: linked }) }
    return gatewayUp
      ? { tone: 'pending', text: 'Idle', detail: 'Not linked to a reflector' }
      : { tone: 'pending', text: 'No report', detail: 'YSFGateway has not reported yet' }
  }
  // *Over FCS*, never *YSF … Over YSF* (#415): only a protocol that isn't
  // the mode's own name is worth saying.
  const protocol = link.protocol && link.protocol.toUpperCase() !== 'YSF' ? link.protocol.toUpperCase() : undefined
  switch (link.action) {
    case 'linking':
      return link.reason === 'established'
        ? { tone: 'ok', text: t('dashboard.ysf.linked', { reflector }), ...(protocol && { detail: t('dashboard.ysf.over', { protocol }) }) }
        : { tone: 'pending', text: t('dashboard.ysf.linking', { reflector }), detail: 'Waiting for the reflector to answer' }
    case 'relinking':
      return {
        tone: 'warn',
        text: t('dashboard.ysf.relinking', { reflector }),
        detail: 'The reflector stopped answering; the gateway links again by itself.',
      }
    case 'unlinked':
      return { tone: 'pending', text: 'Idle', detail: YSF_UNLINK_REASONS[link.reason ?? ''] ?? 'Not linked to a reflector' }
    case 'failed':
      return {
        tone: 'error',
        text: 'Link failed',
        detail: t('dashboard.ysf.failed', { reflector }),
      }
    default:
      return { tone: 'pending', text: 'Unknown', detail: t('dashboard.gatewayReports', { gateway: 'YSFGateway', action: link.action }) }
  }
}

/** A BrandMeister master's address, by the server's rule (`is_brandmeister`,
 * links/dmr.rs). A viewer gets no address (decision 53), so it never says so.
 * Settings → Network logins uses it too (networkLogin.ts). */
export const isBrandMeister = (address: unknown) => typeof address === 'string' && /brandmeister/i.test(address)

export type NetworksSnapshot = Pick<
  Snapshot,
  'dmr_networks' | 'ysf_gateway' | 'ysf_link' | 'm17_gateway' | 'dstar_links' | 'dstar_gateway' | 'station' | 'modes' | 'services'
>

/** In `MODE_ORDER`: with D-Star on, its row and REF problem rows (#634),
 * then one row per DMR network (configured ones in routing order, then any
 * other the gateway reports), one for the YSF reflector and, on an M17
 * hotspot, one for the M17 reflector. A mode that is off has no rows;
 * without the config's network list (no valid config, or an older server)
 * and no report, DMR is one summary row. `time`: the display clock. */
export function networkRows(s: NetworksSnapshot | undefined, time?: (iso: string) => string): NetworkRow[] {
  if (!s) {
    return [
      { id: 'dmr', label: 'DMR', status: { tone: 'pending', text: 'Waiting' } },
      { id: 'ysf', label: 'YSF', status: { tone: 'pending', text: 'Waiting' } },
    ]
  }
  const reports = s.dmr_networks ?? {}
  const configured = s.station?.dmr?.networks ?? []
  const dmrUp = Boolean(s.services['dmr-gateway'])
  const ysfUp = Boolean(s.services['ysf-gateway'])
  // Without the config's modes (no valid config yet), both rows show.
  const dmrOn = s.modes?.DMR?.enabled ?? true
  const ysfOn = s.modes?.YSF?.enabled ?? true
  const rows: NetworkRow[] = dstarRows(s, time)
  if (dmrOn) {
    const names = [...configured.map((n) => n.name), ...Object.keys(reports)]
    const unique = [...new Set(names)]
    for (const name of unique) {
      const net = configured.find((n) => n.name === name)
      const status: Status =
        net && !net.enabled
          ? { tone: 'pending', text: 'Off', detail: 'Turned off in Settings → Network logins' }
          : dmrRowStatus(Object.hasOwn(reports, name) ? reports[name] : undefined, dmrUp, isBrandMeister(net?.address))
      rows.push({ id: `dmr-${name}`, label: `DMR ${name}`, status })
    }
    if (unique.length === 0) rows.push({ id: 'dmr', label: 'DMR', status: dmrNetworkStatus({ stream: 'open', snapshot: s }) })
  }
  if (ysfOn) rows.push({ id: 'ysf', label: 'YSF', status: ysfRowStatus(s.ysf_gateway, s.ysf_link, ysfUp) })
  if (m17On(s)) rows.push({ id: 'm17', label: 'M17', status: m17RowStatus(s.m17_gateway, Boolean(s.services['m17-gateway'])) })
  return rows
}

/** The configured, enabled DMR networks whose latest report is *Auth failed*
 * (#440): their rows link to their login fields in Settings. Only someone
 * signed in is shown the link (decision 53). */
export function authFailedNetworks(s: NetworksSnapshot | undefined): Set<string> {
  const reports = s?.dmr_networks ?? {}
  const failed = (s?.station?.dmr?.networks ?? []).filter((n) => {
    const link = n.enabled && Object.hasOwn(reports, n.name) ? reports[n.name] : undefined
    return link !== undefined && networkState(link) === 'failed' && link.reason === 'auth'
  })
  return new Set(failed.map((n) => n.name))
}

// --- Radio -------------------------------------------------------------------

/** What an MMDVM_HS-style firmware description says: `MMDVM_HS_Dual_Hat-v1.6.1
 * 20231115_WPSD 14.7456MHz dual ADF7021 FW by …`. Unknown parts stay unset. */
export interface Firmware {
  board?: string
  version?: string
  tcxo?: string
}

export function parseFirmware(description: string | undefined): Firmware {
  if (!description) return {}
  const out: Firmware = {}
  const head = /^([A-Za-z][\w]*?)[-_ ]v?(\d+(?:\.\d+)+)(?:\s+(\d{8}\S*))?/.exec(description)
  if (head) {
    out.board = head[1]
    out.version = `v${head[2]}${head[3] ? ` (${head[3]})` : ''}`
  }
  const tcxo = /(\d{1,2}(?:\.\d+)?)\s?MHz/i.exec(description)
  if (tcxo) out.tcxo = `${tcxo[1]} MHz`
  return out
}

/** A frequency in MHz the way hams write it: `438.650000 MHz`. */
export const mhz = (hz: number) => `${(hz / 1e6).toFixed(6)} MHz`

/** The hotspot's split in words, `TX 5.000 MHz below RX` (#439): no sign, so
 * it can't be taken for the radio's offset, whose sign is the opposite. */
export function split(rxHz: number, txHz: number): string {
  const size = exactMhz(Math.abs(txHz - rxHz))
  return txHz < rxHz ? t('dashboard.radio.txBelow', { mhz: size }) : t('dashboard.radio.txAbove', { mhz: size })
}

export interface Trx extends Status {
  /** On air: receiving (RX) or transmitting (TX). */
  dir?: Direction
}

/** Whether the hotspot is listening, receiving or transmitting. */
export function trxState(s: Pick<Snapshot, 'modem_open' | 'mode' | 'last_heard'> | undefined, live: boolean): Trx {
  if (!s) return { tone: 'pending', text: 'Waiting' }
  if (s.modem_open === false) return { tone: 'error', text: 'Off air', detail: 'The modem is closed' }
  const mode = s.mode?.toLowerCase()
  if (mode === 'error') return { tone: 'error', text: 'Off air', detail: 'MMDVM-Host is in its error state' }
  if (mode === 'lockout') return { tone: 'warn', text: 'Lockout', detail: 'MMDVM-Host locked the transmitter out' }
  const call = live ? callsOf(s).find(isActive) : undefined
  if (call) {
    const dir = direction(call)
    const detail = t(dir === 'RX' ? 'dashboard.trx.fromRadio' : 'dashboard.trx.fromNetwork', { mode: call.mode })
    return { tone: 'ok', dir, text: dir, detail }
  }
  if (s.modem_open === undefined) return { tone: 'pending', text: 'Unknown' }
  return { tone: 'ok', text: 'Listening' }
}

export interface Fact {
  id: string
  label: string
  value: string
  detail?: string
  /** Monospace: IDs, ports, host names. */
  mono?: boolean
  /** The whole text behind a shortened value (hover and focus). */
  full?: string
}

export type RadioSnapshot = Pick<Snapshot, 'radio' | 'modem' | 'station'>

const NOT_REPORTED = 'Not reported'

/** The configured or reported modem port, with how it is reached;
 * `undefined` where the server left it out (an anonymous viewer, decision 53:
 * a serial modem always has a configured port). */
function modemPort(s: RadioSnapshot): Fact | undefined {
  const m = s.modem
  if (m?.port) {
    const how = [m.connection?.toUpperCase(), m.speed ? `${m.speed} baud` : undefined].filter(Boolean).join(', ')
    return { id: 'port', label: 'Modem port', value: m.port, mono: true, ...(how && { detail: how }) }
  }
  if (s.station?.modem === 'null') return { id: 'port', label: 'Modem port', value: 'None', detail: 'No modem (test setup)' }
  if (s.station?.modem_port) return { id: 'port', label: 'Modem port', value: s.station.modem_port, mono: true, detail: 'Configured' }
  if (s.station) return undefined
  return { id: 'port', label: 'Modem port', value: NOT_REPORTED }
}

/** The DMR ID and, per network that logs in with another, its ESSID. */
function dmrId(id: number, networks: readonly DmrMaster[]): Fact {
  const others = networks
    .filter((n) => n.id !== undefined)
    .map((n) => {
      const nid = n.id as number
      const essid = Math.floor(nid / 100) === id ? `ESSID ${String(nid % 100).padStart(2, '0')}` : `ID ${nid}`
      return t('dashboard.radio.essid', { id: essid, network: n.name })
    })
  return { id: 'dmr-id', label: 'DMR ID', value: String(id), mono: true, ...(others.length > 0 && { detail: others.join(', ') }) }
}

/** A master as `BM: host:port`, or its name alone where the address isn't
 * shown (an anonymous viewer, decision 53). */
export function masterText(n: DmrMaster): string {
  if (n.address === undefined) return n.name
  return n.port === undefined ? `${n.name}: ${n.address}` : `${n.name}: ${n.address}:${n.port}`
}

/** The Radio card's facts: frequencies, duplex, modem, firmware, TCXO and,
 * while DMR is on, the DMR ID (and ESSIDs), colour code, timeslots and masters. */
export function radioFacts(s: RadioSnapshot | undefined): Fact[] {
  if (!s) return []
  const facts: Fact[] = []
  const r = s.radio
  if (r) {
    facts.push({ id: 'rx', label: t('dashboard.radio.hotspotRx'), value: mhz(r.rx_frequency_hz), mono: true })
    facts.push({ id: 'tx', label: t('dashboard.radio.hotspotTx'), value: mhz(r.tx_frequency_hz), mono: true })
    facts.push(
      r.duplex
        ? { id: 'duplex', label: 'Operation', value: 'Duplex', detail: split(r.rx_frequency_hz, r.tx_frequency_hz) }
        : { id: 'duplex', label: 'Operation', value: 'Simplex' },
    )
  }
  const fw = parseFirmware(s.modem?.firmware)
  // An SPI radio (decision 51) has no MMDVM firmware: m17-gateway drives
  // the chip itself and its description names the radio (`SX1255`).
  const spi = s.modem?.connection === 'spi'
  if (spi) {
    facts.push({
      id: 'modem-kind',
      label: 'Modem type',
      value: s.modem?.firmware ?? NOT_REPORTED,
      detail: t('dashboard.radio.spiModem'),
    })
  } else {
    const kind = fw.board ?? (s.station?.modem === 'null' ? 'No modem' : s.modem ? 'MMDVM modem' : undefined)
    facts.push({
      id: 'modem-kind',
      label: 'Modem type',
      value: kind ?? NOT_REPORTED,
      ...(s.modem?.cpu && { detail: s.modem.cpu }),
    })
  }
  const port = modemPort(s)
  if (port) facts.push(port)
  if (spi) {
    facts.push({ id: 'firmware', label: 'Firmware', value: t('dashboard.radio.noFirmware'), detail: t('dashboard.radio.noFirmwareDetail') })
  } else if (s.modem?.firmware) {
    facts.push({
      id: 'firmware',
      label: 'Firmware',
      value: fw.version ?? s.modem.firmware,
      ...(s.modem.protocol && { detail: `Protocol ${s.modem.protocol}` }),
      ...(fw.version && { full: s.modem.firmware }),
    })
  } else {
    facts.push({ id: 'firmware', label: 'Firmware', value: NOT_REPORTED })
  }
  // An SPI radio has no MMDVM TCXO, so no row rather than *Not reported*.
  if (!spi) facts.push({ id: 'tcxo', label: 'TCXO', value: fw.tcxo ?? NOT_REPORTED, ...(fw.tcxo && { mono: true }) })
  const dmr = s.station?.dmr
  if (s.station && dmr) {
    facts.push(dmrId(s.station.dmr_id, dmr.networks))
    facts.push({ id: 'cc', label: 'Colour code', value: `CC ${dmr.color_code}` })
    facts.push({
      id: 'slots',
      label: 'Timeslots',
      value: dmr.slots.map((n) => `TS${n}`).join(' + ') || 'None',
      ...(dmr.slots.length === 1 && { detail: 'Simplex: one slot' }),
    })
    const masters = dmr.networks.filter((n) => n.enabled)
    facts.push({
      id: 'masters',
      label: t('dashboard.radio.masters', { count: masters.length }),
      value: masters.length === 0 ? 'None' : masters.map(masterText).join(', '),
      mono: masters.length > 0,
    })
  }
  return facts
}
