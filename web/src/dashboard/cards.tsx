// The dashboard's cards (docs/ux.md, "Dashboard"), built from the tile kit.
import { memo, useCallback, useMemo, useState } from 'react'
import type { ConfigStatus, Health } from '../api.ts'
import { useConnectionLost, useStatusFeed } from '../connection.ts'
import { callsOf, type Call, type FeedOf, type Snapshot } from '../feed.ts'
import CallDetail, { DirTag, LateEntry } from '../activity/CallDetail.tsx'
import HeartbeatBar from '../activity/HeartbeatBar.tsx'
import { isKerchunk, liveFirst } from '../activity/noise.ts'
import { cardRows, thresholdText, useClock, useDisplayPrefs } from '../prefs/display.ts'
import {
  age,
  callBer,
  callDuration,
  callKeys,
  callMode,
  callNote,
  callRssi,
  callSource,
  isActive,
  serviceList,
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
import type { Variant } from './layout.ts'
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
import ModeTag from '../tiles/ModeTag.tsx'
import Sparkline from '../tiles/Sparkline.tsx'
import Stat, { StatGroup } from '../tiles/Stat.tsx'
import StatusChip from '../tiles/StatusChip.tsx'
import Tile from '../tiles/Tile.tsx'
import { modeChips, networkRows, radioFacts, trxState, type Trx } from './tiles.ts'

function StatusRow({ label, status, testId }: { label: string; status: Status; testId: string }) {
  return (
    <div className="status-row">
      <dt>
        <bdi>{label}</bdi>
      </dt>
      <dd data-testid={testId} aria-busy={status.tone === 'pending'}>
        <StatusChip tone={status.tone} text={status.text} />
        {status.detail && <bdi className="detail">{status.detail}</bdi>}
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

/** Calls listed under the live or last caller: more on the phone's Now page, which has the room. */
const EARLIER_ROWS = { full: 3, compact: 5 }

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
  /** The few calls before the one shown, so the card answers "who was on". */
  const earlier = calls.filter((c) => c !== last).slice(0, EARLIER_ROWS[variant])
  const earlierKeys = callKeys(earlier)
  return (
    <Tile
      id="now"
      title="Now"
      className={cardClass('now', stale)}
      loading={!feed.snapshot && feed.stream !== 'error'}
      skeletonLines={2}
      actions={
        stale ? (
          NOT_LIVE
        ) : active && live ? (
          <DirTag call={active} />
        ) : (
          <StatusChip tone="pending" text="Idle" />
        )
      }
    >
      {variant === 'compact' && <HealthLine now={now} />}
      {!last ? (
        <p className="empty">Nobody heard yet. The live caller shows here.</p>
      ) : (
        <div className="now-body" data-active={active ? direction(active) : undefined}>
          {!active && <p className="now-eyebrow">Last heard</p>}
          <p className="now-call">
            <Callsign callsign={last.from} id={last.from_id} />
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
            <span className="detail">{callSource(last) === 'RF' ? 'RF' : 'Network'}</span>
          </p>
          {active && !live ? (
            WAS_ON_AIR
          ) : active ? (
            <StatGroup>
              <Stat label="On air" value={callDuration(active, now)} />
              <Stat label="RSSI" value={active.rssi_dbm === undefined ? undefined : callRssi(active)} />
              {/* Measured here for RF calls only (#178). */}
              {active.source === 'rf' && (
                <Stat label="BER" value={active.ber_pct === undefined ? undefined : callBer(active)} />
              )}
            </StatGroup>
          ) : (
            <p className="detail" data-testid="now-last">
              {age(last.started, now)} · {callDuration(last, now)}
            </p>
          )}
          {earlier.length > 0 && (
            <>
              <h3 className="now-earlier-title">Before that</h3>
              <ul className="now-earlier">
                {earlier.map((c, i) => (
                  <li key={earlierKeys[i]}>
                    <span className="callsign" translate="no">
                      {c.from}
                    </span>
                    <ModeTag mode={c.mode} />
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
 * its own: the Now card around it keeps its narrow slice. */
function HealthLine({ now }: { now: number }) {
  const m = statusBarModel(useStatusFeed(), now, useConnectionLost())
  return (
    <p className="health-line" data-testid="health-line">
      <StatusChip tone={m.health.tone} text={m.health.text} />
      <span className="detail health-items">
        {[`Modem ${m.modem.text.toLowerCase()}`, ...m.links.map((l) => `${l.label} ${l.status.text}`)].map((t) => (
          <span key={t}>{t}</span>
        ))}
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
}: {
  feed: FeedOf<Fields<typeof ACTIVITY_FIELDS>>
  variant?: Variant
  stale?: boolean
  /** The kept history (activity/history.ts), for a heartbeat bar that
   * reaches further back than the feed's recent calls. */
  history?: readonly Call[]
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
  return (
    <Tile
      id="heard"
      title="Activity"
      className={cardClass('activity', stale)}
      actions={stale && NOT_LIVE}
      loading={!snapshot && feed.stream !== 'error'}
      skeletonLines={4}
      footer={<More to="/activity">Show all</More>}
    >
      {!snapshot && feed.stream === 'error' ? (
        <p className="empty">Radio activity shows here once the live feed reconnects.</p>
      ) : (
        <>
          <HeartbeatBar calls={history ?? calls} />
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
            <ul className="calls" data-testid="last-heard">
              {shown.map((c, i) => (
                <CallRow key={keys[i]} call={c} live={live} onOpen={setOpen} />
              ))}
            </ul>
          )}
          {hidden > 0 && (
            <p className="detail kerchunk-note" data-testid="kerchunks-hidden">
              <Link to="/activity?kerchunks=show">
                {hidden} short {hidden === 1 ? 'key-up' : 'key-ups'} (under {thresholdText(prefs.kerchunkS)}) hidden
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
          />
        </Sheet>
      )}
    </Tile>
  )
}

/** A call on air with its running time: the only part of a row that ticks. */
function OnAirTimer({ call }: { call: Call }) {
  return <>{callDuration(call, useNow())}</>
}

/** One call. `live`: the feed is open, so an active call is still on air;
 * otherwise it is marked "Was on air" and its timer stops (#111). */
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
  const when = onAir ? 'on air' : active ? 'was on air' : duration === '—' ? 'duration unknown' : duration
  const late = call.late_entry ? ', late entry' : ''
  return (
    <li data-active={onAir || undefined}>
      <button
        type="button"
        className="call-row"
        onClick={() => onOpen(call)}
        aria-label={`${call.from}${call.name ? ` (${call.name})` : ''}, ${callMode(call)} to ${call.to}, ${callSource(call)}, ${when}${late}${note ? `, ${note}` : ''}, at ${clock(call.started)}`}
      >
        <span className="call-time">{clock(call.started)}</span>
        <span className="call-who">
          <Callsign callsign={call.from} id={call.from_id} name={call.name} />
          {call.late_entry && <LateEntry />}
          {note && (
            <span className="badge call-note" data-tone="warn" title={note}>
              <ToneIcon tone="warn" />
              <span className="call-note-text">{note}</span>
            </span>
          )}
        </span>
        <span className="call-mode">
          <ModeTag mode={call.mode} label={callMode(call)} />
        </span>
        <bdi className="call-to mono">{call.to}</bdi>
        <span className="call-src">
          <span className="src-chip">{callSource(call)}</span>
        </span>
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
            ''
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
    : faults > 0 && <StatusChip tone="error" text={faults === 1 ? '1 fault' : `${faults} faults`} />
  return (
    <Tile
      id="modes"
      title="Modes"
      className={cardClass('modes', stale)}
      actions={header}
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

const fmtDbm = (n: number) => `${String(n).replace('-', '\u2212')} dBm`
const fmtPct = (n: number) => `${n.toFixed(1)} %`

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
  const rssi = calls
    .filter((c) => c.rssi_dbm !== undefined)
    .slice(0, 12)
    .map((c) => c.rssi_dbm as number)
    .reverse()
  // BER is measured here only for RF calls (#178).
  const ber = calls
    .filter((c) => c.source === 'rf' && c.ber_pct !== undefined)
    .slice(0, 12)
    .map((c) => c.ber_pct as number)
    .reverse()
  const facts = radioFacts(feed.snapshot)
  const full = variant === 'full'
  return (
    <Tile id="radio" title="Radio" className={cardClass('radio', stale)} actions={stale && NOT_LIVE}>
      <dl className="status-list" data-variant={variant}>
        <StatusRow label="Modem" status={modemStatus(feed)} testId="modem" />
        <TrxRow trx={trxState(feed.snapshot, feed.stream === 'open' && !stale)} />
        <StatusRow label="Mode" status={modeStatus(feed)} testId="mode" />
      </dl>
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
        <div>
          <span className="stat-label">RSSI, RF calls</span>
          <Sparkline values={rssi} label="RSSI, recent RF calls" format={fmtDbm} tone="ok" />
        </div>
        <div>
          <span className="stat-label">BER, RF calls</span>
          <Sparkline values={ber} label="BER, recent RF calls" format={fmtPct} min={0} tone="warn" />
        </div>
      </div>
      )}
    </Tile>
  )
})

// --- Networks --------------------------------------------------------------

/** Test ids kept from the first Networks card: `dmr-link`, `ysf-link`. */
const rowTestId = (id: string) => (id === 'ysf' ? 'ysf-link' : id === 'dmr' ? 'dmr-link' : `dmr-link-${id.slice(4)}`)

/** One row per DMR network and the YSF reflector (#38). */
export const NetworksCard = memo(function NetworksCard({
  feed,
  variant = 'full',
  stale,
}: {
  feed: FeedOf<Fields<typeof NETWORKS_FIELDS>>
  variant?: Variant
  stale?: boolean
}) {
  const rows = networkRows(feed.snapshot)
  return (
    <Tile
      id="networks"
      title="Networks"
      className={cardClass('networks', stale)}
      actions={stale && NOT_LIVE}
      footer={<More to="/networks">Open Networks</More>}
    >
      {rows.length === 0 ? (
        <p className="empty">No networks: DMR and YSF are off. Turn a mode on in Settings → Modes.</p>
      ) : (
        <dl className="status-list">
          {rows.map((r) => (
            <StatusRow key={r.id} label={r.label} status={r.status} testId={rowTestId(r.id)} />
          ))}
        </dl>
      )}
      {variant === 'full' && (
        <button type="button" className="button" disabled title="Coming soon: needs the link API">
          <Icon name="link" />
          Change reflector
          <span className="soon">Soon</span>
        </button>
      )}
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
  const listed = useMemo(() => serviceList(snapshot), [snapshot])
  const runs = useServiceRuns()
  // Supervisor state for a row; services only the feed knows have none.
  const run = (id: string): ServiceRun | undefined =>
    Object.hasOwn(S6_NAME, id) ? runs.find((r) => r.name === S6_NAME[id]) : undefined
  const rows = shownServices(listed.rows, run)
  const { hidden } = listed
  const broker = run('mqtt-broker')
  const showBroker = broker !== undefined && broker.state !== 'unknown'
  const summary = servicesSummary(
    rows,
    [...(showBroker ? [broker] : []), ...rows.map(([id]) => run(id))].filter(
      (r): r is ServiceRun => r !== undefined,
    ),
  )
  return (
    <Tile
      id="services"
      title="Services"
      className={cardClass('services', stale)}
      actions={stale ? NOT_LIVE : <StatusChip tone={summary.tone} text={summary.text} />}
      footer={<More to="/system">Open System</More>}
    >
      <dl className="status-list compact">
        {showBroker && <ServiceRow id="mqtt-broker" name="MQTT broker" run={broker} reports={false} />}
        {rows.map(([id, name, last]) => (
          <ServiceRow key={id} id={id} name={name} last={last} run={run(id)} />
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

/** One "All OK" line while healthy; expanded and highlighted when not. */
function SystemHealth({ rows }: { rows: [string, Status, string][] }) {
  const summary = summaryStatus(rows.map(([, s]) => s))
  const degraded = isDegraded(summary)
  // Open on trouble, fold again when fixed; the user can still toggle in between.
  // Set during render, not in an effect, so the old state is never painted.
  const [open, setOpen] = useState(degraded)
  const [wasDegraded, setWasDegraded] = useState(degraded)
  if (degraded !== wasDegraded) {
    setWasDegraded(degraded)
    setOpen(degraded)
  }
  return (
    <section
      aria-labelledby="system-heading"
      className="card tile system"
      data-degraded={degraded || undefined}
      data-testid="system"
    >
      <details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary>
          <h2 id="system-heading">System health</h2>
          <StatusChip tone={summary.tone} text={summary.text} testId="system-summary" />
        </summary>
        <dl className="status-list">
          {rows.map(([label, status, testId]) => (
            <StatusRow key={testId} label={label} status={status} testId={testId} />
          ))}
        </dl>
      </details>
    </section>
  )
}

export function HealthCard({
  health,
  config,
  feed,
}: {
  health: Load<Health>
  config: Load<ConfigStatus>
  feed: FeedOf<Fields<typeof HEALTH_FIELDS>>
}) {
  return (
    <SystemHealth
      rows={[
        ['Backend', healthStatus(health), 'health'],
        ['Configuration', configStatus(config), 'config'],
        ['Live feed', feedStatus(feed), 'feed'],
      ]}
    />
  )
}
