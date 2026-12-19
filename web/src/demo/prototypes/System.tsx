// System prototype: services, logs, versions, host files, resources and the
// modem. On phones the sections are segmented tabs, not one long scroll.
import { useMemo, useState } from 'react'
import { useStatusFeed } from '../../connection.ts'
import { callsOf } from '../../feed.ts'
import { useNow } from '../../ticker.ts'
import { serviceList } from '../../format.ts'
import { S6_NAME, serviceStatus, shownServices, useServiceRuns } from '../../services.ts'
import { modemStatus } from '../../status.ts'
import { setServiceActivity } from '../../serviceActivity.ts'
import StatusChip from '../../tiles/StatusChip.tsx'
import { ProtoFlag } from './common.tsx'
import { logLines, RESOURCES, RESTART_MS, SECTIONS, VERSIONS, type Section } from './data.ts'
import { usePages } from './hooks.tsx'

function Services() {
  const feed = useStatusFeed()
  const now = useNow()
  // The supervisor's run state (#115), as on the dashboard's Services card.
  const runs = useServiceRuns()
  const run = (id: string) => runs.find((r) => r.name === S6_NAME[id])
  const restart = (name: string) => {
    setServiceActivity({ state: 'restarting', services: [name] })
    setTimeout(() => setServiceActivity({ state: 'idle' }), RESTART_MS)
  }
  return (
    <ul className="proto-list">
      {shownServices(serviceList(feed.snapshot).rows, run).map(([id, name, last]) => {
        const status = serviceStatus(run(id), last, now)
        return (
          <li key={id}>
            <div>
              <strong>{name}</strong>
              {status.detail && <span className="detail">{status.detail}</span>}
            </div>
            <StatusChip tone={status.tone} text={status.text} />
            <button type="button" className="button" onClick={() => restart(name)}>
              Restart
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function Logs() {
  const feed = useStatusFeed()
  const [follow, setFollow] = useState(true)
  const [frozen, setFrozen] = useState(() => Date.now())
  // New log lines every 2 s, not on every tick.
  const now = Math.floor(useNow() / 2000) * 2000
  const t = follow ? now : frozen
  const lines = useMemo(() => logLines(callsOf(feed.snapshot), t), [feed.snapshot, t])
  const { items, controls } = usePages(lines, 20)
  return (
    <>
      <div className="proto-logbar">
        <button type="button" className="chip" aria-pressed={follow} onClick={() => {
            setFrozen(Date.now())
            setFollow(!follow)
          }}>
          {follow ? 'Following' : 'Paused'}
        </button>
        <span className="detail">Newest first, 20 lines a page.</span>
      </div>
      <pre className="proto-log" data-testid="log" tabIndex={0}>
        {items.join('\n')}
      </pre>
      {controls}
    </>
  )
}

function Table({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="status-list">
      {rows.map(([k, v]) => (
        <div className="status-row" key={k}>
          <dt>{k}</dt>
          <dd className="mono">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function Body({ section }: { section: Section }) {
  const feed = useStatusFeed()
  switch (section) {
    case 'Services':
      return <Services />
    case 'Logs':
      return <Logs />
    case 'Versions':
      return <Table rows={VERSIONS} />
    case 'Host files':
      return (
        <ul className="proto-list">
          <li>
            <div>
              <strong>DMR IDs</strong>
              <span className="detail">Updated 2 h ago · 251,034 entries</span>
            </div>
            <StatusChip tone="ok" text="Fresh" />
          </li>
          <li>
            <div>
              <strong>YSF reflectors</strong>
              <span className="detail">Updated 3 days ago · 1,412 entries</span>
            </div>
            <StatusChip tone="warn" text="Stale" />
          </li>
        </ul>
      )
    case 'Resources':
      return (
        <dl className="status-list">
          {RESOURCES.map(([k, pct, text]) => (
            <div className="status-row" key={k}>
              <dt>{k}</dt>
              <dd>
                <meter min={0} max={100} value={pct} low={70} high={85} optimum={10} aria-label={k} />
                <span className="detail">{text}</span>
              </dd>
            </div>
          ))}
        </dl>
      )
    case 'Modem': {
      const st = modemStatus(feed)
      return (
        <>
          <p>
            <StatusChip tone={st.tone} text={st.text} />
            {st.detail && <span className="detail"> {st.detail}</span>}
          </p>
          <Table
            rows={[
              ['Type', 'MMDVM HS hat (simplex)'],
              ['Port', '/dev/ttyAMA0 at 115200 baud'],
              ['RX / TX', '438.800000 MHz'],
              ['Firmware', 'MMDVM_HS 1.6.1'],
            ]}
          />
        </>
      )
    }
  }
}

export default function SystemPrototype() {
  const [tab, setTab] = useState<Section>('Services')
  return (
    <div className="proto-system">
      <h1 tabIndex={-1}>System</h1>
      <ProtoFlag />
      <div className="segmented" role="tablist" aria-label="System sections">
        {SECTIONS.map((s) => (
          <button key={s} type="button" role="tab" aria-selected={s === tab} onClick={() => setTab(s)}>
            {s}
          </button>
        ))}
      </div>
      <div className="proto-grid">
        {SECTIONS.map((s) => (
          <section key={s} className={`card proto-card proto-${s.replace(' ', '-').toLowerCase()}`} data-active={s === tab || undefined} aria-label={s}>
            <h2>{s}</h2>
            <Body section={s} />
          </section>
        ))}
      </div>
    </div>
  )
}
