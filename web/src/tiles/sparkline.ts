// Pure geometry and text for <Sparkline>: kept out of the component so it is
// unit-tested without React and computed once per change of the values.

/** One reading; `null` (or any non-finite number) is a gap in the line. */
export type SparkValue = number | null

export interface SparkRange {
  min: number
  max: number
}

const finite = (v: SparkValue): v is number => v !== null && Number.isFinite(v)

/** The lowest and highest finite value, widened to `min`/`max` when given.
 * `undefined` when there is nothing to draw. */
export function sparkRange(
  values: readonly SparkValue[],
  min?: number,
  max?: number,
): SparkRange | undefined {
  const seen = values.filter(finite)
  if (seen.length === 0) return undefined
  return {
    min: Math.min(...seen, ...(min === undefined ? [] : [min])),
    max: Math.max(...seen, ...(max === undefined ? [] : [max])),
  }
}

const round = (n: number) => Math.round(n * 100) / 100

/** The height of `v` in a box `height` high: the range's top 2 units from
 * the top, its bottom 2 from the bottom; a flat range along the middle. */
export function sparkLevel(v: number, height: number, range: SparkRange): number {
  const pad = 2
  const span = range.max - range.min
  return round(span === 0 ? height / 2 : pad + (1 - (v - range.min) / span) * (height - 2 * pad))
}

/** SVG path data for `values` in a `width` x `height` box, oldest on the left.
 * Gaps start a new subpath; a lone point becomes a dot (`h0` with a round cap).
 * A flat series is drawn along the middle. Empty string when nothing to draw. */
export function sparkPath(
  values: readonly SparkValue[],
  width: number,
  height: number,
  range: SparkRange | undefined = sparkRange(values),
): string {
  if (range === undefined) return ''
  const step = values.length > 1 ? width / (values.length - 1) : 0
  const x = (i: number) => round(values.length > 1 ? i * step : width / 2)
  const y = (v: number) => sparkLevel(v, height, range)

  const parts: string[] = []
  let run = 0
  values.forEach((v, i) => {
    if (!finite(v)) {
      if (run === 1) parts.push('h0')
      run = 0
      return
    }
    parts.push(`${run === 0 ? 'M' : 'L'}${x(i)} ${y(v)}`)
    run += 1
  })
  if (run === 1) parts.push('h0')
  return parts.join('')
}

/** Text alternative: what a sighted user reads off the line. */
export function sparkSummary(
  values: readonly SparkValue[],
  format: (n: number) => string = String,
): string {
  const seen = values.filter(finite)
  const last = seen[seen.length - 1]
  if (last === undefined) return 'no readings yet'
  const latest = format(last)
  if (seen.length === 1) return `1 reading, ${latest}`
  const low = format(Math.min(...seen))
  const high = format(Math.max(...seen))
  return `${seen.length} readings, latest ${latest}, lowest ${low}, highest ${high}`
}

/** Element-wise equality, so a re-created array with the same readings does
 * not re-render the sparkline. */
export function sameValues(a: readonly SparkValue[], b: readonly SparkValue[]): boolean {
  return a === b || (a.length === b.length && a.every((v, i) => Object.is(v, b[i])))
}
