// The settings apply flow (#337 part 1, UI criteria 1 to 15): a wait for a
// call to end goes on with the review sheet closed, the bar and the sheet
// name the modes that go off the air, the sheet groups changes by page, and
// Discard offers Undo. Nothing is applied: the draft lives in the page, the
// call on air is this test's own (the preview's `busy`), and the waiting
// PUT never reaches the hotspot.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

test.use({ hasTouch: true })

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

/** axe on the bar, in both themes (decision 54). */
async function axeClean(page: Page, include = '.cfg-bar') {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    // Let the sheet finish sliding in and the theme's colours finish fading:
    // axe measures contrast on whatever is painted now.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
    const { violations } = await new AxeBuilder({ page })
      .options({ rules: { 'target-size': { enabled: true } } })
      .withTags(WCAG)
      .include(include)
      .analyze()
    expect(violations.map((v) => `${colorScheme} ${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  }
  await page.emulateMedia({ colorScheme: null })
}

/** Station with the callsign changed: MMDVM-Host and both gateways restart. */
async function withChange(page: Page, width: number) {
  await page.setViewportSize({ width, height: 740 })
  await page.goto(`${TARGETS.sim}/settings/station`)
  const callsign = page.getByRole('textbox', { name: 'Callsign', exact: true })
  await callsign.fill('N0RC')
  await callsign.blur()
  const bar = page.getByTestId('config-bar')
  await expect(bar.getByRole('button', { name: 'Review and apply' })).toBeEnabled()
  return { bar, callsign, status: bar.getByRole('status') }
}

/** #349 lines 2.1 to 2.5: 44 px tall, 8 px apart, in DOM order, never cut. */
async function barButtons(buttons: Locator[]) {
  const boxes = await Promise.all(buttons.map(async (b) => (await b.boundingBox())!))
  for (const b of boxes) expect(b.height).toBeGreaterThanOrEqual(44)
  for (const [i, b] of boxes.entries()) {
    const prev = boxes[i - 1]
    if (!prev) continue
    const beside = Math.abs(prev.y - b.y) < 1
    if (beside) expect(b.x - (prev.x + prev.width)).toBeGreaterThanOrEqual(8)
    else expect(b.y - (prev.y + prev.height)).toBeGreaterThanOrEqual(8)
  }
  for (const b of buttons) expect(await b.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true)
}

test('the bar names the modes cut from 600 px, and only counts on a phone', { annotation: issue(337) }, async ({ page }) => {
  const wide = await withChange(page, 1280)
  await expect(wide.status).toHaveText('1 change · DMR and YSF go off the air')
  const phone = await withChange(page, 360)
  await expect(phone.status).toHaveText('1 change')
})

test('the sheet says what goes off the air and groups the changes by page', { annotation: issue(337) }, async ({ page }) => {
  const { bar } = await withChange(page, 1280)
  await page.locator('.cfg-list a[href$="/settings/modes"]').click()
  const colour = page.getByLabel('Colour code')
  await colour.fill((await colour.inputValue()) === '3' ? '4' : '3')
  await colour.blur()
  await expect(bar.getByRole('status')).toHaveText('2 changes · DMR and YSF go off the air')
  await bar.getByRole('button', { name: 'Review and apply' }).click()
  const sheet = page.getByRole('dialog', { name: 'Review changes' })
  await expect(sheet.getByText(/^DMR and YSF go off the air for a few seconds while .+ restart\.$/)).toBeVisible()
  await expect(sheet.getByRole('heading', { level: 4 })).toHaveText([/^Station/, /^Modes/])
  await axeClean(page, '[data-testid="config-review"]')
  await sheet.getByRole('link', { name: 'Edit Station' }).click()
  await expect(sheet).toHaveCount(0)
  await expect(page).toHaveURL(/\/settings\/station$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Station' })).toBeFocused()
  await expect(bar.getByRole('status')).toHaveText('2 changes · DMR and YSF go off the air')
})

test('360 px: closing the sheet leaves the wait running, and the bar can stop it', { annotation: issue(337) }, async ({ page }) => {
  // A call on air on DMR, and a hotspot that holds the apply for it.
  await page.route('**/api/v1/config/preview', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), busy: ['DMR'] } })
  })
  const puts: string[] = []
  await page.route(/\/api\/v1\/config\?when=/, (route) => {
    puts.push(new URL(route.request().url()).search)
  })
  const { bar, status } = await withChange(page, 360)
  await bar.getByRole('button', { name: 'Review and apply' }).click()
  const sheet = page.getByRole('dialog', { name: 'Review changes' })
  await sheet.getByRole('button', { name: 'Apply when the call ends' }).click()
  await expect(sheet.getByText('You can close this. The wait continues in the bar.')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(status).toHaveText('Waiting for the call on DMR to end. Nothing is changed until then.')
  const stop = bar.getByRole('button', { name: 'Stop waiting' })
  const now = bar.getByRole('button', { name: 'Apply now instead' })
  await expect(bar.getByRole('button')).toHaveText(['Stop waiting', 'Apply now instead'])
  for (const b of [stop, now]) await expect(b).not.toHaveClass(/primary/)
  await expect(status).toBeFocused()
  await barButtons([stop, now])
  const [b, tabs] = await Promise.all([bar.boundingBox(), page.locator('.sidebar').boundingBox()])
  expect(b!.y + b!.height).toBeLessThanOrEqual(tabs!.y)
  await axeClean(page)
  // Only Stop waiting ends it; nothing was applied.
  await stop.click()
  await expect(status).toHaveText('1 change')
  expect(puts).toEqual(['?when=idle'])
})

test('360 px: Discard changes is one click, with Undo in the bar', { annotation: issue(337) }, async ({ page }) => {
  const { bar, callsign, status } = await withChange(page, 360)
  await bar.getByRole('button', { name: 'Discard changes' }).click()
  await expect(status).toHaveText('1 change discarded.')
  await expect(callsign).toHaveValue('N0CALL')
  const undo = bar.getByRole('button')
  await expect(undo).toHaveText('Undo')
  await expect(undo).toBeFocused()
  await barButtons([undo])
  await axeClean(page)
  await undo.click()
  await expect(callsign).toHaveValue('N0RC')
  await expect(bar.getByRole('button', { name: 'Discard changes' })).toBeFocused()
})
