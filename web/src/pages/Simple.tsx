// `/simple` (#36, docs/ux.md "Simple view"): the kiosk page. A thin top
// strip, the caller in the hero, and the recent calls, for a 7" 800 × 480
// panel read from across the room. Nothing on it is focusable or tappable.
// New calls are announced by the app's CallAnnouncer (#313); this page adds
// no live region for them, and the timer is in none.
import { memo, useMemo } from 'react'
import { feedSlice, useConnectionLost, useFeedSlice, useLink } from '../connection.ts'
import { radioName, useCurrentRadio } from '../currentRadio.ts'
import { callsOf, type Call } from '../feed.ts'
import { callKeys, callMode } from '../format.ts'
import { t } from '../i18n/index.ts'
import { liveState, liveStatus } from '../live.ts'
import { LiveBadge } from '../LivePill.tsx'
import { useClock, useDisplayPrefs } from '../prefs/display.ts'
import { useNow } from '../ticker.ts'
import ModeTag from '../tiles/ModeTag.tsx'
import { rowAge, rowName, simpleView } from '../simple/model.ts'
import SimpleNow from '../simple/SimpleNow.tsx'
import '../simple/simple.css'

const CALLS = feedSlice('last_heard')
const HOST = feedSlice('host')

/** The time of day in the display settings' style, ticking each second. */
function Clock() {
  const clock = useClock()
  const iso = new Date(useNow()).toISOString()
  return (
    <time className="simple-clock num" dateTime={iso}>
      {clock(iso)}
    </time>
  )
}

/** The status bar's Live / Stale / Offline pill, without its button. */
function Connection() {
  const { stream } = useFeedSlice(CALLS)
  const link = useLink()
  const state = liveState(stream, useConnectionLost(), link)
  return <LiveBadge state={state} status={liveStatus(state)} beats={link.beats} />
}

/** One recent call. Screen readers get it as one phrase; the cells are for
 * the eye. Not a button: a sheet left open would hide the live caller. */
const Row = memo(function Row({ call }: { call: Call }) {
  const now = useNow()
  return (
    <li>
      <span className="visually-hidden">{rowName(call, now)}</span>
      <span className="simple-row" aria-hidden="true">
        <bdi className="simple-row-call" translate="no">
          {call.from}
        </bdi>
        <span className="simple-row-age num">{rowAge(call.started, now)}</span>
        <span className="simple-row-meta">
          <ModeTag mode={call.mode} label={callMode(call)} />
          <bdi className="mono" translate="no">
            {call.to}
          </bdi>
        </span>
      </span>
    </li>
  )
})

export default function Simple() {
  const feed = useFeedSlice(CALLS)
  const [{ kerchunkS }] = useDisplayPrefs()
  const station = radioName(useCurrentRadio(), useFeedSlice(HOST).snapshot?.host)
  const { snapshot } = feed
  const view = useMemo(() => simpleView(snapshot && callsOf(snapshot), kerchunkS), [snapshot, kerchunkS])
  const keys = callKeys(view.recent)
  return (
    <div className="simple" data-testid="page-simple">
      <h1 className="visually-hidden" tabIndex={-1}>
        {station ? t('simple.heading', { station }) : t('simple.headingNoStation')}
      </h1>
      <div className="simple-strip">
        <span className="simple-station" translate="no">
          {station}
        </span>
        <Clock />
        <Connection />
      </div>
      {/* An active call is only known to be on air while the stream is open. */}
      <SimpleNow hero={view.hero} live={feed.stream === 'open'} />
      {view.recent.length > 0 && (
        <section className="simple-recent" aria-labelledby="simple-recent-title">
          <h2 id="simple-recent-title">{t('simple.recent')}</h2>
          <div className="simple-rows">
            <ul>
              {view.recent.map((call, i) => (
                <Row key={keys[i]} call={call} />
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  )
}
