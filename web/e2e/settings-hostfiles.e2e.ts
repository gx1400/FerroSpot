// Settings → Host files as rows (#740, fs-ux's UI criteria section A): what
// needs a real browser. A row opened from the keyboard or by a link that
// names it, the layout on a phone and at 320 px, no animation, and an axe
// pass in both themes closed, open and with errors in the box of your own
// entries; the rows, their order and their text
// are in Settings.test.tsx. Nothing is applied: only the page is looked at. The
// System report is answered here, so the rows' text doesn't depend on what
// the instance under test has downloaded.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { animationsDone } from './lib/browser.ts'
import { issue, TARGETS } from './targets.ts'

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
const URL = `${TARGETS.sim}/settings/hostfiles`

async function axeClean(page: Page, within = '.cfg-content') {
  // Let the review sheet finish fading and sliding in: axe measures contrast
  // on what is painted now, and a button partway through its fade fails
  // (#900). Endless animations (the on-air pulse) are left running.
  await animationsDone(page)
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'target-size': { enabled: true } } })
    .withTags(WCAG)
    .include(within)
    .analyze()
  expect(violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

/** Answer the System report's host-file lines: one list checked, one that
 * came with FerroSpot, the rest unknown. */
async function report(page: Page) {
  const s = Math.floor(Date.now() / 1000)
  await page.route('**/api/v1/system', (route) =>
    route.fulfill({
      json: {
        services: [],
        resources: { uptime_secs: 60, budgets: { rss_bytes: 1, container_bytes: 1, idle_cpu_percent: 5 } },
        hostfiles: [
          { file: 'dmr_ids', source: 'download', url: 'https://radioid.net/static/user.csv', checked: s - 3 * 3600, entries: 312407, last_ok: true },
          { file: 'ysf_hosts', source: 'image', fetched: s - 4 * 86_400, entries: 1412 },
        ],
      },
    }),
  )
}

async function open(page: Page, hash = '') {
  await report(page)
  await page.goto(URL + hash)
  await expect(page.getByTestId('hostfiles-row-dmr-ids')).toContainText('312,407 entries')
}

const noSidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)

test('a row opens and closes from the keyboard, and Tab walks it in reading order', { annotation: issue(740) }, async ({ page }) => {
  await open(page)
  const header = page.getByRole('button', { name: /^Talkgroup names/ })
  await header.focus()
  const ring = await header.evaluate((b) => getComputedStyle(b).outlineStyle)
  expect(ring).not.toBe('none')
  await page.keyboard.press('Enter')
  await expect(header).toHaveAttribute('aria-expanded', 'true')
  const body = page.getByRole('group', { name: 'Talkgroup names' })
  await expect(body.getByRole('switch', { name: 'Download talkgroup names' })).toBeVisible()
  // The (i), the switch, the URL, then the next row's header (a row with
  // nothing to open has no stop).
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'About Download talkgroup names' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(body.getByRole('switch', { name: 'Download talkgroup names' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(body.getByRole('textbox', { name: 'Download the talkgroup names from' })).toBeFocused()
  // Back on the header, Space closes it again.
  await header.focus()
  await page.keyboard.press(' ')
  await expect(header).toHaveAttribute('aria-expanded', 'false')
  await expect(body).toBeHidden()
})

test('a link that names a row opens it under the status bar with the focus on its header', { annotation: issue(740) }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, '#talkgroups')
  const header = page.getByRole('button', { name: /^Talkgroup names/ })
  await expect(header).toHaveAttribute('aria-expanded', 'true')
  await expect(header).toBeFocused()
  await expect(page.getByRole('button', { name: /^DMR IDs/ })).toHaveAttribute('aria-expanded', 'false')
  // Clear of the sticky status bar (WCAG 2.4.11).
  const bar = await page.locator('header').first().boundingBox()
  const box = await header.boundingBox()
  expect(box!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height)
  await expect(header).toBeInViewport()
})

test('on a phone the name has the first line and the rest the second, with 44 px targets', { annotation: issue(740) }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  const row = page.getByTestId('hostfiles-row-dmr-ids')
  const name = await row.locator('.hf-name').boundingBox()
  const meta = await row.locator('.hf-meta').boundingBox()
  expect(meta!.y).toBeGreaterThanOrEqual(name!.y + name!.height - 1)
  for (const header of await page.getByTestId('hostfiles-rows').getByRole('button').all()) {
    expect((await header.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  expect(await noSidewaysScroll(page)).toBe(true)
  // Open, the fields take the full width and still nothing scrolls sideways.
  await page.getByRole('button', { name: /^DMR IDs/ }).click()
  await expect(page.getByRole('switch', { name: 'Download the DMR ID database' })).toBeVisible()
  expect(await noSidewaysScroll(page)).toBe(true)
})

test('at 320 px the rows reflow, closed and open', { annotation: issue(740) }, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await open(page)
  expect(await noSidewaysScroll(page)).toBe(true)
  await page.getByRole('button', { name: /^Talkgroup names/ }).click()
  await expect(page.getByRole('switch', { name: 'Download talkgroup names' })).toBeVisible()
  expect(await noSidewaysScroll(page)).toBe(true)
  // The M17 row with lines in its box: the help line's example wraps inside the row.
  await ownBox(page)
  expect(await noSidewaysScroll(page)).toBe(true)
  const m17 = page.getByRole('group', { name: 'M17 reflectors' })
  const row = (await m17.boundingBox())!
  const code = (await m17.locator('.hf-own .cfg-help code').boundingBox())!
  expect(code.width).toBeLessThanOrEqual(row.width)
  expect(code.x + code.width).toBeLessThanOrEqual(row.x + row.width + 1)
})

test('rows open without animation', { annotation: issue(740) }, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page)
  const header = page.getByRole('button', { name: /^DMR IDs/ })
  await header.click()
  const moving = await page.getByTestId('hostfiles-row-dmr-ids').evaluate((row) =>
    [row, ...row.querySelectorAll('.hf-head, .hf-head button, .hf-head svg, .hf-body')].filter((el) => {
      const s = getComputedStyle(el)
      return s.animationName !== 'none' || s.transitionDuration.split(',').some((d) => parseFloat(d) > 0)
    }).length,
  )
  expect(moving).toBe(0)
})

// Your own entries (#740 part B2, UI criteria sections B, C and E). The
// hotspot's check of the draft is answered here with mistakes on three
// lines, as it reports them (`list_line`, own_hosts.rs), so the page's
// layout with errors doesn't depend on the build under test.
const LINES = 'M17-ABC m17.example.org 17000\nM17-DEF\nM17-GHI bad_host 17000\nM17-JKL 192.0.2.7 70000'
const BAD = [
  { kind: 'shape', line: 2 },
  { kind: 'address', line: 3, value: 'bad_host' },
  { kind: 'port', line: 4, value: '70000' },
]

async function refuseLines(page: Page) {
  const errors = BAD.map((list_line) => ({ path: 'hostfiles.own.m17', message: `line ${list_line.line}: bad`, kind: 'invalid_value', list_line }))
  await page.route('**/api/v1/config/validate', (route) => route.fulfill({ status: 422, json: { errors } }))
}

/** Open the M17 row and type `text` into its box; the three mistakes show. */
async function ownBox(page: Page, text = LINES) {
  await refuseLines(page)
  await page.getByRole('button', { name: /^M17 reflectors/ }).click()
  const box = page.getByRole('textbox', { name: 'Your own entries M17 reflectors' })
  await box.fill(text)
  const errors = page.getByRole('group', { name: 'M17 reflectors' }).getByRole('list').getByRole('button')
  await expect(errors).toHaveCount(3)
  return { box, errors }
}

/** In view, under the status bar and above the review bar (WCAG 2.4.11). */
async function clearOfBars(page: Page, el: Locator) {
  const top = (await page.locator('header').first().boundingBox())!
  const bar = (await page.getByTestId('config-bar').boundingBox())!
  const box = (await el.boundingBox())!
  expect(box.y).toBeGreaterThanOrEqual(top.y + top.height)
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y + 1)
}

test('the box of your own entries on a phone: full width, 16 px text, a long line scrolls inside it', { annotation: issue(740) }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  const { box, errors } = await ownBox(page, `${LINES} # ${'a long note '.repeat(12)}`)
  const row = (await page.getByRole('group', { name: 'M17 reflectors' }).boundingBox())!
  expect((await box.boundingBox())!.width).toBeGreaterThanOrEqual(row.width - 1)
  expect(await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16)
  expect(await box.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  expect(await noSidewaysScroll(page)).toBe(true)
  await expect(page.getByRole('button', { name: /^M17 reflectors/ })).toContainText('3 lines need fixing')
  for (const e of await errors.all()) expect((await e.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  // An error is a button: its line is selected in the box.
  await errors.nth(1).click()
  await expect(box).toBeFocused()
  expect(await box.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('M17-GHI bad_host 17000')
})

test('on a short screen the box stops at 4 lines, and focus stays clear of the bars', { annotation: issue(740) }, async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 })
  await open(page)
  const { box, errors } = await ownBox(page, `${LINES}\n# five\n# six\n# seven\n# eight`)
  const height = (await box.boundingBox())!.height
  expect(height).toBeGreaterThanOrEqual(4 * 24)
  expect(height).toBeLessThan(5 * 24)
  expect(await box.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await box.focus()
  await clearOfBars(page, box)
  await errors.last().focus()
  await clearOfBars(page, errors.last())
})

test('the browser finds the mistakes itself, on the lines where they are now, while the hotspot is silent', { annotation: issue(740) }, async ({ page }) => {
  await open(page)
  // A hotspot that never answers the check.
  await page.route('**/api/v1/config/validate', () => {})
  await page.getByRole('button', { name: /^M17 reflectors/ }).click()
  const box = page.getByRole('textbox', { name: 'Your own entries M17 reflectors' })
  await box.pressSequentially(LINES.slice(0, -5))
  const errors = page.getByRole('group', { name: 'M17 reflectors' }).getByRole('list').getByRole('button')
  // The line being typed in waits for a pause; the others are there at once.
  await expect(errors).toHaveText(['Line 2: expected name, address, port.', 'Line 3: “bad_host” isn\'t an address. Use a hostname or an IP address.'])
  await box.pressSequentially(LINES.slice(-5))
  await expect(errors).toHaveCount(3)
  await expect(errors.last()).toHaveText('Line 4: the port must be a number from 1 to 65535.')
  await expect(page.getByRole('button', { name: /^M17 reflectors/ })).toContainText('3 lines need fixing')
  await expect(page.getByRole('button', { name: 'Review and apply' })).toBeDisabled()
  // A note typed in above moves every mistake down one line, and its button with it.
  await box.press('ControlOrMeta+Home')
  await box.pressSequentially('# mine\n')
  await expect(errors.first()).toHaveText('Line 3: expected name, address, port.')
  await errors.first().click()
  await expect(box).toBeFocused()
  expect(await box.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('M17-DEF')
})

test('Tab walks the (i), the box and its errors, and never types a tab', { annotation: issue(740) }, async ({ page }) => {
  await open(page)
  const { box, errors } = await ownBox(page)
  const tip = page.getByRole('button', { name: 'About Your own entries' })
  await page.getByRole('button', { name: /^M17 reflectors/ }).focus()
  await page.keyboard.press('Tab')
  await expect(tip).toBeFocused()
  // Esc closes the open tip and nothing else.
  await page.keyboard.press('Enter')
  await expect(page.getByText(/^Added to the downloaded list/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText(/^Added to the downloaded list/)).toBeHidden()
  await expect(box).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(box).toBeFocused()
  for (const e of await errors.all()) {
    await page.keyboard.press('Tab')
    await expect(e).toBeFocused()
  }
  await expect(box).toHaveValue(LINES)
})

// Review changes (#740 part B3, UI criteria 14 and 15), with the hotspot's
// own check and preview of the draft. Nothing is applied: the sheet is
// closed again. The simulator doesn't run M17, so no list is written for
// m17-gateway and nothing restarts; the M17 sentence is in Settings.test.tsx.
async function reviewOwn(page: Page, text: string) {
  await open(page)
  await page.getByRole('button', { name: /^M17 reflectors/ }).click()
  await page.getByRole('textbox', { name: 'Your own entries M17 reflectors' }).fill(text)
  await page.getByRole('button', { name: 'Review and apply' }).click()
  return page.getByRole('dialog', { name: 'Review changes' })
}

for (const scheme of ['light', 'dark'] as const) {
  test(`Review changes lists the box's lines under Host files and says what restarts, with no axe findings (${scheme})`, { annotation: issue(740) }, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    const sheet = await reviewOwn(page, 'M17-ABC m17.example.org 17000\n# the club\nM17-XYZ 192.0.2.10 17000')
    await expect(sheet.getByRole('heading', { name: /^Host files/ })).toBeVisible()
    await expect(sheet.getByText('M17 reflectors: Your own entries')).toBeVisible()
    await expect(sheet.locator('.cfg-own-lines li')).toHaveText(['Added: M17-ABC m17.example.org 17000', 'Added: # the club', 'Added: M17-XYZ 192.0.2.10 17000'])
    await expect(sheet.getByText('Nothing restarts; the change takes effect at once.')).toBeVisible()
    await axeClean(page, '[data-testid="config-review"]')
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    // Still a draft: the bar counts it, and the box keeps its text.
    await expect(page.getByTestId('config-bar')).toContainText('1 change')
  })
}

test('on a phone a long line of the box wraps inside the review sheet', { annotation: issue(740) }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const host = `${'reflector-with-a-long-name.'.repeat(4)}example.org`
  const sheet = await reviewOwn(page, `M17-ABC ${host} 17000`)
  const line = sheet.locator('.cfg-own-lines li')
  await expect(line).toHaveText(`Added: M17-ABC ${host} 17000`)
  const [inner, outer] = await Promise.all([line.boundingBox(), sheet.boundingBox()])
  expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width)
  expect(await sheet.evaluate((el) => [el, ...el.querySelectorAll('*')].every((e) => e.scrollWidth <= e.clientWidth + 1))).toBe(true)
  expect(await noSidewaysScroll(page)).toBe(true)
})

for (const scheme of ['light', 'dark'] as const) {
  test(`no axe findings with the rows closed, one open, and the box with errors (${scheme})`, { annotation: issue(740) }, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await open(page)
    await axeClean(page)
    await page.getByRole('button', { name: /^Talkgroup names/ }).click()
    await expect(page.getByRole('switch', { name: 'Download talkgroup names' })).toBeVisible()
    await axeClean(page)
    await ownBox(page)
    await axeClean(page)
  })
}
