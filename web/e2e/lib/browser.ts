// Browser-side helpers: emulate the viewing device, record what the page did,
// and wait for a route. Exercised by the end-to-end suite itself; the pure
// calculations live in metrics.ts with unit tests.
import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { BUDGETS } from '../budgets.ts'
import { plannedNote, type Route } from '../routes.ts'
import type { LongTask } from './metrics.ts'

/** Slow the browser down to a low-end phone on weak Wi-Fi (not the Pi: it is headless). */
export async function emulatePhone(page: Page, opts: { network?: boolean } = {}): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: BUDGETS.device.cpuThrottle })
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
  if (opts.network !== false) {
    const n = BUDGETS.device.network
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: n.latencyMs,
      downloadThroughput: n.downloadBytesPerSecond,
      uploadThroughput: n.uploadBytesPerSecond,
    })
  }
  return cdp
}

/** Bytes received over the wire (headers and compressed bodies) for every
 * request that finished. The live feed stays open, so it is not counted. */
export function countTransferredBytes(cdp: CDPSession): () => number {
  let total = 0
  cdp.on('Network.loadingFinished', (e) => {
    total += e.encodedDataLength
  })
  return () => total
}

export interface PageRecord {
  fcp: number
  lcp: number
  domContentLoaded: number
  longTasks: LongTask[]
  now: number
}

/** Start recording paint timings and long tasks before the page's own scripts run. */
export async function recordTimings(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __ux: { lcp: number; longTasks: LongTask[] } }
    w.__ux = { lcp: 0, longTasks: [] }
    // Not the status bar's live line (#571): it is drawn again whenever a
    // simulated call starts or ends, seconds after the load, and on a page
    // with little text it would otherwise be the largest paint. A load
    // left at 0 fails (paintedLcp in metrics.ts): the status bar's entries
    // still raise the bar a later paint has to beat to get an entry.
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const el = (e as PerformanceEntry & { element?: Element | null }).element
        if (!el?.closest('.status-bar')) w.__ux.lcp = e.startTime
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true })
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        w.__ux.longTasks.push({ startTime: e.startTime, duration: e.duration })
      }
    }).observe({ type: 'longtask', buffered: true })
  })
}

export async function readTimings(page: Page): Promise<PageRecord> {
  return page.evaluate(() => {
    const w = window as unknown as { __ux: { lcp: number; longTasks: LongTask[] } }
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
    return {
      fcp,
      lcp: w.__ux.lcp,
      domContentLoaded: nav.domContentLoadedEventEnd,
      longTasks: w.__ux.longTasks,
      now: performance.now(),
    }
  })
}

/**
 * Open `route` on `base` as a first load (a bookmark, a reload, a typed URL)
 * and wait for its heading (see `expectRoute`).
 */
export async function openRoute(page: Page, base: string, route: Route, timeout = 15_000) {
  try {
    await page.goto(base + route.path, { waitUntil: 'load' })
  } catch (err) {
    if (err instanceof Error && /Download is starting/.test(err.message)) {
      throw new Error(`${route.path} was sent as a download instead of the app page`, {
        cause: err,
      })
    }
    throw err
  }
  await expectRoute(page, route, timeout)
}

/**
 * Wait until `route` shows its heading. A route that is not built yet is
 * skipped with a note when it is `planned`, and fails otherwise.
 */
export async function expectRoute(page: Page, route: Route, timeout = 15_000) {
  const h1 = page.getByRole('heading', { level: 1 }).first()
  await expect(h1).toBeVisible({ timeout })
  const text = (await h1.textContent())?.trim() ?? ''
  if (!route.heading.test(text)) {
    test.skip(!!route.planned, plannedNote(route))
    expect(text, `heading of ${route.path}`).toMatch(route.heading)
  }
}

/** The calls in the dashboard's Activity card, newest first. */
export const CALL_ROWS = '[data-testid="last-heard"] > li'

/** Wait until the live feed has put at least `n` calls on the dashboard. */
export async function waitForCalls(page: Page, n = 3, timeout = 60_000) {
  await expect(page.locator(CALL_ROWS)).not.toHaveCount(0, { timeout })
  await expect
    .poll(() => page.locator(CALL_ROWS).count(), { timeout })
    .toBeGreaterThanOrEqual(n)
}

/** The rows the Activity page has drawn (its list is windowed), newest first. */
export const ACTIVITY_ROWS = '[data-testid="activity-list"] > li'

/** Wait until the Activity page lists at least `n` calls. */
export async function waitForActivity(page: Page, n = 3, timeout = 60_000) {
  await expect
    .poll(() => page.locator(ACTIVITY_ROWS).count(), { timeout })
    .toBeGreaterThanOrEqual(n)
}

/** A line on the Logs page (#28). */
export const LOG_ROWS = '[data-testid="logs-list"] li'

/** Wait until the Logs page shows at least `n` lines. */
export async function waitForLogs(page: Page, n = 1, timeout = 60_000) {
  await expect
    .poll(() => page.locator(LOG_ROWS).count(), { timeout })
    .toBeGreaterThanOrEqual(n)
}

/** Let finite animations end (a sheet fading in, a toast sliding up), so axe
 * measures contrast and a screenshot shows what people read, not a
 * half-transparent first frame. Endless ones (the on-air pulse, a spinner)
 * are left running: waiting on them would never return. A cancelled
 * animation counts as done (#951). */
export async function animationsDone(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  )
}

/** Wait until the About pages have loaded what they fetch (the version,
 * the notice lists): until then they show a skeleton (`aria-busy`). */
export async function waitForLoaded(page: Page, timeout = 60_000) {
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0, { timeout })
}

/** Wait for the live data a route shows (calls on the dashboard and the
 * Activity page, lines on the Logs page, the About pages' lists), so checks
 * see the page as people do, not its skeleton. */
export async function waitForRouteData(page: Page, route: Route) {
  if (route.path === '/') await waitForCalls(page, 3)
  else if (route.path === '/setup') await expect(page.locator('#setup-step-title')).toBeVisible({ timeout: 15_000 })
  else if (route.path === '/activity') await waitForActivity(page, 3)
  else if (route.path === '/system/logs') await waitForLogs(page, 1)
  else if (route.path.startsWith('/about')) await waitForLoaded(page)
  // The simple view's hero, past its connecting line (#36).
  else if (route.path === '/simple') await expect(page.locator('[data-testid="simple-now"]:not([data-state="loading"])')).toBeVisible()
}

/** Let the live data stand still from the call this returns on: later calls,
 * links and states are dropped. Heartbeats still pass, so the page stays
 * live. For a test that reads a page twice and has to find the same calls
 * and card heights (#769). Call before `goto`, and hold once the data the
 * test needs is there. */
export async function holdableData(page: Page): Promise<() => Promise<void>> {
  await page.addInitScript(() => {
    type Listener = EventListenerOrEventListenerObject
    type Add = (type: string, listener: Listener, opts?: boolean | AddEventListenerOptions) => void
    const w = window as unknown as { __held?: boolean }
    const add = EventSource.prototype.addEventListener as Add
    EventSource.prototype.addEventListener = function (this: EventSource, type: string, listener: Listener, opts?: boolean | AddEventListenerOptions) {
      if (['open', 'error', 'heartbeat'].includes(type)) return add.call(this, type, listener, opts)
      const unlessHeld = (ev: Event) => {
        if (w.__held) return
        if (typeof listener === 'function') listener.call(this, ev)
        else listener.handleEvent(ev)
      }
      add.call(this, type, unlessHeld, opts)
    } as EventSource['addEventListener']
  })
  return () =>
    page.evaluate(async () => {
      ;(window as unknown as { __held?: boolean }).__held = true
      // An event that just came is drawn about a frame later (BATCH_MS in
      // src/stream.ts).
      await new Promise((drawn) => setTimeout(drawn, 100))
    })
}

/** Keep a signed-in tab on the dashboard of an instance with no config or
 * a broken one: the dashboard sends each tab to the setup once (#127,
 * setup.e2e.ts), and this marks the trip as made. Call before `goto`. */
export async function stayOnDashboard(page: Page) {
  await page.addInitScript(() => sessionStorage.setItem('ferrospot.setup.redirected', '1'))
}

/** Record a number on the test so it shows in the HTML and JSON reports. */
export function report(name: string, value: number | string, unit = '') {
  const v = typeof value === 'number' ? Math.round(value) : value
  test.info().annotations.push({ type: 'metric', description: `${name}: ${v}${unit}` })
}
