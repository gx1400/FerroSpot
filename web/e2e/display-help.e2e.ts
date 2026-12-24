// Display settings, help on demand (#572): an (i) opened from the keyboard,
// Esc closing only the tip, an open tip's axe pass in both themes, and the
// sheet's height on a phone. Nothing is changed: only the sheet is opened.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
const TIP = /^Hidden from the dashboard's Activity card/
/** The sheet's scroll height on a 390 × 844 phone on main before #572
 * (bd573714, the demo build in this Playwright image). Moving the hints
 * makes it 18 % shorter (2096 px); UI criterion 5's 25 % waits on the
 * Language picker (see the PR). The guard leaves about 76 px: a new
 * setting may use them up, and then this baseline is re-measured on main
 * (with the setting) rather than the margin loosened. */
const MAIN_PHONE_HEIGHT = 2556
const SHORTER = 0.15

async function openSheet(page: Page) {
  await page.goto(TARGETS.sim)
  // On a phone the sidebar is hidden; the status sheet has the button.
  if (page.viewportSize()!.width < 600) await page.getByTestId('health-pill').click()
  await page.getByRole('button', { name: 'Display settings' }).locator('visible=true').first().click()
  const sheet = page.getByRole('dialog', { name: 'Display settings' })
  await expect(sheet).toBeVisible()
  return sheet
}

test('an (i) opens from the keyboard; Esc closes the tip, then the sheet', { annotation: issue(572) }, async ({ page }) => {
  const sheet = await openSheet(page)
  const button = sheet.getByRole('button', { name: 'About Short key-ups (kerchunks)' })
  await button.focus()
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Enter')
  await expect(sheet.getByText(TIP)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet.getByText(TIP)).toHaveCount(0)
  await expect(sheet).toBeVisible()
  await expect(button).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
})

for (const scheme of ['light', 'dark'] as const) {
  test(`an open tip in the sheet has no axe findings (${scheme})`, { annotation: issue(572) }, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    const sheet = await openSheet(page)
    await sheet.getByRole('button', { name: 'About Short key-ups (kerchunks)' }).click()
    await expect(sheet.getByText(TIP)).toBeVisible()
    const { violations } = await new AxeBuilder({ page })
      .options({ rules: { 'target-size': { enabled: true } } })
      .withTags(WCAG)
      .include('.sheet')
      .analyze()
    expect(violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  })
}

// WCAG 1.4.13: a tip opens against the row that holds its (i), so nothing
// lies between them (decision 54).
async function everyTipTouchesItsButton(page: Page, mobile: boolean) {
  const sheet = await openSheet(page)
  const buttons = sheet.getByRole('button', { name: /^About / })
  const count = await buttons.count()
  expect(count).toBeGreaterThanOrEqual(6)
  const tip = sheet.locator('.toggletip-tip')
  for (let i = 0; i < count; i++) {
    const button = buttons.nth(i)
    const name = await button.getAttribute('aria-label')
    if (mobile) await button.tap()
    else await button.click()
    await expect(tip, `${name}`).toBeVisible()
    const [t, b] = [(await tip.boundingBox())!, (await button.boundingBox())!]
    const gap = Math.max(0, b.y - (t.y + t.height), t.y - (b.y + b.height))
    expect(gap, `${name}: tip to (i)`).toBeLessThanOrEqual(2)
    // Straight above or below the (i), so the pointer can go straight there.
    expect(t.x, `${name}: tip's left edge`).toBeLessThanOrEqual(b.x + b.width / 2)
    expect(t.x + t.width, `${name}: tip's right edge`).toBeGreaterThanOrEqual(b.x + b.width / 2)
    await page.keyboard.press('Escape')
    await expect(tip).toHaveCount(0)
  }
}

test('every tip in the sheet touches its (i)', { annotation: issue(572) }, async ({ page }) => {
  await everyTipTouchesItsButton(page, false)
})

test('a hover-opened tip stays open while the pointer moves onto it', { annotation: issue(572) }, async ({ page }) => {
  const sheet = await openSheet(page)
  const button = sheet.getByRole('button', { name: 'About Open on problems' })
  await button.scrollIntoViewIfNeeded()
  await button.hover()
  const tip = sheet.locator('.toggletip-tip')
  await expect(tip).toBeVisible()
  const [t, b] = [(await tip.boundingBox())!, (await button.boundingBox())!]
  await page.mouse.move(b.x + b.width / 2, t.y + t.height - 10, { steps: 15 })
  await page.waitForTimeout(400)
  await expect(tip).toBeVisible()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('every tip in the sheet touches its (i)', { annotation: issue(572) }, async ({ page }) => {
    await everyTipTouchesItsButton(page, true)
  })

  test('the sheet is shorter than before, and the first tip shows whole', { annotation: issue(572) }, async ({ page }) => {
    const sheet = await openSheet(page)
    const body = sheet.locator('.sheet-body')
    const height = await body.evaluate((el) => el.scrollHeight)
    test.info().annotations.push({ type: 'sheet scroll height', description: `${height} px (main: ${MAIN_PHONE_HEIGHT} px)` })
    expect(height).toBeLessThanOrEqual(MAIN_PHONE_HEIGHT * (1 - SHORTER))
    // The Language (i) is the first: its tip opens below its name, as wide
    // as the sheet (not its legend's text), and stays inside the sheet's
    // scroll area.
    await sheet.getByRole('button', { name: 'About Language' }).tap()
    const tip = sheet.locator('.toggletip-tip')
    await expect(tip).toBeVisible()
    const [t, b] = [(await tip.boundingBox())!, (await body.boundingBox())!]
    expect(t.width).toBeGreaterThanOrEqual(240)
    expect(t.y).toBeGreaterThanOrEqual(b.y)
    expect(t.y + t.height).toBeLessThanOrEqual(b.y + b.height)
    expect(t.x + t.width).toBeLessThanOrEqual(b.x + b.width)
  })
})
