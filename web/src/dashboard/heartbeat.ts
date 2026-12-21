// The Activity card's heartbeat bar: the last hour as one-minute slots,
// coloured by mode, empty when quiet (docs/ux.md, "Dashboard"). Pure, unit-tested.
import type { Call } from '../feed.ts'
import { list } from '../format.ts'
import { t } from '../i18n/index.ts'

export interface Heartbeat {
  /** Oldest first; the mode heard most in that minute, or `null` when quiet. */
  slots: (string | null)[]
  /** Per slot: every call in it was a kerchunk (`isShort`), drawn dimmed. */
  dim: boolean[]
  /** Calls per mode in the window, most first. */
  byMode: [string, number][]
  total: number
  /** Kerchunks among `total`: still counted, only dimmed (#178). */
  short: number
  /** Slots at the start not known (#383): before the oldest call the page
   * is sure to have all calls since (`knownSince`). Not drawn as quiet. */
  unknown: number
  /** The bar in words, shown above it and read by screen readers. */
  summary: string
}

const MINUTE = 60_000

/** Bucket `calls` (newest first, as in the snapshot) into `minutes` slots
 * ending at `now`. Within a minute the most frequent mode wins; on a tie, the
 * most recent call's. Calls with an unparseable or future start are skipped.
 * `isShort` marks kerchunks: a slot holding only those is dimmed.
 * `knownSince` is when the calls start to be whole (activity/history.ts): the
 * whole slots before its minute are not known, their calls left out, and the
 * summary counts only the minutes after (#383). */
export function heartbeat(
  calls: readonly Call[],
  now: number,
  minutes = 60,
  isShort: (c: Call) => boolean = () => false,
  knownSince = -Infinity,
): Heartbeat {
  // The slot `knownSince` falls in counts as known; at least one always is.
  const unknown = Math.max(0, Math.min(minutes - 1, minutes - 1 - Math.floor((now - knownSince) / MINUTE)))
  const perSlot: Map<string, number>[] = Array.from({ length: minutes }, () => new Map())
  const longIn: boolean[] = Array.from({ length: minutes }, () => false)
  const byMode = new Map<string, number>()
  let total = 0
  let short = 0
  for (const c of calls) {
    const age = now - Date.parse(c.started)
    if (!(age >= 0 && age < minutes * MINUTE)) continue
    // In range by the check above.
    const i = minutes - 1 - Math.floor(age / MINUTE)
    if (i < unknown) continue
    const slot = perSlot[i]!
    slot.set(c.mode, (slot.get(c.mode) ?? 0) + 1)
    if (isShort(c)) short++
    else longIn[i] = true
    byMode.set(c.mode, (byMode.get(c.mode) ?? 0) + 1)
    total++
  }
  // Map keeps insertion order (newest call first), so `>` keeps the newest on a tie.
  const slots = perSlot.map((m) => {
    let best: string | null = null
    let n = 0
    for (const [mode, count] of m) {
      if (count > n) {
        best = mode
        n = count
      }
    }
    return best
  })
  const modes = [...byMode].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const known = t('dashboard.heartbeat.summary', {
    total,
    minutes: minutes - unknown,
    modes: list(modes.map(([mode, count]) => t('dashboard.heartbeat.modeCount', { count, mode }))),
    short,
  })
  const summary = unknown > 0 ? t('dashboard.heartbeat.partial', { summary: known }) : known
  const dim = slots.map((m, i) => m !== null && !longIn[i])
  return { slots, dim, byMode: modes, total, short, unknown, summary }
}
