// Who scrolls the page (decision 76, #375). On phones and tablets the
// document is the scroller, so the browser's pull-to-refresh can start: the
// status bar and the rail stay put (sticky) and the tab bar is fixed, the dashboard is one
// viewport tall and its pager still swipes, sheets hold the page still, and
// nothing between the page and the document stops a downward pull. A
// desktop keeps the shell's own scroller, <main>. The pull gesture itself
// can't be automated (it is browser chrome): a real phone checks that.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { BUDGETS } from './budgets.ts'
import { AXE_GAPS } from './gaps.ts'
import { triage } from './lib/axe.ts'
import { waitForActivity } from './lib/browser.ts'
import { issue, TARGETS } from './targets.ts'

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

/** Touch-first device classes (deviceClass.ts): below 600 px and 600-1023 px. */
const DEVICES = [
  { name: 'phone', viewport: { width: 412, height: 839 }, tabBar: true },
  { name: 'tablet', viewport: { width: 820, height: 1180 }, tabBar: false },
] as const

/** Elements that may contain a pull (decision 76): sheets, the palette, the
 * logs viewer and the YSF picker. Everything else leaves it to the document. */
const CONTAINED = '.overlay, .sheet-body, .palette-list, .log-scroll, .ysf-popup [role="listbox"]'

/** Strict axe (decision 54): every WCAG A/AA rule, target size included. */
async function axe(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  )
  const violations = (
    await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).withTags(WCAG).analyze()
  ).violations
  expect(triage(violations, BUDGETS.a11yFailImpacts, AXE_GAPS).fresh).toEqual([])
}

/** How the page scrolls, read in the page. */
const scrollModel = (page: Page) =>
  page.evaluate((contained) => {
    const doc = document.scrollingElement!
    const main = document.querySelector('main')!
    const blocking = [...document.querySelectorAll('body *')]
      .filter((el) => !el.closest(contained))
      .filter((el) => getComputedStyle(el).overscrollBehaviorY !== 'auto')
      .map((el) => el.outerHTML.slice(0, 80))
    return {
      root: doc === document.documentElement,
      long: doc.scrollHeight > doc.clientHeight,
      bodyOverflow: getComputedStyle(document.body).overflowY,
      mainOverflow: getComputedStyle(main).overflowY,
      rootOverscroll: [document.documentElement, document.body].map((el) => getComputedStyle(el).overscrollBehaviorY),
      blocking,
    }
  }, CONTAINED)

/** A finger dragging from (x, y) by (dx, dy) px: real touch input through
 * CDP, so the browser scrolls whatever it would on a phone. */
async function swipe(page: Page, { x, y, dx = 0, dy = 0 }: { x: number; y: number; dx?: number; dy?: number }) {
  const cdp = await page.context().newCDPSession(page)
  const steps = 10
  const at = (i: number) => [{ x: x + (dx * i) / steps, y: y + (dy * i) / steps }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
  for (let i = 1; i <= steps; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i) })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

const scrollY = (page: Page) => page.evaluate(() => window.scrollY)

/** Waits until a touch fling has stopped: two reads 200 ms apart agree. */
async function settled(page: Page) {
  let last = -1
  await expect
    .poll(async () => {
      const now = await scrollY(page)
      const still = now === last
      last = now
      return still
    }, { intervals: [200] })
    .toBe(true)
}

for (const device of DEVICES) {
  test.describe(`${device.name}: the document scrolls`, () => {
    test.use({ viewport: device.viewport, hasTouch: true, isMobile: true })

    for (const path of ['/activity', '/about']) {
      test(`${path} scrolls the document; the bars stay`, { annotation: issue(375) }, async ({ page }) => {
        await page.goto(TARGETS.sim + path)
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        if (path === '/activity') await waitForActivity(page, 3)
        await expect.poll(async () => (await scrollModel(page)).long, { timeout: 60_000 }).toBe(true)
        const model = await scrollModel(page)
        expect(model).toMatchObject({ root: true, mainOverflow: 'visible', rootOverscroll: ['auto', 'auto'], blocking: [] })
        expect(model.bodyOverflow).not.toBe('hidden')
        // Strict axe on the layout at rest. (Scrolled, a small link can sit
        // half under the sticky status bar, which axe's target-size counts
        // as cramped against the bar's pills.)
        await axe(page)
        // Nothing of the page is under the fixed tab bar's room at the end.
        if (device.tabBar) {
          const room = await page.evaluate(() => {
            const app = document.querySelector('.app')!.getBoundingClientRect()
            const bar = document.querySelector('.sidebar')!.getBoundingClientRect()
            const body = document.querySelector('.app-body')!.getBoundingClientRect()
            return { bar: Math.round(bar.height), gap: Math.round(app.bottom - body.bottom) }
          })
          expect(room.gap).toBe(room.bar)
        }

        // A finger drag moves the document, not an inner scroller.
        const vp = page.viewportSize()!
        await swipe(page, { x: vp.width / 2, y: vp.height * 0.7, dy: -400 })
        await expect.poll(() => scrollY(page)).toBeGreaterThan(100)
        expect(await page.evaluate(() => document.querySelector('main')!.scrollTop)).toBe(0)

        // The status bar is still at the top, the tab bar at the bottom.
        const bar = (await page.locator('.status-bar').boundingBox())!
        expect(bar.y).toBeCloseTo(0, 0)
        if (device.tabBar) {
          const tabs = (await page.locator('.sidebar').boundingBox())!
          expect(tabs.y + tabs.height).toBeCloseTo(vp.height, 0)
        } else {
          const rail = (await page.locator('.sidebar').boundingBox())!
          expect(rail.y).toBeLessThanOrEqual(0.5)
        }

        // Back at the top, a downward drag isn't taken by the page: no
        // touch-action that stops it on the way to the root, no handler
        // that cancels it (what the browser needs for pull-to-refresh).
        // The drag above flings: let it stop, so its momentum can't move the
        // page after we put it back at the top.
        await settled(page)
        await page.evaluate(() => window.scrollTo(0, 0))
        await expect.poll(() => scrollY(page)).toBe(0)
        const probe = await page.evaluate(
          ({ x, y }) => {
            const cancelled: string[] = []
            const watch = (e: Event) => {
              if (e.defaultPrevented) cancelled.push(e.type)
            }
            window.addEventListener('touchstart', watch)
            window.addEventListener('touchmove', watch)
            ;(window as unknown as { __touch: string[] }).__touch = cancelled
            const chain: string[] = []
            for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
              const ta = getComputedStyle(el).touchAction
              if (ta !== 'auto' && !/pan-y|manipulation/.test(ta)) chain.push(`${el.tagName}.${el.className}: ${ta}`)
            }
            return chain
          },
          { x: vp.width / 2, y: vp.height / 2 },
        )
        expect(probe, 'touch-action between the touch and the document').toEqual([])
        await swipe(page, { x: vp.width / 2, y: vp.height / 2, dy: 200 })
        expect(await page.evaluate(() => (window as unknown as { __touch: string[] }).__touch)).toEqual([])
        expect(await scrollY(page)).toBe(0)
      })
    }

    test('the dashboard is one viewport tall and its pager swipes', { annotation: issue(375) }, async ({ page }) => {
      await page.goto(TARGETS.sim + '/')
      const pager = page.getByTestId('pager')
      await expect(pager).toBeVisible()
      const model = await scrollModel(page)
      expect(model).toMatchObject({ root: true, long: false, rootOverscroll: ['auto', 'auto'], blocking: [] })
      expect(model.bodyOverflow).not.toBe('hidden')
      // The pages end above the tab bar (or the screen's bottom edge).
      const vp = page.viewportSize()!
      const box = (await pager.boundingBox())!
      expect(box.y + box.height).toBeLessThanOrEqual(vp.height)
      if (device.tabBar) {
        const tabs = (await page.locator('.sidebar').boundingBox())!
        expect(box.y + box.height).toBeLessThanOrEqual(tabs.y + 0.5)
      }
      // A swipe to the left turns the page, and the page doesn't move.
      const before = await pager.evaluate((el) => el.scrollLeft)
      await swipe(page, { x: box.x + box.width * 0.8, y: box.y + box.height / 2, dx: -box.width * 0.6 })
      await expect.poll(() => pager.evaluate((el) => el.scrollLeft)).toBeGreaterThan(before + box.width / 2)
      expect(await scrollY(page)).toBe(0)
      await axe(page)
    })

    test('a route change starts the new page at its top', { annotation: issue(375) }, async ({ page }) => {
      await page.goto(TARGETS.sim + '/about')
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect.poll(async () => (await scrollModel(page)).long, { timeout: 60_000 }).toBe(true)
      await page.evaluate(() => window.scrollTo(0, 300))
      await expect.poll(() => scrollY(page)).toBeGreaterThan(0)
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Activity' }).click()
      await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible()
      expect(await scrollY(page)).toBe(0)
    })

    test('a sheet holds the page still and contains its own scroll', { annotation: issue(375) }, async ({ page }) => {
      await page.goto(TARGETS.sim + '/about')
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect.poll(async () => (await scrollModel(page)).long, { timeout: 60_000 }).toBe(true)
      await page.evaluate(() => window.scrollTo(0, 200))
      await expect.poll(() => scrollY(page)).toBeGreaterThan(0)
      const y = await scrollY(page)
      await page.getByRole('button', { name: /^Search/ }).click()
      const palette = page.getByRole('dialog')
      await expect(palette).toBeVisible()
      const held = await page.evaluate(() => ({
        root: getComputedStyle(document.documentElement).overflowY,
        overlay: getComputedStyle(document.querySelector('.overlay')!).overscrollBehaviorY,
      }))
      expect(held).toEqual({ root: 'hidden', overlay: 'contain' })
      expect(await scrollY(page)).toBe(y)
      await page.keyboard.press('Escape')
      await expect(palette).toBeHidden()
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).toBe('visible')
      expect(await scrollY(page)).toBe(y)
    })
  })
}

test.describe('desktop: the shell scrolls inside main', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('the bars stay in the layout and main scrolls', { annotation: issue(375) }, async ({ page }) => {
    await page.goto(TARGETS.sim + '/system')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    const model = await page.evaluate(() => {
      const doc = document.scrollingElement!
      return {
        body: getComputedStyle(document.body).overflowY,
        main: getComputedStyle(document.querySelector('main')!).overflowY,
        long: doc.scrollHeight > doc.clientHeight,
      }
    })
    expect(model).toEqual({ body: 'hidden', main: 'auto', long: false })
  })
})

test('the desktop dashboard holds still while a card’s live content changes', { annotation: [issue(888), issue(941)] }, async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${TARGETS.sim}/`)
  await expect.poll(() => page.locator('[data-card="activity"] li').count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(3)
  // Activity's rows are the first thing in view: the node the browser would
  // hold still when content above changes (scroll anchoring).
  await page.locator('[data-card="activity"]').evaluate((card) => {
    const main = document.querySelector('main')!
    main.scrollTop += card.getBoundingClientRect().bottom - main.getBoundingClientRect().top - 150
  })
  // The scroll event of that move comes a frame later: let it pass.
  await page.waitForTimeout(300)
  // The scroll took: the card straddles <main>'s top, rows in view.
  const at = await page.locator('[data-card="activity"]').evaluate((card) => {
    const c = card.getBoundingClientRect()
    const m = document.querySelector('main')!.getBoundingClientRect()
    return { above: c.top < m.top, below: c.bottom > m.top }
  })
  expect(at).toEqual({ above: true, below: true })
  const watched = await page.evaluate(
    (ms) =>
      new Promise<{ moves: number[]; rows: number }>((resolve) => {
        const main = document.querySelector('main')!
        const start = main.scrollTop
        const moves: number[] = []
        main.addEventListener('scroll', () => {
          const moved = Math.round(main.scrollTop - start)
          if (moved !== 0) moves.push(moved)
        })
        // Rows added or removed: what moves the others, not a text change.
        let rows = 0
        const isRow = (n: Node) => n.nodeName === 'LI'
        const seen = new MutationObserver((records) => {
          for (const r of records) rows += [...r.addedNodes, ...r.removedNodes].filter(isRow).length
        })
        seen.observe(document.querySelector('[data-card="activity"]')!, { childList: true, subtree: true })
        setTimeout(() => {
          seen.disconnect()
          resolve({ moves, rows })
        }, ms)
      }),
    15_000,
  )
  // Rows came and went in the card, and the page never moved.
  expect(watched.rows).toBeGreaterThan(0)
  expect(watched.moves).toEqual([])
})
