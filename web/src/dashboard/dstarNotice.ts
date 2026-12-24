// The Now card's D-Star notice (#633 UI criteria): which ignored header
// shows, its words, and the dismissal a browser remembers.
import type { DstarIgnored, Radio, Snapshot } from '../feed.ts'
import { t } from '../i18n/index.ts'
import { createPref, type PrefStorage } from '../prefs/store.ts'
import { exactMhz, radioOffset } from '../radioPills.ts'
import { rpt1 } from '../dstar/callField.ts'

/** The notice goes by itself this long after the newest ignored header
 * (line 14). */
export const NOTICE_MAX_AGE_MS = 30 * 60_000

export const DISMISSED_KEY = 'ferrospot.dashboard.dstarDismissed'

/** The `at` of the notice dismissed in this browser (line 13). */
export const createDismissedPref = (storage?: () => PrefStorage) =>
  createPref<string | null>({
    key: DISMISSED_KEY,
    parse: (stored) => stored || null,
    serialize: (at) => at,
    storage,
  })

export const dismissedPref = createDismissedPref()

export type NoticeSnapshot = Pick<Snapshot, 'dstar_ignored' | 'station' | 'modes' | 'radio'>

/** The notice to show now, if any: D-Star on, younger than 30 minutes and
 * not dismissed here. */
export function shownNotice(
  s: NoticeSnapshot | undefined,
  nowMs: number,
  dismissed: string | null,
): DstarIgnored | undefined {
  const notice = s?.dstar_ignored
  if (!notice || !s.modes?.['D-Star']?.enabled) return undefined
  const at = Date.parse(notice.at)
  if (Number.isNaN(at) || nowMs - at >= NOTICE_MAX_AGE_MS) return undefined
  return notice.at === dismissed ? undefined : notice
}

/** RPT1 the hotspot needs, once it has reported its module (line 16). */
export function neededRpt1(s: NoticeSnapshot | undefined): string | undefined {
  const d = s?.station?.dstar
  return d && rpt1(d.callsign, d.module)
}

/** The Duplex fact, as #637 line 10 words it: a simplex hotspot is DUP+
 * with offset 0, a duplex one has the radio's own offset. */
export function duplexFact(radio: Radio | undefined): { value: string; detail: string } | undefined {
  if (!radio) return undefined
  const offset = radioOffset(radio)
  if (!offset) {
    return { value: t('dstar.duplexValue', { dup: 'DUP+', mhz: exactMhz(0) }), detail: t('dstar.orSimplex') }
  }
  const dup = offset.mhz.startsWith('+') ? 'DUP+' : 'DUP−'
  return { value: t('dstar.duplexValue', { dup, mhz: offset.mhz.slice(1) }), detail: offset.words }
}

/** Lines 1 and 2 (lines 5 and 9), for the live region (line 22). */
export function noticeHeadline(n: DstarIgnored): string {
  const why = n.kind === 'wrong_repeater' ? t('dashboard.dstar.wrongRpt1') : t('dashboard.dstar.notRepeater')
  return `${t('dashboard.dstar.ignored', { call: n.call })}. ${why}`
}

/** What a new announcement is for: kind, call and sent value, never the
 * time (a repeat only moves the time, line 22). */
export const noticeKey = (n: DstarIgnored): string => `${n.kind}|${n.call}|${n.rpt1 ?? ''}`
