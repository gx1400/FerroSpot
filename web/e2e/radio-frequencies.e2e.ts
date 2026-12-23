// Settings → Radio → Frequencies (#172): the duplex switch, the standard
// offset filling the receive frequency, the band check refusing an
// out-of-band frequency, and the override behind its confirmation. Nothing
// is applied: the draft lives in the page, so the sim instance (simplex,
// 438.800 MHz, no region) is unchanged.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

/** Every WCAG A/AA rule, plus `target-size` (off by default in axe 4.x). */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

async function axeClean(page: Page, include = '.cfg-content') {
  // The section at the top, so no control sits under the sticky review bar
  // (axe's target-size counts a sticky bar as part of the page).
  if (include === '.cfg-content') await page.getByRole('heading', { name: 'Frequencies' }).evaluate((el) => el.scrollIntoView({ block: 'start' }))
  // Let a sheet finish sliding in: it fades from opacity 0, and axe measures
  // the half-faded text's contrast against the page behind it.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    const { violations } = await new AxeBuilder({ page })
      .options({ rules: { 'target-size': { enabled: true } } })
      .withTags(WCAG)
      .include(include)
      .analyze()
    expect(violations.map((v) => `${colorScheme} ${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  }
}

test('duplex, standard offset, band check and its override', { annotation: issue(172) }, async ({ page }) => {
  await page.goto(`${TARGETS.sim}/settings/radio`)
  await expect(page.getByRole('heading', { name: 'Frequencies' })).toBeVisible()

  // As saved: simplex on one frequency, no region, nothing to review.
  const duplex = page.getByRole('switch', { name: 'Duplex' })
  await expect(duplex).not.toBeChecked()
  await expect(page.getByRole('textbox', { name: 'Frequency' })).toHaveValue('438.800')
  await expect(page.getByText("Off: no region is set, so FerroSpot can't check the frequencies.", { exact: false })).toBeVisible()
  await expect(page.getByTestId('config-bar')).toHaveCount(0)
  await axeClean(page)

  // Region 2, then duplex with the standard offset: the hotspot listens 5 MHz up.
  await page.getByRole('combobox', { name: 'ITU region' }).selectOption('itu2')
  await expect(page.getByText(/^Both frequencies must be in an amateur band of ITU Region 2/)).toBeVisible()
  await duplex.check()
  const tx = page.getByRole('textbox', { name: 'Transmit frequency (TX)' })
  const rx = page.getByRole('textbox', { name: 'Receive frequency (RX)' })
  await expect(tx).toHaveValue('438.800')
  await page.getByRole('radio', { name: 'Standard for this band' }).check()
  await expect(rx).toHaveValue('443.800')
  await expect(rx).toHaveAttribute('readonly', '')
  await tx.fill('442.1')
  await tx.blur()
  await expect(rx).toHaveValue('447.100')
  await expect(page.getByText('Your radio: receive on 442.100 MHz and transmit on 447.100 MHz (offset +5 MHz).')).toBeVisible()

  // The review lists the changes and the MMDVM-Host restart.
  const apply = page.getByRole('button', { name: 'Review and apply' })
  await expect(apply).toBeEnabled()
  await apply.click()
  const sheet = page.getByRole('dialog', { name: 'Review changes' })
  await expect(sheet.getByText('MMDVM-Host', { exact: false }).first()).toBeVisible()
  await sheet.getByRole('button', { name: 'Close' }).click()

  // Out of the band: refused at the field, nothing can be applied.
  await page.getByRole('radio', { name: 'Custom' }).check()
  await tx.fill('470')
  await tx.blur()
  await expect(page.getByText(/^470\.000 MHz is outside the amateur bands of ITU Region 2: 2 m \(144\.000–148\.000 MHz\)/)).toBeVisible()
  await expect(tx).toHaveAttribute('aria-invalid', 'true')
  await expect(apply).toBeDisabled()
  await axeClean(page)

  // The override needs the licensee's tick.
  await page.getByRole('button', { name: 'Transmit outside the band plan…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Transmit outside the band plan?' })
  const off = dialog.getByRole('button', { name: 'Turn the band check off' })
  await expect(off).toBeDisabled()
  await axeClean(page, '[role="dialog"]')
  await dialog.getByRole('checkbox', { name: /I hold a licence that allows these frequencies/ }).check()
  await off.click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('Band check off.')).toBeVisible()
  await expect(apply).toBeEnabled()
  await axeClean(page)

  // One click turns it back on, and the frequency is refused again.
  await page.getByRole('button', { name: 'Turn the band check back on' }).click()
  await expect(page.getByText(/^470\.000 MHz is outside the amateur bands of ITU Region 2:/)).toBeVisible()
  await page.getByRole('button', { name: 'Discard changes' }).click()
  await expect(page.getByRole('textbox', { name: 'Frequency' })).toHaveValue('438.800')
})
