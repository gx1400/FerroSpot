import { useCallback, useState } from 'react'
import { useConnectionLost, useStatusFeed } from './connection.ts'
import { radioName, useCurrentRadio } from './currentRadio.ts'
import { useDeviceClass } from './deviceClass.ts'
import Icon from './icons.tsx'
import LivePill from './LivePill.tsx'
import {
  dmrPill,
  freqPill,
  hostPill,
  ysfPill,
  type DetailRow,
  type ModePill,
  type RadioPill,
} from './radioPills.ts'
import Sheet from './Sheet.tsx'
import { useNow } from './ticker.ts'
import { ThemeToggle } from './Sidebar.tsx'
import { activityStatus, useServiceActivity } from './serviceActivity.ts'
import type { Status } from './status.ts'
import { statusBarModel, type NowSlot } from './statusBar.ts'
import {
  foldedCount,
  PILL_IDS,
  PILL_NAMES,
  resetPills,
  setPillShown,
  useHiddenPills,
  type PillId,
} from './statusBarPrefs.ts'
import StatusChip from './tiles/StatusChip.tsx'
import ToneIcon from './ToneIcon.tsx'

/** Shown on every page while a config apply or service restart runs. The
 * live region is always rendered, so screen readers announce the change. */
function ServiceActivityIndicator() {
  const status = activityStatus(useServiceActivity())
  return (
    <div className="activity-slot" role="status" data-testid="service-activity">
      {status && (
        <span className="badge" data-tone={status.tone} aria-busy="true">
          <ToneIcon tone={status.tone} />
          {status.text}
          {status.detail && <span className="activity-detail">{status.detail}</span>}
        </span>
      )}
    </div>
  )
}

function Now({ now }: { now: NowSlot }) {
  if (!now.active) {
    return (
      <div className="sb-now" data-testid="now">
        <span className="sb-now-idle">{now.text}</span>
      </div>
    )
  }
  return (
    <div className="sb-now" data-active={now.dir} data-testid="now">
      <span className="dir-tag" data-dir={now.dir}>
        <span className="live-dot" aria-hidden="true" />
        {now.dir}
      </span>
      <span className="mode-tag" data-mode={now.modeKey}>
        {now.mode}
      </span>
      <span className="callsign" translate="no">
        {now.from}
      </span>
      <span className="sb-target">
        <span className="visually-hidden">to </span>
        <span aria-hidden="true">→ </span>
        {now.to}
      </span>
      <span className="sb-timer">{now.timer}</span>
    </div>
  )
}

/** A labelled pill: "Modem Open". */
function Pill({ label, status, testId }: { label: string; status: Status; testId: string }) {
  return (
    <span className="pill" data-tone={status.tone} data-testid={testId} title={status.detail}>
      <ToneIcon tone={status.tone} />
      <span className="pill-label">{label}</span>
      <span className="pill-text">{status.text}</span>
    </span>
  )
}

/** The host or frequency pill (#186): neutral, a button that opens its sheet. */
function RadioPillButton({ pill, onOpen }: { pill: RadioPill; onOpen: () => void }) {
  return (
    <button
      type="button"
      className={`sb-pill-button sb-${pill.id}`}
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label={pill.label}
      data-testid={`sb-${pill.id}`}
    >
      <span className="pill pill-neutral" translate="no">
        {pill.short === pill.text ? (
          <span className="pill-text">{pill.text}</span>
        ) : (
          <>
            <span className="pill-text sb-long">{pill.text}</span>
            <span className="pill-text sb-short">{pill.short}</span>
          </>
        )}
      </span>
    </button>
  )
}

/** A mode pill (#186): the link state's tone and words, then its values. */
function ModePillButton({ pill, onOpen }: { pill: ModePill; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="sb-pill-button"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label={pill.name}
    >
      <span
        className="pill"
        data-tone={pill.status.tone}
        data-testid={`sb-link-${pill.id}`}
        title={pill.status.detail}
      >
        <ToneIcon tone={pill.status.tone} />
        <span className="pill-label">{pill.label}</span>
        <span className="pill-text">{pill.status.text}</span>
        {pill.values.map((v) => (
          <span className="pill-value" key={v}>
            <span aria-hidden="true">· </span>
            {v}
          </span>
        ))}
      </span>
    </button>
  )
}

function Rows({ rows }: { rows: readonly DetailRow[] }) {
  return (
    <dl className="status-list">
      {rows.map(([k, v]) => (
        <div className="status-row" key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Turn pills on and off on this device (#186). */
function Customise() {
  const hidden = useHiddenPills()
  return (
    <fieldset className="pill-prefs" data-testid="pill-prefs">
      <legend>Show in the status bar on this device</legend>
      {PILL_IDS.map((id) => (
        <label key={id} className="pill-pref">
          <input
            type="checkbox"
            checked={!hidden.has(id)}
            onChange={(e) => setPillShown(id, e.target.checked)}
          />
          {PILL_NAMES[id]}
        </label>
      ))}
      <div className="sheet-actions">
        <button type="button" className="button" onClick={resetPills} disabled={hidden.size === 0}>
          Show all
        </button>
      </div>
    </fieldset>
  )
}

type Open = PillId | 'status' | 'customise' | undefined

const WAITING: Status = { tone: 'pending', text: 'Waiting' }

/** The persistent bar above every page but the kiosk view (docs/ux.md). */
export default function StatusBar({
  callsign,
  onSearch,
}: {
  callsign?: string
  onSearch: () => void
}) {
  const feed = useStatusFeed()
  const model = statusBarModel(feed, useNow(), useConnectionLost())
  const hidden = useHiddenPills()
  const device = useDeviceClass()
  const radio = useCurrentRadio()
  const [open, setOpen] = useState<Open>(undefined)
  const close = useCallback(() => setOpen(undefined), [setOpen])
  const customise = useCallback(() => setOpen('customise'), [setOpen])
  const s = feed.snapshot
  const shown = (id: PillId) => !hidden.has(id)
  const host = shown('host') ? hostPill(radioName(radio, s?.host)) : undefined
  const freq = shown('freq') ? freqPill(s?.radio) : undefined
  const modes = [shown('dmr') && dmrPill(s, WAITING), shown('ysf') && ysfPill(s, WAITING)].filter(
    (p): p is ModePill => !!p,
  )
  // What the bar can't show at this size, counted on the health pill.
  const present: PillId[] = [
    ...(freq ? ['freq' as const] : []),
    ...(shown('modem') ? ['modem' as const] : []),
    ...modes.map((m) => m.id),
  ]
  const folded = foldedCount(present, device)

  let sheet
  if (open === 'customise') {
    sheet = (
      <Sheet title="Customise status bar" onClose={close} testId="customise-sheet">
        <Customise />
      </Sheet>
    )
  } else if (open === 'status') {
    sheet = (
      <Sheet title="Hotspot status" onClose={close} testId="status-sheet">
        <dl className="status-list">
          {[
            ...(host ? [['Hotspot', host.text] as const] : []),
            ...(freq ? [['Frequency', freq.text] as const] : []),
            [
              'Now',
              model.now.active
                ? `${model.now.dir} ${model.now.mode} ${model.now.from} → ${model.now.to}`
                : 'Idle',
            ] as const,
          ].map(([k, v]) => (
            <div className="status-row" key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
          {[
            ...(shown('modem') ? [['Modem', model.modem, []] as const] : []),
            ...modes.map((m) => [m.label, m.status, m.values] as const),
            ['Live feed', model.connection, []] as const,
          ].map(([k, st, values]) => (
            <div className="status-row" key={k}>
              <dt>{k}</dt>
              <dd>
                <StatusChip tone={st.tone} text={st.text} />
                {values.length > 0 && <span className="detail">{values.join(' · ')}</span>}
                {st.detail && <span className="detail">{st.detail}</span>}
              </dd>
            </div>
          ))}
        </dl>
        <div className="sheet-actions">
          <ThemeToggle />
          <button type="button" className="button" onClick={customise}>
            Customise status bar
          </button>
        </div>
      </Sheet>
    )
  } else if (open) {
    const pill = [host, freq, ...modes].find((p) => p?.id === open)
    if (pill) {
      sheet = (
        <Sheet
          title={'title' in pill ? pill.title : pill.label}
          onClose={close}
          testId={`${pill.id}-sheet`}
        >
          <Rows rows={pill.rows} />
          {pill.note && <p className="detail">{pill.note}</p>}
          <div className="sheet-actions">
            <button type="button" className="button" onClick={customise}>
              Customise status bar
            </button>
          </div>
        </Sheet>
      )
    }
  }

  return (
    <header className="status-bar">
      {shown('live') && <LivePill />}
      {/* Station slot: shown once the callsign is known (the snapshot doesn't carry it yet). */}
      {callsign && (
        <div className="sb-station" data-testid="station">
          <span className="callsign" translate="no" data-testid="station-callsign">
            {callsign}
          </span>
        </div>
      )}
      {host && <RadioPillButton pill={host} onOpen={() => setOpen('host')} />}
      {freq && <RadioPillButton pill={freq} onOpen={() => setOpen('freq')} />}
      <Now now={model.now} />
      <div className="sb-slots">
        {shown('modem') && <Pill label="Modem" status={model.modem} testId="sb-modem" />}
        {modes.map((m) => (
          <ModePillButton key={m.id} pill={m} onOpen={() => setOpen(m.id)} />
        ))}
        {model.feedProblem && <Pill label="Feed" status={model.feedProblem} testId="sb-feed" />}
        <button
          type="button"
          className="sb-customise"
          onClick={customise}
          aria-label="Customise status bar"
          title="Customise status bar"
          data-testid="sb-customise"
        >
          <Icon name="settings" />
        </button>
      </div>
      <button
        type="button"
        className="sb-health"
        onClick={() => setOpen('status')}
        aria-haspopup="dialog"
        data-testid="health-pill"
      >
        <span className="pill" data-tone={model.health.tone}>
          <ToneIcon tone={model.health.tone} />
          <span className="visually-hidden">Status: </span>
          {model.health.text}
        </span>
        {folded > 0 && (
          <span className="pill pill-neutral sb-more" data-testid="sb-more">
            <span aria-hidden="true">+{folded}</span>
            <span className="visually-hidden">, {folded} more</span>
          </span>
        )}
      </button>
      <ServiceActivityIndicator />
      <button
        type="button"
        className="search-button"
        onClick={onSearch}
        aria-label="Search (Ctrl+K)"
      >
        <Icon name="search" />
        <span className="search-label" aria-hidden="true">
          Search
        </span>
        <kbd aria-hidden="true">Ctrl K</kbd>
      </button>
      {sheet}
    </header>
  )
}
