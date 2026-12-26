// The Live pill at the start of the status bar (#187, docs/ux.md "Status
// bar"): Live / Stale / Offline / Reconnecting from the stream's heartbeat,
// with a dot that pulses once per heartbeat and a sheet with the details.
import { useCallback, useState } from 'react'
import { versionLabel } from './about/info.ts'
import { retryNow, useConnectionLost, useLink, useStatusFeed } from './connection.ts'
import { clock } from './format.ts'
import { liveAnnouncement, liveLabel, liveState, liveStatus, skewText, agoText } from './live.ts'
import Sheet from './Sheet.tsx'
import { useNow } from './ticker.ts'
import StatusChip from './tiles/StatusChip.tsx'
import ToneIcon from './ToneIcon.tsx'

const iso = (ms: number) => new Date(ms).toISOString()

export default function LivePill() {
  const feed = useStatusFeed()
  const lost = useConnectionLost()
  const link = useLink()
  const now = useNow()
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const state = liveState(feed.stream, lost, link)
  const sinceEvent = link.lastEvent === undefined ? undefined : Math.max(0, now - link.lastEvent)
  const status = liveStatus(state, sinceEvent)

  // Announce going stale and coming back, once each (not every second):
  // the text changes only when the state does.
  const [shown, setShown] = useState({ state, announcement: '' })
  if (shown.state !== state)
    setShown({ state, announcement: liveAnnouncement(state, shown.state === 'stale') })

  return (
    <>
      <button
        type="button"
        className="sb-live"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={liveLabel(state, sinceEvent)}
        data-testid="sb-live"
      >
        <span className="pill live-pill" data-tone={status.tone} data-state={state}>
          {state === 'live' ? (
            // Remounted on each heartbeat (`key`): its CSS pulse plays once.
            <span
              key={link.beats}
              className="beat-dot"
              data-beat={link.beats > 0 || undefined}
              aria-hidden="true"
            />
          ) : (
            <ToneIcon tone={status.tone} />
          )}
          <span className="pill-text">{status.text}</span>
        </span>
      </button>
      <span className="visually-hidden" role="status" data-testid="live-announcement">
        {shown.announcement}
      </span>
      {open && (
        <Sheet title="Connection" onClose={close} testId="live-sheet">
          <dl className="status-list">
            <div className="status-row">
              <dt>State</dt>
              <dd>
                <StatusChip tone={status.tone} text={status.text} />
                {status.detail && <span className="detail">{status.detail}</span>}
              </dd>
            </div>
            {(
              [
                [
                  'Last heartbeat',
                  link.lastBeat === undefined
                    ? 'None yet'
                    : `${agoText(now - link.lastBeat)} ago (${clock(iso(link.lastBeat))})`,
                ],
                [
                  'Connected since',
                  link.since === undefined ? 'Not connected yet' : clock(iso(link.since)),
                ],
                ['Reconnects', String(link.reconnects)],
                ['Clock', skewText(link.skewMs)],
                ['Hotspot version', link.version ? versionLabel(link.version, link.revision) : 'Not known yet'],
                ['Heartbeat', `Every ${agoText(link.intervalMs)}`],
              ] as const
            ).map(([k, v]) => (
              <div className="status-row" key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          {state !== 'live' && state !== 'connecting' && (
            <div className="sheet-actions">
              <button type="button" className="button" onClick={retryNow}>
                Retry now
              </button>
            </div>
          )}
        </Sheet>
      )}
    </>
  )
}
