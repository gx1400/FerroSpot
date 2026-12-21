import { useCallback, useRef, useState } from 'react'
import { loginUrl, useAuth } from './auth/session.ts'
import { useConnectionLost, useStatusFeed } from './connection.ts'
import { radioName, useCurrentRadio } from './currentRadio.ts'
import { useDeviceClass } from './deviceClass.ts'
import { DisplaySettingsButton } from './DisplaySettings.tsx'
import { openDisplaySettings } from './displaySheet.ts'
import Icon from './icons.tsx'
import Link from './Link.tsx'
import LivePill from './LivePill.tsx'
import { usePathname, useSearch } from './location.ts'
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
import { AboutLink, ThemeToggle } from './Sidebar.tsx'
import { activityStatus, useServiceActivity } from './serviceActivity.ts'
import type { Status } from './status.ts'
import { statusBarModel, type NowSlot } from './statusBar.ts'
import { useOverflowFold } from './statusBarFold.ts'
import { barClass, foldedCount, foldOrder, useFullBar, useHiddenPills, type PillId } from './statusBarPrefs.ts'
import Pill from './tiles/Pill.tsx'
import LazyLinkControl from './links/LazyLinkControl.tsx'
import { t } from './i18n/index.ts'
import { LazyProgramRadio } from './program/ProgramRadioButton.tsx'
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

/** A labelled status pill: "Modem Open". */
function StatusPill({ label, status, testId }: { label: string; status: Status; testId: string }) {
  return <Pill size="md" tone={status.tone} label={label} text={status.text} hint={status.detail} testId={testId} />
}

/** The host or frequency pill (#186): neutral, a button that opens its
 * sheet. Its name is the visible text after a word that isn't shown
 * ("Hotspot ferro-pi5"), so it always contains what is on screen. On the
 * full bar both forms are rendered and the CSS shows one (`display: none`
 * keeps the other out of the name): the short one while a call is on air
 * below 1440 px. */
function RadioPillButton({
  pill,
  short,
  onOpen,
}: {
  pill: RadioPill
  short: boolean | 'on-air'
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      className={`sb-pill-button sb-${pill.id}`}
      onClick={onOpen}
      aria-haspopup="dialog"
      translate="no"
      data-testid={`sb-${pill.id}`}
    >
      <span className="visually-hidden">{pill.label}</span>{' '}
      {short === 'on-air' ? (
        <>
          <span className="sb-freq-long">
            <Pill size="md" text={pill.text} />
          </span>
          <span className="sb-freq-short">
            <Pill size="md" text={pill.short} />
          </span>
        </>
      ) : (
        <Pill size="md" text={short ? pill.short : pill.text} />
      )}
    </button>
  )
}

/** A mode pill (#186): the link state's tone and words, then its values,
 * all visible and read out as shown. */
function ModePillButton({ pill, onOpen }: { pill: ModePill; onOpen: () => void }) {
  return (
    <button type="button" className="sb-pill-button" data-pill={pill.id} onClick={onOpen} aria-haspopup="dialog">
      <Pill
        size="md"
        tone={pill.status.tone}
        label={pill.label}
        text={pill.status.text}
        values={pill.values}
        hint={pill.status.detail ?? pill.name}
        testId={`sb-link-${pill.id}`}
      />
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

type Open = PillId | 'status' | 'program' | undefined

/** Where `useOverflowFold` finds each pill it may fold (#324). */
const FOLD_SELECTORS: Record<PillId, string> = {
  live: '[data-testid="sb-live"]',
  host: '[data-testid="sb-host"]',
  freq: '[data-testid="sb-freq"]',
  modem: '[data-testid="sb-modem"]',
  dmr: '[data-pill="dmr"]',
  ysf: '[data-pill="ysf"]',
}

const WAITING: Status = { tone: 'pending', text: 'Waiting' }

/** "Sign in" for an anonymous viewer (decision 53), back to this page after. */
function SignInButton() {
  const viewer = useAuth().status === 'viewer'
  const to = usePathname() + useSearch()
  if (!viewer) return null
  return (
    <Link to={loginUrl(to)} className="button primary sign-in-button" data-testid="sign-in">
      <Icon name="lock" />
      <span className="sign-in-label">Sign in</span>
    </Link>
  )
}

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
  const device = barClass(useDeviceClass(), useFullBar())
  const radio = useCurrentRadio()
  const [open, setOpen] = useState<Open>(undefined)
  const close = useCallback(() => setOpen(undefined), [setOpen])
  // Which pills show is a display setting: one sheet for the app, so this
  // one closes first and the two never stack.
  const customise = useCallback(() => {
    setOpen(undefined)
    openDisplaySettings()
  }, [setOpen])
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
  // A phone or the tablet bar has room for Now or the host pill, not both:
  // while a call is on air the host moves to the +N count (the status
  // sheet lists it), so the caller stays readable (#269).
  const onAir = model.now.active
  const hostInBar = !!host && !(device !== 'desktop' && onAir)
  // Pills that would push Search or Sign in out of the bar fold too, the
  // last first (#324): their widths come from live data.
  const bar = useRef<HTMLElement>(null)
  const foldable = foldOrder(present, device)
  const fit = useOverflowFold(
    bar,
    foldable.map((id) => FOLD_SELECTORS[id]),
    JSON.stringify([device, onAir, hostInBar && host?.text, freq?.text, modes.map((m) => [m.status.text, m.values])]),
  )
  const folded = foldedCount(present, device) + (host && !hostInBar ? 1 : 0) + fit
  const customiseButton = (
    <button type="button" className="button" onClick={customise}>
      Customise status bar
    </button>
  )

  let sheet
  if (open === 'status') {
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
          <DisplaySettingsButton before={close} />
          <AboutLink onClick={close} />
          {customiseButton}
        </div>
      </Sheet>
    )
  } else if (open === 'program') {
    // Opened from the frequency sheet, which it replaces: focus returns to the pill.
    sheet = <LazyProgramRadio onClose={close} />
  } else if (open) {
    const pill = [host, freq, ...modes].find((p) => p?.id === open)
    if (pill) {
      sheet = (
        <Sheet title={'title' in pill ? pill.title : pill.label} onClose={close} testId={`${pill.id}-sheet`}>
          <Rows rows={pill.rows} />
          {pill.note && <p className="detail">{pill.note}</p>}
          {(pill.id === 'ysf' || pill.id === 'dmr') && <LazyLinkControl mode={pill.id} />}
          <div className="sheet-actions">
            {pill.id === 'freq' && (
              <button type="button" className="button" aria-haspopup="dialog" onClick={() => setOpen('program')}>
                {t('program.open')}
              </button>
            )}
            {customiseButton}
          </div>
        </Sheet>
      )
    }
  }

  return (
    <header ref={bar} className="status-bar" data-on-air={onAir || undefined}>
      {shown('live') && <LivePill />}
      {/* Station slot: shown once the callsign is known (the snapshot doesn't carry it yet). */}
      {callsign && (
        <div className="sb-station" data-testid="station">
          <span className="callsign" translate="no" data-testid="station-callsign">
            {callsign}
          </span>
        </div>
      )}
      {host && hostInBar && <RadioPillButton pill={host} short={false} onOpen={() => setOpen('host')} />}
      {freq && (
        <RadioPillButton
          pill={freq}
          short={device !== 'desktop' || (onAir && 'on-air')}
          onOpen={() => setOpen('freq')}
        />
      )}
      <Now now={model.now} />
      <div className="sb-slots">
        {shown('modem') && <StatusPill label="Modem" status={model.modem} testId="sb-modem" />}
        {modes.map((m) => (
          <ModePillButton key={m.id} pill={m} onOpen={() => setOpen(m.id)} />
        ))}
        {model.feedProblem && <StatusPill label="Feed" status={model.feedProblem} testId="sb-feed" />}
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
          <span className="visually-hidden">Status:</span>{' '}
          <span className="sb-health-text">{model.health.text}</span>
        </span>
        {folded > 0 && (
          <span className="pill sb-more" data-tone="neutral" data-testid="sb-more">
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
        aria-label="Search, Ctrl K"
        aria-keyshortcuts="Control+K Meta+K"
      >
        <Icon name="search" />
        <span className="search-label" aria-hidden="true">
          Search
        </span>{' '}
        <kbd aria-hidden="true">Ctrl K</kbd>
      </button>
      <SignInButton />
      {sheet}
    </header>
  )
}
