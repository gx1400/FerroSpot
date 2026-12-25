// What the status bar shows (docs/ux.md, "Status bar"), derived from the live
// feed snapshot. Pure, unit-tested; StatusBar.tsx only draws it.
import { callsOf, type Call, type Feed } from './feed.ts'
import { age, callDuration, callMode, isActive } from './format.ts'
import { t } from './i18n/index.ts'
import { dstarPill, m17Pill } from './radioPills.ts'
import { dmrNetworkStatus, feedStatus, modeEnabled, modemStatus, summaryStatus, ysfLinkState, type Status } from './status.ts'

/** RX: the hotspot hears a station on RF. TX: it transmits a network call on
 * RF (the ham convention: TX red, RX green). */
export type Direction = 'RX' | 'TX'

export type NowSlot =
  | {
      active: false
      /** In words: `Idle`, or `Idle · last heard N0CALL 2 min ago`. */
      text: string
      /** The last call heard, for the slot to set the callsign apart (#130). */
      last?: { from: string; ago: string }
    }
  | {
      active: true
      dir: Direction
      mode: string
      /** Lower-case mode name for the hue token (`--mode-dmr`). */
      modeKey: string
      from: string
      to: string
      timer: string
    }

export interface LinkPill {
  id: 'dstar' | 'dmr' | 'ysf' | 'm17'
  label: string
  status: Status
}

export interface StatusBarModel {
  now: NowSlot
  modem: Status
  links: LinkPill[]
  connection: Status
  /** A problem behind a live stream (the broker unreachable, an unreadable
   * frame), for its own pill next to the Live pill; `undefined` when none. */
  feedProblem?: Status
  /** One pill for phones: the worst of modem, links and connection. */
  health: Status
}

export const direction = (c: Call): Direction => (c.source === 'rf' ? 'RX' : 'TX')

/** Lower-case key for a mode's hue: `DMR` → `dmr`, `D-Star` → `dstar`. */
export const modeKey = (mode: string) => mode.toLowerCase().replace(/[^a-z0-9]/g, '')

export function nowSlot(feed: Feed, now: number): NowSlot {
  const calls = callsOf(feed.snapshot)
  const call = calls.find(isActive)
  if (!call) {
    const last = calls[0]
    if (!last) return { active: false, text: t('statusBar.idle') }
    const ago = age(last.started, now)
    const text = t('statusBar.idleLastHeard', { callsign: last.from, ago })
    return { active: false, text, last: { from: last.from, ago } }
  }
  return {
    active: true,
    dir: direction(call),
    mode: callMode(call),
    modeKey: modeKey(call.mode),
    from: call.from,
    to: call.to,
    timer: callDuration(call, now),
  }
}

/** DMR: the network login state (#193), or whether DMRGateway is talking
 * at all before it reports one. YSF: linked, linking or unlinked. M17
 * (#275), on an M17 hotspot only: the same, from m17-gateway's link. A mode
 * that's off is left out. */
export function linkPills(feed: Feed): LinkPill[] {
  const s = feed.snapshot
  if (!s) {
    const waiting: Status = { tone: 'pending', text: 'Waiting' }
    return [
      { id: 'dmr', label: 'DMR', status: waiting },
      { id: 'ysf', label: 'YSF', status: waiting },
    ]
  }
  // A mode that's off has no link to report: no pill, no fault (#130).
  const pills: LinkPill[] = []
  const dstar = dstarPill(s)
  if (dstar) pills.push({ id: 'dstar', label: dstar.label, status: dstar.status })
  if (modeEnabled(s, 'DMR')) pills.push({ id: 'dmr', label: 'DMR', status: dmrNetworkStatus(feed, true) })
  if (modeEnabled(s, 'YSF')) pills.push({ id: 'ysf', label: 'YSF', status: ysfLinkState(s).status })
  const m17 = m17Pill(s)
  if (m17) pills.push({ id: 'm17', label: m17.label, status: m17.status })
  return pills
}

/** The connection slot: the app's shared connection state (connection.ts,
 * #111). `lost`: contact has been lost past the grace period, so the
 * lost-contact banner is up and every value on screen is the last known one.
 * `stale`: no event for `STALE_INTERVALS` heartbeats, so the values may be
 * out of date (#514), the same as the Live pill's *Stale*. */
export function connectionStatus(feed: Feed, lost: boolean, stale = false): Status {
  if (lost) {
    return {
      tone: 'error',
      text: 'Not live',
      detail: 'Lost contact with the hotspot. Retrying by itself.',
    }
  }
  if (feed.stream === 'error') {
    return { tone: 'warn', text: 'Reconnecting', detail: 'Reconnecting to the hotspot…' }
  }
  if (stale) return { tone: 'warn', text: t('statusBar.feed.stale'), detail: t('statusBar.feed.staleDetail') }
  return feedStatus(feed)
}

export function statusBarModel(feed: Feed, now: number, lost = false, stale = false): StatusBarModel {
  const modem = modemStatus(feed)
  const links = linkPills(feed)
  const connection = connectionStatus(feed, lost, stale)
  // A link still waiting for its first report isn't a fault; an unlinked
  // mode is degraded (#130) and counts.
  const linkFaults = links.map((l) => l.status).filter((st) => st.tone !== 'pending')
  const summary = summaryStatus([modem, connection, ...linkFaults])
  const feedOnly = feedStatus(feed)
  const feedProblem =
    feed.stream === 'open' && feed.snapshot && feedOnly.tone !== 'ok' ? feedOnly : undefined
  return {
    now: nowSlot(feed, now),
    modem,
    links,
    connection,
    ...(feedProblem && { feedProblem }),
    health: summary.tone === 'ok' ? { tone: 'ok', text: t('statusBar.health.normal') } : summary,
  }
}

/** The full bar's split (#130, docs/ux.md "Status bar"): a pill that isn't
 * healthy shows in the bar; the healthy ones wait behind one quiet chip. A
 * settled state (D-Star's *Not linked*, #634) counts as healthy. */
export function splitHealthy<T extends { status: Status }>(pills: readonly T[]): { problems: T[]; normal: T[] } {
  const healthy = (p: T) => p.status.tone === 'ok' || p.status.settled === true
  return {
    problems: pills.filter((p) => !healthy(p)),
    normal: pills.filter(healthy),
  }
}

/** The chip's words: *All systems normal* only when `allClear` (nothing in
 * the bar needs a look and the health pill is healthy, #514), else how many
 * of the pills behind it are fine; `undefined` when none is. */
export function normalChipText(normal: number, allClear: boolean): string | undefined {
  if (normal === 0) return undefined
  return allClear ? t('statusBar.allNormal') : t('statusBar.someNormal', { count: normal })
}
