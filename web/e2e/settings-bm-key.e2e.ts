// A BrandMeister network's write-only API key on Settings → Network logins
// (#508, decision 116). The simulator's config is read-only and has no
// network, and a real key check would reach BrandMeister, so each test sets
// up its own state in the browser: the config the page reads gains a
// BrandMeister network with a saved key (the placeholder), and the links list
// reports that key's check. Nothing is applied.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
/** An obviously made-up key. */
const KEY = 'fake-e2e-bm-api-key'
const NETWORK = '\n[[dmr.networks]]\nname = "BM"\naddress = "3104.master.brandmeister.network"\npassword = "********"\napi_key = "********"\n'

async function axeClean(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'target-size': { enabled: true } } })
    .withTags(WCAG)
    .include('.cfg-content')
    .analyze()
  expect(violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

/** The page with a saved key whose check reported `status`. */
async function withSavedKey(page: Page, status: string) {
  await page.route('**/api/v1/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    await route.fulfill({ response, body: (await response.text()) + NETWORK })
  })
  await page.route(/\/api\/v1\/links(\?.*)?$/, async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { providers: { mode: string; capabilities: { targets?: Record<string, unknown> } }[] }
    for (const p of body.providers) {
      if (p.mode === 'dmr') p.capabilities.targets = { ...p.capabilities.targets, api_key: { network: 'BM', status, checked_at: 1_766_000_000 } }
    }
    await route.fulfill({ response, json: body })
  })
  await page.goto(`${TARGETS.sim}/settings/networks`)
  const field = page.locator('[data-path="dmr.networks[0].api_key"]')
  await expect(field.getByText('Saved (hidden)')).toBeVisible()
  return field
}

test('a saved key shows its check, and Remove key can be taken back', { annotation: issue(508) }, async ({ page }) => {
  const field = await withSavedKey(page, 'refused')
  const line = field.getByText('BrandMeister refused the API key. Check it and save again.')
  await expect(line).toBeVisible()
  const change = field.getByRole('button', { name: 'Change' })
  await expect(change).toHaveAccessibleDescription(/BrandMeister refused the API key\./)
  await axeClean(page)
  await field.getByRole('button', { name: 'Remove key' }).click()
  await expect(field.getByText('Removed when you apply')).toBeVisible()
  await expect(field.getByRole('button', { name: 'Keep the saved one' })).toBeFocused()
  await axeClean(page)
  await field.getByRole('button', { name: 'Keep the saved one' }).click()
  await expect(change).toBeFocused()
  await expect(line).toBeVisible()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('fits 390 px with 44 px targets, and a typed key never reaches the markup or a URL', { annotation: issue(508) }, async ({ page }) => {
    const field = await withSavedKey(page, 'valid')
    await field.scrollIntoViewIfNeeded()
    await expect(field.getByText('BrandMeister accepted the API key.')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
    for (const b of await field.getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await axeClean(page)
    const carried: string[] = []
    page.on('request', (r) => {
      if (r.url().includes(KEY) || r.postData()?.includes(KEY)) carried.push(new URL(r.url()).pathname + new URL(r.url()).search)
    })
    await field.getByRole('button', { name: 'Change' }).click()
    const box = page.getByLabel('BrandMeister API key', { exact: true })
    await box.fill(KEY)
    await expect(field.getByText('New, saved when you apply')).toBeVisible()
    expect(await page.content()).not.toContain(KEY)
    await expect(page.getByRole('status').filter({ hasText: /change/ }).first()).toBeVisible()
    // Only the config API's check and preview are sent it, in the body.
    for (const url of carried) expect(url).toMatch(/^\/api\/v1\/config\/(validate|preview)$/)
  })
})
