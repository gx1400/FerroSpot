// Pure calculations over what the browser recorded. Kept free of Playwright so
// they are unit-tested with vitest (metrics.test.ts).

/** A main-thread task longer than 50 ms (PerformanceLongTaskTiming). */
export interface LongTask {
  startTime: number
  duration: number
}

/** How long the main thread must stay free of long tasks to count as interactive. */
export const QUIET_WINDOW_MS = 5000

/**
 * Time to interactive, after Lighthouse's definition without the network
 * condition (the live feed keeps one request open for good): the end of the
 * last long task before the first window of `quietMs` without one, and never
 * before first contentful paint or DOMContentLoaded.
 *
 * Returns `undefined` when the recording (`observedUntil`) ends before such a
 * window, so the caller can record longer or fail.
 */
export function timeToInteractive(opts: {
  fcp: number
  domContentLoaded: number
  longTasks: LongTask[]
  observedUntil: number
  quietMs?: number
}): number | undefined {
  const quiet = opts.quietMs ?? QUIET_WINDOW_MS
  const tasks = [...opts.longTasks].sort((a, b) => a.startTime - b.startTime)
  let candidate = Math.max(opts.fcp, opts.domContentLoaded)
  for (const t of tasks) {
    const end = t.startTime + t.duration
    if (end <= candidate) continue
    if (t.startTime >= candidate + quiet) break
    candidate = end
  }
  return candidate + quiet <= opts.observedUntil ? candidate : undefined
}

/** Longest task in milliseconds, 0 when there were none. */
export const longestTask = (tasks: LongTask[]) =>
  tasks.reduce((m, t) => Math.max(m, t.duration), 0)

/** Longest gap between consecutive frame timestamps (requestAnimationFrame). */
export function maxFrameGap(timestamps: number[]): number {
  let worst = 0
  for (let i = 1; i < timestamps.length; i++) {
    worst = Math.max(worst, timestamps[i] - timestamps[i - 1])
  }
  return worst
}

/** One heap measurement: seconds since the start and bytes in use. */
export interface HeapSample {
  t: number
  bytes: number
}

/**
 * Heap growth over the run, from a least-squares line through the samples
 * (slope × duration), so one late garbage collection or allocation burst does
 * not decide the result. 0 with fewer than two samples.
 */
export function heapGrowth(samples: HeapSample[]): number {
  const n = samples.length
  if (n < 2) return 0
  const mt = samples.reduce((s, x) => s + x.t, 0) / n
  const mb = samples.reduce((s, x) => s + x.bytes, 0) / n
  let num = 0
  let den = 0
  for (const x of samples) {
    num += (x.t - mt) * (x.bytes - mb)
    den += (x.t - mt) ** 2
  }
  if (den === 0) return 0
  const span = samples[n - 1].t - samples[0].t
  return (num / den) * span
}

/** Bytes as a short human-readable string, for reports. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`
}

/** One first load of a route, as `perf.e2e.ts` measures it. `tti` is missing
 * when the page never went quiet in the time allowed. */
export interface LoadSample {
  lcp: number
  tti: number | undefined
  longest: number
  total: number
}

/** Loads per route; the timing budgets apply to their median (#253), so one
 * slow runner sample doesn't fail a PR. */
export const LOAD_SAMPLES = 3

/** Middle value (the mean of the two middle ones for an even count); NaN for
 * none. */
export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** The loads as one sample: median LCP, interactive time and longest task,
 * and the most bytes any load took (bytes are checked on every load). A load
 * that never became interactive counts as infinitely slow, so the median has
 * no interactive time unless most loads had one. */
export function medianLoad(samples: readonly LoadSample[]): LoadSample {
  const tti = median(samples.map((s) => s.tti ?? Infinity))
  return {
    lcp: median(samples.map((s) => s.lcp)),
    tti: Number.isFinite(tti) ? tti : undefined,
    longest: median(samples.map((s) => s.longest)),
    total: Math.max(...samples.map((s) => s.total)),
  }
}
