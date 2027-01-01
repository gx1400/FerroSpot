// The simple view (`/simple`, #36) at the sizes it is built for: a 7"
// 800 x 480 kiosk panel and a phone held upright. axe in both themes; on the
// panel nothing scrolls, nothing takes focus or a tap, the callsign is read
// from across the room and Recent shows whole rows only.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { BUDGETS } from './budgets.ts'
import { AXE_GAPS } from './gaps.ts'
import { triage } from './lib/axe.ts'
import { TARGETS } from './targets.ts'

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
const PANEL = { width: 800, height: 480 }
const PHONE = { width: 390, height: 844 }

/** Open `/simple` and wait for the hero to have a caller. */
async function open(page: Page) {
  await page.goto(`${TARGETS.sim}/simple`)
  await expect(page.locator('[data-testid="simple-now"]:is([data-state="active"], [data-state="idle"])')).toBeVisible({ timeout: 60_000 })
}

for (const [name, viewport] of [['800 x 480 panel', PANEL], ['390 x 844 phone', PHONE]] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`simple view, ${name}, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme })
      test('has no axe finding', async ({ page }) => {
        await open(page)
        const { violations } = await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).withTags(WCAG).analyze()
        expect(triage(violations, BUDGETS.a11yFailImpacts, AXE_GAPS).fresh).toEqual([])
      })
    })
  }
}

test.describe('simple view on the 800 x 480 panel', () => {
  test.use({ viewport: PANEL, hasTouch: true })

  test('fits the screen, offers nothing to focus or tap, and cuts no row', async ({ page }) => {
    await open(page)
    const facts = await page.evaluate(() => {
      const doc = document.documentElement
      const main = document.querySelector('main')!
      const list = document.querySelector('.simple-rows ul')
      const box = list?.getBoundingClientRect()
      const rows = [...(list?.children ?? [])].map((li) => li.getBoundingClientRect())
      const shown = rows.filter((r) => box && r.left < box.right - 1)
      return {
        scrolls: doc.scrollHeight > doc.clientHeight || doc.scrollWidth > doc.clientWidth || main.scrollHeight > main.clientHeight,
        focusable: main.querySelectorAll('a, button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])').length,
        callPx: parseFloat(getComputedStyle(document.querySelector('.simple-call')!).fontSize),
        idle: document.querySelector('[data-testid="simple-now"]')!.getAttribute('data-state') === 'idle',
        rows: rows.length,
        whole: shown.filter((r) => box && r.bottom <= box.bottom + 0.5).length,
        shown: shown.length,
      }
    })
    expect(facts.scrolls, 'the page scrolls').toBe(false)
    expect(facts.focusable, 'focusable elements in the page').toBe(0)
    // The callsign: 72 px on air, 48 px for the muted last caller.
    expect(facts.callPx).toBeGreaterThanOrEqual(facts.idle ? 48 : 72)
    expect(facts.whole, 'rows shown whole').toBe(facts.shown)
    if (facts.rows >= 5) expect(facts.whole, 'whole rows').toBeGreaterThanOrEqual(5)
    // Tab finds nothing in the page.
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement?.closest('main') ?? null)).toBeNull()
  })
})

// The host's addresses (#972, fs-ux's UI criteria line 28). The runner
// reaches the instance over its network, not from the hotspot itself, so
// the server sends it no addresses (decision 145): these tests answer the
// stream themselves, one snapshot per connection, in the server's shape.
const BASE = { connected: true, host: 'ferro-cm4', services: {}, last_heard: [] }
const TWO = [
  { name: 'eth0', ipv4: '192.168.1.20', ipv6: '2001:db8:a1b2:10::20' },
  { name: 'wlan0', ipv4: '192.168.1.31' },
]

/** Answer `/api/v1/stream` with `statuses[0]`, and each reconnect with the
 * next one (the last one again once they run out). */
async function stream(page: Page, ...statuses: object[]) {
  let n = 0
  await page.route(/\/api\/v1\/stream(\?|$)/, (route) => {
    const status = { ...BASE, ...statuses[Math.min(n++, statuses.length - 1)] }
    return route.fulfill({ contentType: 'text/event-stream', body: `retry: 500\nevent: snapshot\ndata: ${JSON.stringify({ status })}\n\n` })
  })
}

test.describe('simple view: the host addresses', () => {
  test('read as one phrase, and wrap at 320 px with the clock on the first row', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 })
    await stream(page, { addresses: TWO })
    await page.goto(`${TARGETS.sim}/simple`)
    await expect(page.getByText('IP addresses: eth0 192.168.1.20, 2001:db8:a1b2:10::20; wlan0 192.168.1.31')).toBeAttached()
    await expect(page.locator('.simple-addresses-shown')).toBeVisible()
    const facts = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect()
      const doc = document.documentElement
      return {
        overflow: doc.scrollWidth > doc.clientWidth,
        nameTop: box('.simple-station').top,
        clockTop: box('.simple-clock').top,
        addressesTop: box('.simple-addresses').top,
        ellipsis: [...document.querySelectorAll('.simple-addresses *')].some((e) => getComputedStyle(e).textOverflow === 'ellipsis'),
      }
    })
    expect(facts.overflow, 'scrolls sideways').toBe(false)
    expect(Math.abs(facts.clockTop - facts.nameTop), 'the clock on the name row').toBeLessThan(8)
    expect(facts.addressesTop, 'the addresses under the name').toBeGreaterThan(facts.nameTop)
    expect(facts.ellipsis).toBe(false)
  })

  test('say when the hotspot has none, and follow a change without a reload', async ({ page }) => {
    await stream(page, { addresses: [] }, { addresses: [{ name: 'eth0', ipv4: '192.168.1.21' }] })
    await page.goto(`${TARGETS.sim}/simple`)
    await expect(page.locator('.simple-noaddress')).toHaveText('No network address')
    await page.evaluate(() => Object.assign(window, { sameDocument: true }))
    // The stream ends after each answer; the reconnect brings the change.
    await expect(page.getByText('IP addresses: 192.168.1.21')).toBeAttached({ timeout: 15_000 })
    await expect(page.locator('.simple-noaddress')).toHaveCount(0)
    expect(await page.evaluate(() => (window as { sameDocument?: boolean }).sameDocument)).toBe(true)
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze()
    expect(triage(violations, BUDGETS.a11yFailImpacts, AXE_GAPS).fresh).toEqual([])
  })
})
