import { describe, expect, it } from 'vitest'
import {
  formatBytes,
  heapGrowth,
  longestTask,
  maxFrameGap,
  median,
  medianLoad,
  timeToInteractive,
  type LoadSample,
  type LongTask,
} from './metrics.ts'

const task = (startTime: number, duration: number): LongTask => ({ startTime, duration })

describe('timeToInteractive', () => {
  const base = { fcp: 400, domContentLoaded: 300, observedUntil: 10_000 }

  it('is first contentful paint when there are no long tasks', () => {
    expect(timeToInteractive({ ...base, longTasks: [] })).toBe(400)
  })

  it('is DOMContentLoaded when that comes after first paint', () => {
    expect(timeToInteractive({ ...base, domContentLoaded: 900, longTasks: [] })).toBe(900)
  })

  it('is the end of the last long task before a quiet window', () => {
    const longTasks = [task(500, 100), task(1000, 200), task(7000, 80)]
    expect(timeToInteractive({ ...base, longTasks })).toBe(1200)
  })

  it('ignores tasks that ended before first paint', () => {
    expect(timeToInteractive({ ...base, longTasks: [task(100, 60)] })).toBe(400)
  })

  it('extends past a task that overlaps first paint', () => {
    expect(timeToInteractive({ ...base, longTasks: [task(350, 150)] })).toBe(500)
  })

  it('sorts tasks by start time', () => {
    const longTasks = [task(3000, 100), task(500, 100)]
    expect(timeToInteractive({ ...base, longTasks })).toBe(3100)
  })

  it('is undefined when the recording ends before a quiet window', () => {
    const longTasks = [task(500, 100), task(4000, 100)]
    expect(timeToInteractive({ ...base, longTasks, observedUntil: 8000 })).toBeUndefined()
  })

  it('honours a custom quiet window', () => {
    const longTasks = [task(500, 100), task(1700, 100)]
    expect(timeToInteractive({ ...base, longTasks, quietMs: 1000 })).toBe(600)
  })
})

describe('longestTask', () => {
  it('is 0 without tasks', () => expect(longestTask([])).toBe(0))
  it('picks the longest', () => expect(longestTask([task(0, 60), task(9, 230)])).toBe(230))
})

describe('maxFrameGap', () => {
  it('is 0 for fewer than two frames', () => {
    expect(maxFrameGap([])).toBe(0)
    expect(maxFrameGap([16])).toBe(0)
  })
  it('finds the longest gap', () => expect(maxFrameGap([0, 16, 33, 150, 166])).toBe(117))
})

describe('heapGrowth', () => {
  it('is 0 with fewer than two samples', () => {
    expect(heapGrowth([])).toBe(0)
    expect(heapGrowth([{ t: 0, bytes: 5 }])).toBe(0)
  })

  it('is 0 when all samples share one time', () => {
    expect(
      heapGrowth([
        { t: 1, bytes: 5 },
        { t: 1, bytes: 9 },
      ]),
    ).toBe(0)
  })

  it('is the trend over the run, not the last sample', () => {
    // Flat at 10 MB with one late spike: the trend barely moves.
    const flat = Array.from({ length: 10 }, (_, i) => ({ t: i * 6, bytes: 10_000_000 }))
    flat[9] = { t: 54, bytes: 14_000_000 }
    expect(heapGrowth(flat)).toBeLessThan(2_500_000)
  })

  it('reports a steady leak in full', () => {
    const leak = Array.from({ length: 11 }, (_, i) => ({ t: i * 60, bytes: 10_000_000 + i * 1e6 }))
    expect(heapGrowth(leak)).toBeCloseTo(10_000_000, -3)
  })
})

describe('formatBytes', () => {
  it.each([
    [512, '512 B'],
    [2048, '2.0 KiB'],
    [3 * 1024 * 1024, '3.00 MiB'],
  ])('%i → %s', (n, s) => expect(formatBytes(n)).toBe(s))
})

describe('median', () => {
  it('takes the middle value, whatever the order', () => {
    expect(median([2560, 2300, 2400])).toBe(2400)
    expect(median([5])).toBe(5)
  })

  it('averages the two middle values of an even count, and is NaN for none', () => {
    expect(median([1, 4, 2, 3])).toBe(2.5)
    expect(median([])).toBeNaN()
  })
})

describe('medianLoad (#253)', () => {
  const load = (lcp: number, tti: number | undefined, longest: number, total: number): LoadSample => ({
    lcp,
    tti,
    longest,
    total,
  })

  it('takes each timing\'s own median and the most bytes', () => {
    // One slow runner sample no longer decides the result.
    const m = medianLoad([load(2300, 2200, 80, 360_000), load(2900, 2800, 190, 372_000), load(2400, 2250, 90, 361_000)])
    expect(m).toEqual({ lcp: 2400, tti: 2250, longest: 90, total: 372_000 })
  })

  it('has an interactive time only when most loads had one', () => {
    expect(medianLoad([load(1, 2000, 0, 0), load(1, undefined, 0, 0), load(1, 3000, 0, 0)]).tti).toBe(3000)
    expect(medianLoad([load(1, 2000, 0, 0), load(1, undefined, 0, 0), load(1, undefined, 0, 0)]).tti).toBeUndefined()
  })
})
