// Collapsible dashboard cards (#260, docs/ux.md "Card anatomy"): every card
// folds to its header row with summary pills, the layout closes up (no gaps)
// on desktop, tablet and phone in both themes, the choice survives a reload,
// the chevron works from the keyboard, and reduced motion turns the fold's
// transition off.
import { expect, test, type Page } from '@playwright/test'
import { authHeaders, resetLayout } from './auth.ts'
import { TARGETS } from './targets.ts'

// Folds follow the account (#296): every test starts from the defaults and
// leaves them for the next file.
test.beforeEach(({ request }) => resetLayout(request, TARGETS.sim))
test.afterEach(({ request }) => resetLayout(request, TARGETS.sim))

const CARDS_KEY = 'ferrospot.dashboard.cards'

/** Folded height: one header row, or two where the pills wrap in a narrow column. */
const FOLDED_MAX = 80

async function openDashboard(page: Page) {
  await page.goto(`${TARGETS.sim}/`)
  await expect(page.getByRole('region', { name: 'Now' }).first()).toBeVisible()
}

/** Fold or open a card through its chevron and wait for the fold to finish. */
async function setFolded(page: Page, scope: ReturnType<Page['locator']>, title: string, folded: boolean) {
  const button = scope.getByRole('button', { name: `${title} details` })
  if ((await button.getAttribute('aria-expanded')) === String(folded)) await button.click()
  await expect(button).toHaveAttribute('aria-expanded', String(!folded))
  await page.waitForTimeout(300)
}

/** Space between a desktop card and the next card below it in its columns
 * (0 when nothing is below it). */
function spaceBelow(page: Page, card: string): Promise<number> {
  return page.$$eval(
    '.grid > .card-slot',
    (els, id) => {
      const me = els.find((el) => (el as HTMLElement).dataset.card === id)!.getBoundingClientRect()
      const below = els
        .map((el) => el.getBoundingClientRect())
        .filter((o) => o.top >= me.bottom - 1 && o.left < me.right - 1 && o.right > me.left + 1)
      return below.length ? Math.min(...below.map((o) => o.top)) - me.bottom : 0
    },
    card,
  )
}

/** The largest empty space above any desktop card within its columns. */
function worstGap(page: Page): Promise<number> {
  return page.$$eval('.grid > .card-slot', (els) => {
    const bs = els.map((el) => el.getBoundingClientRect())
    const top = Math.min(...bs.map((b) => b.top))
    let worst = 0
    for (const a of bs) {
      const above = bs.filter((o) => o !== a && o.bottom <= a.top + 1 && o.left < a.right - 1 && o.right > a.left + 1)
      const floor = above.length ? Math.max(...above.map((o) => o.bottom)) : top
      worst = Math.max(worst, a.top - floor)
    }
    return worst
  })
}

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`collapsible cards, desktop, ${colorScheme}`, () => {
    test.use({ viewport: { width: 1280, height: 800 }, colorScheme })

    test('System health starts folded; any card folds to its header, the grid closes up, and it is remembered', async ({ page }) => {
      await openDashboard(page)
      await page.evaluate((k) => localStorage.removeItem(k), CARDS_KEY)
      await page.reload()
      await expect(page.getByRole('region', { name: 'Now' })).toBeVisible()
      const health = page.getByTestId('system')
      // Folded while healthy; open by itself while something needs a look.
      const degraded = (await health.getAttribute('data-degraded')) === 'true'
      await expect(page.getByRole('button', { name: 'System health details' })).toHaveAttribute('aria-expanded', String(degraded))
      if (!degraded) expect((await health.boundingBox())!.height).toBeLessThan(FOLDED_MAX)

      const services = page.getByRole('region', { name: 'Services' })
      const open = (await services.boundingBox())!.height
      await setFolded(page, page.locator('body'), 'Services', true)
      const folded = (await services.boundingBox())!.height
      expect(folded).toBeLessThan(Math.min(open, FOLDED_MAX))
      await expect(services.getByTestId('services-pills').locator('.pill')).not.toHaveCount(0)
      // The card under it moves up: folding leaves no hole. Polled: live
      // data keeps changing the other cards' heights.
      await expect.poll(() => spaceBelow(page, 'services')).toBeLessThanOrEqual(20)

      await page.reload()
      await expect(page.getByRole('button', { name: 'Services details' })).toHaveAttribute('aria-expanded', 'false')
      await setFolded(page, page.locator('body'), 'Services', false)
      expect(await page.evaluate((k) => localStorage.getItem(k), CARDS_KEY)).toBeNull()
    })

    test('every card folds to one header row with its pills, with no gaps', async ({ page }) => {
      // Folded in this browser and on the account (#296), so the first
      // paint is already folded and the hotspot's copy agrees.
      const collapsed = ['now', 'activity', 'radio', 'modes', 'networks', 'services', 'health']
      const res = await page.request.put(`${TARGETS.sim}/api/v1/me/layout`, {
        data: { version: 1, folded: { collapsed } },
        headers: authHeaders(TARGETS.sim),
      })
      expect(res.status()).toBe(204)
      await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [CARDS_KEY, JSON.stringify({ collapsed })])
      await openDashboard(page)
      await expect(page.getByRole('region', { name: 'Now' })).toBeVisible()
      for (const name of ['Now', 'Activity', 'Radio', 'Modes', 'Networks', 'Services', 'System health']) {
        const card = page.getByRole('region', { name })
        await expect(card).toHaveAttribute('data-collapsed', 'true')
        expect((await card.boundingBox())!.height).toBeLessThan(FOLDED_MAX)
        await expect(card.locator('.tile-body')).toHaveAttribute('inert', '')
      }
      const radio = page.getByRole('region', { name: 'Radio', exact: true })
      await expect(radio.getByTestId('radio-pills')).toContainText('MHz')
      await expect.poll(() => worstGap(page)).toBeLessThanOrEqual(20)
    })

    test('the chevron works from the keyboard, with a visible focus ring', async ({ page }) => {
      await openDashboard(page)
      const button = page.getByRole('button', { name: 'Modes details' })
      await button.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(button).toBeFocused()
      expect(await button.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle)).toBe('solid')
      const before = await button.getAttribute('aria-expanded')
      await page.keyboard.press('Enter')
      await expect(button).not.toHaveAttribute('aria-expanded', before!)
      await page.keyboard.press('Space')
      await expect(button).toHaveAttribute('aria-expanded', before!)
      await expect(button).toHaveAttribute('aria-controls', 'modes-body')
    })
  })

  for (const [device, viewport, isMobile] of [
    ['tablet', { width: 820, height: 1180 }, false],
    ['phone', { width: 390, height: 844 }, true],
  ] as const) {
    test.describe(`collapsible cards, ${device}, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme, isMobile, hasTouch: isMobile })

      test('a folded card on a page shrinks to a compact row and the next card moves up', async ({ page }) => {
        await openDashboard(page)
        await page.evaluate((k) => localStorage.removeItem(k), CARDS_KEY)
        await page.reload()
        const tabs = page.getByRole('tab')
        await expect(tabs.first()).toBeVisible()
        const labels = await tabs.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? ''))
        const index = labels.findIndex((l) => l.includes('Radio'))
        await tabs.nth(index).click()
        await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true')
        const pageEl = page.locator(`#dash-page-${index}`)
        const radio = pageEl.getByRole('region', { name: 'Radio', exact: true })
        // Let the page finish snapping into place before clicking in it.
        await expect(radio).toBeInViewport({ ratio: 1 })
        await expect(pageEl).not.toHaveAttribute('inert')
        const open = (await radio.boundingBox())!.height
        const pages = () =>
          page.evaluate(() =>
            [...document.querySelectorAll('.pager-page')].map((p) =>
              [...p.querySelectorAll<HTMLElement>('[data-card]')].map((c) => c.dataset.card),
            ),
          )
        const before = await pages()
        await setFolded(page, pageEl, 'Radio', true)
        const folded = await radio.boundingBox()
        expect(folded!.height).toBeLessThan(Math.min(open, FOLDED_MAX))
        if (device === 'phone') {
          // Folding moves no card to another page (decision 81); a card after
          // Radio on its page moves up under the folded row.
          expect(await pages()).toEqual(before)
          const onPage = before.find((cards) => cards.includes('radio'))!
          const after = onPage[onPage.indexOf('radio') + 1]
          if (after) {
            const below = await pageEl.locator(`[data-card="${after}"]`).boundingBox()
            expect(below!.y - (folded!.y + folded!.height)).toBeLessThanOrEqual(20)
          }
          const chevron = await pageEl.getByRole('button', { name: 'Radio details' }).boundingBox()
          expect(Math.min(chevron!.width, chevron!.height)).toBeGreaterThanOrEqual(44)
        }
        await page.reload()
        // Folded from the start, Radio packs at its folded height, so it may
        // sit on an earlier page now.
        await expect(page.getByTestId('radio-toggle')).toHaveAttribute(
          'aria-expanded',
          'false',
        )
      })
    })
  }
}

test.describe('collapsible cards, reduced motion', () => {
  test.use({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })

  test('folds without a transition', async ({ page }) => {
    await openDashboard(page)
    const body = page.getByRole('region', { name: 'Modes' }).locator('.tile-body')
    expect(await body.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s')
    await setFolded(page, page.locator('body'), 'Modes', true)
    await setFolded(page, page.locator('body'), 'Modes', false)
  })

})

test.describe('collapsible cards, motion allowed', () => {
  test.use({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference' })

  test('the fold is a short transition', async ({ page }) => {
    await openDashboard(page)
    const d = await page.getByRole('region', { name: 'Modes' }).locator('.tile-body').evaluate((el) => getComputedStyle(el).transitionDuration)
    expect(Number.parseFloat(d)).toBeGreaterThan(0)
    expect(Number.parseFloat(d)).toBeLessThanOrEqual(0.25)
  })
})
