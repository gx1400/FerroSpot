// A button whose action takes a while keeps the keyboard focus (#872): in
// jsdom a button that turns `disabled` keeps it, in a browser it doesn't.
// The answers are held back and then given by the test, so nothing is linked
// and no failed sign-in is counted. D-Star's control isn't on a page yet
// (Networks.tsx); its unit tests check that it never turns `disabled`.
import { expect, test, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

/** Hold back the answer to `path` until the returned function is called. */
async function hold(page: Page, path: string, status: number) {
  let give = () => {}
  const held = new Promise<void>((resolve) => (give = resolve))
  let requests = 0
  await page.route(`**${path}`, async (route) => {
    requests += 1
    await held
    await route.fulfill({ status, json: { error: 'answered by the test' } })
  })
  return { give, requests: () => requests }
}

/** The browser takes the focus from a disabled button with the next frame. */
const drawn = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

test('YSF: the pressed Link button keeps the focus while it links and after it failed', { annotation: issue(872) }, async ({ page }) => {
  const ysf = {
    mode: 'ysf',
    call_mode: 'YSF',
    capabilities: { how: 'live', actions: ['link', 'unlink'], targets: { kind: 'ysf-reflectors' } },
    state: { linked: null, gateway: null },
  }
  await page.route('**/api/v1/links', (route) => route.fulfill({ json: { providers: [ysf] } }))
  await page.route('**/api/v1/hostfiles/ysf-reflectors', (route) =>
    route.fulfill({ json: { ysf: { state: 'ok', entries: [['99999', 'XX-Focus', 'Test']] }, fcs: { state: 'ok', entries: [] } } }),
  )
  const answer = await hold(page, '/api/v1/links/ysf', 502)
  await page.goto(`${TARGETS.sim}/networks`)
  const tile = page.getByTestId('networks-ysf')
  await tile.getByRole('searchbox', { name: 'Find a reflector or FCS room' }).fill('xx-focus')
  const button = tile.getByRole('button', { name: /^Link to XX-Focus/ })
  await page.keyboard.press('Tab')
  await expect(button).toBeFocused()

  await page.keyboard.press('Enter')
  const progress = tile.getByTestId('link-progress')
  await expect(progress).toHaveText('Linking to XX-Focus…')
  await drawn(page)
  await expect(button).toBeFocused()
  await expect(button).toBeDisabled()
  // Pressed again meanwhile, it does nothing.
  await page.keyboard.press('Enter')
  answer.give()
  await expect(progress).toHaveAttribute('data-phase', 'failed')
  await drawn(page)
  await expect(button).toBeFocused()
  await expect(button).toBeEnabled()
  expect(answer.requests()).toBe(1)
})

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('Sign in keeps the focus while it runs and after a wrong password', { annotation: issue(872) }, async ({ page }) => {
    const answer = await hold(page, '/api/v1/auth/login', 401)
    await page.goto(`${TARGETS.sim}/login`)
    await page.getByLabel('Password').fill('not the password')
    const button = page.locator('.auth-form button[type="submit"]')
    await page.keyboard.press('Tab')
    await expect(button).toBeFocused()

    await page.keyboard.press('Enter')
    await expect(button).toHaveText('Signing in…')
    await drawn(page)
    await expect(button).toBeFocused()
    await expect(button).toBeDisabled()
    await page.keyboard.press('Enter')
    answer.give()
    await expect(page.getByRole('alert')).toHaveText('Wrong user name or password. Check both, then try again.')
    await drawn(page)
    await expect(button).toBeFocused()
    await expect(button).toHaveText('Sign in')
    expect(answer.requests()).toBe(1)
  })
})
