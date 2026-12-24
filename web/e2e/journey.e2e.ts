// Headless operator journey (NFR-1, NFR-11): everything a ham does from first
// start to recovery, from another device on the network, with nothing but a
// browser. The Pi has no screen, keyboard or browser, and this suite has no
// shell or container access on it, so a step that needs one cannot be written
// here and stays a fixme until the UI can do it.
//
// Steps the UI cannot do yet are `test.fixme` with their issue. Where the HTTP
// API can already do a step, a "bridge" test does it that way so the later
// steps still run; the browser version of the step remains the requirement.
import { expect, test } from '@playwright/test'
import { authHeaders } from './auth.ts'
import { GAPS } from './gaps.ts'
import { stayOnDashboard } from './lib/browser.ts'
import { issue, TARGETS } from './targets.ts'

const BASE = TARGETS.journey
/** The config API accepts only TOML bodies (#73). */
const TOML = { 'Content-Type': 'application/toml' }

/** What a ham would enter on first start: simulator-safe settings. */
const CONFIG = `[station]
callsign = "N0CALL"
dmr_id = 1234567
duplex = false

[modem]
kind = "null"

[rf]
rx_frequency_hz = 438800000
tx_frequency_hz = 438800000

[dmr]
enabled = true
color_code = 1

[ysf]
enabled = true
`

const SERVICES = ['service-mmdvm-host', 'service-dmr-gateway', 'service-ysf-gateway']

test.describe.configure({ mode: 'serial' })

test.describe('headless operator journey', () => {
  test('1. open the dashboard from another device on first start', async ({ page }) => {
    await stayOnDashboard(page)
    await page.goto(BASE)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByTestId('config')).toContainText(/not configured/i)
  })

  test('2. the dashboard says what to do next', async ({ page }) => {
    // The card, as a tab back from the setup sees it (#127); its link opens
    // the setup again.
    await stayOnDashboard(page)
    await page.goto(BASE)
    await page.getByRole('link', { name: /set up|get started|configure/i }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/settings|set ?up/i)
    await expect(page).toHaveURL(`${BASE}/setup`)
  })

  test.fixme(
    '3. enter the callsign and settings in the browser',
    { annotation: issue(GAPS.configEditor) },
    async ({ page }) => {
      await page.goto(`${BASE}/settings`)
      await page.getByLabel(/callsign/i).fill('N0CALL')
      await page.getByLabel(/dmr id/i).fill('1234567')
    },
  )

  test.fixme(
    '4. apply in the browser and see progress and the result',
    { annotation: issue(GAPS.configEditor) },
    async ({ page }) => {
      await page.goto(`${BASE}/settings`)
      await page.getByRole('button', { name: /apply/i }).click()
      await expect(page.getByRole('status')).toContainText(/applied/i, { timeout: 60_000 })
    },
  )

  test('4b. bridge: apply the settings over HTTP from another device', async ({ request }) => {
    const res = await request.put(`${BASE}/api/v1/config`, {
      data: CONFIG,
      headers: { ...TOML, ...authHeaders(BASE) },
    })
    expect(res.status(), await res.text()).toBe(200)
    expect((await res.json()).applied).toBe(true)
  })

  test('5. see the applied config take effect in the browser', async ({ page }) => {
    await page.goto(BASE)
    await expect(page.getByTestId('config')).toContainText('Valid', { timeout: 30_000 })
    // The feed reconnects to the restarted broker on its own.
    await expect(page.getByTestId('feed')).toContainText('Live', { timeout: 30_000 })
  })

  // From the supervisor (#115), not from whether the program has sent a
  // message yet: an idle program that spoke once before the feed reconnected
  // after the apply still shows as running.
  test('5b. see every service running in the browser', async ({ page }) => {
    await page.goto(BASE)
    for (const id of SERVICES) {
      await expect(page.getByTestId(id), id).toContainText(/running/i, { timeout: 30_000 })
    }
  })

  test.fixme(
    '6. read the service logs in the browser',
    { annotation: issue(GAPS.logs) },
    async ({ page }) => {
      await page.goto(`${BASE}/system`)
      const logs = page.getByRole('region', { name: /logs/i })
      await expect(logs).toContainText(/MMDVM/i, { timeout: 30_000 })
    },
  )

  test.fixme(
    '7. restart a service from the browser',
    { annotation: issue(GAPS.restart) },
    async ({ page }) => {
      await page.goto(`${BASE}/system`)
      await page.getByRole('button', { name: /restart mmdvm-host/i }).click()
      await expect(page.getByTestId('service-mmdvm-host')).toContainText(/restart/i)
      await expect(page.getByTestId('service-mmdvm-host')).toContainText(/running/i, {
        timeout: 60_000,
      })
    },
  )

  test('8. a broken config is refused and the station keeps running', async ({
    page,
    request,
  }) => {
    const res = await request.put(`${BASE}/api/v1/config`, {
      data: CONFIG.replace('N0CALL', 'not a callsign'),
      headers: { ...TOML, ...authHeaders(BASE) },
    })
    expect(res.status()).toBe(422)
    const body = (await res.json()) as { errors: { path: string; message: string }[] }
    expect(body.errors[0].path).toBe('station.callsign')

    // The running config is untouched.
    await page.goto(BASE)
    await expect(page.getByTestId('config')).toContainText('Valid')
    await expect(page.getByTestId('feed')).toContainText('Live')
    // GET returns the settings written out again, not the file (decision 36).
    const current = await (
      await request.get(`${BASE}/api/v1/config`, { headers: authHeaders(BASE) })
    ).text()
    expect(current).toContain('callsign = "N0CALL"')
    expect(current).not.toContain('not a callsign')
  })

  test.fixme(
    '9. recover from a config mistake in the browser',
    { annotation: issue(GAPS.configEditor) },
    async ({ page }) => {
      await page.goto(`${BASE}/settings`)
      await page.getByLabel(/callsign/i).fill('not a callsign')
      await expect(page.getByText(/callsign/i).and(page.getByRole('alert'))).toBeVisible()
      await page.getByLabel(/callsign/i).fill('N0CALL')
      await page.getByRole('button', { name: /apply/i }).click()
      await expect(page.getByRole('status')).toContainText(/applied/i, { timeout: 60_000 })
    },
  )

  test(
    '10. require sign-in to view in Settings → Security, then open the dashboard again',
    { annotation: issue(228) },
    async ({ page, browser }) => {
      const stranger = async () => {
        const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
        const p = await ctx.newPage()
        await p.goto(BASE)
        return { ctx, p }
      }
      const security = page.getByRole('checkbox', { name: 'Show the dashboard without signing in' })

      // On by default: a device without a session sees the dashboard.
      let { ctx, p } = await stranger()
      await expect(p.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible()
      await expect(p.getByTestId('sign-in')).toBeVisible()
      await ctx.close()

      // Off: every page and API read needs a sign-in.
      await page.goto(`${BASE}/settings/security`)
      await expect(security).toBeChecked()
      await security.uncheck()
      await page.getByRole('button', { name: 'Save' }).click()
      await expect(page.getByText('Saved. Every page now needs a sign-in.')).toBeVisible()
      ;({ ctx, p } = await stranger())
      await expect(p.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      await expect(p.getByTestId('sign-in')).toHaveCount(0)
      expect((await p.request.get(`${BASE}/api/v1/status`)).status()).toBe(401)
      await ctx.close()

      // On again.
      await page.reload()
      await security.check()
      await page.getByRole('button', { name: 'Save' }).click()
      await expect(page.getByText(/^Saved. Anyone who opens the dashboard/)).toBeVisible()
      ;({ ctx, p } = await stranger())
      await expect(p.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible()
      await ctx.close()
    },
  )
})
