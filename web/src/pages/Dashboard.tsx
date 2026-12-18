import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { getConfigStatus, getHealth, type ConfigStatus, type Health } from '../api.ts'
import { useConnectionLost, useStatusFeed } from '../connection.ts'
import type { Call, Feed, Snapshot } from '../feed.ts'
import {
  age,
  callBer,
  callDuration,
  callKeys,
  callMode,
  callLoss,
  callNote,
  callRssi,
  callSource,
  clock,
  isActive,
  serviceList,
} from '../format.ts'
import {
  configStatus,
  feedStatus,
  healthStatus,
  modemStatus,
  isDegraded,
  modeStatus,
  summaryStatus,
  ysfLinkStatus,
  type Load,
  type Status,
} from '../status.ts'
import { HttpsPanel } from '../HttpsPanel.tsx'
import { httpsStatus, type HttpsStatus } from '../https.ts'
import Callsign from '../tiles/Callsign.tsx'
import StatusChip from '../tiles/StatusChip.tsx'
import Tile from '../tiles/Tile.tsx'
import TileBoundary from '../tiles/TileBoundary.tsx'
import { useNow } from '../ticker.ts'
import { useHttps } from '../useHttps.ts'

/** How often REST status is re-fetched (also on window focus). */
export const REFRESH_MS = 30_000

/** Fetch now, every `REFRESH_MS` and when the window regains focus. The last
 * result stays on screen while a refresh is in flight. */
function useApi<T>(fetcher: (signal: AbortSignal) => Promise<T>): Load<T> {
  const [result, setResult] = useState<Load<T>>({ state: 'loading' })
  useEffect(() => {
    let ctrl = new AbortController()
    const load = () => {
      ctrl.abort()
      ctrl = new AbortController()
      const signal = ctrl.signal
      fetcher(signal)
        .then((data) => {
          // A newer request (or unmount) superseded this one.
          if (!signal.aborted) setResult({ state: 'ok', data })
        })
        .catch((err: unknown) => {
          if (!signal.aborted) {
            setResult({
              state: 'error',
              message: err instanceof Error ? err.message : String(err),
            })
          }
        })
    }
    load()
    const timer = setInterval(load, REFRESH_MS)
    window.addEventListener('focus', load)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', load)
      ctrl.abort()
    }
  }, [fetcher])
  return result
}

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

/** One service; re-renders each second for its "last message" age. */
function ServiceRow({ id, name, last }: { id: string; name: string; last?: string }) {
  const now = useNow()
  return (
    <StatusRow
      label={name}
      testId={`service-${id}`}
      status={
        last
          ? { tone: 'ok', text: 'Reporting', detail: `Last message ${age(last, now)}` }
          : { tone: 'pending', text: 'No messages yet' }
      }
    />
  )
}

/** Next to a live tile's title while contact with the hotspot is lost (#111). */
const NOT_LIVE = <StatusChip tone="warn" text="Not live: last known values" testId="not-live" />

/** Layout classes plus `stale` (dashed border) while not live. */
const tileClass = (base: string | undefined, stale: boolean) =>
  [base, stale && 'stale'].filter(Boolean).join(' ') || undefined

function Services({ snapshot, stale }: { snapshot?: Snapshot; stale: boolean }) {
  const { rows, hidden } = useMemo(() => serviceList(snapshot), [snapshot])
  return (
    <Tile
      id="services"
      title="Services"
      className={tileClass(undefined, stale)}
      actions={stale && NOT_LIVE}
    >
      <dl className="status-list">
        {rows.map(([id, name, last]) => (
          <ServiceRow key={id} id={id} name={name} last={last} />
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

/** The live dot of a call in progress (pulses unless reduced motion is set). */
const LIVE_DOT = (
  <svg className="badge-icon live-dot" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <circle cx="8" cy="8" r="4.5" fill="currentColor" />
  </svg>
)

/** A call on air with its running time; the only part of a row that ticks. */
function OnAir({ call }: { call: Call }) {
  return <StatusChip tone="ok" icon={LIVE_DOT} text={`On air ${callDuration(call, useNow())}`} />
}

/** One call. `live`: the feed is connected, so an active call is still on
 * air; otherwise it is marked as not known and its timer stops. */
const CallRow = memo(function CallRow({ call, live }: { call: Call; live: boolean }) {
  const active = isActive(call)
  const note = callNote(call)
  return (
    <tr data-active={(active && live) || undefined}>
      <td className="time">{clock(call.started)}</td>
      <th scope="row">
        <Callsign callsign={call.from} id={call.from_id} />
      </th>
      <td>
        <bdi>{callMode(call)}</bdi>
      </td>
      <td>
        <bdi className="target">{call.to}</bdi>
      </td>
      <td>{callSource(call)}</td>
      <td className="num">
        {active && !live ? (
          <StatusChip tone="pending" text="Was on air" testId="stale-call" />
        ) : active ? (
          <OnAir call={call} />
        ) : (
          <>
            {callDuration(call, 0)}
            {note && <StatusChip tone="warn" text={note} />}
          </>
        )}
      </td>
      <td className="num">{callBer(call)}</td>
      <td className="num">{callRssi(call)}</td>
      <td className="num">{callLoss(call)}</td>
    </tr>
  )
})

function LastHeard({ feed, stale }: { feed: Feed; stale: boolean }) {
  const snapshot = feed.snapshot
  const live = feed.stream === 'open'
  const heard = snapshot?.last_heard
  const keys = useMemo(() => callKeys(heard ?? []), [heard])
  const calls = heard ?? []
  return (
    <Tile
      id="heard"
      title="Last heard"
      className={tileClass('wide', stale)}
      actions={stale && NOT_LIVE}
      loading={!snapshot && feed.stream !== 'error'}
      skeletonLines={4}
    >
      {!snapshot && feed.stream === 'error' ? (
        <p className="empty">Radio activity shows here once the live feed reconnects.</p>
      ) : calls.length === 0 ? (
        <p className="empty">No radio activity yet.</p>
      ) : (
        // Scrolls sideways on narrow screens; focusable so keyboards can scroll it.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        <div className="table-scroll" tabIndex={0} role="region" aria-labelledby="heard-heading">
          <table className="heard" data-testid="last-heard">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Callsign</th>
                <th scope="col">Mode</th>
                <th scope="col">Target</th>
                <th scope="col">Source</th>
                <th scope="col" className="num">
                  Duration
                </th>
                <th scope="col" className="num">
                  BER
                </th>
                <th scope="col" className="num">
                  RSSI
                </th>
                <th scope="col" className="num">
                  Loss
                </th>
              </tr>
            </thead>
            <tbody>
              {calls.map((c, i) => (
                <CallRow key={keys[i]} call={c} live={live} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Tile>
  )
}

/** Radio state; memoised so it re-renders only when the feed changes. */
const Radio = memo(function Radio({ feed, stale }: { feed: Feed; stale: boolean }) {
  return (
    <Tile id="radio" title="Radio" className={tileClass('radio', stale)} actions={stale && NOT_LIVE}>
      <dl className="status-list">
        <StatusRow label="Modem" status={modemStatus(feed)} testId="modem" />
        <StatusRow label="Mode" status={modeStatus(feed)} testId="mode" />
        <StatusRow label="YSF reflector" status={ysfLinkStatus(feed)} testId="ysf-link" />
      </dl>
    </Tile>
  )
})

/** System health: one "All OK" line while healthy; expanded, highlighted and
 * moved to the top of the page when anything is degraded. */
function System({ rows, children }: { rows: [string, Status, string][]; children?: ReactNode }) {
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
      className="card system"
      data-degraded={degraded || undefined}
      data-testid="system"
    >
      <details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary>
          <h2 id="system-heading">System</h2>
          <StatusChip tone={summary.tone} text={summary.text} testId="system-summary" />
        </summary>
        <dl className="status-list">
          {rows.map(([label, status, testId]) => (
            <StatusRow key={testId} label={label} status={status} testId={testId} />
          ))}
        </dl>
        {children}
      </details>
    </section>
  )
}

/** The System card's rows, computed inside its boundary. */
function SystemTile({
  health,
  config,
  feed,
  https,
  reloadHttps,
}: {
  health: Load<Health>
  config: Load<ConfigStatus>
  feed: Feed
  https: Load<HttpsStatus>
  reloadHttps: () => void
}) {
  // The 1 Hz clock lives in this leaf, as in the other tiles (#62).
  const now = useNow()
  return (
    <System
      rows={[
        ['Backend', healthStatus(health), 'health'],
        ['Configuration', configStatus(config), 'config'],
        ['Live feed', feedStatus(feed), 'feed'],
        ['HTTPS', httpsStatus(https, now), 'https'],
      ]}
    >
      {/* Moves to the config or system page once those are filled in (#40, #28). */}
      <HttpsPanel load={https} now={now} reload={reloadHttps} />
    </System>
  )
}

/** The `/` page: the live dashboard. */
export default function Dashboard() {
  const health = useApi<Health>(getHealth)
  const config = useApi<ConfigStatus>(getConfigStatus)
  const feed = useStatusFeed()
  // Only once there are values to call stale.
  const stale = useConnectionLost() && feed.snapshot !== undefined
  const [https, reloadHttps] = useHttps()

  return (
    <>
      <h1 className="visually-hidden" tabIndex={-1}>
        Dashboard
      </h1>
      {/* One error boundary per tile: a fault in one leaves the others up. */}
      <div className="grid">
        <TileBoundary title="Radio" className="radio" resetKey={feed.snapshot}>
          <Radio feed={feed} stale={stale} />
        </TileBoundary>
        <TileBoundary title="Services" resetKey={feed.snapshot}>
          <Services snapshot={feed.snapshot} stale={stale} />
        </TileBoundary>
        <TileBoundary title="Last heard" className="wide" resetKey={feed.snapshot}>
          <LastHeard feed={feed} stale={stale} />
        </TileBoundary>
        <TileBoundary title="System" className="system" resetKey={[health, config, feed, https]}>
          <SystemTile
            health={health}
            config={config}
            feed={feed}
            https={https}
            reloadHttps={reloadHttps}
          />
        </TileBoundary>
      </div>
    </>
  )
}
