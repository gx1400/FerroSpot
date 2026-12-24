import { memo, useMemo } from 'react'
import type { Tone } from '../status.ts'
import { sameValues, sparkLevel, sparkPath, sparkRange, sparkSummary, type SparkValue } from './sparkline.ts'

export interface SparklineProps {
  /** Readings, oldest first; `null` is a gap. */
  values: readonly SparkValue[]
  /** What the line shows, e.g. "RSSI, last 10 calls"; starts the text alternative. */
  label: string
  /** Formats a reading for the text alternative (pass a stable function). */
  format?: (n: number) => string
  /** Widen the vertical range to include these, e.g. a fixed scale. */
  min?: number
  max?: number
  /** Colour of the line; the text alternative never depends on it. */
  tone?: Tone
  /** A level that means something (BER's limit, #130): a dashed line across,
   * inside the range when it is also given as `min` or `max`. */
  threshold?: number
}

const W = 100
const H = 24

/** A small trend line as inline SVG (no chart library). It stretches to its
 * container's width with CSS, so it never measures the layout; screen readers
 * get a text summary instead of the drawing. */
function Sparkline({ values, label, format, min, max, tone, threshold }: SparklineProps) {
  const range = useMemo(() => sparkRange(values, min, max), [values, min, max])
  const d = useMemo(() => sparkPath(values, W, H, range), [values, range])
  const level = range && threshold !== undefined ? sparkLevel(threshold, H, range) : undefined
  const summary = useMemo(() => sparkSummary(values, format), [values, format])
  return (
    <span className="sparkline" data-tone={tone}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        {level !== undefined && (
          <path className="spark-threshold" d={`M0 ${level}H${W}`} vectorEffect="non-scaling-stroke" />
        )}
        {d && <path d={d} vectorEffect="non-scaling-stroke" />}
      </svg>
      <span className="visually-hidden">
        {label}: {summary}
      </span>
    </span>
  )
}

export default memo(
  Sparkline,
  (a, b) =>
    sameValues(a.values, b.values) &&
    a.label === b.label &&
    a.format === b.format &&
    a.min === b.min &&
    a.max === b.max &&
    a.tone === b.tone &&
    a.threshold === b.threshold,
)
