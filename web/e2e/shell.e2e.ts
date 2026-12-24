// The shell's edges (#130, UI criteria lines 5, 6 and 8 to 10): one line runs
// the full window width under the status bar, across the sidebar; the
// sidebar's foot ends in two icon buttons; Search is an icon without a box
// below 1440 px and a field as tall as a pill from there.
import { expect, test, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

const collapse = (page: Page) => page.addInitScript(() => localStorage.setItem('ferrospot.sidebar', 'collapsed'))

for (const width of [800, 1024, 1280, 1440] as const) {
  for (const collapsed of [false, true]) {
    // The 600–1023 px rail has no collapsed form.
    if (width < 1024 && collapsed) continue
    test.describe(`${width} px, sidebar ${collapsed ? 'collapsed' : 'expanded'}`, () => {
      test.use({ viewport: { width, height: 800 } })

      test('one line runs under the status bar and the brand row', { annotation: issue(130) }, async ({ page }) => {
        if (collapsed) await collapse(page)
        await page.goto(`${TARGETS.sim}/`)
        const edge = (selector: string) =>
          page.locator(selector).evaluate((el) => {
            const r = el.getBoundingClientRect()
            const s = getComputedStyle(el)
            return { left: r.left, right: r.right, bottom: r.bottom, line: `${s.borderBottomWidth} ${s.borderBottomStyle} ${s.borderBottomColor}` }
          })
        const bar = await edge('.status-bar')
        const brand = await edge('.sidebar .brand')
        const side = await edge('.sidebar')
        expect(brand.line).toBe(bar.line)
        expect(brand.line).toMatch(/^1px solid /)
        expect(Math.abs(brand.bottom - bar.bottom)).toBeLessThanOrEqual(0.5)
        // From the window's edge to the sidebar's own edge line, where the bar starts.
        expect(brand.left).toBeLessThanOrEqual(0.5)
        expect(Math.abs(brand.right - side.right)).toBeLessThanOrEqual(1)
        expect(Math.abs(bar.left - side.right)).toBeLessThanOrEqual(0.5)
        expect(bar.right).toBe(width)
      })

      test('the foot ends in the Appearance and Collapse icon buttons', { annotation: issue(130) }, async ({ page }) => {
        if (collapsed) await collapse(page)
        await page.goto(`${TARGETS.sim}/`)
        const tools = page.locator('.sidebar-tools')
        const appearance = tools.getByRole('button', { name: 'Appearance: Auto' })
        const toggle = tools.getByRole('button', { name: 'Collapse sidebar' })
        await expect(appearance).toBeVisible()
        const a = (await appearance.boundingBox())!
        // 36 px with a mouse (Desktop Chrome); 44 px on touch comes from the same rule.
        expect([a.width, a.height]).toEqual([36, 36])
        if (width < 1024) {
          await expect(toggle).toBeHidden()
        } else {
          await expect(toggle).toHaveAttribute('aria-pressed', String(collapsed))
          const c = (await toggle.boundingBox())!
          expect([c.width, c.height]).toEqual([36, 36])
          if (collapsed) {
            // One per row, like the other rail icons.
            expect(c.y).toBeGreaterThanOrEqual(a.y + a.height)
            expect(Math.abs(c.x - a.x)).toBeLessThanOrEqual(0.5)
          } else {
            // One row: Appearance at the inline start, Collapse at the inline end.
            expect(c.y).toBe(a.y)
            expect(c.x).toBeGreaterThan(a.x + a.width)
          }
        }
        // After Sign out in the Tab order; keyboard focus shows the name as a tooltip.
        await tools.getByRole('button', { name: 'Sign out' }).focus()
        await page.keyboard.press('Tab')
        await expect(appearance).toBeFocused()
        const tip = () => appearance.evaluate((el) => {
          const s = getComputedStyle(el, '::after')
          return `${s.display} ${s.content}`
        })
        expect(await tip()).toBe('block "Appearance: Auto"')
        await page.keyboard.press('Escape')
        expect(await tip()).not.toContain('Appearance')
        if (width >= 1024) {
          await page.keyboard.press('Tab')
          await expect(toggle).toBeFocused()
        }
      })

      // WCAG 1.4.13: the pointer can move from the button onto its tip
      // without the tip going away on the way, and Escape dismisses it.
      test('a foot button\'s tooltip stays open from the button to the tip, and Escape hides it', { annotation: issue(130) }, async ({ page }) => {
        if (collapsed) await collapse(page)
        await page.goto(`${TARGETS.sim}/`)
        const tools = page.locator('.sidebar-tools')
        const buttons = [tools.getByRole('button', { name: 'Appearance: Auto' })]
        if (width >= 1024) buttons.push(tools.getByRole('button', { name: 'Collapse sidebar' }))
        for (const button of buttons) {
          const b = (await button.boundingBox())!
          const y = b.y + b.height / 2
          const from = b.x + b.width / 2
          await page.mouse.move(from, y)
          // Measured while shown: a hidden tip has no width.
          const tip = await button.evaluate((el) => {
            const s = getComputedStyle(el, '::after')
            // The tip opens towards the side its margin is on.
            return { width: parseFloat(s.width), toStart: parseFloat(s.marginInlineEnd) > 0 }
          })
          expect(tip.width).toBeGreaterThan(0)
          const dir = tip.toStart ? -1 : 1
          // From the button's centre across the gap to the tip's middle.
          const distance = b.width / 2 + 4 + tip.width / 2
          for (let d = 0; d <= distance; d += 1) {
            await page.mouse.move(from + dir * d, y)
            const shown = await button.evaluate((el) => getComputedStyle(el, '::after').display)
            expect(shown, `${d} px from the centre`).toBe('block')
          }
          // Escape hides it with focus elsewhere; back once the pointer has
          // left and returned.
          const visible = () => button.evaluate((el) => {
            const s = getComputedStyle(el, '::after')
            return `${s.display} ${s.content}`
          })
          const name = (await button.getAttribute('aria-label'))!
          await page.keyboard.press('Escape')
          expect(await visible()).not.toBe(`block "${name}"`)
          await page.mouse.move(0, 400)
          await page.mouse.move(from, y)
          expect(await visible()).toBe(`block "${name}"`)
          await page.mouse.move(0, 0)
        }
      })
    })
  }
}

const TRANSPARENT = 'rgba(0, 0, 0, 0)'

test.describe('Search', () => {
  test('is an icon with no fill or border at rest below 1440 px', { annotation: issue(130) }, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${TARGETS.sim}/`)
    const search = page.getByRole('button', { name: 'Search, Ctrl K' })
    await expect(search).toBeVisible()
    for (const part of [search, search.locator('.search-box')]) {
      const s = await part.evaluate((el) => {
        const c = getComputedStyle(el)
        return { bg: c.backgroundColor, border: c.borderTopWidth === '0px' ? 'rgba(0, 0, 0, 0)' : c.borderTopColor }
      })
      expect(s).toEqual({ bg: TRANSPARENT, border: TRANSPARENT })
    }
    await expect(search.locator('.search-label')).toBeHidden()
    await search.hover()
    await expect.poll(() => search.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(TRANSPARENT)
  })

  test('is a field as tall as a pill from 1440 px, with a 36 px target', { annotation: issue(130) }, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 })
    await page.goto(`${TARGETS.sim}/`)
    const search = page.getByRole('button', { name: 'Search, Ctrl K' })
    const box = search.locator('.search-box')
    await expect(search.locator('.search-label')).toBeVisible()
    await expect(search.locator('kbd')).toBeVisible()
    const pill = (await page.locator('.status-bar .pill').first().boundingBox())!
    const field = (await box.boundingBox())!
    expect(Math.abs(field.height - pill.height)).toBeLessThanOrEqual(1)
    expect((await search.boundingBox())!.height).toBeGreaterThanOrEqual(36)
    const look = await box.evaluate((el) => {
      const c = getComputedStyle(el)
      return { bg: c.backgroundColor, border: c.borderTopWidth }
    })
    expect(look.bg).not.toBe(TRANSPARENT)
    expect(look.border).toBe('1px')
  })
})
