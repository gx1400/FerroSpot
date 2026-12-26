// Dashboard layouts follow the account (#296 part A): a layout changed in
// one browser shows in another signed in as the same user, and the hotspot
// keeps it, while an anonymous viewer keeps theirs in their own browser.
// Optional cards (part B) keep their slot while the hotspot can't show them.
import { expect, test, type Page } from '@playwright/test'
import { AUTH_STATE, authHeaders, resetLayout } from './auth.ts'
import { issue, TARGETS } from './targets.ts'

const titles = (page: Page) => page.locator('.grid > .card-slot h2').allTextContents()

async function openDashboard(page: Page) {
  await page.goto(`${TARGETS.sim}/`)
  await expect(page.getByRole('region', { name: 'Now' })).toBeVisible()
}

test.use({ viewport: { width: 1280, height: 800 } })
test.beforeEach(({ request }) => resetLayout(request, TARGETS.sim))
test.afterEach(({ request }) => resetLayout(request, TARGETS.sim))

test('a layout saved in one browser shows in another for the same user', { annotation: issue(296) }, async ({
  browser,
  page,
}) => {
  await openDashboard(page)
  await page.getByRole('button', { name: 'Edit layout' }).click()
  // Saved on the hotspot about a second after the last change.
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/me/layout') && r.request().method() === 'PUT' && r.status() === 204,
  )
  await page.getByRole('button', { name: 'Move Now' }).press('ArrowDown')
  await page.getByRole('button', { name: 'Hide Services' }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  await saved
  // The hotspot keeps the order the cards read in and the hidden ones; the
  // cells stay in the browser (#426), so the other browser lays the cards
  // out in that order.
  const expected = ['Activity', 'Radio', 'Networks', 'Modes', 'Now', 'System health']
  expect(await titles(page)).toEqual(expected)

  // A second browser: same account, nothing in its storage.
  const other = await browser.newContext({ storageState: AUTH_STATE, viewport: { width: 1280, height: 800 } })
  const second = await other.newPage()
  await openDashboard(second)
  await expect.poll(() => titles(second)).toEqual(expected)
  // It came from the hotspot, and this browser keeps a copy for next time.
  const stored = await second.evaluate(() => localStorage.getItem('ferrospot.dashboard.layout.desktop'))
  expect(JSON.parse(stored!)).toMatchObject({ hidden: ['services'] })
  await other.close()

  // Someone without an account keeps the built-in layout.
  const anon = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 800 } })
  const viewer = await anon.newPage()
  await openDashboard(viewer)
  await expect(viewer.getByTestId('sign-in')).toBeVisible()
  expect(await titles(viewer)).toEqual(['Activity', 'Now', 'Radio', 'Networks', 'Modes', 'Services', 'System health'])
  await anon.close()
})

test('an optional card the hotspot does not offer keeps its slot, and Add card works from the keyboard', {
  annotation: issue(296),
}, async ({ page, request }) => {
  // The simulator has no GPS, so the hotspot doesn't offer the Satellites card.
  const order = ['now', 'satellites', 'activity', 'radio', 'modes', 'networks', 'services', 'health']
  const put = await request.put(`${TARGETS.sim}/api/v1/me/layout`, {
    data: { version: 1, desktop: { order, hidden: [] } },
    headers: authHeaders(TARGETS.sim),
  })
  expect(put.status()).toBe(204)
  await openDashboard(page)
  // Laid out in that order, the cards after the missing one closing up.
  await expect.poll(() => titles(page)).toEqual(['Now', 'Radio', 'Activity', 'Services', 'Modes', 'Networks', 'System health'])
  await expect(page.getByRole('region', { name: 'Satellites' })).toHaveCount(0)

  const editButton = page.getByRole('button', { name: 'Edit layout' })
  await editButton.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('cards-unavailable')).toHaveText(
    'Unavailable on this hotspot: Satellites: turn on the Satellites card in Settings → GPS',
  )
  // Hide a card and add it back, from the keyboard; the add is said.
  await page.getByRole('button', { name: 'Hide Radio' }).focus()
  await page.keyboard.press('Enter')
  const add = page.getByRole('group', { name: 'Add card' })
  // The focus went to the card's new chip (#426): Enter undoes the hide.
  await expect(add.getByRole('button', { name: 'Show Radio' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('.dash-toolbar [role="status"]')).toHaveText('Radio added to the dashboard')
  await expect(add).toHaveCount(0)

  // Moving Activity up past the unavailable card's slot leaves it in place.
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/me/layout') && r.request().method() === 'PUT' && r.status() === 204,
  )
  await page.getByRole('button', { name: 'Move Activity' }).focus()
  await page.keyboard.press('ArrowUp')
  const body = (await saved).request().postDataJSON() as { desktop: { order: string[] } }
  expect(body.desktop.order.slice(0, 3)).toEqual(['activity', 'satellites', 'now'])
})
