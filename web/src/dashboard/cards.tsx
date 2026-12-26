// The dashboard's cards (docs/ux.md, "Dashboard"), built from the tile kit.
import { memo, useCallback, useId, useMemo, useState, type ReactNode } from 'react'
import type { ConfigStatus, Health } from '../api.ts'
import { feedSlice, useConnectionLost, useFeedSlice, useStatusFeed } from '../connection.ts'
import NowLinks from './NowLinks.tsx'
import { NoneOn, OffRow } from './OffModes.tsx'
import { anyNetworkOn, offModes } from './offModes.ts'
import DstarNotice, { DstarAnnouncer } from './DstarNotice.tsx'
import { dismissedPref, noticeKey, shownNotice } from './dstarNotice.ts'
import { usePref } from '../prefs/store.ts'
import { earlierRows, linkRowCount } from './nowLinks.ts'
import { callsOf, type Call, type FeedOf, type MinuteCounts, type Snapshot } from '../feed.ts'
import CallDetail, { DirTag, LateEntry } from '../activity/CallDetail.tsx'
import CallsHead from '../activity/CallsHead.tsx'
import HeartbeatBar from '../activity/HeartbeatBar.tsx'
import { t } from '../i18n/index.ts'
import { isKerchunk, liveFirst } from '../activity/noise.ts'
import { cardRows, thresholdText, useClock, useDisplayPrefs } from '../prefs/display.ts'
import {
  age,
  callBer,
  callDuration,
  callKeys,
  callLoss,
  callMode,
  callNote,
  callRssi,
  fixed,
  isActive,
  OPTIONAL_SERVICES,
  rssiNotReported,
  serviceList,
  SILENT_SERVICES,
} from '../format.ts'
import Icon from '../icons.tsx'
import ToneIcon from '../ToneIcon.tsx'
import Link from '../Link.tsx'
import Sheet from '../Sheet.tsx'
import {
  configStatus,
  feedStatus,
  healthStatus,
  isDegraded,
  modemStatus,
  modeStatus,
  clockRows,
  powerRows,
  summaryStatus,
  type Load,
  type Status,
} from '../status.ts'
import {
  S6_NAME,
  serviceStatus,
  servicesSummary,
  shownServices,
  useServiceRuns,
  type ServiceRun,
} from '../services.ts'
import { direction, statusBarModel } from '../statusBar.ts'
import { useNow } from '../ticker.ts'
import { useCardCollapse } from './collapse.ts'
import type { Variant } from './layout.ts'
import { healthPill, modePills, networkPills, radioLine, servicePills, type SummaryPill } from './summaries.ts'
import {
  ACTIVITY_FIELDS,
  HEALTH_FIELDS,
  MODES_FIELDS,
  NETWORKS_FIELDS,
  NOW_FIELDS,
  RADIO_FIELDS,
  SERVICES_FIELDS,
  type Fields,
} from './fields.ts'
import Callsign from '../tiles/Callsign.tsx'
import LookupLink from '../tiles/LookupLink.tsx'
import Pill from '../tiles/Pill.tsx'
import ModeTag from '../tiles/ModeTag.tsx'
import Source from '../tiles/Source.tsx'
import Sparkline from '../tiles/Sparkline.tsx'
import Stat, { StatGroup } from '../tiles/Stat.tsx'
import StatusChip from '../tiles/StatusChip.tsx'
import Tile from '../tiles/Tile.tsx'
import { authFailedNetworks, modeChips, networkRows, radioFacts, trxState, type Trx } from './tiles.ts'
import { useSignedIn } from '../auth/session.ts'
import { networkLoginPath } from '../settings/loginLink.ts'
import ChangeReflector from '../links/ChangeReflector.tsx'
import ProgramRadioButton from '../program/ProgramRadioButton.tsx'
import { RETURN_TRAFFIC_HELP, withNoReply } from './parrotReply.ts'
// The BER levels live in ber.ts with the parrot verdict's (#447).
import { BER_HIGH_PCT } from '../ber.ts'
import { DSTAR_HELP, type DstarHelp } from '../dstarStatus.ts'

/** `text` with `name` (a reflector, #634) kept out of translation. */
function offAir(text: string, name: string | undefined): ReactNode {
  const at = name ? text.indexOf(name) : -1
  if (!name || at < 0) return text
  return (
    <>
      {text.slice(0, at)}
      <bdi translate="no">{name}</bdi>
      {text.slice(at + name.length)}
    </>
  )
}

function StatusRow({ label, status, testId, action }: { label: string; status: Status; testId: string; action?: ReactNode }) {
  return (
    <div className="status-row">
      <dt>
        <bdi>{label}</bdi>
      </dt>
      <dd data-testid={testId} aria-busy={status.tone === 'pending' && !status.settled}>
        <StatusChip tone={status.tone} text={offAir(status.text, status.name)} />
        {status.detail && <bdi className="detail">{offAir(status.detail, status.name)}</bdi>}
        {action}
      </dd>
    </div>
  )
}

/** In a live card's header while contact with the hotspot is lost (#111):
 * the values are the last known ones. Replaces the card's own chip. */
const NOT_LIVE = <StatusChip tone="warn" text="Not live: last known values" testId="not-live" />

/** Layout classes plus `stale` (dashed border) while not live. */
const cardClass = (base: string, stale: boolean | undefined) => (stale ? `${base} stale` : base)

/** A call that was on air when the feed dropped: whether it still is isn't known. */
const WAS_ON_AIR = <StatusChip tone="pending" text="Was on air" testId="stale-call" />

/** A folded card's header says it isn't live in words, not only by its dashed border. */
const NOT_LIVE_PILL = <Pill tone="warn" text="Not live" state="Not live: last known values" testId="not-live-pill" />

/** A folded card's pills (#260), after "Not live" while stale. */
function Pills({ pills, stale, prefix }: { pills: readonly SummaryPill[]; stale?: boolean; prefix: string }) {
  return (
    <>
      {stale && NOT_LIVE_PILL}
      {pills.map((p) => (
        <Pill key={p.id} tone={p.tone} text={p.text} state={p.state} testId={`${prefix}-pill-${p.id}`} />
      ))}
    </>
  )
}

/** Who was on last, and when: `W0RLM · 2 min ago`; on air, `RX W0RLM · 0:12`. */
function CallerSummary({ call, live, now, stale }: { call?: Call; live: boolean; now: number; stale?: boolean }) {
  const onAir = call !== undefined && isActive(call) && live
  return (
    <>
      {stale && NOT_LIVE_PILL}
      {!call ? (
        <span className="detail">Nobody heard yet</span>
      ) : (
        <span className="tile-summary-text" data-testid="caller-summary">
          {onAir && (
            <span className="dir-tag" data-dir={direction(call)}>
              <span className="live-dot" aria-hidden="true" />
              {direction(call)}
            </span>
          )}
          <span className="callsign" translate="no">
            {call.from}
          </span>
          <span className="detail">
            <span aria-hidden="true"> · </span>
            {onAir ? callDuration(call, now) : age(call.started, now)}
          </span>
        </span>
      )}
    </>
  )
}

/** A drill-down link in a card's footer. */
function More({ to, children }: { to: string; children: string }) {
  return (
    <Link to={to} className="more-link">
      {children}
      <Icon name="right" />
    </Link>
  )
}

// --- Now -------------------------------------------------------------------

/** The config fields the Links block's size follows: they change rarely, so
 * the caller part still doesn't re-render on link changes (#35, #606). */
const LINK_ROWS = feedSlice('modes', 'station')

/** What the D-Star notice (#633) reads. */
const DSTAR_NOTICE = feedSlice('dstar_ignored', 'station', 'modes', 'radio')

/** The D-Star notice to show, and the Now card's fold: a new notice opens
 * a folded card until it is folded again (#633 line 3). */
function useNowNotice(now: number) {
  const snapshot = useFeedSlice(DSTAR_NOTICE).snapshot
  const [dismissed, setDismissed] = usePref(dismissedPref)
  const notice = shownNotice(snapshot, now, dismissed)
  const id = notice && noticeKey(notice)
  const folded = useCardCollapse('now')
  const [openedFor, setOpenedFor] = useState(folded.collapsed ? id : undefined)
  const [seen, setSeen] = useState(id)
  if (seen !== id) {
    setSeen(id)
    // Only a folded card is held open; an open one folds on one click.
    if (id && folded.collapsed) setOpenedFor(id)
  }
  const forced = id !== undefined && openedFor === id
  const collapse = {
    collapsed: folded.collapsed && !forced,
    toggle: forced && folded.collapsed ? () => setOpenedFor(undefined) : folded.toggle,
  }
  const dismiss = () => {
    if (!notice) return
    setDismissed(notice.at)
    // Focus goes to the card's heading (line 13).
    const heading = document.getElementById('now-heading')
    heading?.setAttribute('tabindex', '-1')
    heading?.focus()
  }
  return { notice, snapshot, collapse, dismiss }
}

export function NowCard({
  feed,
  variant = 'full',
  stale,
}: {
  feed: FeedOf<Fields<typeof NOW_FIELDS>>
  variant?: Variant
  stale?: boolean
}) {
  const now = useNow()
  const calls = callsOf(feed.snapshot)
  const active = calls.find(isActive)
  // An active call is only known to be on air while the feed is open.
  const live = feed.stream === 'open'
  const last = active ?? calls[0]
  /** The few calls before the one shown, so the card answers "who was on";
   * on the phone, fewer as the Links block takes the room. */
  const linkCount = linkRowCount(useFeedSlice(LINK_ROWS).snapshot)
  const earlier = calls.filter((c) => c !== last).slice(0, earlierRows(variant, linkCount))
  const earlierKeys = callKeys(earlier)
  const dstar = useNowNotice(now)
  const collapse = dstar.collapse
  return (
    <Tile
      id="now"
      title="Now"
      className={cardClass('now', stale)}
      loading={!feed.snapshot && feed.stream !== 'error'}
      skeletonLines={2}
      collapse={collapse}
      summary={<CallerSummary call={last} live={live} now={now} stale={stale} />}
      // Idle has one home, the status bar's Now slot (#130).
      actions={stale ? NOT_LIVE : active && live && <DirTag call={active} />}
    >
      <DstarAnnouncer notice={dstar.notice} />
      {dstar.notice && <DstarNotice notice={dstar.notice} snapshot={dstar.snapshot} onDismiss={dstar.dismiss} />}
      {variant === 'compact' && <HealthLine now={now} />}
      {!last ? (
        <>
          <p className="empty">Nobody heard yet. The live caller shows here.</p>
          <NowLinks />
        </>
      ) : (
        <div className="now-body" data-active={active ? direction(active) : undefined}>
          {!active && <p className="now-eyebrow">Last heard</p>}
          <p className="now-call">
            <Callsign callsign={last.from} id={last.from_id} />
            <LookupLink callsign={last.from} />
          </p>
          {(last.name || last.location) && (
            <p className="now-name">
              {last.name && <bdi>{last.name}</bdi>}
              {last.name && last.location && ' · '}
              {last.location && <bdi className="detail">{last.location}</bdi>}
            </p>
          )}
          <p className="now-meta">
            <ModeTag mode={last.mode} label={callMode(last)} />
            <span>
              <span className="visually-hidden">to </span>
              <span aria-hidden="true">→ </span>
              <bdi className="mono">{last.to}</bdi>
            </span>
            <span className="detail">
              <Source call={last} words />
            </span>
          </p>
          {active && !live ? (
            WAS_ON_AIR
          ) : active ? (
            <StatGroup>
              <Stat label="On air" value={callDuration(active, now)} />
              {/* Only what was measured, as in the detail sheet (#178, #343):
                  RSSI and BER for RF calls, packet loss for network calls
                  when the feed has it, otherwise no slot at all. */}
              {active.source === 'rf' ? (
                <>
                  <Stat
                    label="RSSI"
                    value={
                      rssiNotReported(active)
                        ? t('format.rssiNotReported')
                        : active.rssi_dbm === undefined
                          ? undefined
                          : callRssi(active)
                    }
                  />
                  <Stat label="BER" value={active.ber_pct === undefined ? undefined : callBer(active)} />
                </>
              ) : (
                active.loss_pct !== undefined && <Stat label="Packet loss" value={callLoss(active)} />
              )}
            </StatGroup>
          ) : (
            <p className="detail" data-testid="now-last">
              {t('dashboard.now.agoLasted', { ago: age(last.started, now), duration: callDuration(last, now) })}
            </p>
          )}
          <NowLinks />
          {earlier.length > 0 && (
            <>
              <h3 className="now-earlier-title">Before that</h3>
              <ul className="now-earlier">
                {earlier.map((c, i) => (
                  <li key={earlierKeys[i]}>
                    <span className="callsign" translate="no">
                      {c.from}
                    </span>
                    <ModeTag mode={c.mode} label={callMode(c)} />
                    <span className="detail">{age(c.started, now)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Tile>
  )
}

/** The combined health line of the phone Now page (the status bar's pill, in
 * words). It reads the whole feed, like the status bar, so it subscribes on
 * its own: the Now card around it keeps its narrow slice. The modes' links
 * are the Links block's (#606), so the line names only the modem. */
function HealthLine({ now }: { now: number }) {
  const m = statusBarModel(useStatusFeed(), now, useConnectionLost())
  return (
    <p className="health-line" data-testid="health-line">
      <StatusChip tone={m.health.tone} text={m.health.text} />
      <span className="detail health-items">
        <span>Modem · {m.modem.text}</span>
      </span>
    </p>
  )
}

// --- Activity --------------------------------------------------------------

type SourceFilter = 'all' | 'rf' | 'network'

const FILTERS: [SourceFilter, string][] = [
  ['all', 'All'],
  ['rf', 'RF'],
  ['network', 'Network'],
]

/** How many calls the card lists by default (display settings), the
 * Activity page has the rest: 8, or 6 on a phone or tablet page, which must
 * fit without scrolling (`cardRows`). */
export const ACTIVITY_ROWS = 8
export const ACTIVITY_ROWS_COMPACT = 6

export function ActivityCard({
  feed,
  variant = 'full',
  stale,
  history,
  knownSince,
  counts,
}: {
  feed: FeedOf<Fields<typeof ACTIVITY_FIELDS>>
  variant?: Variant
  stale?: boolean
  /** The kept history (activity/history.ts), for a heartbeat bar that
   * reaches further back than the feed's recent calls. */
  history?: readonly Call[]
  /** When `history` starts to be whole (activity/history.ts, #383). */
  knownSince?: number
  /** The server's minute counters (#130). */
  counts?: MinuteCounts
}) {
  const snapshot = feed.snapshot
  const calls = callsOf(snapshot)
  const live = feed.stream === 'open'
  const [filter, setFilter] = useState<SourceFilter>('all')
  const [open, setOpen] = useState<Call | null>(null)
  const close = useCallback(() => setOpen(null), [])
  const [prefs] = useDisplayPrefs()
  const rows = cardRows(prefs.rows, variant)
  // Kerchunks are always left out here (#178); the heartbeat bar dims them.
  const matching = calls.filter((c) => filter === 'all' || c.source === filter)
  const kept = matching.filter((c) => !isKerchunk(c, prefs.kerchunkS))
  const hidden = matching.length - kept.length
  const shown = liveFirst(kept, (c) => c).slice(0, rows)
  const keys = callKeys(shown)
  const collapse = useCardCollapse('activity')
  const headId = useId()
  return (
    <Tile
      id="heard"
      title="Activity"
      className={cardClass('activity', stale)}
      actions={stale && NOT_LIVE}
      collapse={collapse}
      summary={<ActivitySummary call={liveFirst(calls, (c) => c)[0]} live={live} stale={stale} />}
      loading={!snapshot && feed.stream !== 'error'}
      skeletonLines={4}
      footer={<More to="/activity">Show all</More>}
    >
      {!snapshot && feed.stream === 'error' ? (
        <p className="empty">Radio activity shows here once the live feed reconnects.</p>
      ) : (
        <>
          <HeartbeatBar
            calls={history ?? calls}
            knownSince={history ? knownSince : undefined}
            counts={history ? counts : undefined}
          />
          {variant === 'full' && (
          <div className="chips" role="group" aria-label="Source">
            {FILTERS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="chip"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
          )}
          {calls.length === 0 ? (
            <p className="empty">No radio activity yet.</p>
          ) : shown.length === 0 && matching.length > 0 ? (
            <p className="empty">Only short key-ups in the recent list.</p>
          ) : shown.length === 0 ? (
            <p className="empty">No {filter === 'rf' ? 'RF' : 'network'} calls in the recent list.</p>
          ) : (
            // The box is what the list's columns follow on the grid (#426):
            // a wide card shows the target and source too.
            <div className="calls-box">
              <CallsHead id={headId} className="calls-head" />
              <ul className="calls" data-testid="last-heard" aria-describedby={headId}>
                {shown.map((c, i) => (
                  <CallRow key={keys[i]} call={c} live={live} onOpen={setOpen} />
                ))}
              </ul>
            </div>
          )}
          {hidden > 0 && (
            <p className="detail kerchunk-note" data-testid="kerchunks-hidden">
              <Link to="/activity?kerchunks=show">
                {t('dashboard.lastHeard.kerchunksHidden', { hidden, threshold: thresholdText(prefs.kerchunkS) })}
              </Link>
            </p>
          )}
        </>
      )}
      {open && (
        <Sheet title={<Callsign callsign={open.from} />} onClose={close} testId="call-sheet">
          <CallDetail
            call={calls.find((c) => c.started === open.started && c.from === open.from) ?? open}
            live={live}
            onLeave={close}
          />
        </Sheet>
      )}
    </Tile>
  )
}

/** The folded Activity card's line; ticks on its own, like the rows. */
function ActivitySummary({ call, live, stale }: { call?: Call; live: boolean; stale?: boolean }) {
  return <CallerSummary call={call} live={live} now={useNow()} stale={stale} />
}

/** A call on air with its running time: the only part of a row that ticks. */
function OnAirTimer({ call }: { call: Call }) {
  return <>{callDuration(call, useNow())}</>
}

/** One call. `live`: the feed is open, so an active call is still on air;
 * otherwise it is marked "Was on air" and its timer stops (#111).
 *
 * The row's name is its content, in the order it shows (WCAG 2.5.3, Label in
 * Name, #151): visually hidden words fill in what the layout says by position
 * ("to", "on air"), and the target and source columns, hidden on narrow
 * cards, stay in the name. Spaces between the cells keep the words apart. */
const CallRow = memo(function CallRow({
  call,
  live,
  onOpen,
}: {
  call: Call
  live: boolean
  onOpen: (c: Call) => void
}) {
  const active = isActive(call)
  const onAir = active && live
  const note = callNote(call)
  const clock = useClock()
  const duration = callDuration(call, 0)
  return (
    <li data-active={onAir || undefined}>
      <button type="button" className="call-row" onClick={() => onOpen(call)}>
        <span className="call-time">{clock(call.started)}</span>{' '}
        <span className="call-who">
          <Callsign callsign={call.from} id={call.from_id} name={call.name} />
        </span>{' '}
        {/* A column of its own, so a long callsign never runs into them (#130). */}
        <span className="call-badges">
          {call.late_entry && <LateEntry />}
          {note && (
            <span className="badge call-note" data-tone="warn" title={note}>
              <ToneIcon tone="warn" />
              <span className="call-note-text">{note}</span>
            </span>
          )}
        </span>{' '}
        <span className="call-mode">
          <ModeTag mode={call.mode} label={callMode(call)} />
        </span>{' '}
        <span className="call-to">
          <span className="visually-hidden">to </span>
          <bdi className="mono">{call.to}</bdi>
        </span>{' '}
        <span className="call-src">
          <Source call={call} />
        </span>{' '}
        <span className="call-dur">
          {onAir ? (
            <span className="dir-tag" data-dir={direction(call)}>
              <span className="live-dot" aria-hidden="true" />
              <span className="visually-hidden">On air </span>
              <OnAirTimer call={call} />
            </span>
          ) : active ? (
            WAS_ON_AIR
          ) : duration === '—' ? (
            <span className="visually-hidden">Duration unknown</span>
          ) : (
            duration
          )}
        </span>
      </button>
    </li>
  )
})

// --- Modes -----------------------------------------------------------------

/** One chip per mode (#38): enabled, disabled, paused or fault. */
export const ModesCard = memo(function ModesCard({
  feed,
  variant = 'full',
  stale,
}: {
  feed: FeedOf<Fields<typeof MODES_FIELDS>>
  variant?: Variant
  stale?: boolean
}) {
  const chips = modeChips(feed.snapshot)
  const faults = chips.filter((c) => c.state === 'fault').length
  const header = stale
    ? NOT_LIVE
    : faults > 0 && <StatusChip tone="error" text={t('dashboard.modes.faults', { count: faults })} />
  const collapse = useCardCollapse('modes', faults > 0)
  return (
    <Tile
      id="modes"
      title="Modes"
      className={cardClass('modes', stale)}
      actions={header}
      collapse={collapse}
      summary={feed.snapshot && <Pills pills={modePills(chips)} stale={stale} prefix="modes" />}
      loading={!feed.snapshot && feed.stream !== 'error'}
      skeletonLines={1}
    >
      {!feed.snapshot ? (
        <p className="empty">The modes show here once the live feed reconnects.</p>
      ) : (
        <>
          {chips.length > 0 && (
            <ul className="mode-chips" data-testid="modes">
              {chips.map((c) => (
                <li key={c.mode} data-state={c.state} data-testid={`mode-${c.key}`}>
                  <ModeTag mode={c.mode} />
                  <StatusChip tone={c.tone} text={c.text} />
                  {c.detail && (c.state === 'fault' || variant === 'full') && (
                    <span className="detail">{c.detail}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {chips.every((c) => c.state === 'disabled') && (
            <p className="empty">No modes are on. Turn one on in Settings → Modes.</p>
          )}
        </>
      )}
    </Tile>
  )
})

// --- Radio -----------------------------------------------------------------

const fmtDbm = (n: number) => `${fixed(n, 0).replace('-', '\u2212')} dBm`
const fmtPct = (n: number) => `${fixed(n, 1)} %`

/** Which readings a trend line shows; ticks on its own, like the rows. */
function SparkRange({ count, oldest }: { count: number; oldest: string }) {
  return <span className="spark-range">{t('dashboard.radio.sparkRange', { count, ago: age(oldest, useNow()) })}</span>
}

/** A trend line with its latest reading and unit above it and its range
 * under it (#130). With a `threshold`, a latest reading at or over it is in
 * the warning tone, with an icon and words; the line stays neutral. */
function SparkStat({
  label,
  name,
  calls,
  values,
  format,
  min,
  threshold,
}: {
  label: string
  name: string
  /** The calls the readings come from, newest first. */
  calls: readonly Call[]
  /** Oldest first. */
  values: number[]
  format: (n: number) => string
  min?: number
  threshold?: number
}) {
  const last = values[values.length - 1]
  const high = threshold !== undefined && last !== undefined && last >= threshold
  const oldest = calls[calls.length - 1]
  return (
    <div className="spark-stat">
      <span className="stat-label">{label}</span>
      <span className="spark-now" data-tone={high ? 'warn' : undefined}>
        {last === undefined ? (
          <span aria-hidden="true">—</span>
        ) : (
          <>
            {high && <ToneIcon tone="warn" />}
            {format(last)}
            {high && <span className="spark-high">{t('dashboard.radio.berHigh', { limit: format(threshold) })}</span>}
          </>
        )}
      </span>
      <Sparkline values={values} label={name} format={format} min={min} max={threshold} threshold={threshold} />
      {oldest && <SparkRange count={calls.length} oldest={oldest.started} />}
    </div>
  )
}

/** TRX: listening, or RX/TX in the convention's colours while a call is on. */
function TrxRow({ trx }: { trx: Trx }) {
  return (
    <div className="status-row">
      <dt>TRX</dt>
      <dd data-testid="trx" aria-busy={trx.tone === 'pending'}>
        {trx.dir ? (
          <span className="dir-tag" data-dir={trx.dir}>
            <span className="live-dot" aria-hidden="true" />
            {trx.text}
          </span>
        ) : (
          <StatusChip tone={trx.tone} text={trx.text} />
        )}
        {trx.detail && <span className="detail">{trx.detail}</span>}
      </dd>
    </div>
  )
}

/** Radio state (#38): modem, TRX and mode, the radio's settings and, while
 * DMR is on, the DMR ones; RSSI and BER sparklines on desktop. */
export const RadioCard = memo(function RadioCard({
  feed,
  variant = 'full',
  stale,
}: {
  feed: FeedOf<Fields<typeof RADIO_FIELDS>>
  variant?: Variant
  stale?: boolean
}) {
  const calls = callsOf(feed.snapshot).filter((c) => !isActive(c))
  const rssiCalls = calls.filter((c) => c.rssi_dbm !== undefined).slice(0, 12)
  const rssi = rssiCalls.map((c) => c.rssi_dbm as number).reverse()
  // An M17 hotspot's RF calls carry no RSSI (#275): say so, not an empty line.
  const noRssi = rssi.length === 0 && calls.some(rssiNotReported)
  // BER is measured here only for RF calls (#178).
  const berCalls = calls.filter((c) => c.source === 'rf' && c.ber_pct !== undefined).slice(0, 12)
  const ber = berCalls.map((c) => c.ber_pct as number).reverse()
  const facts = radioFacts(feed.snapshot)
  const full = variant === 'full'
  const modem = modemStatus(feed)
  const trx = trxState(feed.snapshot, feed.stream === 'open' && !stale)
  const collapse = useCardCollapse('radio', isDegraded(modem) || isDegraded(trx))
  const line = radioLine(feed.snapshot?.radio)
  return (
    <Tile
      id="radio"
      title="Radio"
      className={cardClass('radio', stale)}
      actions={stale && NOT_LIVE}
      collapse={collapse}
      summary={
        <>
          {stale && NOT_LIVE_PILL}
          {line && (
            <span className="tile-summary-text mono" title={line.state}>
              <span aria-hidden="true">{line.text}</span>
              <span className="visually-hidden">{line.state}</span>
            </span>
          )}
          {trx.dir ? (
            <span className="dir-tag" data-dir={trx.dir} data-testid="radio-pill-trx">
              <span className="live-dot" aria-hidden="true" />
              {trx.text}
            </span>
          ) : (
            <Pill tone={trx.tone} text={trx.text} state={`TRX: ${trx.detail ?? trx.text}`} testId="radio-pill-trx" />
          )}
          {isDegraded(modem) && <Pill tone={modem.tone} text={`Modem · ${modem.text}`} state={`Modem: ${modem.text}`} testId="radio-pill-modem" />}
        </>
      }
    >
      <dl className="status-list" data-variant={variant}>
        <StatusRow label="Modem" status={modem} testId="modem" />
        <TrxRow trx={trx} />
        <StatusRow label="Mode" status={modeStatus(feed)} testId="mode" />
      </dl>
      {/* Above the frequencies it is about, so it's on the card's first screen
          on a 360 x 740 phone, where the card's body scrolls (#548). */}
      {feed.snapshot?.radio && <ProgramRadioButton />}
      {facts.length > 0 && (
        <dl className="facts" data-testid="radio-facts" data-variant={variant}>
          {facts.map((f) => (
            <div key={f.id} className="fact" data-fact={f.id}>
              <dt>{f.label}</dt>
              <dd data-testid={`fact-${f.id}`} title={f.full}>
                <bdi className={f.mono ? 'mono' : undefined}>{f.value}</bdi>
                {full && f.detail && <bdi className="detail">{f.detail}</bdi>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {full && (
      <div className="spark-row">
        {noRssi ? (
          <div className="spark-stat">
            <span className="stat-label">RSSI, RF calls</span>
            <span className="detail" data-testid="rssi-not-reported">
              {t('dashboard.radio.rssiNotReported')}
            </span>
          </div>
        ) : (
          <SparkStat
            label="RSSI, RF calls"
            name="RSSI, recent RF calls"
            calls={rssiCalls}
            values={rssi}
            format={fmtDbm}
          />
        )}
        <SparkStat
          label="BER, RF calls"
          name="BER, recent RF calls"
          calls={berCalls}
          values={ber}
          format={fmtPct}
          min={0}
          threshold={BER_HIGH_PCT}
        />
      </div>
      )}
    </Tile>
  )
})

// --- Networks --------------------------------------------------------------

/** Test ids kept from the first Networks card: `dmr-link`, `ysf-link`;
 * `m17-link` for the M17 reflector (#275). */
const rowTestId = (id: string) =>
  id === 'ysf' || id === 'm17' || id === 'dmr' || id.startsWith('dstar') ? `${id}-link` : `dmr-link-${id.slice(4)}`

/** A docs link in a row, in a new tab, said so to screen readers. */
const docsLink = (href: string, text: string, testId: string) => (
  <a href={href} target="_blank" rel="noopener noreferrer" data-testid={testId}>
    {text}
    <span className="visually-hidden"> {t('lookup.newTab')}</span>
  </a>
)

/** Quick start §7's advice for a DMR network whose parrot call got nothing
 * back (#446). */
const noReplyHelp = docsLink(RETURN_TRAFFIC_HELP, t('dashboard.dmr.noReplyHelp'), 'no-reply-help')

/** A D-Star REF row's help (#634, criteria lines 9 and 10). */
const dstarHelp = (help: DstarHelp) => docsLink(DSTAR_HELP[help].href, t(DSTAR_HELP[help].key), `dstar-${help}-help`)

/** The link from a DMR network's *Auth failed* row to its login fields. */
function loginLink(id: string, failed: Set<string>): ReactNode {
  const name = id.slice('dmr-'.length)
  if (!id.startsWith('dmr-') || !failed.has(name)) return undefined
  return (
    <Link to={networkLoginPath(name)} data-testid={`${id}-fix`}>
      {t('dashboard.dmr.checkLogin', { network: name })}
    </Link>
  )
}

/** One row per DMR network, the YSF reflector (#38) and the M17 reflector
 * (#275). `noReply`: the DMR network whose parrot call got nothing back
 * (#446, parrotReply.ts). */
export const NetworksCard = memo(function NetworksCard({
  feed,
  variant = 'full',
  stale,
  noReply,
}: {
  feed: FeedOf<Fields<typeof NETWORKS_FIELDS>>
  variant?: Variant
  stale?: boolean
  noReply?: string
}) {
  const time = useClock()
  const rows = withNoReply(networkRows(feed.snapshot, time), noReply)
  // Signed in, *Auth failed* links to that network's login fields (#440).
  const failed = useSignedIn() ? authFailedNetworks(feed.snapshot) : new Set<string>()
  const collapse = useCardCollapse('networks', rows.some((r) => isDegraded(r.status)))
  return (
    <Tile
      id="networks"
      title="Networks"
      className={cardClass('networks', stale)}
      actions={stale && NOT_LIVE}
      collapse={collapse}
      summary={
        rows.length === 0 ? (
          <span className="detail">None on</span>
        ) : (
          <Pills pills={networkPills(rows)} stale={stale} prefix="networks" />
        )
      }
      footer={<More to="/networks">Open Networks</More>}
    >
      {rows.length === 0 ? (
        !anyNetworkOn(feed.snapshot) && <NoneOn />
      ) : (
        <dl className="status-list">
          {rows.map((r) => (
            <StatusRow
              key={r.id}
              label={r.label}
              status={r.status}
              testId={rowTestId(r.id)}
              action={
                (r.help && dstarHelp(r.help)) ??
                loginLink(r.id, failed) ??
                (r.id === `dmr-${noReply}` ? noReplyHelp : undefined)
              }
            />
          ))}
        </dl>
      )}
      {variant === 'full' && <ChangeReflector ysfOn={rows.some((r) => r.id === 'ysf')} />}
      {/* The modes that are off, quiet, as the card's last line (#415). */}
      <OffRow modes={offModes(feed.snapshot)} />
    </Tile>
  )
})

// --- Services --------------------------------------------------------------

/** One service; ticks each second for its "up" and "last message" ages.
 * `reports`: the program publishes MQTT status (the broker doesn't). */
function ServiceRow({
  id,
  name,
  last,
  run,
  reports,
}: {
  id: string
  name: string
  last?: string
  run?: ServiceRun
  reports?: boolean
}) {
  const now = useNow()
  return <StatusRow label={name} testId={`service-${id}`} status={serviceStatus(run, last, now, reports)} />
}

/** The folded Services card: one tiny pill per service. Ticks on its own. */
interface Listed {
  id: string
  name: string
  last?: string
  run?: ServiceRun
  reports?: boolean
}

/** The folded card's pills. An optional service that is off (no display set
 * up, #217) is left out: it says nothing about the hotspot's health, and a
 * sixth pill wraps the folded card to a third line on desktop. */
function ServicesSummary({ listed, stale }: { listed: readonly Listed[]; stale?: boolean }) {
  const now = useNow()
  const shown = listed.filter(({ id, run }) => !(OPTIONAL_SERVICES.has(id) && run?.state === 'off'))
  const services = shown.map(({ id, name, last, run, reports }) => ({
    id,
    name,
    status: serviceStatus(run, last, now, reports),
  }))
  return <Pills pills={servicePills(services)} stale={stale} prefix="services" />
}

/** Whether each service is running (the supervisor, #115) and when it last
 * sent a message (the feed). Without the supervisor's answer it falls back to
 * the feed alone. */
export function ServicesCard({
  snapshot,
  stale,
}: {
  snapshot?: Pick<Snapshot, Fields<typeof SERVICES_FIELDS>>
  stale?: boolean
}) {
  const fromFeed = useMemo(() => serviceList(snapshot), [snapshot])
  const runs = useServiceRuns()
  // Supervisor state for a row; services only the feed knows have none.
  const run = (id: string): ServiceRun | undefined =>
    Object.hasOwn(S6_NAME, id) ? runs.find((r) => r.name === S6_NAME[id]) : undefined
  const rows = shownServices(fromFeed.rows, run)
  const { hidden } = fromFeed
  const broker = run('mqtt-broker')
  const showBroker = broker !== undefined && broker.state !== 'unknown'
  const summary = servicesSummary(
    rows,
    [...(showBroker ? [broker] : []), ...rows.map(([id]) => run(id))].filter(
      (r): r is ServiceRun => r !== undefined,
    ),
  )
  const collapse = useCardCollapse('services', isDegraded(summary))
  const listed: Listed[] = [
    ...(showBroker ? [{ id: 'mqtt-broker', name: 'MQTT broker', run: broker, reports: false }] : []),
    ...rows.map(([id, name, last]) => ({ id, name, last, run: run(id), reports: !SILENT_SERVICES.has(id) })),
  ]
  return (
    <Tile
      id="services"
      title="Services"
      className={cardClass('services', stale)}
      actions={stale ? NOT_LIVE : <StatusChip tone={summary.tone} text={summary.text} />}
      collapse={collapse}
      summary={<ServicesSummary listed={listed} stale={stale} />}
      footer={<More to="/system">Open System</More>}
    >
      <dl className="status-list compact">
        {showBroker && <ServiceRow id="mqtt-broker" name="MQTT broker" run={broker} reports={false} />}
        {rows.map(([id, name, last]) => (
          <ServiceRow key={id} id={id} name={name} last={last} run={run(id)} reports={!SILENT_SERVICES.has(id)} />
        ))}
        {hidden > 0 && (
          <StatusRow
            label="Other services"
            testId="service-hidden"
            status={{ tone: 'pending', text: `${hidden} more not shown` }}
          />
        )}
      </dl>
    </Tile>
  )
}

// --- System health ---------------------------------------------------------

/** One "All OK" line while healthy (folded by default); opens and is
 * highlighted when not, and folds again by itself once healthy (#260:
 * "Open on problems", on by default here). */
function SystemHealth({ rows }: { rows: [string, Status, string][] }) {
  const summary = summaryStatus(rows.map(([, s]) => s))
  const degraded = isDegraded(summary)
  const collapse = useCardCollapse('health', degraded)
  return (
    <Tile
      id="system"
      title="System health"
      className="system"
      testId="system"
      degraded={degraded}
      collapse={collapse}
      actions={<StatusChip tone={summary.tone} text={summary.text} testId="system-summary" />}
      summary={<HealthSummary rows={rows} />}
    >
      <dl className="status-list">
        {rows.map(([label, status, testId]) => (
          <StatusRow key={testId} label={label} status={status} testId={testId} />
        ))}
      </dl>
    </Tile>
  )
}

function HealthSummary({ rows }: { rows: [string, Status, string][] }): ReactNode {
  const p = healthPill(rows.map(([label, status]) => [label, status] as const))
  return <Pill tone={p.tone} text={p.text} state={p.state} testId="system-summary" />
}

export function HealthCard({
  health,
  config,
  feed,
  gps,
  station,
}: {
  health: Load<Health>
  /** Absent for an anonymous viewer (decision 53): no Configuration row. */
  config?: Load<ConfigStatus>
  feed: FeedOf<Fields<typeof HEALTH_FIELDS>>
  /** GPS connection, fix and clock rows while `[gps]` is on (#284). */
  gps?: [string, Status, string][]
  /** The DMR ID row while RadioID disagrees with it (#441, stationId.ts). */
  station?: [string, Status, string][]
}) {
  return (
    <SystemHealth
      rows={[
        ['Backend', healthStatus(health), 'health'],
        ...(config ? [['Configuration', configStatus(config), 'config'] as [string, Status, string]] : []),
        ['Live feed', feedStatus(feed), 'feed'],
        ...powerRows(health),
        ...clockRows(health),
        ...(gps ?? []),
        ...(station ?? []),
      ]}
    />
  )
}
