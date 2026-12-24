// DMR link control (#413, decision 82): each slot's BrandMeister statics in
// one line, the help brief behind *How this works*, and Display settings →
// Help text opening or closing it. `GET /api/v1/links` is a fixture (the
// suite's hotspots have no BrandMeister device), the rest is the real app.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { TARGETS } from './targets.ts'

const LINKS = {
  providers: [
    {
      mode: 'dmr',
      call_mode: 'DMR',
      capabilities: {
        how: 'unavailable',
        reason: 'On this hotspot the talkgroup is picked from the radio.',
        actions: [],
        targets: {
          kind: 'talkgroups',
          slots: [
            { slot: 1, how: 'radio', statics: [{ talkgroup: 312752, name: null }] },
            { slot: 2, how: 'radio', statics: [{ talkgroup: 313136, name: 'Missouri' }] },
          ],
          profile: { network: 'BM', source: 'brandmeister_api', fetched_at: Math.floor(Date.now() / 1000), editable: false },
        },
        parrot: { how: 'radio', private_call: 9990, slots: [1, 2], network: 'BM' },
      },
      state: { networks: {}, selected: {} },
    },
  ],
}

async function openNetworks(page: Page) {
  await page.route('**/api/v1/links', (route) => route.fulfill({ json: LINKS }))
  await page.goto(`${TARGETS.sim}/networks`)
  const control = page.getByTestId('link-control-dmr')
  await expect(control).toBeVisible()
  return control
}

async function setHelp(page: Page, choice: 'Detailed' | 'Brief') {
  await page.getByRole('button', { name: 'Display settings' }).first().click()
  const sheet = page.getByRole('dialog', { name: 'Display settings' })
  await sheet.getByRole('group', { name: 'Help text' }).getByRole('radio', { name: choice }).click()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
}

test('statics per slot in one line; How this works follows Help text', async ({ page }) => {
  const control = await openNetworks(page)
  await expect(control.getByTestId('link-slot-1')).toHaveText('Slot 1 · Static: TG 312752 · Other talkgroups: key up from your radio')
  await expect(control.getByTestId('link-slot-2')).toHaveText('Slot 2 · Static: TG 313136 Missouri · Other talkgroups: key up from your radio')
  await expect(control.getByText('Parrot: private call 9990 from your radio')).toBeVisible()
  // Brief by default (#509 addendum A1): closed, the 4000 wording hidden.
  const help = control.getByTestId('link-help-dmr')
  const drop4000 = help.getByText('A private call to 4000 drops a dynamic talkgroup; statics stay.')
  await expect(help).not.toHaveAttribute('open')
  await expect(drop4000).toBeHidden()
  // The user can open it from the keyboard; that changes no setting (A6, A7).
  await help.locator('summary').focus()
  const y0 = await page.evaluate(() => window.scrollY)
  await page.keyboard.press('Enter')
  await expect(help).toHaveAttribute('open', '')
  await expect(drop4000).toBeVisible()
  await expect(help.locator('summary')).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(y0)
  expect(await page.evaluate(() => localStorage.getItem('ferrospot.display') ?? '')).not.toContain('help')
  // Reloading shows the setting's state again.
  await page.reload()
  await expect(help).not.toHaveAttribute('open')
  // Detailed opens them all; Brief closes them again.
  await setHelp(page, 'Detailed')
  await expect(help).toHaveAttribute('open', '')
  await expect(drop4000).toBeVisible()
  await setHelp(page, 'Brief')
  await expect(help).not.toHaveAttribute('open')
})

for (const scheme of ['light', 'dark'] as const) {
  test(`link control help has no axe findings (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await openNetworks(page)
    const { violations } = await new AxeBuilder({ page })
      .include('[data-testid="link-control-dmr"]')
      .options({ rules: { 'target-size': { enabled: true } } })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'])
      .analyze()
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([])
  })
}

test('on a phone, translated link help wraps without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  // German picked in Display settings (its catalogue is in the build), with
  // long translations of the new strings; the rest as the build has it.
  await page.addInitScript(() => localStorage.setItem('ferrospot.language', 'de'))
  await page.route('**/assets/i18n-de-*.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `export default ${JSON.stringify({
        'help.howThisWorks': 'Wie das funktioniert',
        'links.dmr.static': 'Statische Sprechgruppe:',
        'links.dmr.keyUpOthers': 'Andere Sprechgruppen: am Funkgerät die Sprechtaste drücken',
        'links.dmr.drop4000': 'Ein Einzelruf an 4000 trennt eine dynamische Sprechgruppe; statische bleiben bestehen.',
      })}`,
    }),
  )
  const control = await openNetworks(page)
  await expect(page.locator('html')).toHaveAttribute('lang', /^de/)
  await expect(control.getByTestId('link-slot-2')).toContainText('Statische Sprechgruppe: TG 313136 Missouri')
  await expect(control.locator('summary')).toHaveText('Wie das funktioniert')
  await control.locator('summary').click()
  await expect(control.getByText(/Einzelruf an 4000/)).toBeVisible()
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(sideways).toBeLessThanOrEqual(0)
  const box = await control.locator('summary').boundingBox()
  expect(box!.height).toBeGreaterThanOrEqual(24)
})
