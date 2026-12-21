// The heartbeat bar (docs/ux.md, "Dashboard"): the last 60 minutes as thin
// slots coloured by mode (some also striped), with a key of the modes heard,
// on the Activity card and the Activity page.
// Kerchunks still count; a minute that only had them is drawn dimmed (#178).
// Minutes before the history is known to be whole are drawn as not known (#383).
import { useMemo } from 'react'
import type { Call } from '../feed.ts'
import { heartbeat } from '../dashboard/heartbeat.ts'
import { useDisplayPrefs } from '../prefs/display.ts'
import { isKerchunk } from './noise.ts'
import { modeKey } from '../statusBar.ts'
import ModeTag from '../tiles/ModeTag.tsx'
import { useMinute } from '../ticker.ts'

export default function HeartbeatBar({ calls, knownSince }: { calls: readonly Call[]; knownSince?: number }) {
  // One slot a minute: recompute only when the minute or the calls change.
  const minute = useMinute()
  const [{ kerchunkS }] = useDisplayPrefs()
  const hb = useMemo(
    () => heartbeat(calls, minute * 60_000 + 59_999, 60, (c) => isKerchunk(c, kerchunkS), knownSince),
    [calls, minute, kerchunkS, knownSince],
  )
  return (
    <div className="heartbeat" data-testid="heartbeat">
      <p className="heartbeat-summary">{hb.summary}</p>
      <div className="heartbeat-bar" aria-hidden="true">
        {hb.slots.map((m, i) => (
          <span
            key={i}
            data-mode={m ? modeKey(m) : undefined}
            data-dim={hb.dim[i] || undefined}
            data-unknown={i < hb.unknown || undefined}
          />
        ))}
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
