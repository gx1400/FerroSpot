// The phone and tablet dashboard by height (decisions 76, 79): with every card
// on (the Satellites card offered too), the pager is one screen tall, packs
// each page with as many cards as fit, in order, and still swipes; the
// Satellites card is the last page. A tall, wide viewport (a phone browser's
// desktop mode) gets the grid instead of pages.
import { expect, test, type Page } from '@playwright/test'
import { WIRE } from '../src/gps/fixture.ts'
import { resetLayout } from './auth.ts'
import { holdableData } from './lib/browser.ts'
import { issue, TARGETS } from './targets.ts'

/** Runs in the page before the app: the stream's snapshot offers the
 * Satellites card (`[gps] sky_card`), and later `gps` events are dropped. */
function offerSky(gps: typeof WIRE) {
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

/** A finger dragging from (x, y) by dx px (real touch input through CDP). */
async function swipe(page: Page, x: number, y: number, dx: number) {
  const cdp = await page.context().newCDPSession(page)
  const steps = 10
  const at = (i: number) => [{ x: x + (dx * i) / steps, y }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
  for (let i = 1; i <= steps; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i) })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

/** Each page's cards, and whether the next page's first card would have fit
 * in the room left at the foot of the page's last column. */
const pagesModel = (page: Page) =>
  page.evaluate(() => {
    const pages = [...document.querySelectorAll<HTMLElement>('.pager-page')]
    return pages.map((p, i) => {
      const box = p.getBoundingClientRect()
      const slots = [...p.querySelectorAll<HTMLElement>(':scope > [data-card]')]
      const lefts = [...new Set(slots.map((s) => Math.round(s.getBoundingClientRect().left)))]
      const last = slots.filter((s) => Math.round(s.getBoundingClientRect().left) === Math.max(...lefts))
      const foot = Math.max(...last.map((s) => s.getBoundingClientRect().bottom))
      const next = pages[i + 1]?.querySelector<HTMLElement>(':scope > [data-card]')
      const gap = parseFloat(getComputedStyle(p).rowGap) || 0
      return {
        cards: slots.map((s) => s.dataset.card!),
        columns: lefts.length,
        nextWouldFit: next ? foot + gap + next.getBoundingClientRect().height <= box.bottom - 1 : false,
      }
    })
  })

const PAGED = [
  { name: 'phone 390x844', viewport: { width: 390, height: 844 }, columns: 1, cards: 6 },
  { name: 'phone 360x640', viewport: { width: 360, height: 640 }, columns: 1, cards: 6 },
  { name: 'tablet 768x1024', viewport: { width: 768, height: 1024 }, columns: 2, cards: 8 },
] as const

for (const d of PAGED) {
  test.describe(`${d.name}: pages by height`, () => {
    test.use({ viewport: d.viewport, hasTouch: true, isMobile: true })

    test('one screen tall, pages packed in order, Satellites reachable by swiping', { annotation: issue(375) }, async ({ page }) => {
      await page.addInitScript(offerSky, WIRE)
      await page.goto(TARGETS.sim + '/')
      const pager = page.getByTestId('pager')
      await expect(pager).toBeVisible()
      await expect(page.locator('.pager-page [data-card="satellites"] .card')).toHaveCount(1, { timeout: 30_000 })
      await expect(page.locator('.pager[data-packed]')).toHaveCount(1)

      // One screen: the document doesn't scroll, and the toolbar and the
      // page nav are on the first screen, above the tab bar.
      const fit = await page.evaluate(() => {
        const doc = document.scrollingElement!
        const r = (s: string) => document.querySelector(s)?.getBoundingClientRect()
        const tabs = r('.sidebar')!
        const foot = tabs.top > innerHeight / 2 ? tabs.top : innerHeight
        return {
          scroll: doc.scrollHeight <= innerHeight + 1,
          toolbar: r('.dash-toolbar')!.bottom <= foot,
          nav: (r('.pager-nav') ?? r('.pager-track'))!.bottom <= foot + 0.5,
        }
      })
      expect(fit).toEqual({ scroll: true, toolbar: true, nav: true })

      // Packed: every card once, in layout order, Satellites last; each page
      // but the last is full (the next card wouldn't fit) and uses all its columns.
      const model = await pagesModel(page)
      const cards = model.flatMap((p) => p.cards)
      expect(cards).toHaveLength(d.cards)
      expect(cards.at(-1)).toBe('satellites')
      for (const p of model.slice(0, -1)) {
        expect(p.nextWouldFit, `page ${p.cards.join(', ')}`).toBe(false)
        if (d.columns === 2) expect(p.columns).toBe(2)
      }
      if (model.length === 1) await expect(page.locator('.pager-nav')).toHaveCount(0)

      // Swipe on to the last page: each swipe turns a page, the Satellites
      // card comes on screen, and the document never moves. (Live data can
      // repack the pages meanwhile, so swipe until it shows. A repack during
      // a swipe can take away the page it was turning to, or the page under
      // the finger; then look again and swipe on.)
      const box = (await pager.boundingBox())!
      const skyShown = async () => {
        const sky = (await page.locator('[data-card="satellites"]').boundingBox())!
        return sky.x >= box.x - 1 && sky.x + sky.width <= box.x + box.width + 1
      }
      const packing = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('.pager-page')]
            .map((p) => [...p.querySelectorAll<HTMLElement>(':scope > [data-card]')].map((s) => s.dataset.card).join(','))
            .join(' | '),
        )
      for (let i = 0; i < 8 && !(await skyShown()); i++) {
        const before = await pager.evaluate((el) => el.scrollLeft)
        const was = await packing()
        await swipe(page, box.x + box.width * 0.8, box.y + box.height / 2, -box.width * 0.6)
        await expect
          .poll(async () => (await pager.evaluate((el) => el.scrollLeft)) > before + box.width / 2 || (await packing()) !== was)
          .toBe(true)
        await expect.poll(() => pager.evaluate((el) => el.scrollLeft % el.clientWidth)).toBeLessThan(2)
      }
      expect(await skyShown()).toBe(true)
      expect(await page.evaluate(() => window.scrollY)).toBe(0)
      expect(await page.evaluate(() => document.scrollingElement!.scrollHeight <= innerHeight + 1)).toBe(true)
    })
  })
}

// Satellites is a layout card on the pager too (#296 part B): hidden and
// added back from Add card, from the keyboard, it returns to the last page.
test.describe('phone 390x844: Satellites in the layout', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test.afterEach(({ request }) => resetLayout(request, TARGETS.sim))

  test('hides and adds back the Satellites card from the keyboard', { annotation: issue(296) }, async ({ page }) => {
    await page.addInitScript(offerSky, WIRE)
    await page.goto(TARGETS.sim + '/')
    await expect(page.locator('.pager-page [data-card="satellites"] .card')).toHaveCount(1, { timeout: 30_000 })
    await page.getByRole('button', { name: 'Edit layout' }).focus()
    await page.keyboard.press('Enter')
    // Offered: nothing is said to be unavailable.
    await expect(page.getByTestId('cards-unavailable')).toHaveCount(0)
    // Its edit controls are on its own page, which is out of reach (inert)
    // until it is turned to: the arrow keys on the page tabs.
    const tabs = page.getByRole('tablist', { name: 'Dashboard pages' })
    const skyTab = tabs.getByRole('tab', { name: /: Satellites$/ })
    await tabs.getByRole('tab', { selected: true }).focus()
    for (let i = 0; i < 8 && (await skyTab.getAttribute('aria-selected')) !== 'true'; i++) await page.keyboard.press('ArrowRight')
    await expect(skyTab).toHaveAttribute('aria-selected', 'true')
    await expect(skyTab).toBeFocused()
    await page.getByRole('button', { name: 'Hide Satellites' }).focus()
    await expect(page.getByRole('button', { name: 'Hide Satellites' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-card="satellites"]')).toHaveCount(0)
    await page.getByRole('group', { name: 'Add card' }).getByRole('button', { name: 'Show Satellites' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('.dash-toolbar [role="status"]')).toHaveText('Satellites added to the dashboard')
    const last = page.locator('.pager-page').last().locator('[data-card]')
    await expect(last.last()).toHaveAttribute('data-card', 'satellites')
  })

  // #842 part A: a size change packs the edit preview as Done will, pulling
  // cards back onto earlier pages; the resized card keeps focus on its page.
  test('the edit preview after a size change shows the pages Done gives', { annotation: issue(842) }, async ({ page }) => {
    const hold = await holdableData(page)
    await page.addInitScript(offerSky, WIRE)
    await page.goto(TARGETS.sim + '/')
    await expect(page.locator('.pager-page [data-card="satellites"] .card')).toHaveCount(1, { timeout: 30_000 })
    await expect(page.locator('.pager[data-packed]')).toHaveCount(1)
    // The preview and Done measure the cards one after the other (#890): a
    // call in between would change their heights.
    await hold()
    const cards = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.pager-page')].map((p) =>
          [...p.querySelectorAll<HTMLElement>(':scope > [data-card]')].map((s) => s.dataset.card!),
        ),
      )
    const tabs = page.getByRole('tablist', { name: 'Dashboard pages' }).getByRole('tab')
    const shown = () => tabs.evaluateAll((ts) => ts.findIndex((t) => t.getAttribute('aria-selected') === 'true'))
    // Turn to the page holding `id` (the others are inert), a page at a time
    // with the arrow keys on the page tabs.
    const turnTo = async (id: string) => {
      for (let i = 0; i < 8 && (await tabs.count()) > 0; i++) {
        const want = (await cards()).findIndex((pg) => pg.includes(id))
        const at = await shown()
        if (want === at) return
        await tabs.nth(at).focus()
        await page.keyboard.press(want > at ? 'ArrowRight' : 'ArrowLeft')
        await expect(tabs.nth(at + (want > at ? 1 : -1))).toHaveAttribute('aria-selected', 'true')
      }
    }
    await page.getByRole('button', { name: 'Edit layout' }).click()
    const before = (await cards()).length
    for (const id of ['activity', 'now', 'radio', 'satellites']) {
      await turnTo(id)
      // From the keyboard: a click's scroll into view re-snaps the track to
      // the page before, which turns this one inert under the pointer.
      const radio = page.getByTestId(`size-${id}`).getByRole('radio', { name: 'Compact' })
      await radio.focus()
      await page.keyboard.press('Space')
      await expect(radio).toBeChecked()
      // Line 2: the size control keeps focus, and its page is the one shown.
      await expect(radio).toBeFocused()
      if ((await tabs.count()) > 0) expect(await shown()).toBe((await cards()).findIndex((pg) => pg.includes(id)))
    }
    // Line 1: the cards pulled back (at most 3 pages at 390x844, fs-ux's
    // check; the simulator's cards may fit in fewer), and the pages Done gives.
    const preview = await cards()
    expect(preview.length).toBeLessThan(before)
    expect(preview.length).toBeLessThanOrEqual(3)
    await page.locator('.dash-toolbar').getByRole('button', { name: 'Done', exact: true }).click()
    await expect(page.locator('.pager[data-packed]')).toHaveCount(1)
    await expect.poll(cards).toEqual(preview)

    // Line 3: a move arrow keeps the stored pages: no repack.
    await page.getByRole('button', { name: 'Edit layout' }).click()
    await turnTo('now')
    await page.getByRole('button', { name: 'Move Now to the next page' }).click()
    const moved = await cards()
    expect(moved[1]?.[0]).toBe('now')
    expect(moved).not.toEqual(preview)
  })
})

for (const d of [
  { name: 'desktop mode 980x2000', viewport: { width: 980, height: 2000 }, touch: true },
  { name: 'landscape 1024x768', viewport: { width: 1024, height: 768 }, touch: true },
] as const) {
  test.describe(`${d.name}: the grid`, () => {
    test.use({ viewport: d.viewport, hasTouch: d.touch })

    test('shows the grid with every card, no pages', { annotation: issue(375) }, async ({ page }) => {
      await page.addInitScript(offerSky, WIRE)
      await page.goto(TARGETS.sim + '/')
      await expect(page.locator('.dashboard[data-device="desktop"] .grid')).toBeVisible()
      await expect(page.getByTestId('pager')).toHaveCount(0)
      await expect(page.getByRole('region', { name: 'Satellites' })).toBeVisible({ timeout: 30_000 })
      // The seven layout cards and Satellites.
      await expect(page.locator('.grid > [data-card]')).toHaveCount(8)
    })
  })
}
