// Load budgets per route, and live-feed latency, on a low-end phone over weak
// Wi-Fi (BUDGETS.device). The Pi is headless; this is the device people
// actually look at the dashboard with.
import { expect, test, type Page } from '@playwright/test'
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
import { formatBytes, longestTask, QUIET_WINDOW_MS, timeToInteractive } from './lib/metrics.ts'
import { ROUTES, type Route } from './routes.ts'
import { TARGETS } from './targets.ts'

/** First load of `route` on the emulated phone: paint, time to interactive
 * (waited for up to 20 s), longest task and bytes, reported on the test. */
async function measureLoad(page: Page, route: Route) {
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
  const m = { lcp: t.lcp, tti, longest: longestTask(t.longTasks), total: bytes() }
  report('LCP', m.lcp, ' ms')
  report('interactive', m.tti ?? Number.NaN, ' ms')
  report('longest task', m.longest, ' ms')
  report('transferred', formatBytes(m.total))
  return m
}

test.describe('first load on a low-end phone', () => {
  for (const route of ROUTES) {
    test(`${route.name} (${route.path}) is fast`, async ({ page }) => {
      const m = await measureLoad(page, route)
      const b = BUDGETS.load
      expect.soft(m.lcp, 'largest contentful paint (ms)').toBeLessThanOrEqual(b.lcpMs)
      // Every route, the dashboard included while calls arrive (#154).
      expect.soft(m.tti, 'time to interactive (ms)').toBeDefined()
      expect.soft(m.tti ?? Infinity, 'time to interactive (ms)').toBeLessThanOrEqual(b.interactiveMs)
      expect.soft(m.longest, 'longest main-thread task (ms)').toBeLessThanOrEqual(b.longTaskMs)
      expect.soft(m.total, 'bytes transferred on first load').toBeLessThanOrEqual(b.firstLoadBytes)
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
        type C = { started: string; from: string }
        const note = (c: C | undefined) => {
          if (c) w.__sse.push({ t: Date.now(), started: c.started, from: c.from })
        }
        // The typed stream (#146): the newest call in the snapshot, then
        // each call as it starts.
        this.addEventListener('snapshot', (ev) => {
          try {
            const s = JSON.parse((ev as MessageEvent<string>).data) as { status: { last_heard: C[] } }
            note(s.status.last_heard[0])
          } catch {
            // ignore
          }
        })
        this.addEventListener('call', (ev) => {
          try {
            const e = JSON.parse((ev as MessageEvent<string>).data) as { action: string; call: C }
            if (e.action === 'start') note(e.call)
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
