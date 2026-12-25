// A call's details, shared by the dashboard's Activity card and the
// Activity page (docs/ux.md: tapping a call opens its detail sheet). Only
// what was measured is listed (#178): BER and RSSI for RF calls, which the
// hotspot measures itself, packet loss for network calls; no empty rows. An
// M17 RF call's RSSI reads "Not reported": m17-gateway never measures it.
import type { ReactNode } from 'react'
import { feedSlice, useFeedSlice } from '../connection.ts'
import { MIN_PARROT_CALL_S, parrotRoute } from '../dashboard/parrotReply.ts'
import type { Call } from '../feed.ts'
import { berResult, sheetWords } from '../links/berWords.ts'
import CalibrationLink, { Verdict } from '../links/CalibrationLink.tsx'
import { age, callBer, callDuration, callLoss, callMode, callNote, callRssi, callerHint, isActive, rssiNotReported } from '../format.ts'
import { t } from '../i18n/index.ts'
import { useClock } from '../prefs/display.ts'
import { direction } from '../statusBar.ts'
import { useNow } from '../ticker.ts'
import Callsign from '../tiles/Callsign.tsx'
import LookupLink from '../tiles/LookupLink.tsx'
import ModeTag from '../tiles/ModeTag.tsx'
import StatusChip from '../tiles/StatusChip.tsx'
import ToneIcon from '../ToneIcon.tsx'

/** RX or TX, with the live dot. */
export const DirTag = ({ call }: { call: Call }) => (
  <span className="dir-tag" data-dir={direction(call)}>
    <span className="live-dot" aria-hidden="true" />
    {direction(call)}
  </span>
)

/** Heard from the middle: the duration misses the start (#178). */
export function LateEntry() {
  return (
    <span className="badge late-entry" title="Late entry: heard from the middle, so the duration is short">
      <ToneIcon tone="pending" />
      <span className="late-text">
        Late<span className="visually-hidden"> entry</span>
      </span>
    </span>
  )
}

const STATION = feedSlice('station')

/** An ended RF call to the parrot, long enough to judge, with a BER: its
 * verdict (#447). Other RF calls keep the plain figure, so the sheet doesn't
 * judge every kerchunk. */
function useParrotVerdict(call: Call) {
  const routes = useFeedSlice(STATION).snapshot?.station?.dmr?.parrot ?? []
  const judged =
    call.ber_pct !== undefined &&
    !isActive(call) &&
    call.duration_s !== undefined &&
    call.duration_s >= MIN_PARROT_CALL_S &&
    parrotRoute(call, routes) !== undefined
  return judged ? berResult(call.ber_pct!) : undefined
}

/** `live`: the feed is open, so an active call is still on air. `onLeave`:
 * a link in it is followed (the sheet closes). */
export default function CallDetail({ call, live, onLeave }: { call: Call; live: boolean; onLeave?: () => void }) {
  const now = useNow()
  const clock = useClock()
  const parrot = useParrotVerdict(call)
  const note = callNote(call)
  const active = isActive(call)
  const hint = callerHint(call)
  // Name and location only when the database has them; a DMR caller it
  // doesn't know says why it has no name.
  const caller: [string, ReactNode][] = []
  if (call.name) caller.push(['Name', <bdi key="n">{call.name}</bdi>])
  if (call.location) caller.push(['Location', <bdi key="l">{call.location}</bdi>])
  if (hint) caller.push(['Name', <span key="h" className="detail">{hint}</span>])
  const rf = call.source === 'rf'
  const rows: [string, ReactNode][] = [
    [
      'Callsign',
      <span key="c" className="detail-call">
        <Callsign callsign={call.from} id={call.from_id} />
        <LookupLink callsign={call.from} variant="text" />
      </span>,
    ],
    ...caller,
    ['Target', <span key="t" className="mono">{call.to}</span>],
    ['Source', rf ? 'RF (heard on the radio)' : 'Network'],
    ['Started', `${clock(call.started)} (${age(call.started, now)})`],
    [
      'Duration',
      active && !live ? 'Was on air when contact was lost' : active ? `On air ${callDuration(call, now)}` : callDuration(call, now),
    ],
  ]
  if (call.late_entry) rows.push(['Heard', 'From the middle (late entry): the start was missed, so the duration is short'])
  if (rf && call.ber_pct !== undefined)
    rows.push([
      'BER',
      parrot ? (
        <span key="b" className="ber-row">
          {`${parrot.ber} %`} <Verdict verdict={parrot.verdict} text={sheetWords(parrot.verdict)} />
        </span>
      ) : (
        callBer(call)
      ),
    ])
  if (rf && call.rssi_dbm !== undefined) rows.push(['RSSI', callRssi(call)])
  // M17 never reports RSSI (#275): said once, so it doesn't look missing.
  else if (rssiNotReported(call)) rows.push(['RSSI', t('format.rssiNotReported')])
  if (!rf && call.loss_pct !== undefined) rows.push(['Packet loss', callLoss(call)])
  return (
    <>
      <p className="now-meta">
        <DirTag call={call} />
        <ModeTag mode={call.mode} label={callMode(call)} />
        {call.late_entry && <LateEntry />}
        {note && <StatusChip tone="warn" text={note} />}
      </p>
      <dl className="status-list">
        {rows.map(([k, v]) => (
          <div className="status-row" key={k}>
            <dt>{k}</dt>
            <dd className="num">{v}</dd>
          </div>
        ))}
      </dl>
      {parrot?.verdict === 'poor' && <CalibrationLink onFollow={onLeave} />}
      {call.lookup === 'found' && (
        <p className="detail caller-source">
          Callsign data from{' '}
          <a href="https://radioid.net/" target="_blank" rel="noreferrer noopener">
            RadioID.net
          </a>
        </p>
      )}
    </>
  )
}
