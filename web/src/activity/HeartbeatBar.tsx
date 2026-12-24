// The heartbeat bar (docs/ux.md, "Dashboard"): the last 60 minutes as thin
// slots over a faint baseline, as tall as their calls and stacked by mode
// (some also striped), with a key of the modes heard, on the Activity card
// and the Activity page. The server's minute counters fill in the minutes
// the page has no calls for (#130).
// Kerchunks still count; a minute that only had them is drawn dimmed (#178).
// Minutes before the history is known to be whole are drawn as not known (#383).
import { useMemo } from 'react'
import type { Call, MinuteCounts } from '../feed.ts'
import { heartbeat } from '../dashboard/heartbeat.ts'
import { useDisplayPrefs } from '../prefs/display.ts'
import { isKerchunk } from './noise.ts'
import { modeKey } from '../statusBar.ts'
import ModeTag from '../tiles/ModeTag.tsx'
import { useMinute } from '../ticker.ts'

/** A slot's height in % of the bar: at least 40 %, so one call still reads. */
const slotHeight = (n: number, peak: number) => `${Math.round(40 + (60 * n) / peak)}%`

export default function HeartbeatBar({
  calls,
  knownSince,
  counts,
  quiet = false,
}: {
  calls: readonly Call[]
  knownSince?: number
  /** The server's minute counters; only where `calls` are all the calls. */
  counts?: MinuteCounts
  /** The count line is for screen readers only: the page shows its own
   * (the Activity page, #575). */
  quiet?: boolean
}) {
  // One slot a minute: recompute only when the minute or the calls change.
  const minute = useMinute()
  const [{ kerchunkS }] = useDisplayPrefs()
  const hb = useMemo(
    () => heartbeat(calls, minute * 60_000 + 59_999, 60, (c) => isKerchunk(c, kerchunkS), knownSince, counts),
    [calls, minute, kerchunkS, knownSince, counts],
  )
  return (
    <div className="heartbeat" data-testid="heartbeat">
      <p className={quiet ? 'heartbeat-summary visually-hidden' : 'heartbeat-summary'}>{hb.summary}</p>
      <div className="heartbeat-bar" aria-hidden="true">
        {hb.stacks.map((stack, i) => {
          const n = stack.reduce((sum, [, c]) => sum + c, 0)
          return (
            <span
              key={i}
              data-calls={n || undefined}
              data-dim={hb.dim[i] || undefined}
              data-unknown={i < hb.unknown || undefined}
              style={n ? { height: slotHeight(n, hb.peak) } : undefined}
            >
              {stack.map(([mode, c]) => (
                <span key={mode} data-mode={modeKey(mode)} style={{ flexGrow: c }} />
              ))}
            </span>
          )
        })}
      </div>
      <p className="heartbeat-legend" aria-hidden="true">
        <span>60 min ago</span>
        {/* The key: each mode heard, with its hue and pattern (#312). */}
        <span className="heartbeat-key">
          {hb.byMode.map(([mode]) => (
            <ModeTag key={mode} mode={mode} />
          ))}
        </span>
        <span>now</span>
      </p>
    </div>
  )
}
