// Tiles scroll within the tile; the page stays one screen tall (decision 90,
// #459). On the phone and tablet pager, opening the Satellite list (twenty
// satellites) or System health's rows grows the card inside its bound: its
// body scrolls under the fixed header, by touch and by keyboard, the table's
// column headings stay in view, no card changes page, the document never
// scrolls, the pager still swipes, and a pull at the top of the page outside
// a scrolled body still reaches the browser (decision 76).
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { resetLayout } from './auth.ts'
import { BUDGETS } from './budgets.ts'
import { AXE_GAPS } from './gaps.ts'
import { triage } from './lib/axe.ts'
import { holdableData } from './lib/browser.ts'
import { WIRE } from '../src/gps/fixture.ts'
import { issue, TARGETS } from './targets.ts'

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

/** Twenty satellites, fourteen used: more rows than any page holds. */
const SKY = {
  ...WIRE,
  fix: { ...WIRE.fix, used: 14, visible: 20 },
  satellites: Array.from({ length: 20 }, (_, i) => [201 + i, 3, (i * 37) % 360, 10 + ((i * 7) % 80), 23 + i, i < 14]),
}

/** Runs in the page before the app: the stream's snapshot offers the
 * Satellites card with `gps`, and later `gps` events are dropped. */
function offerSky(gps: typeof SKY) {
  const Orig = window.EventSource
  function Offering(url: string | URL, init?: EventSourceInit): EventSource {
    const source = new Orig(url, init)
    const add = source.addEventListener.bind(source) as (
      type: string,
      listener: EventListenerOrEventListenerObject,
      opts?: boolean | AddEventListenerOptions,
    ) => void
    source.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      opts?: boolean | AddEventListenerOptions,
    ) => {
      if (!listener || type === 'gps') return
      if (type !== 'snapshot') return add(type, listener, opts)
      const deliver = (ev: Event) => (typeof listener === 'function' ? listener.call(source, ev) : listener.handleEvent(ev))
      add(
        type,
        (ev) => {
          const m = ev as MessageEvent<string>
          const data = JSON.stringify({ ...JSON.parse(m.data), gps })
          deliver(new MessageEvent('snapshot', { data, lastEventId: m.lastEventId }))
        },
        opts,
      )
    }) as EventSource['addEventListener']
    return source
  }
  window.EventSource = Object.assign(Offering, { CONNECTING: 0, OPEN: 1, CLOSED: 2 } as const) as unknown as typeof EventSource
}

/** A finger dragging from (x, y) by (dx, dy) px: real touch input through CDP. */
async function swipe(page: Page, { x, y, dx = 0, dy = 0 }: { x: number; y: number; dx?: number; dy?: number }) {
  const cdp = await page.context().newCDPSession(page)
  const steps = 10
  const at = (i: number) => [{ x: x + (dx * i) / steps, y: y + (dy * i) / steps }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
  for (let i = 1; i <= steps; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i) })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

/** Each page's cards, in order. */
const pagesOf = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.pager-page')].map((p) =>
      [...p.querySelectorAll<HTMLElement>(':scope > [data-card]')].map((s) => s.dataset.card!),
    ),
  )

/** Whether `el` shows whole (or, with `foot`, its foot shows): inside its
 * page, its tile's body and every scroller around it. */
const shown = (el: Locator, foot = false) =>
  el.evaluate(
    (node, foot) => {
      const r = node.getBoundingClientRect()
      for (let p = node.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p)
        if (p.classList.contains('pager-page') || /auto|scroll|hidden/.test(s.overflowY)) {
          const b = p.getBoundingClientRect()
          if ((!foot && r.top < b.top - 1) || r.bottom > b.bottom + 1 || r.bottom < b.top) return false
        }
        if (p.classList.contains('pager-page')) return true
      }
      return true
    },
    foot,
  )

/** Turn to the page holding `card` with its tab (a tap on the page nav). */
async function turnTo(page: Page, card: string) {
  const i = (await pagesOf(page)).findIndex((p) => p.includes(card))
  const tabs = page.getByRole('tab')
  if ((await tabs.count()) > 0) await tabs.nth(i).click()
  const pager = page.getByTestId('pager')
  await expect.poll(() => pager.evaluate((el, i) => Math.abs(el.scrollLeft - i * el.clientWidth), i)).toBeLessThan(2)
}

/** No vertical scroll anywhere but tile bodies (and the elements decision
 * 76 already contains), and nothing between a touch at (x, y) and the
 * document stops a downward pull. */
async function pullReachesTheBrowser(page: Page, x: number, y: number) {
  const model = await page.evaluate(
    ({ x, y }) => {
      const contained = '.overlay, .sheet-body, .palette-list, .log-scroll, .ysf-popup [role="listbox"]'
      const blocking = [...document.querySelectorAll<HTMLElement>('body *')]
        .filter((el) => !el.closest(contained))
        .filter((el) => getComputedStyle(el).overscrollBehaviorY !== 'auto')
        .filter((el) => !(el.matches('.tile-body-inner[data-overflow]') && el.closest('.pager-page')))
        .map((el) => el.outerHTML.slice(0, 80))
      const chain: string[] = []
      for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
        const s = getComputedStyle(el)
        if (s.overscrollBehaviorY !== 'auto') chain.push(`${el.tagName}.${el.className}: overscroll ${s.overscrollBehaviorY}`)
        if (s.touchAction !== 'auto' && !/pan-y|manipulation/.test(s.touchAction)) chain.push(`${el.tagName}.${el.className}: ${s.touchAction}`)
      }
      const cancelled: string[] = []
      const watch = (e: Event) => {
        if (e.defaultPrevented) cancelled.push(e.type)
      }
      window.addEventListener('touchstart', watch)
      window.addEventListener('touchmove', watch)
      ;(window as unknown as { __touch: string[] }).__touch = cancelled
      return { blocking, chain, scrollY: window.scrollY, long: document.scrollingElement!.scrollHeight > innerHeight + 1 }
    },
    { x, y },
  )
  expect(model).toEqual({ blocking: [], chain: [], scrollY: 0, long: false })
  await swipe(page, { x, y, dy: 200 })
  expect(await page.evaluate(() => (window as unknown as { __touch: string[] }).__touch)).toEqual([])
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
}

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

/** Open the dashboard with the full sky and the Satellite list on screen. */
async function openList(page: Page) {
  await page.addInitScript(offerSky, SKY)
  await page.goto(TARGETS.sim + '/')
  await expect(page.locator('.pager-page [data-card="satellites"] .card')).toHaveCount(1, { timeout: 30_000 })
  await expect(page.locator('.pager[data-packed]')).toHaveCount(1)
  await turnTo(page, 'satellites')
  const before = await pagesOf(page)
  const card = page.locator('[data-card="satellites"] .card')
  await card.locator('summary', { hasText: 'Satellite list' }).click()
  await expect(card.getByTestId('sat-table').locator('tbody tr')).toHaveCount(20)
  return { card, before }
}

const PAGED = [
  { name: 'phone 390x844', viewport: { width: 390, height: 844 } },
  { name: 'phone 360x640', viewport: { width: 360, height: 640 } },
  { name: 'tablet 768x1024', viewport: { width: 768, height: 1024 } },
] as const

test.beforeEach(({ request }) => resetLayout(request, TARGETS.sim))
test.afterEach(({ request }) => resetLayout(request, TARGETS.sim))

for (const d of PAGED) {
  test.describe(`${d.name}: tiles scroll within the tile`, () => {
    test.use({ viewport: d.viewport, hasTouch: true, isMobile: true })

    test('the Satellite list scrolls in its card by touch and keyboard; nothing else moves', { annotation: issue(459) }, async ({ page }) => {
      const { card, before } = await openList(page)
      const body = card.locator('.tile-body-inner')
      const table = card.getByRole('region', { name: 'Satellite list' })
      const last = card.getByTestId('sat-table').locator('tbody tr').last()
      const header = card.getByTestId('sat-table').locator('thead th').first()

      // Bounded: no card changed page, the body is a named, focusable region.
      expect(await pagesOf(page)).toEqual(before)
      await expect(card.getByRole('region', { name: 'Satellites, more to scroll' })).toHaveAttribute('tabindex', '0')
      expect(await page.evaluate(() => window.scrollY)).toBe(0)

      // Touch: drag up in the body, then in the table, until the last row shows.
      const box = (await body.boundingBox())!
      for (let i = 0; i < 10 && !(await shown(last)); i++) {
        const t = (await table.boundingBox())!
        const inTable = t.y + t.height / 2 < box.y + box.height && t.y + t.height / 2 > box.y
        const y = inTable ? Math.min(t.y + t.height / 2, box.y + box.height - 20) : box.y + box.height * 0.7
        await swipe(page, { x: box.x + box.width / 2, y, dy: -Math.min(240, box.height * 0.6) })
        await page.waitForTimeout(150)
      }
      expect(await shown(last)).toBe(true)
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
      // The column headings stay in view over the scrolled rows.
      expect(await shown(header)).toBe(true)

      // Keyboard: back to the top, then End in the body and in the table.
      await body.evaluate((el) => (el.scrollTop = 0))
      await table.evaluate((el) => (el.scrollTop = 0))
      expect(await shown(last)).toBe(false)
      await body.focus()
      await page.keyboard.press('End')
      for (let i = 0; i < 4 && !(await table.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
      await expect(table).toBeFocused()
      await page.keyboard.press('PageDown')
      await page.keyboard.press('End')
      await expect.poll(() => shown(last)).toBe(true)
      expect(await page.evaluate(() => window.scrollY)).toBe(0)

      // A sideways swipe on the card still turns the page.
      const pager = page.getByTestId('pager')
      const left = await pager.evaluate((el) => el.scrollLeft)
      const pb = (await pager.boundingBox())!
      const dir = left > 0 ? 1 : -1
      await swipe(page, { x: pb.x + pb.width * (dir > 0 ? 0.2 : 0.8), y: box.y + box.height / 2, dx: dir * pb.width * 0.6 })
      if ((await pagesOf(page)).length > 1)
        await expect.poll(() => pager.evaluate((el) => el.scrollLeft)).not.toBe(left)
      expect(await pagesOf(page)).toEqual(before)

      // A pull at the top of the page, outside any scrolled body, reaches the browser.
      const top = (await page.locator('.dash-toolbar').boundingBox())!
      await pullReachesTheBrowser(page, top.x + 10, top.y + top.height / 2)
    })

    test('every card on screen shows all of itself or scrolls to it', { annotation: issue(459) }, async ({ page }) => {
      const hold = await holdableData(page)
      await page.addInitScript(offerSky, SKY)
      await page.goto(TARGETS.sim + '/')
      await expect(page.locator('.pager-page [data-card="satellites"] .card')).toHaveCount(1, { timeout: 30_000 })
      // The Now card grows when a call starts and shrinks when it ends (#678).
      await hold()
      const cards = (await pagesOf(page)).flat()
      // Open every folded card (System health's "All OK" line on a tablet).
      for (const id of cards) {
        await turnTo(page, id)
        const tile = page.locator(`[data-card="${id}"] .tile`)
        if ((await tile.getAttribute('data-collapsed')) !== null) await tile.locator('.tile-toggle').click()
      }
      const before = await pagesOf(page)
      for (const id of cards) {
        await turnTo(page, id)
        const body = page.locator(`[data-card="${id}"] .tile-body-inner`)
        await body.evaluate((el) => (el.scrollTop = el.scrollHeight))
        // The end of what the body holds comes into view.
        const end = body.locator(':scope > *').last()
        await expect.poll(() => shown(end, true), { message: id }).toBe(true)
        if (await body.evaluate((el) => el.scrollHeight > el.clientHeight + 1))
          await expect(body).toHaveAttribute('tabindex', '0')
        else await expect(body).not.toHaveAttribute('tabindex')
      }
      expect(await pagesOf(page)).toEqual(before)
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
    })

    for (const colorScheme of ['light', 'dark'] as const) {
      test.describe(colorScheme, () => {
        test.use({ colorScheme })
        test('strict axe with the Satellite list open', { annotation: issue(459) }, async ({ page }) => {
          await openList(page)
          await axe(page)
        })
      })
    }
  })
}
