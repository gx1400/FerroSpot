// The rusty duck easter egg (#334, docs/ux.md "Easter eggs"). Off under
// automation, so every other test sees the same pages; here the test hook
// (`window.__ferrospotDuck`) brings it in quickly.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { BUDGETS } from './budgets.ts'
import { AXE_GAPS } from './gaps.ts'
import { triage } from './lib/axe.ts'
import { animationsDone } from './lib/browser.ts'
import { unnamed } from './lib/names.ts'
import { issue, TARGETS } from './targets.ts'

const NAME = 'Rubber duck antenna. Quack!'
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

/** Count quacks (each resumes the shared context once) and the sounds they
 * start (headless Chromium plays to no device). */
function countQuacks(page: Page) {
  return page.addInitScript(() => {
    const w = window as unknown as { __quacks: number; __notes: number; AudioContext: typeof AudioContext }
    w.__quacks = 0
    w.__notes = 0
    const Real = w.AudioContext
    w.AudioContext = class extends Real {
      override resume() {
        w.__quacks++
        return super.resume()
      }
      // The recording plays from a buffer source; the synthesis, oscillators.
      override createBufferSource() {
        const o = super.createBufferSource()
        const start = o.start.bind(o)
        o.start = (when?: number) => {
          w.__notes++
          start(when)
        }
        return o
      }
    }
  })
}

/** Content (text, controls, landmarks) the duck's box overlaps. */
function overlaps(page: Page) {
  return page.evaluate(() => {
    const duck = document.querySelector('[data-testid="duck"]')!
    const d = duck.getBoundingClientRect()
    const sel = 'a, button, input, select, textarea, h1, h2, h3, p, li, img, svg, nav, aside, header, section, [role="status"]'
    return [...document.querySelectorAll(sel)]
      .filter((el) => !duck.contains(el))
      .filter((el) => {
        const r = el.getBoundingClientRect()
        const drawn = r.width > 0 && r.height > 0
        // Sections are boxes around content: only their drawn part counts,
        // which the other selectors cover; a section is checked when it has
        // a background (a card).
        if (el.tagName === 'SECTION' && getComputedStyle(el).backgroundColor.endsWith(', 0)')) return false
        return drawn && r.left < d.right && r.right > d.left && r.top < d.bottom && r.bottom > d.top
      })
      .map((el) => el.outerHTML.slice(0, 80))
  })
}

test.describe('rusty duck', { annotation: issue(334) }, () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test('stays away under automation unless forced', async ({ page }) => {
    await page.addInitScript(() => {
      ;(window as unknown as { __ferrospotDuck: object }).__ferrospotDuck = { timing: { first: 0 } }
    })
    await page.goto(`${TARGETS.sim}/about`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await page.waitForTimeout(5_000)
    await expect(page.getByTestId('duck')).toHaveCount(0)
  })

  test('?duck=now brings it in at once, and only then fetches the recorded quack (#369)', async ({ page }) => {
    const asked: string[] = []
    page.on('request', (r) => {
      if (/\/assets\/quack-[\w-]+\.mp3$/.test(r.url())) asked.push(r.url())
    })
    await page.goto(`${TARGETS.sim}/about?duck=now`)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    // Not with the page: the first load stays as it was.
    expect(asked).toEqual([])
    await expect(page.getByRole('button', { name: NAME })).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => asked.length).toBe(1)
  })

  test('appears in empty space, is accessible, leaves, and quacks when clicked', async ({ page }) => {
    await countQuacks(page)
    await page.addInitScript(() => {
      ;(window as unknown as { __ferrospotDuck: object }).__ferrospotDuck = {
        force: true,
        timing: { first: 500, show: [4_000, 4_000], gap: [1_000, 1_000] },
      }
    })
    await page.goto(`${TARGETS.sim}/about`)
    const duck = page.getByRole('button', { name: NAME })
    await expect(duck).toBeVisible({ timeout: 15_000 })

    // Inside main, over nothing, at least 24 px, last in main's DOM order.
    expect(await overlaps(page), 'content under the duck').toEqual([])
    const box = (await duck.boundingBox())!
    const main = (await page.locator('main').boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(24)
    expect(box.height).toBeGreaterThanOrEqual(24)
    // Sized for a wide window (#369): 2rem + 2.5vw, capped at 68 px.
    // (Its layout size: the arrival wiggle transforms the box.)
    expect(await duck.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight])).toEqual([68, 68])
    expect(box.x).toBeGreaterThanOrEqual(main.x)
    expect(box.y).toBeGreaterThanOrEqual(main.y)
    expect(box.x + box.width).toBeLessThanOrEqual(main.x + main.width)
    expect(box.y + box.height).toBeLessThanOrEqual(main.y + main.height)
    expect(await page.evaluate(() => document.querySelector('main')!.lastElementChild?.getAttribute('data-testid'))).toBe('duck')
    // It never takes focus, and the page doesn't move.
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).not.toBe('duck')
    expect(await page.evaluate(() => document.querySelector('main')!.scrollTop)).toBe(0)

    // Accessibility (decision 54): every axe rule at every impact, target size included.
    await animationsDone(page)
    const violations = (
      await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).withTags(WCAG).analyze()
    ).violations
    expect(triage(violations, BUDGETS.a11yFailImpacts, AXE_GAPS).fresh).toEqual([])
    expect(unnamed(await page.locator('body').ariaSnapshot()).map((m) => m.line)).toEqual([])

    // No sound unless clicked; it leaves by itself after its time.
    expect(await page.evaluate(() => (window as unknown as { __quacks: number }).__quacks)).toBe(0)
    await expect(duck).toHaveCount(0, { timeout: 10_000 })

    // The next visit: a click quacks once, shows its bubble while the quack
    // plays (at least 1.2 s), and the duck hops away after it (#372).
    await expect(duck).toBeVisible({ timeout: 15_000 })
    await duck.click()
    const bubble = page.getByTestId('duck-bubble')
    await expect(bubble).toBeVisible()
    await expect(bubble).toHaveText('Quack!')
    await page.waitForTimeout(900)
    await expect(bubble).toBeVisible()
    await expect(duck).toHaveCount(0, { timeout: 5_000 })
    expect(await page.evaluate(() => (window as unknown as { __quacks: number }).__quacks)).toBe(1)
    expect(await page.evaluate(() => (window as unknown as { __notes: number }).__notes)).toBeGreaterThan(0)
  })
})

/** Every decoded quack becomes `seconds` of silence, so the bubble, which
 * follows the sound's real length, stays while axe runs (#372). */
function longQuack(page: Page, seconds: number) {
  return page.addInitScript((s) => {
    AudioContext.prototype.decodeAudioData = function (this: AudioContext) {
      return Promise.resolve(this.createBuffer(1, Math.round(s * this.sampleRate), this.sampleRate))
    } as typeof AudioContext.prototype.decodeAudioData
  }, seconds)
}

/** The bubble's and the duck's boxes, the bubble's font size and colours,
 * and the controls or text it covers. */
function bubbleFacts(page: Page) {
  return page.evaluate(() => {
    const duck = document.querySelector<HTMLElement>('[data-testid="duck"]')!
    const b = document.querySelector<HTMLElement>('[data-testid="duck-bubble"]')!
    const r = b.getBoundingClientRect()
    const s = getComputedStyle(b)
    const controls = 'a, button, input, select, textarea, summary, label, [role="button"], [role="link"], [role="tab"], [role="switch"], [role="checkbox"], [tabindex]:not([tabindex="-1"])'
    const text = 'h1, h2, h3, p, li, img, svg, nav, aside, header'
    const under = (sel: string) =>
      [...document.querySelectorAll(sel)]
        .filter((el) => !duck.contains(el))
        .filter((el) => {
          const o = el.getBoundingClientRect()
          return o.width > 0 && o.height > 0 && o.left < r.right && o.right > r.left && o.top < r.bottom && o.bottom > r.top
        })
        .map((el) => el.outerHTML.slice(0, 80))
    return {
      side: b.dataset.side,
      box: { x: r.x, y: r.y, width: r.width, height: r.height },
      duck: duck.offsetWidth,
      font: parseFloat(s.fontSize),
      weight: s.fontWeight,
      lineHeight: parseFloat(s.lineHeight),
      family: s.fontFamily,
      bodyFamily: getComputedStyle(document.body).fontFamily,
      edge: s.borderTopColor,
      // Its text on one line and inside its padding (the tail overflows on purpose).
      lines: (() => {
        const range = document.createRange()
        range.selectNodeContents(b.firstChild!)
        const rects = [...range.getClientRects()].filter((x) => x.width > 0)
        const pad = parseFloat(s.paddingLeft) + parseFloat(s.paddingRight)
        return { count: rects.length, clipped: range.getBoundingClientRect().width > b.clientWidth - pad + 0.5 }
      })(),
      bg: s.backgroundColor,
      fg: s.color,
      hidden: b.getAttribute('aria-hidden'),
      pointer: s.pointerEvents,
      viewport: { width: innerWidth, height: innerHeight },
      scroll: { x: document.scrollingElement!.scrollWidth > innerWidth, main: document.querySelector('main')!.scrollTop },
      controls: under(controls),
      text: under(text),
    }
  })
}

const SIZES = [
  { name: 'desktop', viewport: { width: 1600, height: 900 }, path: '/about', duck: 68, font: 14 },
  { name: 'phone', viewport: { width: 393, height: 852 }, path: '/about', duck: 48, font: 12 },
] as const
// The UI's inverse pair (--fg fill, --surface text) and the duck's rust edge.
const COLOURS = {
  light: ['rgb(22, 26, 31)', 'rgb(255, 255, 255)', 'rgb(194, 87, 26)'],
  dark: ['rgb(232, 234, 237)', 'rgb(21, 24, 29)', 'rgb(200, 96, 42)'],
} as const

test.describe('the duck\'s speech bubble', { annotation: issue(372) }, () => {
  for (const size of SIZES) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`shows "Quack!" by the duck while it quacks, ${size.name}, ${scheme}`, async ({ page }) => {
        await page.setViewportSize(size.viewport)
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
        await longQuack(page, 6)
        await page.addInitScript(() => {
          ;(window as unknown as { __ferrospotDuck: object }).__ferrospotDuck = {
            force: true,
            timing: { first: 2_500, show: [60_000, 60_000], gap: [1_000, 1_000] },
          }
        })
        await page.goto(`${TARGETS.sim}${size.path}`)
        // The page drawn first, so nothing loads in under the duck later
        // (which sends it away, bubble and all).
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        await page.waitForLoadState('networkidle')
        const duck = page.getByRole('button', { name: NAME })
        await expect(duck).toBeVisible({ timeout: 30_000 })
        await duck.click()
        const shown = Date.now()
        const bubble = page.getByTestId('duck-bubble')
        await expect(bubble).toBeVisible()
        await expect(bubble).toHaveText('Quack!')

        const f = await bubbleFacts(page)
        // On the UI type scale like the pills: the body's family at 600,
        // --text-xs beside the phone duck, --text-sm beside the desktop one.
        expect(f.duck).toBe(size.duck)
        expect(f.font).toBe(size.font)
        expect(f.weight).toBe('600')
        expect(f.family).toBe(f.bodyFamily)
        expect(f.lineHeight).toBeCloseTo(1.5 * size.font, 0)
        // One line, not clipped, inside the viewport, nothing scrolls.
        expect(f.box.height).toBeLessThan(size.font * 3)
        expect(f.lines).toEqual({ count: 1, clipped: false })
        expect(f.box.x).toBeGreaterThanOrEqual(0)
        expect(f.box.y).toBeGreaterThanOrEqual(0)
        expect(f.box.x + f.box.width).toBeLessThanOrEqual(f.viewport.width)
        expect(f.box.y + f.box.height).toBeLessThanOrEqual(f.viewport.height)
        expect(f.scroll).toEqual({ x: false, main: 0 })
        // Never over a control; on a tablet or desktop over nothing at all.
        expect(f.controls, 'controls under the bubble').toEqual([])
        expect(['right', 'left', 'above']).toContain(f.side)
        if (size.name === 'desktop') expect(f.text, 'content under the bubble').toEqual([])
        // Theme colours; decorative.
        expect([f.bg, f.fg, f.edge]).toEqual(COLOURS[scheme])
        expect(f.hidden).toBe('true')
        expect(f.pointer).toBe('none')

        // Accessibility with the bubble shown (decision 54): every rule, every impact.
        const violations = (
          await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).withTags(WCAG).analyze()
        ).violations
        expect(triage(violations, BUDGETS.a11yFailImpacts, AXE_GAPS).fresh).toEqual([])
        expect(unnamed(await page.locator('body').ariaSnapshot()).map((m) => m.line)).toEqual([])
        await expect(bubble).toBeVisible()

        // Gone once the sound is over (6 s at a rate of 0.92-1.08, or now and
        // then the 2-3 quack series), and the duck with it.
        await expect(bubble).toHaveCount(0, { timeout: 25_000 })
        const lasted = Date.now() - shown
        expect(lasted).toBeGreaterThan(5_000)
        await expect(duck).toHaveCount(0, { timeout: 2_000 })
      })
    }
  }
})
