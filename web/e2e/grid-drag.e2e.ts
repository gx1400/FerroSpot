// Dragging on the desktop grid (#426): a card's move and resize handles
// follow a mouse or a finger, snapped to cells, with a dashed placeholder
// where the card will land and the cards in its way moved down while the
// pointer moves. Escape, or a window that crosses the narrow breakpoint,
// puts everything back; the drop is stored. Faint column guides show only
// while editing.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { resetLayout } from './auth.ts'
import { issue, TARGETS } from './targets.ts'

const LAYOUT_KEY = 'ferrospot.dashboard.layout.desktop'

test.beforeEach(({ request }) => resetLayout(request, TARGETS.sim))
test.afterEach(({ request }) => resetLayout(request, TARGETS.sim))

async function editDashboard(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${TARGETS.sim}/`)
  await expect(page.getByRole('region', { name: 'Now' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit layout' }).click()
}

const said = (page: Page) => page.locator('.dash-toolbar [role="status"]')
const top = async (page: Page, id: string) => (await page.locator(`[data-card="${id}"]`).boundingBox())!.y
const stored = async (page: Page, id: string) => {
  const raw = await page.evaluate((k) => localStorage.getItem(k), LAYOUT_KEY)
  return raw ? JSON.parse(raw).items?.find((i: { id: string }) => i.id === id) : undefined
}

/** One column's pitch (a column and a gap) and one row's, in px. */
const pitch = (page: Page) =>
  page.locator('.grid').evaluate((el) => {
    const s = getComputedStyle(el)
    const gap = Number.parseFloat(s.columnGap)
    return { x: (el.clientWidth - 11 * gap) / 12 + gap, y: Number.parseFloat(s.gridAutoRows) + Number.parseFloat(s.rowGap) }
  })

/** Presses the mouse on a handle and moves it by `dx`, `dy`, without letting go. */
async function hold(page: Page, name: string, dx: number, dy: number) {
  const handle = page.getByRole('button', { name, exact: true })
  await handle.scrollIntoViewIfNeeded()
  const b = (await handle.boundingBox())!
  const x = b.x + b.width / 2
  const y = b.y + b.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2)
  await page.mouse.move(x + dx, y + dy)
}

test('the move handle drags a card to cells, pushing others down; Escape puts it all back', { annotation: issue(426) }, async ({
  page,
}) => {
  await editDashboard(page)
  // Faint guides for the columns while editing, none while viewing.
  const grid = page.locator('.grid')
  expect(await grid.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('repeating-linear-gradient')
  await expect(page.getByRole('button', { name: 'Move Now' })).toHaveAttribute('title', 'Drag to move')
  const p = await pitch(page)
  const activity = await top(page, 'activity')
  // Now, to the other half: Activity is in its way.
  await hold(page, 'Move Now', 6 * p.x, 0)
  const placeholder = page.locator('.grid-placeholder')
  await expect(placeholder).toBeVisible()
  expect(await placeholder.evaluate((el) => getComputedStyle(el).borderStyle)).toContain('dashed')
  await expect.poll(() => top(page, 'activity')).toBeGreaterThan(activity + 100)
  // Nothing is stored until the drop.
  expect(await stored(page, 'now')).toBeUndefined()
  expect(await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).toHaveProperty('violations', [])
  await page.keyboard.press('Escape')
  await expect(placeholder).toHaveCount(0)
  await expect(said(page)).toContainText('Now: move cancelled, back at column 1, row 1')
  await expect.poll(() => top(page, 'activity')).toBe(activity)
  await page.mouse.up()
  expect(await stored(page, 'now')).toBeUndefined()
  // Still editing; the next drag lands and is kept.
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
  await hold(page, 'Move Now', 6 * p.x + p.x / 3, p.y / 3)
  await page.mouse.up()
  await expect(said(page)).toContainText(/^Now: column 7, row 1, 6 wide, 13 tall; \d cards? moved down/)
  expect(await stored(page, 'now')).toEqual({ id: 'now', x: 6, y: 0, w: 6, h: 13 })
  expect(await stored(page, 'activity')).toMatchObject({ x: 6, y: 13 })
  await page.getByRole('button', { name: 'Done' }).click()
  expect(await grid.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe('none')
})

test('the resize handle drags a card bigger by whole cells, and stops at its smallest size', { annotation: issue(426) }, async ({
  page,
}) => {
  await editDashboard(page)
  const p = await pitch(page)
  const slot = page.locator('[data-card="networks"]')
  const before = (await slot.boundingBox())!
  // Past its smallest size the card stops; it never shrinks under it.
  await hold(page, 'Resize Networks', -3 * p.x, -5 * p.y)
  await expect(page.locator('.grid-placeholder')).toBeVisible()
  const small = (await slot.boundingBox())!
  expect(Math.round(small.width)).toBe(Math.round(before.width))
  expect(Math.round(small.height)).toBe(Math.round(4 * p.y - (p.y - 24)))
  await page.mouse.up()
  // Its smallest: 3 wide (where it was), 4 tall.
  await expect(said(page)).toContainText(/^Networks: column 7, row 18, 3 wide, 4 tall/)
  expect(await stored(page, 'networks')).toEqual({ id: 'networks', x: 6, y: 17, w: 3, h: 4 })
  await hold(page, 'Resize Networks', p.x * 0.7, p.y * 1.3)
  await page.mouse.up()
  await expect(said(page)).toContainText(/^Networks: column 7, row 18, 4 wide, 5 tall/)
  expect(await stored(page, 'networks')).toEqual({ id: 'networks', x: 6, y: 17, w: 4, h: 5 })
})

test('a wheel that scrolls <main> while a handle is held counts in the drag', { annotation: issue(956) }, async ({ page }) => {
  await editDashboard(page)
  const p = await pitch(page)
  const slot = page.locator('[data-card="networks"]')
  const rows = Math.round(((await slot.boundingBox())!.height + (p.y - 24)) / p.y)
  const main = page.locator('main')
  const scrolled = () => main.evaluate((el) => el.scrollTop)
  // The pointer stays put; the wheel scrolls <main> (the window never does, decision 76).
  await hold(page, 'Resize Networks', 0, 0)
  const from = await scrolled()
  await page.mouse.wheel(0, 2 * p.y)
  await expect.poll(scrolled).toBeGreaterThan(from + p.y)
  const by = Math.round(((await scrolled()) - from) / p.y)
  await expect.poll(async () => Math.round(((await slot.boundingBox())!.height + (p.y - 24)) / p.y)).toBe(rows + by)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await page.mouse.up()
  expect((await stored(page, 'networks'))?.h).toBe(rows + by)
})

test('a window that crosses the narrow breakpoint ends a drag, as Escape does, and stays in edit mode', { annotation: issue(426) }, async ({
  page,
}) => {
  await editDashboard(page)
  const p = await pitch(page)
  await hold(page, 'Move Now', 6 * p.x, 0)
  await expect(page.locator('.grid-placeholder')).toBeVisible()
  await page.setViewportSize({ width: 1100, height: 900 })
  await expect(page.locator('.grid')).toHaveAttribute('data-breakpoint', 'desktopNarrow')
  await expect(page.locator('.grid-placeholder')).toHaveCount(0)
  await expect(said(page)).toContainText('Now: move cancelled, back at column 1, row 1')
  await page.mouse.up()
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
  expect(await stored(page, 'now')).toBeUndefined()
})

test('a finger drags the move handle, and the page still scrolls by touch elsewhere', { annotation: issue(426) }, async ({
  page,
}) => {
  await editDashboard(page)
  const p = await pitch(page)
  const b = (await page.getByRole('button', { name: 'Move Now' }).boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  const at = (dx: number, dy: number) => [{ x: b.x + b.width / 2 + dx, y: b.y + b.height / 2 + dy }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0, 0) })
  for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i * p.x, 0) })
  await expect(page.locator('.grid-placeholder')).toBeVisible()
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect.poll(() => stored(page, 'now')).toEqual({ id: 'now', x: 6, y: 0, w: 6, h: 13 })
  // Only the handles take the pan from the page.
  expect(await page.locator('[data-card="radio"] .tile-body').evaluate((el) => getComputedStyle(el).touchAction)).toBe('auto')
})
