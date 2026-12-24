// The Settings review bar on a phone (#349, UI criteria 2): Discard and
// Review side by side from 360 px, stacked when they don't fit (320 px,
// larger text), above the tab bar, and never over the field with focus.
// Nothing is applied: the draft lives in the page, so the sim instance is
// unchanged.
import { expect, test, type Locator, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

test.use({ hasTouch: true })

async function box(l: Locator) {
  const b = await l.boundingBox()
  expect(b).not.toBeNull()
  return b!
}

/** Station, with one change in the draft so the bar shows. */
async function withChange(page: Page, width: number, textPercent = 100) {
  await page.setViewportSize({ width, height: 740 })
  await page.goto(`${TARGETS.sim}/settings/station`)
  // Larger text, as the browser's text size setting gives it. Set through the
  // CSSOM: the hotspot's CSP (style-src 'self') refuses an inline <style>.
  if (textPercent !== 100) await page.evaluate((p) => (document.documentElement.style.fontSize = `${p}%`), textPercent)
  const description = page.getByRole('textbox', { name: 'Description' })
  await description.fill(`${await description.inputValue()} (test)`)
  await description.blur()
  const bar = page.getByTestId('config-bar')
  await expect(bar).toContainText('1 change')
  return {
    bar,
    discard: bar.getByRole('button', { name: 'Discard changes' }),
    review: bar.getByRole('button', { name: 'Review and apply' }),
  }
}

/** Neither label is cut off: a label too long for its button wraps. */
async function notClipped(buttons: Locator[]) {
  for (const b of buttons) expect(await b.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true)
}

test('360 px: one row of two half-width buttons, above the tab bar', { annotation: issue(349) }, async ({ page }) => {
  const { bar, discard, review } = await withChange(page, 360)
  const [b, d, r, tabs] = await Promise.all([box(bar), box(discard), box(review), box(page.locator('.sidebar'))])
  test.info().annotations.push({ type: 'bar height at 360 px', description: `${Math.round(b.height)} px` })
  // One row: Discard on the left, Review on the right, the same width.
  expect(Math.abs(d.y - r.y)).toBeLessThan(1)
  expect(d.x).toBeLessThan(r.x)
  expect(Math.abs(d.width - r.width)).toBeLessThan(1)
  expect(r.x - (d.x + d.width)).toBeGreaterThanOrEqual(8)
  for (const btn of [d, r]) expect(btn.height).toBeGreaterThanOrEqual(44)
  await notClipped([discard, review])
  // Above the fixed tab bar, never behind it.
  expect(b.y + b.height).toBeLessThanOrEqual(tabs.y)

  // A field near the foot of the page that takes focus scrolls clear of the bar.
  const fields = page.locator('.cfg-form :is(input, select, textarea):visible')
  const last = fields.last()
  await last.focus()
  const [f, b2] = await Promise.all([box(last), box(bar)])
  expect(f.y + f.height).toBeLessThanOrEqual(b2.y)
})

test('320 px: stacked full width, Discard on top', { annotation: issue(349) }, async ({ page }) => {
  const { bar, discard, review } = await withChange(page, 320)
  const [b, d, r] = await Promise.all([box(bar), box(discard), box(review)])
  expect(d.y + d.height + 8).toBeLessThanOrEqual(r.y + 0.5)
  expect(Math.abs(d.x - r.x)).toBeLessThan(1)
  expect(Math.abs(d.width - r.width)).toBeLessThan(1)
  expect(d.width).toBeGreaterThan(b.width * 0.8)
  await notClipped([discard, review])
  // Tab order follows what is seen: Discard, then Review.
  await discard.focus()
  await page.keyboard.press('Tab')
  await expect(review).toBeFocused()
})

test('200 % text: stacked, nothing cut off, and the field being edited stays in view', { annotation: issue(349) }, async ({ page }) => {
  for (const width of [320, 360]) {
    const { bar, discard, review } = await withChange(page, width, 200)
    const [b, d, r] = await Promise.all([box(bar), box(discard), box(review)])
    expect(d.y + d.height).toBeLessThanOrEqual(r.y)
    expect(b.x + b.width).toBeLessThanOrEqual(width)
    await notClipped([discard, review])
    // The bar would cover most of the screen: it waits at the foot of the
    // page instead of over the field.
    await expect(bar).toHaveAttribute('data-unstuck', '')
    const description = page.getByRole('textbox', { name: 'Description' })
    await description.focus()
    const [f, b2] = await Promise.all([box(description), box(bar)])
    expect(f.y + f.height).toBeLessThanOrEqual(b2.y)
  }
})

test('600 px: the bar is unchanged, buttons at their own width', { annotation: issue(349) }, async ({ page }) => {
  const { bar, discard, review } = await withChange(page, 600)
  const [b, d, r] = await Promise.all([box(bar), box(discard), box(review)])
  expect(Math.abs(d.y - r.y)).toBeLessThan(1)
  for (const btn of [d, r]) expect(btn.width).toBeLessThan(b.width / 2)
  await expect(bar).not.toHaveAttribute('data-unstuck')
})
