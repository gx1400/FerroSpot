// Load budgets per route, and live-feed latency, on a low-end phone over weak
// Wi-Fi (BUDGETS.device). The Pi is headless; this is the device people
// actually look at the dashboard with.
import { devices, expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test'
import { AUTH_STATE } from './auth.ts'
import { BUDGETS } from './budgets.ts'
import {
  countTransferredBytes,
  emulatePhone,
  openRoute,
  readTimings,
  recordTimings,
  report,
  waitForCalls,
} from './lib/browser.ts'
import {
  formatBytes,
  LOAD_SAMPLES,
  longestTask,
  medianLoad,
  QUIET_WINDOW_MS,
  timeToInteractive,
  type LoadSample,
} from './lib/metrics.ts'
import { ROUTES, type Route } from './routes.ts'
import { TARGETS } from './targets.ts'

/** The options `playwright.config.ts`'s `use` gives every test's context:
 * a context the test opens itself doesn't get them. */
function contextOptions(): BrowserContextOptions {
  const { defaultBrowserType, ...device } = devices['Desktop Chrome']
  void defaultBrowserType // a project setting, not a context option
  return { ...device, storageState: AUTH_STATE }
}

/** First load of `route` on the emulated phone: paint, time to interactive
 * (waited for up to 20 s), longest task and bytes. */
async function measureLoad(page: Page, route: Route): Promise<LoadSample> {
  const cdp = await emulatePhone(page)
  const bytes = countTransferredBytes(cdp)
  await recordTimings(page)
  await openRoute(page, TARGETS.sim, route)

  // Wait for a quiet main thread (time to interactive), at most 20 s.
  let t = await readTimings(page)
  let tti: number | undefined
  for (let i = 0; i < 40; i++) {
    tti = timeToInteractive({ ...t, observedUntil: t.now })
    if (tti !== undefined || t.now > 20_000 + QUIET_WINDOW_MS) break
    await page.waitForTimeout(500)
    t = await readTimings(page)
  }
  return { lcp: t.lcp, tti, longest: longestTask(t.longTasks), total: bytes() }
}

/** One load in a fresh context (no cache, storage or scripts left from the
 * last), reported as sample `n`. The config's `trace: 'retain-on-failure'`
 * traces this context too, so a failed test keeps every load's trace. */
async function sampleLoad(browser: Browser, route: Route, n: number): Promise<LoadSample> {
  const context = await browser.newContext(contextOptions())
  try {
    const m = await measureLoad(await context.newPage(), route)
    report(`LCP #${n}`, m.lcp, ' ms')
    report(`interactive #${n}`, m.tti ?? Number.NaN, ' ms')
    report(`longest task #${n}`, m.longest, ' ms')
    report(`transferred #${n}`, formatBytes(m.total))
    return m
  } finally {
    await context.close()
  }
}

test.describe('first load on a low-end phone', () => {
  for (const route of ROUTES) {
    test(`${route.name} (${route.path}) is fast`, async ({ browser }) => {
      // LOAD_SAMPLES loads, so three times the usual time (#253).
      test.slow()
      const samples: LoadSample[] = []
      for (let n = 1; n <= LOAD_SAMPLES; n++) samples.push(await sampleLoad(browser, route, n))
      // The timing budgets apply to the median of the loads (decision 23, #253).
      const m = medianLoad(samples)
      report('LCP', m.lcp, ' ms')
      report('interactive', m.tti ?? Number.NaN, ' ms')
      report('longest task', m.longest, ' ms')
      report('transferred', formatBytes(m.total))
      const b = BUDGETS.load
      expect.soft(m.lcp, 'largest contentful paint, median (ms)').toBeLessThanOrEqual(b.lcpMs)
      // Every route, the dashboard included while calls arrive (#154).
      expect.soft(m.tti, 'time to interactive, median (ms)').toBeDefined()
      expect.soft(m.tti ?? Infinity, 'time to interactive, median (ms)').toBeLessThanOrEqual(b.interactiveMs)
      expect.soft(m.longest, 'longest main-thread task, median (ms)').toBeLessThanOrEqual(b.longTaskMs)
      // Bytes don't depend on the runner: every load is checked.
      samples.forEach((s, i) =>
        expect.soft(s.total, `bytes transferred on load ${i + 1}`).toBeLessThanOrEqual(b.firstLoadBytes),
      )
    })
  }
})

test('a new simulated call is on screen within the budget', async ({ page }) => {
  await emulatePhone(page)
  // Note when each snapshot arrives, and when the newest row on screen changes.
  await page.addInitScript(() => {
    type Seen = { t: number; started: string; from: string }
    const w = window as unknown as { __sse: Seen[]; __rows: { t: number; from: string }[] }
    w.__sse = []
    w.__rows = []
    const Orig = window.EventSource
    window.EventSource = class extends Orig {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init)
        this.addEventListener('status', (ev) => {
          try {
            const s = JSON.parse((ev as MessageEvent<string>).data) as {
              last_heard: { started: string; from: string }[]
            }
            const c = s.last_heard[0]
            if (c) w.__sse.push({ t: Date.now(), started: c.started, from: c.from })
          } catch {
            // ignore
          }
        })
      }
    }
    let last = ''
    new MutationObserver(() => {
      const row = document.querySelector('[data-testid="last-heard"] > li')
      if (!row) return
      // Caller and start time: a new call, not the on-air timer ticking.
      const from = row.querySelector('.callsign')?.textContent ?? ''
      const key = `${from} ${row.querySelector('.call-time')?.textContent ?? ''}`
      if (key === last) return
      last = key
      // The row is painted in the next frame.
      requestAnimationFrame(() => w.__rows.push({ t: Date.now(), from }))
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })

  await page.goto(TARGETS.sim)
  await waitForCalls(page, 1)
  const since = Date.now()
  // Collect five new calls.
  await expect
    .poll(
      () =>
        page.evaluate(
          (s) => new Set((window as unknown as { __sse: { started: string }[] }).__sse
            .filter((x) => Date.parse(x.started) > s)
            .map((x) => x.started)).size,
          since,
        ),
      { timeout: 60_000 },
    )
    .toBeGreaterThanOrEqual(5)

  const { sse, rows } = await page.evaluate(() => {
    const w = window as unknown as {
      __sse: { t: number; started: string; from: string }[]
      __rows: { t: number; from: string }[]
    }
    return { sse: w.__sse, rows: w.__rows }
  })
  const latencies: number[] = []
  const seen = new Set<string>()
  for (const s of sse) {
    if (Date.parse(s.started) <= since || seen.has(s.started)) continue
    seen.add(s.started)
    const shown = rows.find((r) => r.t >= s.t && r.from === s.from)
    latencies.push(shown ? shown.t - Date.parse(s.started) : Infinity)
  }
  const worst = Math.max(...latencies)
  report('new call on screen (worst of 5+)', worst, ' ms')
  report('new call on screen (all)', latencies.map((l) => Math.round(l)).join(', '), ' ms')
  expect(worst, 'simulator start → row on screen (ms)').toBeLessThanOrEqual(BUDGETS.live.newCallMs)
})
