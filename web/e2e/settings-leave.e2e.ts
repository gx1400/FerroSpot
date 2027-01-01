// Leaving Settings with unsaved changes (#337 part 2, UI criteria 16 to 21):
// the dialog, its focus and axe in both themes, and the list's marks.
// Nothing is applied: the draft lives in the page.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { animationsDone } from './lib/browser.ts'
import { issue, TARGETS } from './targets.ts'

test.use({ hasTouch: true })

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

async function axeClean(page: Page) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await animationsDone(page)
    const { violations } = await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).withTags(WCAG).analyze()
    expect(violations.map((v) => `${colorScheme} ${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  }
  await page.emulateMedia({ colorScheme: null })
}

/** Callsign on Station and colour code on Modes: two pages with changes. */
async function twoPages(page: Page, width: number) {
  await page.setViewportSize({ width, height: 740 })
  await page.goto(`${TARGETS.sim}/settings/station`)
  const callsign = page.getByRole('textbox', { name: 'Callsign', exact: true })
  await callsign.fill('N0RC')
  await callsign.blur()
  const modes = page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: /^Modes/ })
  if (!(await modes.isVisible())) await page.locator('a.back-link').click()
  await modes.click()
  const cc = page.getByLabel('Colour code')
  await cc.fill('7')
  await cc.blur()
  await expect(page.getByTestId('config-bar').getByRole('button', { name: 'Review and apply' })).toBeEnabled()
}

test('360 px: leaving Settings asks, focus stays in the dialog and comes back', { annotation: issue(337) }, async ({ page }) => {
  await twoPages(page, 360)
  const activity = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Activity' })
  await activity.click()
  const dialog = page.getByRole('alertdialog', { name: 'Unsaved changes' })
  await expect(dialog).toHaveAccessibleDescription('2 changes on Station and Modes are not applied yet.')
  const buttons = dialog.getByRole('button')
  await expect(buttons).toHaveText(['Stay and review', 'Leave, keep the changes', 'Discard and leave'])
  await expect(buttons.first()).toBeFocused()
  // Tab goes round inside the dialog.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab')
  await expect(buttons.first()).toBeFocused()
  // 44 px on touch, labels never cut, nothing scrolls sideways.
  for (const b of await buttons.all()) {
    expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await b.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await axeClean(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(/\/settings\/modes$/)
  await expect(activity).toBeFocused()
  // Leave, keep the changes: the list still marks both pages on the way back.
  await activity.click()
  await dialog.getByRole('button', { name: 'Leave, keep the changes' }).click()
  await expect(page).toHaveURL(/\/activity$/)
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click()
  const list = page.getByRole('navigation', { name: 'Settings pages' })
  await expect(list.getByRole('link', { name: 'Station, 1 unsaved change' })).toBeVisible()
  await expect(list.getByRole('link', { name: 'Modes, 1 unsaved change' })).toBeVisible()
  // Tall enough for the whole list above the review bar: axe's target-size
  // counts the sliver of a row left under a sticky bar as a tiny target (its
  // sticky-layer quirk), and where that sliver falls moves with every page
  // the list gains (Account, #701).
  await page.setViewportSize({ width: 360, height: 1100 })
  await axeClean(page)
})

test('1280 px: the list marks pages with changes on a second line', { annotation: issue(337) }, async ({ page }) => {
  await twoPages(page, 1280)
  const list = page.getByRole('navigation', { name: 'Settings pages' })
  await expect(list.locator('.cfg-unsaved')).toHaveText([/1 unsaved change$/, /1 unsaved change$/])
  await expect(list.getByRole('link', { name: 'Modes, 1 unsaved change' })).toHaveAttribute('aria-current', 'page')
  await axeClean(page)
  // Discard and leave drops the draft.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Dashboard' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard and leave' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible()
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click()
  await expect(list.getByRole('link', { name: /^Station/ })).toBeVisible()
  await expect(list.locator('.cfg-unsaved')).toHaveCount(0)
})
