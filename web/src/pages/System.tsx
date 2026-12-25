// The System page (#126): whether the box is healthy, in one place. Services
// (with System → Logs in its foot, #28, #575), versions, host files,
// resources and the modem, each a card with its own loading and error state.
// Signed in only (decision 53). Read-only for now; restart and refresh follow.
import type { ReactNode } from 'react'
import { getAbout } from '../about/api.ts'
import { shortCommit, when } from '../about/info.ts'
import { feedSlice, useFeedSlice } from '../connection.ts'
import { age } from '../format.ts'
import { t } from '../i18n/index.ts'
import Link from '../Link.tsx'
import { filtersQuery, DEFAULT_FILTERS } from '../logs/model.ts'
import ProblemText, { LOGS_PATH } from '../ProblemText.tsx'
import { useQuery } from '../query.ts'
import { pauseOf, serviceStatus } from '../services.ts'
import { modemStatus, type Load } from '../status.ts'
import { useDisplayPrefs } from '../prefs/display.ts'
import { getSystem, SYSTEM_KEY, SYSTEM_REFRESH_MS, type Resources, type SystemReport } from '../system/api.ts'
import {
  bytes,
  duration,
  exitText,
  hostFileName,
  hostFileSource,
  hostFileStatus,
  LOG_ID,
  SERVICE_NAME,
  tcxo,
} from '../system/model.ts'
import { useNow } from '../ticker.ts'
import StatusChip from '../tiles/StatusChip.tsx'
import { SETUP_PATH } from '../setup/redirect.ts'
import Toggletip from '../Toggletip.tsx'
import './system.css'

/** The About page's key for a signed-in user: one request for both pages. */
const ABOUT_SIGNED_IN_KEY = 'about:signed-in'

const modemFeed = feedSlice('modem', 'modem_open', 'modem_problem')

/** A card; `tip` is background behind an (i) on the heading, or a line
 * under it with Help text: Detailed (#569, #575). */
function Card({ id, title, tip, children }: { id: string; title: string; tip?: string; children: ReactNode }) {
  const [{ help }] = useDisplayPrefs()
  const inline = tip && help === 'detailed'
  return (
    <section className="card system-card" aria-labelledby={`system-${id}`} data-testid={`system-${id}`}>
      <div className="system-card-head">
        <h2 id={`system-${id}`}>{title}</h2>
        {tip && !inline && <Toggletip label={title} text={tip} />}
      </div>
      {inline && <p className="detail">{tip}</p>}
      {children}
    </section>
  )
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="status-list system-rows">
      {rows.map(([k, v]) => (
        <div className="status-row" key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function Pending<T>({ load, children }: { load: Load<T>; children: (data: T) => ReactNode }) {
  if (load.state === 'loading') return <p className="empty">{t('system.loading')}</p>
  if (load.state === 'error') {
    return (
      <p className="form-error" role="alert">
        <ProblemText text={load.message} />
      </p>
    )
  }
  return <>{children(load.data)}</>
}

function Services({ report }: { report: SystemReport }) {
  const now = useNow()
  return (
    <ul className="system-list" data-testid="system-services-list">
      {report.services.map((s) => {
        const name = SERVICE_NAME[s.name] ?? s.name
        const run = {
          name: s.name,
          state: s.state,
          since: s.for_secs === undefined ? undefined : now - s.for_secs * 1000,
          ...pauseOf(s),
        }
        const status = serviceStatus(run, undefined, now, false)
        const log = LOG_ID[s.name]
        const facts = [
          status.detail,
          s.last_exit && t('system.services.lastExit', { how: exitText(s.last_exit) }),
          s.restarts > 0 ? t('system.services.restarts', { n: s.restarts }) : undefined,
        ].filter(Boolean)
        return (
          <li key={s.name} data-testid={`system-service-${s.name}`}>
            <div className="system-item">
              <strong>{name}</strong>
              {facts.length > 0 && <span className="detail">{facts.join(' · ')}</span>}
            </div>
            <StatusChip tone={status.tone} text={status.text} />
            {log && (
              <Link className="system-log-link" to={LOGS_PATH + filtersQuery({ ...DEFAULT_FILTERS, service: log })}>
                {t('system.services.log', { name })}
              </Link>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** The build time in this device's words; as sent if it doesn't parse. */
function builtText(iso: string): string {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? iso : when(ms / 1000)
}

function Versions() {
  const about = useQuery(ABOUT_SIGNED_IN_KEY, getAbout)
  return (
    <Pending load={about}>
      {({ build }) => (
        <>
          <Rows
            rows={[
              ['FerroSpot', build.commit ? `${build.version} (${shortCommit(build.commit)})` : build.version],
              ...(build.image_tag ? [[t('system.versions.image'), `${build.image_tag} · ${build.arch}`] as [string, string]] : []),
              ...(build.built ? [[t('system.versions.built'), builtText(build.built)] as [string, string]] : []),
              ...build.upstream.map(
                (u): [string, ReactNode] => [u.name, u.commit ? <span key="v" className="mono">{shortCommit(u.commit)}</span> : t('system.versions.unknown')],
              ),
            ]}
          />
          <p className="system-more">
            <Link to="/about">{t('system.versions.about')}</Link>
          </p>
        </>
      )}
    </Pending>
  )
}

function HostFiles({ report }: { report: SystemReport }) {
  const now = useNow()
  return (
    <ul className="system-list" data-testid="system-hostfiles-list">
      {report.hostfiles.map((h) => {
        const status = hostFileStatus(h, now)
        const when = h.checked ?? h.fetched
        const facts = [
          hostFileSource(h),
          h.entries !== undefined ? t('system.hostfiles.entries', { n: h.entries }) : undefined,
          when !== undefined
            ? t(h.source === 'image' ? 'system.hostfiles.dated' : 'system.hostfiles.checked', {
                ago: age(new Date(when * 1000).toISOString(), now),
              })
            : undefined,
        ].filter(Boolean)
        return (
          <li key={h.file} data-testid={`system-hostfile-${h.file}`}>
            <div className="system-item">
              <strong>{hostFileName(h.file)}</strong>
              <span className="detail">{facts.join(' · ')}</span>
            </div>
            <StatusChip tone={status.tone} text={status.text} />
          </li>
        )
      })}
    </ul>
  )
}

/** A figure against its budget: a meter, and the numbers in words. */
function Budget({ label, value, max, text }: { label: string; value: number; max: number; text: string }) {
  return (
    <span className="system-budget">
      <meter min={0} max={max} value={Math.min(value, max)} low={max * 0.7} high={max * 0.9} optimum={0} aria-label={label} />
      <span>{text}</span>
    </span>
  )
}

function ResourceRows({ r, cpu }: { r: Resources; cpu?: number }) {
  const rows: [string, ReactNode][] = []
  if (r.rss_bytes !== undefined) {
    const label = t('system.resources.memory')
    rows.push([
      label,
      <Budget
        key="v"
        label={label}
        value={r.rss_bytes}
        max={r.budgets.rss_bytes}
        text={t('system.resources.ofBudget', { used: bytes(r.rss_bytes), budget: bytes(r.budgets.rss_bytes) })}
      />,
    ])
  }
  if (cpu !== undefined) {
    rows.push([
      t('system.resources.cpu'),
      t('system.resources.cpuText', { pct: cpu.toFixed(1), budget: r.budgets.idle_cpu_percent }),
    ])
  }
  if (r.data) {
    const label = t('system.resources.disk')
    const used = r.data.total_bytes - r.data.free_bytes
    rows.push([
      label,
      <Budget
        key="v"
        label={label}
        value={used}
        max={Math.max(r.data.total_bytes, 1)}
        text={t('system.resources.diskText', { free: bytes(r.data.free_bytes), total: bytes(r.data.total_bytes) })}
      />,
    ])
  }
  if (r.open_fds !== undefined) rows.push([t('system.resources.files'), String(r.open_fds)])
  rows.push([t('system.resources.uptime'), duration(r.uptime_secs)])
  return <Rows rows={rows} />
}

function ResourcesCard({ report }: { report: SystemReport }) {
  return <ResourceRows r={report.resources} cpu={report.cpu_percent} />
}

function Modem() {
  const feed = useFeedSlice(modemFeed)
  const st = modemStatus(feed)
  const m = feed.snapshot?.modem
  const rows: [string, ReactNode][] = []
  if (m?.firmware) rows.push([t('system.modem.firmware'), <span key="v" className="mono">{m.firmware}</span>])
  const osc = tcxo(m?.firmware)
  if (osc) rows.push([t('system.modem.tcxo'), osc])
  if (m?.protocol !== undefined) rows.push([t('system.modem.protocol'), String(m.protocol)])
  if (m?.cpu) rows.push([t('system.modem.cpu'), m.cpu])
  if (m?.port) {
    rows.push([
      t('system.modem.port'),
      <span key="v" className="mono">{m.speed ? t('system.modem.portSpeed', { port: m.port, speed: m.speed }) : m.port}</span>,
    ])
  }
  if (m?.modes && m.modes.length > 0) rows.push([t('system.modem.modes'), m.modes.join(', ')])
  if (m?.overflows) {
    const o = m.overflows
    rows.push([t('system.modem.overflows'), t('system.modem.overflowsText', { rx: o.rx, tx: o.tx, adc: o.adc, dac: o.dac })])
  }
  return (
    <>
      <p className="system-modem-state">
        <StatusChip tone={st.tone} text={st.text} />
        {st.detail && (
          <span className="detail">
            {' '}
            <ProblemText text={st.detail} />
          </span>
        )}
      </p>
      {rows.length > 0 ? <Rows rows={rows} /> : <p className="empty">{t('system.modem.none')}</p>}
    </>
  )
}

export default function System() {
  const report = useQuery(SYSTEM_KEY, getSystem, { refetchMs: SYSTEM_REFRESH_MS })
  return (
    <section className="page system" aria-labelledby="page-title" data-testid="page-system">
      <h1 id="page-title" tabIndex={-1}>
        {t('system.title')}
      </h1>
      {/* No line under the h1 (#575): the cards say what is here. */}
      <div className="system-grid">
        <Card id="services" title={t('system.services.title')}>
          <Pending load={report}>{(r) => <Services report={r} />}</Pending>
          <p className="system-foot">
            <Link to={LOGS_PATH}>{t('logs.open')}</Link>
          </p>
        </Card>
        <Card id="versions" title={t('system.versions.title')}>
          <Versions />
        </Card>
        <Card id="hostfiles" title={t('system.hostfiles.title')}>
          <Pending load={report}>{(r) => <HostFiles report={r} />}</Pending>
        </Card>
        <Card
          id="resources"
          title={t('system.resources.title')}
          tip={
            report.state === 'ok'
              ? t('system.resources.budgets', { container: bytes(report.data.resources.budgets.container_bytes) })
              : undefined
          }
        >
          <Pending load={report}>{(r) => <ResourcesCard report={r} />}</Pending>
        </Card>
        <Card id="modem" title={t('system.modem.title')}>
          <Modem />
        </Card>
        <Card id="setup" title={t('setup.againTitle')}>
          <p>{t('setup.againText')}</p>
          <p className="system-more">
            <Link to={`${SETUP_PATH}?again`}>{t('setup.again')}</Link>
          </p>
        </Card>
      </div>
    </section>
  )
}
