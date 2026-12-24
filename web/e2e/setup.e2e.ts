// The first-run setup (#127 part B), against the real image: its steps, Back
// and Next, mistakes sent back to their step, the progress kept over a
// reload, the dashboard's one trip to it and a viewer who is never sent.
// Nothing here applies, so every instance's settings stay as they are for
// the rest of the suite. The simulator's /config is read-only, so the saved
// progress is tried on the operator journey's writable one, and cleared.
import { expect, test, type Page } from '@playwright/test'
import { authHeaders } from './auth.ts'
import { issue, TARGETS } from './targets.ts'

const SIM = TARGETS.sim

const stepTitle = (page: Page) => page.locator('#setup-step-title')
const steps = (page: Page) => page.getByRole('navigation', { name: 'Setup steps' })

async function openSetup(page: Page, base = SIM) {
  await page.goto(`${base}/setup`)
  await expect(page.getByRole('heading', { level: 1, name: 'Station setup' })).toBeVisible()
  await expect(stepTitle(page)).toBeVisible({ timeout: 15_000 })
}

test.describe('setup steps', () => {
  test('four steps with Back and Next, the heading taking the focus', { annotation: issue(127) }, async ({ page }) => {
    await openSetup(page)
    await expect(stepTitle(page)).toHaveText('Station')
    await expect(page.getByText('Step 1 of 4')).toBeVisible()
    await expect(steps(page).getByRole('button', { name: /Station/ })).toHaveAttribute('aria-current', 'step')
    await expect(page.getByLabel('Callsign', { exact: true })).toBeVisible()

    for (const [next, title] of [
      ['Next: Modem', 'Modem'],
      ['Next: Modes and networks', 'Modes and networks'],
      ['Next: Review and apply', 'Review and apply'],
    ]) {
      await page.getByRole('button', { name: next! }).click()
      await expect(stepTitle(page)).toHaveText(title!)
      await expect(stepTitle(page)).toBeFocused()
    }
    await expect(page.getByRole('button', { name: /^Next/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Back' }).click()
    await expect(stepTitle(page)).toHaveText('Modes and networks')
    await expect(stepTitle(page)).toBeFocused()
  })

  test('a mistake found at the review sends the user back to its step', async ({ page }) => {
    await openSetup(page)
    await page.getByLabel('Callsign', { exact: true }).fill('not a call')
    await steps(page).getByRole('button', { name: /Review and apply/ }).click()
    await expect(steps(page).getByRole('button', { name: /Station/ })).toContainText(/mistake/, { timeout: 15_000 })
    await expect(page.getByRole('button', { name: /^Apply/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Fix on Station' }).click()
    await expect(stepTitle(page)).toHaveText('Station')
    await expect(stepTitle(page)).toBeFocused()
    const box = page.getByRole('alert').filter({ hasText: /mistake to fix/ })
    await expect(box).toContainText('Callsign')
    // The field names its mistake too (aria-describedby).
    await expect(page.getByLabel('Callsign', { exact: true })).toHaveAttribute('aria-invalid', 'true')
  })

  test('a reload carries on where the user was, with what they typed', async ({ page, request }) => {
    const base = TARGETS.journey
    await openSetup(page, base)
    await page.getByLabel('Callsign', { exact: true }).fill('N0SET')
    await page.getByRole('button', { name: 'Next: Modem' }).click()
    await expect(stepTitle(page)).toHaveText('Modem')
    // The move saves at once; wait for it to land before the reload.
    await expect
      .poll(async () => (await page.request.get(`${base}/api/v1/setup/draft`)).json())
      .toMatchObject({ step: 'modem', config: { station: { callsign: 'N0SET' } } })
    await page.reload()
    await expect(stepTitle(page)).toHaveText('Modem', { timeout: 15_000 })
    await steps(page).getByRole('button', { name: /Station/ }).click()
    await expect(page.getByLabel('Callsign', { exact: true })).toHaveValue('N0SET')
    const res = await request.delete(`${base}/api/v1/setup/draft`, { headers: authHeaders(base) })
    expect(res.status()).toBe(204)
  })

  test('the hotspot keeps no typed password: after a reload setup asks for it again', async ({ page, request }) => {
    const base = TARGETS.journey
    const url = `${base}/api/v1/setup/draft`
    const network = { name: 'BM', address: 'master.example', port: 62031, password: 'typed-before' }
    const config = { dmr: { enabled: true, networks: [network] } }
    const put = await request.put(url, { data: { version: 1, step: 'network', config }, headers: authHeaders(base) })
    expect(put.status()).toBe(204)
    // Decision 96: the password is taken out before the draft is stored.
    const saved = await (await request.get(url, { headers: authHeaders(base) })).json()
    expect(JSON.stringify(saved)).not.toContain('typed-before')
    await openSetup(page, base)
    await expect(stepTitle(page)).toHaveText('Modes and networks')
    await expect(page.getByText(/Its saved progress keeps no passwords/)).toBeVisible()
    const password = page.getByLabel('Password', { exact: true })
    await expect(password).toHaveValue('')
    await expect(password).toHaveAccessibleDescription(/Not set/)
    await expect(page.getByText('Saved (hidden)')).toHaveCount(0)
    const res = await request.delete(url, { headers: authHeaders(base) })
    expect(res.status()).toBe(204)
  })

  test('a read-only /config: the setup goes on, saying its progress is not kept', async ({ page, request }) => {
    await openSetup(page)
    await page.getByLabel('Callsign', { exact: true }).fill('N0SET')
    await page.getByRole('button', { name: 'Next: Modem' }).click()
    await expect(page.getByText(/Your progress wasn't saved on the hotspot/)).toBeVisible()
    await expect(stepTitle(page)).toHaveText('Modem')
    // Nothing to clear, and clearing it still works.
    const res = await request.delete(`${SIM}/api/v1/setup/draft`, { headers: authHeaders(SIM) })
    expect(res.status()).toBe(204)
  })
})

test.describe('the way in', () => {
  test('a signed-in user on an unconfigured hotspot is sent to the setup once', async ({ page }) => {
    await page.goto(TARGETS.fresh)
    await expect(page).toHaveURL(`${TARGETS.fresh}/setup`)
    await expect(stepTitle(page)).toHaveText('Station', { timeout: 15_000 })
    await page.getByRole('link', { name: 'Dashboard' }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible()
    await expect(page.getByTestId('config')).toContainText(/not configured/i)
    await expect(page).toHaveURL(`${TARGETS.fresh}/`)
  })

  test('a config that does not parse keeps the user on the dashboard, which says where', async ({ page }) => {
    // Setup can't open it (`GET /config` answers 409), so sending the tab
    // there would only send it back. No `stayOnDashboard`: nothing is marked.
    await page.goto(TARGETS.invalid)
    const row = page.getByTestId('config')
    await expect(row).toHaveAttribute('aria-busy', 'false')
    await expect(row).toContainText(/line \d+, column \d+/i)
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible()
    await expect(page).toHaveURL(`${TARGETS.invalid}/`)
    expect(await page.evaluate(() => sessionStorage.getItem('ferrospot.setup.redirected'))).toBeNull()
  })

  test.describe('a viewer', () => {
    test.use({ storageState: { cookies: [], origins: [] } })
    test('is not sent, and the first-start card says the hotspot is not set up', async ({ page }) => {
      await page.goto(TARGETS.fresh)
      await expect(page.getByTestId('first-start')).toContainText('Its owner can sign in to set it up', { timeout: 15_000 })
      await expect(page).toHaveURL(`${TARGETS.fresh}/`)
    })
  })
})
