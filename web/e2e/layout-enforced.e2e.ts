// An enforced default layout (#426 part B6c, `[dashboard]
// disable_user_layouts`, docs/ux.md "Enforced layout"): a viewer gets the
// note and Export, an admin's edit is the default a viewer then sees, and the
// key going off brings the viewer's own layout back. The simulator runs with
// the key off, and turning it on there would apply a config under the other
// tests, so the policy route is answered in the browser; the server's own
// refusal is covered by `layout/policy_tests.rs`.
import { expect, test, type Page } from '@playwright/test'
import { authHeaders, resetLayout } from './auth.ts'
import { issue, TARGETS } from './targets.ts'

const POLICY = '**/api/v1/layout/policy'
const titles = (page: Page) => page.locator('.grid > .card-slot h2').allTextContents()
const enforce = (page: Page) => page.route(POLICY, (route) => route.fulfill({ json: { user_layouts_disabled: true } }))

async function editDashboard(page: Page) {
  await page.goto(`${TARGETS.sim}/`)
  await expect(page.getByRole('region', { name: 'Now' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit layout' }).click()
}

test.use({ viewport: { width: 1280, height: 800 } })
test.beforeEach(({ request }) => resetLayout(request, TARGETS.sim))
test.afterEach(({ request }) => resetLayout(request, TARGETS.sim))

test('enforced: a viewer sees the note and Export, an admin’s edit reaches them, and their own layout comes back', { annotation: issue(426) }, async ({ browser, page, request }) => {
  const anon = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 800 } })
  const viewer = await anon.newPage()
  try {
    // The viewer's own layout, kept in their browser.
    await editDashboard(viewer)
    await viewer.getByRole('button', { name: 'Hide Services' }).click()
    await viewer.getByRole('button', { name: 'Done' }).click()
    const own = await titles(viewer)

    await enforce(viewer)
    await viewer.reload()
    await expect(viewer.getByText("This hotspot's layout is set by its owner.")).toBeVisible()
    await expect(viewer.getByRole('button', { name: 'Export layout' })).toHaveText('Export')
    await expect(viewer.getByRole('button', { name: 'Edit layout' })).toHaveCount(0)
    await expect.poll(() => titles(viewer)).toContain('Services')

    // The admin edits: that is the default, saved to it, never to their own.
    await enforce(page)
    await editDashboard(page)
    await expect(page.getByText("You're editing the hotspot's layout. Everyone sees your changes.")).toBeVisible()
    await expect(page.getByRole('button', { name: 'Reset layout' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Hide Radio' }).click()
    const edited = await titles(page)
    const saved = async () => (await request.get(`${TARGETS.sim}/api/v1/layout/default`, { headers: authHeaders(TARGETS.sim) })).json()
    await expect.poll(saved).not.toBeNull()
    expect((await (await request.get(`${TARGETS.sim}/api/v1/me/layout`, { headers: authHeaders(TARGETS.sim) })).json()).desktop ?? null).toBeNull()
    await viewer.reload()
    await expect.poll(() => titles(viewer)).toEqual(edited)

    // The key goes off: the viewer's own layout is back.
    await viewer.unroute(POLICY)
    await viewer.reload()
    await expect(viewer.getByRole('button', { name: 'Edit layout' })).toBeVisible()
    await expect.poll(() => titles(viewer)).toEqual(own)
  } finally {
    await anon.close()
    await request.delete(`${TARGETS.sim}/api/v1/layout/default`, { headers: authHeaders(TARGETS.sim) })
  }
})

test('enforced: a viewer never sees Edit layout while the policy is on its way, and the toolbar holds still', { annotation: issue(846) }, async ({ browser }) => {
  const anon = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 800 } })
  const viewer = await anon.newPage()
  try {
    // Any Edit layout button drawn before the note, from the first paint on.
    await viewer.addInitScript(() => {
      const w = window as unknown as { __editSeen?: boolean }
      new MutationObserver(() => {
        if (document.querySelector('[data-testid="edit-layout"]')) w.__editSeen = true
      }).observe(document, { childList: true, subtree: true })
    })
    let answer = () => {}
    const answered = new Promise<void>((resolve) => (answer = resolve))
    await viewer.route(POLICY, async (route) => {
      await answered
      await route.fulfill({ json: { user_layouts_disabled: true } })
    })
    await viewer.goto(`${TARGETS.sim}/`)
    const pending = viewer.getByTestId('edit-layout-pending')
    await expect(pending).toBeAttached()
    await expect(pending).toBeHidden()
    const toolbar = viewer.locator('.dash-toolbar')
    const before = await toolbar.boundingBox()
    const grid = await viewer.locator('.grid').boundingBox()
    answer()
    await expect(viewer.getByText("This hotspot's layout is set by its owner.")).toBeVisible()
    await expect(pending).toHaveCount(0)
    expect(await viewer.evaluate(() => (window as unknown as { __editSeen?: boolean }).__editSeen ?? false)).toBe(false)
    // Same toolbar height, so the cards under it didn't move.
    expect((await toolbar.boundingBox())?.height).toBe(before?.height)
    expect((await viewer.locator('.grid').boundingBox())?.y).toBe(grid?.y)
  } finally {
    await anon.close()
  }
})
