// Settings → Account → Change password (#701) against a real hotspot: the
// checks before sending, a wrong current password that keeps the session,
// a change that ends the other browser's session, and a second change right
// after on the new session. It runs on the no-lookup instance and changes
// the password back, then stores the new session for the tests that follow.
import { expect, test } from '@playwright/test'
import { AUTH_STATE, keepSession, PASSWORD } from './auth.ts'
import { issue, TARGETS } from './targets.ts'

const URL = TARGETS.nolookup
const TEMP = `${PASSWORD} for a while`

test('changes the password and back, ending the other sessions, still signed in', { annotation: issue(701) }, async ({
  page,
  browser,
}) => {
  // Another browser of the same admin, signed in before the change.
  const other = await browser.newContext({ storageState: AUTH_STATE })
  const otherPage = await other.newPage()
  await otherPage.goto(`${URL}/settings/account`)
  await expect(otherPage.getByRole('heading', { level: 2, name: 'Change password' })).toBeVisible()

  await page.goto(`${URL}/settings/account`)
  await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible()
  await expect(page.getByText('Signed in as admin.')).toBeVisible()
  const current = page.getByLabel('Current password')
  const next = page.getByLabel('New password', { exact: true })
  const again = page.getByLabel('New password again')
  const button = page.getByRole('button', { name: 'Change password' })

  // Tab order (criterion 23): the (i) sits before its field.
  await current.focus()
  for (const name of ['About New password', 'New password', 'New password again', 'Change password']) {
    await page.keyboard.press('Tab')
    await expect(page.locator(':focus')).toHaveAccessibleName(name)
  }

  // Checked when left, then nothing is sent for a mistake.
  await next.fill('short')
  await again.fill('other')
  await button.focus()
  await expect(next).toHaveAccessibleDescription('The password must be at least 12 characters long.')
  await expect(again).toHaveAccessibleDescription('The two passwords are not the same.')

  // A busy hotspot (answered by the test): the button keeps the
  // focus while the request runs, and after it (#872).
  await page.route('**/api/v1/auth/password', (route) =>
    route.fulfill({ status: 503, contentType: 'application/json', headers: { 'Retry-After': '2' }, body: '{"error":"busy"}' }),
  )
  await current.fill('not the password at all')
  await next.fill(TEMP)
  await again.fill(TEMP)
  await button.focus()
  await page.keyboard.press('Space')
  await expect(page.getByRole('alert').filter({ hasText: 'The hotspot is busy.' })).toBeVisible()
  await expect(button).toBeFocused()
  await page.unroute('**/api/v1/auth/password')

  // A wrong current password: the field is emptied and focused, still signed in.
  await button.click()
  await expect(current).toHaveAccessibleDescription("That isn't your current password. Check it, then try again.")
  await expect(current).toHaveValue('')
  await expect(current).toBeFocused()
  await expect(next).toHaveValue(TEMP)

  const changed = page.getByRole('status').filter({ hasText: 'Password changed.' })
  await current.fill(PASSWORD)
  await again.press('Enter')
  await expect(changed).toHaveText(
    'Password changed. Every other browser and device was signed out; this one stays signed in.',
  )
  await expect(button).toBeFocused()
  await expect(current).toHaveValue('')
  // Stored now too, so a failure before the change back leaves a live
  // session for the tests that follow (the password is TEMP then).
  await keepSession(page, URL)

  // The other browser's session ended (its live stream may already have
  // said so): it is back on the sign-in card.
  await otherPage.reload()
  await expect(otherPage.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible()
  await other.close()

  // A second change right after, on the new session, without a reload.
  await current.fill(TEMP)
  await next.fill(PASSWORD)
  await again.fill(PASSWORD)
  await button.click()
  await expect(changed).toBeVisible()
  await keepSession(page, URL)
  await page.reload()
  await expect(page.getByRole('heading', { level: 2, name: 'Change password' })).toBeVisible()
})
