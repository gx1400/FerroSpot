// What is pressed looks pressed, and what isn't a control doesn't look like
// one (#130, UI criteria lines 32 to 38): the phone tab bar marks the current
// tab with a bar on its top edge, call rows and pressable pills take the
// hover background while they are held down (on touch too), and a pill that
// only states a fact has the default cursor and no Tab stop.
import { expect, test, type Locator, type Page } from '@playwright/test'
import { resetLayout } from './auth.ts'
import { issue, TARGETS } from './targets.ts'

/** The colour `var(--name)` paints here. */
const token = (page: Page, name: string) =>
  page.evaluate((n) => {
    const probe = document.body.appendChild(document.createElement('i'))
    probe.style.background = `var(${n})`
    const colour = getComputedStyle(probe).backgroundColor
    probe.remove()
    return colour
  }, name)

const background = (el: Locator) => el.evaluate((e) => getComputedStyle(e).backgroundColor)

/** Whether the element last read by `pressedBackground` had an outline in its text colour. */
let outlined = false

/** `painted`'s background while the pointer is held down on `target`. The
 * pointer lets go away from the control, so nothing is clicked. */
async function pressedBackground(page: Page, target: Locator, painted: Locator = target): Promise<string> {
  await target.scrollIntoViewIfNeeded()
  const b = (await target.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  const colour = await background(painted)
  // A pressed pill is outlined in its own text colour.
  outlined = await painted.evaluate((e) => getComputedStyle(e).borderTopColor === getComputedStyle(e).color)
  await page.mouse.move(b.x + b.width / 2, b.y + b.height + 200)
  await page.mouse.up()
  return colour
}

test.describe('phone 390x844', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the current tab has a 2 px accent bar on its top edge, and the tab bar keeps its height', { annotation: issue(130) }, async ({ page }) => {
    await page.goto(`${TARGETS.sim}/activity`)
    await expect(page.locator('.site-nav [aria-current="page"]')).toHaveCount(1)
    const tabs = await page.locator('.site-nav a, .site-nav .nav-button').evaluateAll((els) =>
      els.map((el) => {
        const mark = getComputedStyle(el, '::before')
        return {
          current: el.getAttribute('aria-current') === 'page',
          drawn: mark.content !== 'none',
          width: parseFloat(mark.width),
          top: mark.top,
          edge: `${mark.borderTopWidth} ${mark.borderTopStyle} ${mark.borderTopColor}`,
          motion: `${mark.transitionDuration} ${mark.animationName}`,
        }
      }),
    )
    expect(tabs).toHaveLength(5)
    const current = tabs.filter((t) => t.current)
    expect(current).toHaveLength(1)
    expect(current[0]).toEqual({
      current: true,
      drawn: true,
      width: 24,
      top: '0px',
      edge: `2px solid ${await token(page, '--accent')}`,
      motion: '0s none',
    })
    // The other tabs have none.
    expect(tabs.filter((t) => !t.current).map((t) => t.drawn)).toEqual([false, false, false, false])

    // The bar is as tall as before: `--tabbar-h` (no safe-area inset here).
    const heights = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('i'))
      probe.style.cssText = 'display: block; height: var(--tabbar-h)'
      const want = probe.getBoundingClientRect().height
      probe.remove()
      return { want, bar: document.querySelector('.sidebar')!.getBoundingClientRect().height }
    })
    expect(heights.bar).toBe(heights.want)
  })

  test('a call row on the Activity page and the health pill show the hover background while pressed', { annotation: issue(130) }, async ({ page }) => {
    await page.goto(`${TARGETS.sim}/activity`)
    const hover = await token(page, '--hover')
    // Not the call on air: its tint stays while it is pressed.
    const row = page.locator('.activity-list li:not([data-active]) .arow').first()
    await expect(row).toBeVisible()
    expect(await background(row)).not.toBe(hover)
    expect(await pressedBackground(page, row)).toBe(hover)
    expect(await background(row)).not.toBe(hover)

    const health = page.locator('.sb-health')
    const pill = health.locator('.pill').first()
    await expect(pill).toBeVisible()
    expect(await background(pill)).not.toBe(hover)
    expect(await pressedBackground(page, health, pill)).toBe(hover)
  })
})

test.describe('touch screen with the grid, 1280x800', () => {
  // No hover here, so the background can only come from the pressed state.
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: true })

  test('a call row on the dashboard and a status bar pill show the hover background while pressed', { annotation: issue(130) }, async ({ page }) => {
    await page.goto(`${TARGETS.sim}/`)
    const hover = await token(page, '--hover')
    const row = page.locator('.calls li:not([data-active]) .call-row').first()
    await expect(row).toBeVisible()
    expect(await background(row)).not.toBe(hover)
    expect(await pressedBackground(page, row)).toBe(hover)

    // A neutral pill (host, frequency): its fill is all but the hover
    // colour, so the outline is what shows.
    const button = page.locator('.status-bar .sb-pill-button').first()
    const pill = button.locator('.pill:visible').first()
    await expect(pill).toBeVisible()
    expect(await pill.evaluate((e) => getComputedStyle(e).borderTopColor === getComputedStyle(e).color)).toBe(false)
    expect(await pressedBackground(page, button, pill)).toBe(hover)
    expect(outlined).toBe(true)
  })
})

test.describe('desktop 1280x800', () => {
  test.use({ viewport: { width: 1280, height: 800 } })
  // Folds follow the account (#296): start from the defaults and leave them.
  test.beforeEach(({ request }) => resetLayout(request, TARGETS.sim))
  test.afterEach(({ request }) => resetLayout(request, TARGETS.sim))

  test('a static pill has the default cursor and no Tab stop; a pill in a control has the control\'s cursor', { annotation: issue(130) }, async ({ page }) => {
    await page.goto(`${TARGETS.sim}/`)
    await expect(page.getByRole('region', { name: 'Modes' }).first()).toBeVisible()
    const pills = await page.locator('.badge, .pill').evaluateAll((els) =>
      els
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => ({
          text: el.textContent,
          control: el.closest('button, a, .tile-summary') !== null,
          bar: el.closest('.status-bar') !== null,
          cursor: getComputedStyle(el).cursor,
          stop: (el as HTMLElement).tabIndex >= 0,
        })),
    )
    const fixed = pills.filter((p) => !p.control)
    // Card rows: Modes, Networks, Services and the rest.
    expect(fixed.length).toBeGreaterThan(3)
    expect(fixed.filter((p) => p.cursor !== 'default' || p.stop)).toEqual([])
    const pressable = pills.filter((p) => p.control && p.bar)
    expect(pressable.length).toBeGreaterThan(1)
    expect(pressable.filter((p) => p.cursor !== 'pointer')).toEqual([])
  })

  test('a folded card\'s summary pills keep the pointer cursor and show the pressed state', { annotation: issue(130) }, async ({ page }) => {
    await page.goto(`${TARGETS.sim}/`)
    const card = page.getByRole('region', { name: 'Modes' }).first()
    const toggle = card.getByRole('button', { name: 'Modes details' })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const pill = card.locator('.tile-summary .pill').first()
    await expect(pill).toBeVisible()
    expect(await pill.evaluate((el) => getComputedStyle(el).cursor)).toBe('pointer')
    expect(await pressedBackground(page, pill)).toBe(await token(page, '--hover'))
    // A tap on the pills opens the card.
    await pill.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })
})
