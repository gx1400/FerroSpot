// Map API results to display status: a tone (colour + symbol) and text, so
// status never relies on colour alone.
import type { ConfigStatus, Health } from './api.ts'
import { describeConfigErrors } from './configErrors.ts'
import type { FeedOf, M17GatewayLink, NetworkLink, Snapshot } from './feed.ts'
import { t } from './i18n/index.ts'

export type Load<T> =
  | { state: 'loading' }
  | { state: 'ok'; data: T }
  | { state: 'error'; message: string }

export type Tone = 'ok' | 'warn' | 'error' | 'pending'

/** A reason from the feed as a sentence of its own: "No answer" → "No answer." */
const sentence = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)

export interface Status {
  tone: Tone
  text: string
  detail?: string
  /** A settled state in the pending tone (D-Star's *Not linked*, #634): not
   * busy, and the status bar counts it as normal. */
  settled?: boolean
  /** A name off the air in `text` or `detail` (a reflector), kept out of
   * translation. */
  name?: string
}

/** System health's *Power* row (#443): only once the Pi reported
 * under-voltage, with what to do about the supply. */
export function powerRows(health: Load<Health>): [string, Status, string][] {
  if (health.state !== 'ok' || health.data.under_voltage !== 'seen') return []
  return [
    [
      t('status.power.label'),
      { tone: 'warn', text: t('status.power.seen'), detail: t('status.power.advice') },
      'power',
    ],
  ]
}

/** System health's *Clock* row (#442): only while the host's clock isn't
 * synchronised. It goes by itself once the host has the time. */
export function clockRows(health: Load<Health>): [string, Status, string][] {
  if (health.state !== 'ok' || health.data.clock_synced !== false) return []
  return [
    [
      t('status.clock.label'),
      { tone: 'warn', text: t('status.clock.unsynced'), detail: t('status.clock.advice') },
      'clock',
    ],
  ]
}

export function healthStatus(health: Load<Health>): Status {
  switch (health.state) {
    case 'loading':
      return { tone: 'pending', text: 'Checking' }
    case 'error':
      return { tone: 'error', text: 'Unreachable', detail: health.message }
    case 'ok':
      return health.data.status === 'ok'
        ? {
            tone: 'ok',
            text: 'Online',
            detail: t('status.version', { version: health.data.version }),
          }
        : {
            tone: 'warn',
            text: t('status.health.degraded'),
            detail: t('status.reports', { status: health.data.status, logs: t('request.place.logs') }),
          }
  }
}

export function configStatus(config: Load<ConfigStatus>): Status {
  switch (config.state) {
    case 'loading':
      return { tone: 'pending', text: 'Checking' }
    case 'error':
      return { tone: 'error', text: 'Unavailable', detail: config.message }
    case 'ok':
      if (!config.data.present) {
        return {
          tone: 'warn',
          text: 'Not configured',
          detail: 'No config file yet',
        }
      }
      if (!config.data.valid) {
        // Without diagnostics the server's text is a parser's or a dotted
        // key path; the page says where to look instead.
        return {
          tone: 'error',
          text: 'Invalid',
          detail:
            describeConfigErrors(config.data.errors, config.data.more) ??
            t('status.config.invalidUnknown', { logs: t('request.place.logs') }),
        }
      }
      {
        const warning = describeConfigErrors(config.data.warnings)
        if (warning) return { tone: 'warn', text: 'Needs attention', detail: warning }
      }
      return { tone: 'ok', text: 'Valid' }
  }
}

/** The live feed: browser ↔ server stream, and server ↔ MQTT broker. */
export function feedStatus(feed: FeedOf<'connected'>): Status {
  if (feed.stream === 'error') {
    return {
      tone: 'error',
      text: t('status.feed.lost'),
      detail: t('status.feed.lostDetail'),
    }
  }
  if (feed.unreadable) {
    return {
      tone: 'warn',
      text: 'Unreadable update',
      detail: feed.snapshot
        ? 'Showing the last good data. Reload the page; if this keeps happening, update FerroSpot.'
        : 'Reload the page; if this keeps happening, update FerroSpot.',
    }
  }
  if (!feed.snapshot) return { tone: 'pending', text: 'Connecting' }
  if (!feed.snapshot.connected) {
    return {
      tone: 'warn',
      text: t('status.feed.silent'),
      detail: t('status.feed.silentDetail', { logs: t('request.place.logs') }),
    }
  }
  return { tone: 'ok', text: 'Live' }
}

export function modemStatus(feed: FeedOf<'modem_open' | 'modem_problem'>): Status {
  const s = feed.snapshot
  if (!s) return { tone: 'pending', text: 'Waiting' }
  if (s.modem_open === undefined) {
    return {
      tone: 'pending',
      text: 'No report yet',
      detail: 'MMDVM-Host reports the modem when it opens it',
    }
  }
  const problem = s.modem_problem
  const logs = t('request.place.logs')
  if (s.modem_open) {
    return problem
      ? { tone: 'warn', text: 'Open', detail: t('status.modem.openProblem', { problem: sentence(problem), logs }) }
      : { tone: 'ok', text: 'Open' }
  }
  return {
    tone: 'error',
    text: 'Closed',
    detail: problem
      ? t('status.modem.closedWhy', { problem: sentence(problem), logs })
      : t('status.modem.closed', { logs }),
  }
}

/** MMDVM-Host's mode: idle, a digital mode in use, or a fault/lockout. */
export function modeStatus(feed: FeedOf<'mode'>): Status {
  const mode = feed.snapshot?.mode
  if (!mode) return { tone: 'pending', text: 'Unknown' }
  switch (mode.toLowerCase()) {
    case 'idle':
      return { tone: 'pending', text: 'Idle' }
    case 'error':
      return { tone: 'error', text: 'Error', detail: t('status.mode.error', { logs: t('request.place.logs') }) }
    case 'lockout':
      return { tone: 'warn', text: 'Lockout', detail: t('status.mode.lockout') }
    default:
      return { tone: 'ok', text: mode }
  }
}

/** A DMR network's login state; upstream's `linking` is the logged-in state. */
export function networkState(link: NetworkLink): string {
  return link.state ?? (link.action === 'linking' ? 'logged_in' : link.action)
}

/** Why a DMR network isn't logged in, from the `link` reason, with a next step. */
export const NETWORK_REASONS: Record<string, string> = {
  auth: 'The network refused the password. Check the password in Settings → Network logins.',
  login: 'The network refused the login. Check the DMR ID and the network in Settings → Network logins.',
  config: 'The network refused the hotspot’s settings. Check the network’s options in Settings → Network logins.',
  session: 'The network dropped the session. Wait: the hotspot logs in again by itself.',
  closed: 'The network closed the connection. Wait: the hotspot logs in again by itself.',
  timeout: 'No answer from the network. Check the internet connection; the hotspot keeps trying.',
  socket: 'Could not reach the network. Check the internet connection; the hotspot keeps trying.',
  lookup: 'Could not find the network’s address. Check the server name in Settings → Network logins.',
  stopped: 'The DMR gateway stopped. Wait for it to start again, or check System → Services.',
  starting: 'The DMR gateway is starting. Wait a few seconds for it to log in.',
}

export const SEE_NETWORKS = 'Check the network in Settings → Network logins.'

/** DMR network login (#193), for the Networks card and the status bar.
 * `short`: the status bar's pill text (`Logged in`, the network names
 * follow as the pill's values, #130). */
export function dmrNetworkStatus(
  feed: FeedOf<'dmr_networks' | 'services'>,
  short = false,
): Status {
  const s = feed.snapshot
  if (!s) return { tone: 'pending', text: 'Waiting' }
  const nets = Object.entries(s.dmr_networks ?? {})
  if (nets.length === 0) {
    return s.services?.['dmr-gateway']
      ? short
        ? { tone: 'ok', text: 'Gateway up' }
        : { tone: 'ok', text: 'Gateway reporting', detail: 'Login state not reported yet' }
      : { tone: 'pending', text: 'No report' }
  }
  const down = nets.filter(([, l]) => networkState(l) !== 'logged_in')
  const names = (list: typeof nets) => list.map(([n]) => n).join(', ')
  if (down.length === 0) {
    return short
      ? { tone: 'ok', text: t('statusBar.state.loggedIn') }
      : { tone: 'ok', text: 'Logged in', detail: names(nets) }
  }
  const [name, link] = down[0]!
  const reason = (link.reason && NETWORK_REASONS[link.reason]) || SEE_NETWORKS
  const detail = t('status.networkDown', { name, others: down.length - 1, reason })
  return networkState(link) === 'failed'
    ? { tone: 'error', text: 'Login failed', detail }
    : { tone: 'warn', text: 'Not logged in', detail }
}

export function ysfLinkStatus(feed: FeedOf<'ysf_link'>): Status {
  const s = feed.snapshot
  if (!s) return { tone: 'pending', text: 'Waiting' }
  if (s.ysf_link) return { tone: 'ok', text: t('status.ysfLinked', { reflector: s.ysf_link }) }
  return { tone: 'pending', text: 'Not linked' }
}

const TONE_RANK: Record<Tone, number> = { ok: 0, pending: 1, warn: 2, error: 3 }

/** One line for a group of statuses: "All OK", "Checking", or how many need a look (worst tone wins). */
export function summaryStatus(statuses: Status[]): Status {
  const worst = statuses.reduce<Tone>(
    (w, s) => (TONE_RANK[s.tone] > TONE_RANK[w] ? s.tone : w),
    'ok',
  )
  if (worst === 'ok') return { tone: 'ok', text: 'All OK' }
  if (worst === 'pending') return { tone: 'pending', text: 'Checking' }
  const n = statuses.filter((s) => s.tone === 'warn' || s.tone === 'error').length
  return { tone: worst, text: t('status.problems', { count: n }) }
}

/** Whether a group needs attention (shown expanded and first). */
export const isDegraded = (s: Status) => s.tone === 'warn' || s.tone === 'error'

/** The reflector and module as M17 writes them: `M17-M17 C`. */
export function m17Target(link: Pick<M17GatewayLink, 'reflector' | 'module'> | undefined): string | undefined {
  if (!link?.reflector) return undefined
  return link.module ? `${link.reflector} ${link.module}` : link.reflector
}

/** The M17 reflector from m17-gateway's latest `link` report (#275). As
 * with YSF, `linking` means asked for until the reason is `established`. */
export function m17RowStatus(link: M17GatewayLink | undefined, gatewayUp: boolean): Status {
  if (!link) {
    return gatewayUp
      ? { tone: 'pending', text: t('dashboard.m17.idle'), detail: t('dashboard.m17.unlinked', { reason: 'none' }) }
      : { tone: 'pending', text: t('dashboard.m17.noReport'), detail: t('dashboard.m17.noReportDetail') }
  }
  // `none` when not known: the messages' select arm, as for YSF (an M17
  // reflector is named M17-…, so none can't be one).
  const reflector = m17Target(link) ?? 'none'
  switch (link.action) {
    case 'linking':
      return link.reason === 'established'
        ? { tone: 'ok', text: t('dashboard.m17.linked', { reflector }) }
        : { tone: 'pending', text: t('dashboard.m17.linking', { reflector }), detail: t('dashboard.m17.waiting') }
    case 'relinking':
      return { tone: 'warn', text: t('dashboard.m17.relinking', { reflector }), detail: t('dashboard.m17.relinkingDetail') }
    case 'unlinked':
      return { tone: 'pending', text: t('dashboard.m17.idle'), detail: t('dashboard.m17.unlinked', { reason: link.reason ?? 'none' }) }
    case 'failed':
      return {
        tone: 'error',
        text: t('dashboard.m17.failed'),
        detail: t('dashboard.m17.failedDetail', { reflector, reason: link.reason ?? 'none' }),
      }
    default:
      return { tone: 'pending', text: t('dashboard.m17.unknown'), detail: t('dashboard.gatewayReports', { gateway: 'm17-gateway', action: link.action }) }
  }
}

/** Whether the hotspot runs M17 (#275): the config says so. Only a snapshot
 * with no `modes` at all (an older server) falls back to m17-gateway's
 * reports. */
export function m17On(s: Pick<Snapshot, 'modes' | 'm17_gateway' | 'services'>): boolean {
  // The config is the truth (`modes.M17`, #392). Only a snapshot with no
  // `modes` at all (an older server) falls back to m17-gateway's reports.
  if (s.modes) return s.modes.M17?.enabled ?? false
  return Boolean(s.m17_gateway || s.services['m17-gateway'])
}

/** Whether the hotspot's radio runs M17 and nothing else (#275): the server
 * lists M17 in `modes` only for an SX1255, which can't run DMR or YSF
 * (`feed/station.rs`), whether M17 is on or off. */
export const m17Radio = (s: Pick<Snapshot, 'modes'> | undefined) => s?.modes?.M17 !== undefined

/** Whether a mode is on: on unless the snapshot says it's off. */
export const modeEnabled = (s: Snapshot | undefined, mode: string) => s?.modes?.[mode]?.enabled !== false

/** YSF's link state, shared by the status bar and the YSF pill so they can't
 * disagree (#130): *Linked*, *Linking* (waiting, not a fault) while the
 * gateway is linking, else *Unlinked*, which is degraded. `room` is the
 * linked or requested reflector. */
export function ysfLinkState(s: Snapshot): { status: Status; room?: string } {
  if (s.ysf_link) return { status: { tone: 'ok', text: t('statusBar.state.linked') }, room: s.ysf_link }
  const room = s.ysf_gateway?.action === 'linking' ? s.ysf_gateway.reflector : undefined
  if (room) return { status: { tone: 'pending', text: t('dashboard.ysf.linking', { reflector: 'none' }) }, room }
  return { status: { tone: 'warn', text: t('statusBar.state.unlinked') } }
}
