// The YSF startup picker (#353) against the real image: the list comes from
// the hotspot's host files (FCS rooms always ship in the image; YSFHosts.json
// only once downloaded or bundled), the keyboard works as an ARIA 1.2
// combobox, and axe finds nothing with the list open. Nothing is applied.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { animationsDone } from './lib/browser.ts'
import { issue, TARGETS } from './targets.ts'

/** Every WCAG A/AA rule, plus `target-size` (off by default in axe 4.x). */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

async function axeClean(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'target-size': { enabled: true } } })
    .withTags(WCAG)
    .include('.cfg-content')
    .analyze()
  expect(violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

const active = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector('[role="combobox"][aria-controls]')
    const id = box?.getAttribute('aria-activedescendant')
    return id ? (document.getElementById(id)?.textContent ?? '') : ''
  })

test('the YSF startup reflector is picked from the host files with the keyboard', { annotation: issue(353) }, async ({ page }) => {
  await page.goto(`${TARGETS.sim}/settings/networks`)
  const box = page.getByRole('combobox', { name: 'Startup reflector' })
  await expect(box).toBeVisible()
  // The host files' state is said either way.
  await expect(page.getByText(/list updated|from the host files|isn't on the hotspot yet|can't be read|days? old/)).toBeVisible()

  await box.click()
  await box.fill('')
  await box.pressSequentially('fcs0029')
  await expect(box).toHaveAttribute('aria-expanded', 'true')
  const list = page.getByRole('listbox', { name: 'Reflectors and rooms' })
  await expect(list.getByRole('group', { name: 'FCS rooms' })).toBeVisible()
  await expect(list.getByRole('option', { name: /^FCS00290/ })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: /match/ })).toBeVisible()
  // Both themes, list open (contrast of the groups, options and the active one).
  await box.press('ArrowDown')
  await axeClean(page)
  await page.emulateMedia({ colorScheme: 'dark' })
  // Let the theme's colour transitions end before contrast is measured.
  await animationsDone(page)
  await page.waitForTimeout(250)
  await axeClean(page)
  await page.emulateMedia({ colorScheme: 'light' })
  await box.press('Home')
  await box.press('Escape')
  await box.fill('fcs0029')

  // Typed text first, then the rooms.
  await box.press('ArrowDown')
  expect(await active(page)).toContain('Use “fcs0029” as typed')
  await box.press('ArrowDown')
  expect(await active(page)).toMatch(/^FCS00290/)
  await box.press('Enter')
  await expect(box).toHaveValue('FCS00290')
  await expect(box).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByText(/^FCS room on FCS002/)).toBeVisible()

  // Escape closes, a second Escape puts the value back; focus stays.
  await box.pressSequentially('X')
  await box.press('Escape')
  await expect(box).toHaveAttribute('aria-expanded', 'false')
  await box.press('Escape')
  await expect(box).toHaveValue('FCS00290')
  await expect(box).toBeFocused()

  // A reflector the list doesn't have is kept as typed.
  await box.fill('XX-Private')
  await box.press('Enter')
  await expect(box).toHaveValue('XX-Private')
  await expect(page.getByText(/^Not in the host file/)).toBeVisible()
  // None clears it.
  await box.fill('')
  await box.press('ArrowDown')
  expect(await active(page)).toBe('None (stay unlinked)')
  await box.press('Enter')
  await expect(box).toHaveValue('')
  await axeClean(page)
})
