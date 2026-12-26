// Every settings page in the Settings shell (#429): on desktop the list
// stays at the side and the page opens in the tile beside it, Security
// included; phones keep list → page with a back link. A release lists only
// built pages (#575). The Host files page credits DVRef and links the
// generator.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

/** Every WCAG A/AA rule, plus `target-size` (off by default in axe 4.x). */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

async function axeClean(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'target-size': { enabled: true } } })
    .withTags(WCAG)
    .include('.cfg')
    .analyze()
  expect(violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

const PAGES = [
  { path: 'security', title: 'Security', content: 'Show the dashboard without signing in' },
  { path: 'screen', title: 'Screen', content: 'Screen type' },
  { path: 'account', title: 'Account', content: 'Signed in as admin.' },
]

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme })

    for (const p of PAGES) {
      test(`desktop: /settings/${p.path} opens in the tile beside the list`, { annotation: issue(429) }, async ({ page }) => {
        await page.goto(`${TARGETS.sim}/settings/${p.path}`)
        const nav = page.getByRole('navigation', { name: 'Settings pages' })
        await expect(nav).toBeVisible()
        await expect(nav.getByRole('link', { name: new RegExp(`^${p.title}`) })).toHaveAttribute('aria-current', 'page')
        const tile = page.locator('.cfg-content')
        await expect(tile.getByRole('heading', { level: 1, name: p.title })).toBeVisible()
        await expect(tile.getByText(p.content)).toBeVisible()
        // The list and the tile sit side by side.
        const list = (await nav.boundingBox())!
        const box = (await tile.boundingBox())!
        expect(box.x).toBeGreaterThan(list.x + list.width - 1)
        await axeClean(page)
      })
    }

    test('a release lists only built pages: no Profiles, no Advanced', { annotation: issue(575) }, async ({ page }) => {
      await page.goto(`${TARGETS.sim}/settings`)
      const nav = page.getByRole('navigation', { name: 'Settings pages' })
      await expect(nav.getByRole('link', { name: /^Station/ })).toBeVisible()
      await expect(nav.getByRole('link', { name: /^(Profiles|Advanced)/ })).toHaveCount(0)
      await page.goto(`${TARGETS.sim}/settings/profiles`)
      await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
    })

    test('Host files credits DVRef and links the generator', { annotation: issue(429) }, async ({ page }) => {
      await page.goto(`${TARGETS.sim}/settings/hostfiles`)
      const credit = page.getByTestId('hostfiles-credit')
      await expect(credit).toContainText('Reflector data provided by DVRef')
      await expect(credit).toContainText('modified by FerroSpot')
      await expect(credit.getByRole('link', { name: /^DVRef/ })).toHaveAttribute('href', 'https://dvref.com/')
      // DVRef's terms and the generator are behind the heading's (i) (#571).
      await credit.getByRole('button', { name: 'About Where the reflector lists come from' }).click()
      await expect(credit.getByRole('link', { name: /^acceptable use policy/ })).toHaveAttribute('href', 'https://dvref.com/aup/')
      await expect(credit.getByRole('link', { name: /^dvHostFileGeneration/ })).toHaveAttribute(
        'href',
        'https://github.com/gx1400/dvHostFileGeneration',
      )
      await axeClean(page)
    })

    // #348: each screen type's fields, in the draft only (nothing applied).
    test('Screen: the OLED and Nextion fields pass axe', { annotation: issue(348) }, async ({ page }) => {
      await page.goto(`${TARGETS.sim}/settings/screen`)
      const type = page.getByLabel('Screen type')
      // A keyboard user is on the drop-down; the new fields come after it.
      await type.focus()
      await type.selectOption('oled')
      await expect(type).toBeFocused()
      await expect(page.getByRole('link', { name: /^host preparation, step 10/ })).toBeVisible()
      await axeClean(page)
      await type.selectOption('nextion')
      await page.getByRole('radio', { name: 'Its own serial port' }).check()
      await expect(page.getByLabel('Serial device')).toBeVisible()
      await axeClean(page)
    })
  })
}

test('phone: Security keeps list → page with a back link', { annotation: issue(429) }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 })
  await page.goto(`${TARGETS.sim}/settings/security`)
  await expect(page.getByRole('heading', { level: 1, name: 'Security' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Settings pages' })).toBeHidden()
  await page.locator('.cfg-content').getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByRole('navigation', { name: 'Settings pages' })).toBeVisible()
})
