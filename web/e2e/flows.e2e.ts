// Key user flows, end to end against the real image. A flow today's UI cannot
// do is `test.fixme` with its issue (gaps.ts); the body says what passing means.
import { expect, test } from '@playwright/test'
import { plainLanguageProblems } from '../src/plain-language.ts'
import { BUDGETS } from './budgets.ts'
import { GAPS } from './gaps.ts'
import {
  ACTIVITY_ROWS,
  CALL_ROWS,
  expectRoute,
  openRoute,
  stayOnDashboard,
  waitForActivity,
  LOG_ROWS,
  waitForCalls,
  waitForLogs,
  waitForRouteData,
} from './lib/browser.ts'
import { startProxy } from './lib/proxy.ts'
import { OLD_PATHS, ROUTES } from './routes.ts'
import { hostPort, issue, TARGETS } from './targets.ts'

test.describe('first start with no config', () => {
  test('the dashboard loads and reports that nothing is configured', async ({ page }) => {
    await stayOnDashboard(page)
    await page.goto(TARGETS.fresh)
    await expect(page.getByTestId('config')).toContainText(/not configured/i)
  })

  test('says what to do next, with a way to do it from this device', async ({ page }) => {
    // Back from the setup the dashboard sent the tab to once (#127, setup.e2e.ts).
    await stayOnDashboard(page)
    await page.goto(TARGETS.fresh)
    // A prominent call to action, not a row in a folded card.
    const cta = page.getByRole('link', { name: /set up|get started|configure/i }).or(
      page.getByRole('button', { name: /set up|get started|configure/i }),
    )
    await expect(cta.first()).toBeVisible()
    await expect(cta.first()).toBeInViewport()
  })
})

test.describe(`first start on a ${BUDGETS.device.narrowWidthPx} px phone`, () => {
  test.use({ viewport: { width: BUDGETS.device.narrowWidthPx, height: 640 } })
  test('the way to set up is above the fold, and nothing scrolls sideways', async ({ page }) => {
    await stayOnDashboard(page)
    await page.goto(TARGETS.fresh)
    // #109: on the smallest phone the call to action is on the first screen, whole.
    const cta = page.getByRole('link', { name: /set up|get started|configure/i })
    await expect(cta).toBeInViewport({ ratio: 1 })
    const { scroll, width } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      width: document.documentElement.clientWidth,
    }))
    expect(scroll, `page width ${scroll} px in a ${width} px window`).toBeLessThanOrEqual(width)
  })
})

test.describe('applying a config', () => {
  test.fixme(
    'shows progress and then the result',
    { annotation: issue(GAPS.configEditor) },
    async ({ page }) => {
      await page.goto(`${TARGETS.journey}/settings`)
      await page.getByRole('button', { name: /apply/i }).click()
      await expect(page.getByRole('status')).toContainText(/applying|restarting/i)
      await expect(page.getByRole('status')).toContainText(/applied|done|running/i, {
        timeout: 30_000,
      })
    },
  )
})

test.describe('invalid config', () => {
  test('the dashboard flags the config as invalid', async ({ page }) => {
    await stayOnDashboard(page)
    await page.goto(TARGETS.invalid)
    await expect(page.getByTestId('config')).toContainText(/invalid/i)
  })

  test('shows the line and column of the mistake and how to fix it', async ({ page }) => {
    await stayOnDashboard(page)
    await page.goto(TARGETS.invalid)
    const row = page.getByTestId('config')
    await expect(row).toContainText(/line \d+, column \d+/i)
    const text = (await row.textContent()) ?? ''
    expect(plainLanguageProblems({ text: 'Invalid', detail: text }, { problem: true })).toEqual([])
  })
})

test.describe('lost connection to the Pi', () => {
  test('the dashboard recovers on its own when the Pi is back', async ({ page }) => {
    const proxy = await startProxy(hostPort(TARGETS.sim))
    try {
      await page.goto(`http://127.0.0.1:${proxy.port}/`)
      await waitForCalls(page, 1)
      await expect(page.getByTestId('feed')).toContainText('Live')
      proxy.cut()
      await expect(page.getByTestId('feed')).not.toContainText('Live', { timeout: 15_000 })
      const rowsBefore = await page.locator(`${CALL_ROWS}:first-child`).textContent()
      proxy.restore()
      await expect(page.getByTestId('feed')).toContainText('Live', { timeout: 30_000 })
      await expect(page.getByTestId('system-summary')).toContainText('All OK')
      // New calls flow again.
      await expect(page.locator(`${CALL_ROWS}:first-child`)).not.toHaveText(rowsBefore ?? '', {
        timeout: 30_000,
      })
    } finally {
      await proxy.close()
    }
  })

  test('shows a clear banner at the top of the page while the Pi is unreachable', async ({
    page,
  }) => {
    const proxy = await startProxy(hostPort(TARGETS.sim))
    try {
      await page.goto(`http://127.0.0.1:${proxy.port}/`)
      await waitForCalls(page, 1)
      const banner = page.getByRole('alert').filter({ hasText: /lost contact/i })
      await expect(banner).toHaveCount(0)
      proxy.cut()
      await expect(banner).toBeVisible({ timeout: 10_000 })
      await expect(banner).toBeInViewport()
      const text = (await banner.textContent()) ?? ''
      expect(plainLanguageProblems({ text }, { problem: true })).toEqual([])
      // The live cards say their values are old, and the status bar agrees.
      await expect(page.getByTestId('not-live').first()).toBeVisible()
      await expect(page.getByTestId('sb-live')).toContainText(/offline/i)
      // "Try now" is there for the impatient; it must not break anything.
      await banner.getByRole('button', { name: 'Try now' }).click()
      proxy.restore()
      await expect(banner).toBeHidden({ timeout: 30_000 })
      await expect(page.getByTestId('not-live')).toHaveCount(0)
      await expect(page.getByTestId('connection-status')).toHaveText(/back in contact/i)
    } finally {
      await proxy.close()
    }
  })
})

test.describe('Activity page', () => {
  test('a search is kept in the address, survives a reload and clears', async ({ page }) => {
    await page.goto(`${TARGETS.sim}/activity`)
    await waitForActivity(page, 3)
    await page.getByLabel('Callsign or DMR ID').fill('ZZ9ZZZ')
    await expect(page).toHaveURL(/[?&]call=ZZ9ZZZ(&|$)/)
    await expect(page.getByText('No calls match these filters.')).toBeVisible()
    await expect(page.locator(ACTIVITY_ROWS)).toHaveCount(0)
    // A bookmark or reload opens the same search.
    await page.reload()
    await expect(page.getByLabel('Callsign or DMR ID')).toHaveValue('ZZ9ZZZ')
    await page.getByRole('button', { name: 'Clear filters' }).first().click()
    await expect(page).toHaveURL(`${TARGETS.sim}/activity`)
    await waitForActivity(page, 1)
  })

  test('a call opened there can filter the list to its caller', async ({ page }) => {
    await page.goto(`${TARGETS.sim}/activity`)
    await waitForActivity(page, 3)
    await page.locator(`${ACTIVITY_ROWS} button`).first().click()
    const sheet = page.getByRole('dialog')
    const from = (await sheet.locator('.callsign').first().textContent())?.trim() ?? ''
    expect(from, 'the sheet names the caller').not.toBe('')
    await sheet.getByRole('button', { name: /^Show calls from/ }).click()
    await expect(sheet).toBeHidden()
    await expect(page.getByLabel('Callsign or DMR ID')).toHaveValue(from)
    // The caller's short key-ups (#178) may be hidden; the opened call stays.
    await expect(page.getByTestId('activity-count')).toHaveText(/^Showing [1-9]\d* of \d+ calls?( in the last hour)?( · \d+ short key-ups? hidden)?$/)
  })
})

test.describe('Logs page (#28)', () => {
  test('shows the services\' lines live, filters, pauses and downloads them without credentials', async ({ page }) => {
    await page.goto(`${TARGETS.sim}/system/logs`)
    await waitForLogs(page, 1)
    await expect(page.getByTestId('logs-state')).toHaveText('Live')
    // FerroSpot logs its broker connection at start; the filter keeps it.
    await page.getByRole('combobox', { name: 'Service', exact: true }).selectOption('ferrospot')
    await expect(page).toHaveURL(/[?&]service=ferrospot(&|$)/)
    await waitForLogs(page, 1)
    await expect(page.locator(LOG_ROWS).first()).toContainText('FerroSpot')
    await page.getByRole('searchbox', { name: 'Search', exact: true }).fill('zz-no-such-line')
    await expect(page.getByText('No lines match the filters.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filters' }).first().click()
    await expect(page).toHaveURL(`${TARGETS.sim}/system/logs`)
    await waitForLogs(page, 1)

    await page.getByRole('button', { name: 'Pause' }).click()
    await expect(page.getByTestId('logs-count')).toContainText('paused')
    await page.getByRole('button', { name: /^Resume/ }).click()
    await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible()

    // The log box is a keyboard stop of its own.
    const box = page.getByRole('region', { name: 'Log lines, oldest first' })
    await box.focus()
    await expect(box).toBeFocused()

    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download', exact: true }).click()])
    expect(download.suggestedFilename()).toMatch(/^ferrospot-logs-[A-Za-z0-9-]*\d{8}-\d{4}\.txt$/)
    const chunks: Buffer[] = []
    for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer)
    const text = Buffer.concat(chunks).toString('utf8')
    expect(text.split('\n').length, 'one line per log line').toBeGreaterThan(1)
    // The hotspot masks credentials before it keeps a line (decision 64).
    expect(text).not.toMatch(/\b(pass(word)?|secret|token)\s*[=:]\s*(?!<redacted>)[^\s;,]/i)
  })
})

test.describe('old bookmarks', () => {
  for (const { from, to } of OLD_PATHS) {
    test(`${from} opens ${to}`, async ({ page }) => {
      await page.goto(TARGETS.sim + from)
      await expect(page).toHaveURL(TARGETS.sim + to)
      const route = ROUTES.find((r) => r.path === to)
      expect(route, `${to} is a route`).toBeDefined()
      if (route) await expectRoute(page, route)
    })
  }
})

test.describe(`${BUDGETS.device.narrowWidthPx} px wide phone`, () => {
  test.use({ viewport: { width: BUDGETS.device.narrowWidthPx, height: 740 } })
  for (const route of ROUTES) {
    test(`${route.name} (${route.path}) does not scroll sideways`, async ({ page }) => {
      await openRoute(page, TARGETS.sim, route)
      await waitForRouteData(page, route)
      const { scroll, width } = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        width: document.documentElement.clientWidth,
      }))
      expect(scroll, `page width ${scroll} px in a ${width} px window`).toBeLessThanOrEqual(width)
    })
  }
})
