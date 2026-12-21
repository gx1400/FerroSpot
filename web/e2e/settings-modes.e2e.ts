// Mode sections (#355): Settings shows a mode's sections only while the mode
// is on in the draft, and keeps their values while they are hidden. Nothing
// is applied: the draft lives in the page, so the sim instance is unchanged.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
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

/** Open a settings page from the list, as a person would: the draft stays. */
async function openPage(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('link', { name: new RegExp(`^${name}`) }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

test('a mode\'s settings leave with the mode and come back with their values', { annotation: issue(355) }, async ({ page }) => {
  await page.goto(`${TARGETS.sim}/settings/networks`)
  const startup = page.getByLabel('Startup reflector')
  await expect(startup).toBeVisible()
  await startup.fill('FCS00290')

  await openPage(page, 'Modes')
  await page.getByRole('switch', { name: 'YSF on' }).uncheck()
  await openPage(page, 'Network logins')
  await expect(page.getByRole('heading', { name: 'YSF reflector' })).toHaveCount(0)
  await expect(startup).toHaveCount(0)
  const hint = page.getByText('YSF settings appear when YSF is on in Modes.')
  await expect(hint).toBeVisible()
  // DMR is still on: its networks stay.
  await expect(page.getByRole('heading', { name: 'DMR networks' })).toBeVisible()
  await axeClean(page)

  // The hint's link goes to Modes; turning YSF on brings the old value back.
  await page.getByRole('link', { name: 'Open Modes' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Modes' })).toBeVisible()
  await page.getByRole('switch', { name: 'YSF on' }).check()
  await openPage(page, 'Network logins')
  await expect(startup).toHaveValue('FCS00290')
  await expect(hint).toHaveCount(0)
})
