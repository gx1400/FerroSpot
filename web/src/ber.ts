// How good a call's bit error rate (BER) is (#447, docs/ux.md → Link control):
// the one place the levels live, for the Radio card's trend line, the parrot
// result in link control and the call sheet. Kept free of React and of the
// catalogue, so any of them can import it without pulling in the others.
import type { Tone } from './status.ts'

/** Below this BER a call is good: the Calibration help's "below 1 % BER is
 * good" (settings.radio.calibrationIntro). From here up the Radio card's
 * trend line marks the reading. RSSI has no such level: what is good depends
 * on the radio and the antenna, so its line has none (#130). */
export const BER_HIGH_PCT = 1

/** From this BER up a call is poor: it may break up (#447). The team's design
 * value (fs-ux's UI criteria on #447); between the two levels it is usable. */
export const BER_POOR_PCT = 3

export type BerVerdict = 'good' | 'usable' | 'poor'

// The figure is shown with one decimal; the locale changes only the comma,
// never the rounding, so an English formatter stands for them all.
const ONE_DECIMAL = new Intl.NumberFormat('en', { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })

/** `pct` as it reads on screen, one decimal: 0.96 reads 1.0. */
export const berShown = (pct: number): number => Number(ONE_DECIMAL.format(pct))

/** The level of a BER, from the figure as shown, so a call that reads
 * *1.0 %* is never called good. */
export function berVerdict(pct: number): BerVerdict {
  const shown = berShown(pct)
  if (shown < BER_HIGH_PCT) return 'good'
  return shown < BER_POOR_PCT ? 'usable' : 'poor'
}

/** Each level's tone: its icon and colour. The word says it too (WCAG 1.4.1). */
export const BER_TONE: Record<BerVerdict, Tone> = { good: 'ok', usable: 'warn', poor: 'error' }
