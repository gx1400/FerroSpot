// Help on demand in Settings (#569): the (i) toggletip from the keyboard, by
// tap and on a phone, its axe pass in both themes and forced colours, and
// Display settings → Help text: Detailed showing the text instead. Nothing
// is applied: only the page is looked at.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
const TIP = 'Networks show this link with your station, for example your QRZ.com page.'

async function axeClean(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'target-size': { enabled: true } } })
    .withTags(WCAG)
    .include('.cfg-content')
    .analyze()
  expect(violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

async function station(page: Page) {
  await page.goto(`${TARGETS.sim}/settings/station`)
  const button = page.getByRole('button', { name: 'About Web page' })
  await expect(button).toBeVisible()
  return button
}

test('the (i) opens from the keyboard, closes on Esc and keeps focus', { annotation: issue(569) }, async ({ page }) => {
  const button = await station(page)
  await button.focus()
  // Focus alone opens nothing; Enter and Space do.
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Enter')
  await expect(page.getByText(TIP)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(TIP)).toHaveCount(0)
  await expect(button).toBeFocused()
  await page.keyboard.press(' ')
  await expect(page.getByText(TIP)).toBeVisible()
  const ring = await button.evaluate((b) => getComputedStyle(b).outlineStyle)
  expect(ring).not.toBe('none')
  // The field comes next in the tab order, and the tip closes as focus leaves.
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Web page', exact: true })).toBeFocused()
  await expect(page.getByText(TIP)).toHaveCount(0)
})

test('Host files: the talkgroup names (i) opens on Enter and Space, then come the switch and the URL', {
  annotation: issue(615),
}, async ({ page }) => {
  const tip =
    "Shown next to the talkgroup number where the number is BrandMeister's own; " +
    'other networks keep the number alone. When off, the file already on the hotspot is still used.'
  await page.goto(`${TARGETS.sim}/settings/hostfiles`)
  // The list's row, opened (#740).
  await page.getByRole('button', { name: /^Talkgroup names/ }).click()
  const button = page.getByRole('button', { name: 'About Download talkgroup names' })
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText(tip)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(tip)).toHaveCount(0)
  await expect(button).toBeFocused()
  await page.keyboard.press(' ')
  await expect(page.getByText(tip)).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('switch', { name: 'Download talkgroup names' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: 'Download the talkgroup names from' })).toBeFocused()
})

for (const scheme of ['light', 'dark'] as const) {
  test(`an open tip has no axe findings (${scheme})`, { annotation: issue(569) }, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    const button = await station(page)
    await button.click()
    await expect(page.getByText(TIP)).toBeVisible()
    await axeClean(page)
  })
}

test('in forced colours the (i), the tip\'s edge and the focus ring stay', { annotation: issue(569) }, async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' })
  const button = await station(page)
  await button.focus()
  await page.keyboard.press('Enter')
  const tip = page.locator('.toggletip-tip')
  await expect(tip).toBeVisible()
  expect(await tip.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe('solid')
  expect(await button.evaluate((b) => getComputedStyle(b).outlineStyle)).not.toBe('none')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true })

  test('a tapped tip stays on a 320 px screen, off its own field', { annotation: issue(569) }, async ({ page }) => {
    const button = await station(page)
    const target = await button.boundingBox()
    expect(target!.width).toBeGreaterThanOrEqual(44)
    // In view first, so the tap doesn't scroll and the boxes compare.
    await button.scrollIntoViewIfNeeded()
    const field = await page.getByRole('textbox', { name: 'Web page', exact: true }).boundingBox()
    await button.tap()
    const tip = await page.locator('.toggletip-tip').boundingBox()
    expect(tip!.x).toBeGreaterThanOrEqual(0)
    expect(tip!.x + tip!.width).toBeLessThanOrEqual(320)
    expect(tip!.y + tip!.height).toBeLessThanOrEqual(field!.y)
    // The fields under it did not move.
    expect((await page.getByRole('textbox', { name: 'Web page', exact: true }).boundingBox())!.y).toBe(field!.y)
    await page.tap('h1')
    await expect(page.locator('.toggletip-tip')).toHaveCount(0)
  })

  test('a tip tapped open near the top is brought below the status bar', { annotation: issue(569) }, async ({ page }) => {
    const button = await station(page)
    const label = page.locator('.cfg-field[data-path="station.url"] label')
    // The label right under the (stuck) status bar, so the tip above it would be under the bar.
    await page.evaluate(() => {
      const bar = document.querySelector('.status-bar')!.getBoundingClientRect().height
      window.scrollBy(0, document.querySelector('.cfg-field[data-path="station.url"] label')!.getBoundingClientRect().top - bar)
    })
    const bar = (await page.locator('.status-bar').boundingBox())!
    const barFoot = bar.y + bar.height
    expect(Math.abs((await label.boundingBox())!.y - barFoot)).toBeLessThan(2)
    await button.tap()
    const tip = page.locator('.toggletip-tip')
    await expect(tip).toBeVisible()
    await expect.poll(async () => (await tip.boundingBox())!.y).toBeGreaterThanOrEqual(barFoot)
    const box = (await tip.boundingBox())!
    const hit = await tip.evaluate((el, [x, y]) => {
      const at = document.elementFromPoint(x!, y!)
      return !!at && el.contains(at)
    }, [box.x + box.width / 2, box.y + box.height / 2])
    expect(hit).toBe(true)
  })
})

test('Help text: Detailed shows the text under the field and no (i)', { annotation: issue(569) }, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ferrospot.display', JSON.stringify({ help: 'detailed' })))
  await page.goto(`${TARGETS.sim}/settings/station`)
  await expect(page.getByRole('textbox', { name: 'Web page', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^About / })).toHaveCount(0)
  await expect(page.getByText(TIP)).toBeVisible()
})
