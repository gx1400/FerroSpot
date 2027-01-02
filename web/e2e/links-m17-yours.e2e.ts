// Reflectors of your own in the M17 picker (#740, UI criteria 23 to 27):
// the *Yours* tag on a match, in text and in its accessible name, where the
// list has it; the address of one only you have, found by search and never
// wider than the tile; *Add it to your own entries* under a name that isn't
// listed, which opens the M17 row of Settings → Host files; no axe findings
// in either theme.
//
// Deterministic: the suite's hotspots don't run M17, so the simulator's
// first snapshot is rewritten in the browser (M17 on and linked) and later
// status events are dropped, as in now-links.e2e.ts; `GET /api/v1/links` is
// a fixture, as `links/m17.rs` answers it.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
const LONG = 'a-reflector-with-a-very-long-hostname.club.example.org'
const LINKS = {
  providers: [
    {
      mode: 'm17',
      call_mode: 'M17',
      capabilities: {
        how: 'restart',
        actions: ['link', 'unlink'],
        targets: {
          kind: 'm17-reflectors',
          format: '<reflector> <module>',
          reflectors: ['M17-DEMO', 'M17-M17', 'M17-SEC', 'M17-USA', 'M17-XOR'],
          own: [
            { name: 'M17-SEC', address: LONG, replaces: false },
            { name: 'M17-USA', address: '192.0.2.5', replaces: true },
          ],
          modules: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
          current: { reflector: 'M17-DEMO', module: 'C' },
        },
      },
      state: {},
    },
  ],
}

type Listener = EventListenerOrEventListenerObject

/** Runs in the page before the app: the first snapshot says M17 is on and
 * linked, later status events are dropped. */
function pinStream() {
  const DROP = new Set(['call', 'modem', 'link', 'health', 'service'])
  const Orig = window.EventSource
  const rewrite = (data: string): string => {
    const snap = JSON.parse(data) as { status: Record<string, unknown> }
    const since = new Date(Date.now() - 600_000).toISOString()
    snap.status.modes = { M17: { enabled: true, supported: true } }
    snap.status.m17_gateway = { action: 'linking', reason: 'established', reflector: 'M17-DEMO', module: 'C', since }
    return JSON.stringify(snap)
  }
  function Pinned(url: string | URL, init?: EventSourceInit): EventSource {
    const source = new Orig(url, init)
    const add = source.addEventListener.bind(source) as (type: string, l: Listener, o?: boolean | AddEventListenerOptions) => void
    source.addEventListener = ((type: string, l: Listener | null, o?: boolean | AddEventListenerOptions) => {
      if (!l || DROP.has(type)) return
      if (type !== 'snapshot') return add(type, l, o)
      const deliver = (ev: Event) => (typeof l === 'function' ? l.call(source, ev) : l.handleEvent(ev))
      add(type, (ev) => deliver(new MessageEvent('snapshot', { data: rewrite((ev as MessageEvent<string>).data) })), o)
    }) as EventSource['addEventListener']
    return source
  }
  window.EventSource = Object.assign(Pinned, { CONNECTING: 0, OPEN: 1, CLOSED: 2 } as const) as unknown as typeof EventSource
}

/** Networks with the M17 tile, and its search field. */
async function openM17(page: Page) {
  await page.addInitScript(pinStream)
  await page.route('**/api/v1/links', (route) => route.fulfill({ json: LINKS }))
  await page.goto(`${TARGETS.sim}/networks`)
  const tile = page.getByTestId('networks-m17')
  const field = tile.getByRole('searchbox', { name: 'Find an M17 reflector' })
  await expect(field).toBeVisible()
  return { tile, field }
}

async function axeClean(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .options({ rules: { 'target-size': { enabled: true } } })
    .withTags(WCAG)
    .include('[data-testid="networks-m17"]')
    .analyze()
  expect(violations.map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

for (const scheme of ['light', 'dark'] as const) {
  test(`yours carry the tag where the list has them, with no axe findings (${scheme})`, { annotation: issue(740) }, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    const { tile, field } = await openM17(page)
    await field.fill('m17-')
    const matches = tile.getByRole('list', { name: 'Matching M17 reflectors' }).getByRole('button')
    // In list order: yours aren't a group at the top.
    await expect(matches).toHaveText([/^M17-DEMO$/, /^M17-M17$/, /^M17-SEC .* Yours$/, /^M17-USA Yours$/, /^M17-XOR$/])
    const mine = tile.getByRole('button', { name: `M17-SEC, ${LONG}, yours` })
    await expect(mine.locator('.link-tag')).toHaveText('Yours')
    await expect(mine).toContainText(LONG)
    // The tag sits right after the name, the address after the tag.
    const x = async (sel: string) => (await mine.locator(sel).boundingBox())!
    const [name, tag, address] = [await x('.link-name'), await x('.link-tag'), await x('.m17-address')]
    expect(tag.y).toBeLessThan(name.y + name.height)
    expect(tag.x).toBeGreaterThan(name.x)
    expect(address.y > tag.y || address.x > tag.x).toBe(true)
    await expect(tile.getByRole('button', { name: 'M17-USA, yours' })).not.toContainText('192.0.2.5')
    await axeClean(page)
    // Chosen (pressed), the tag still passes contrast; found by its address.
    await field.fill('club.example')
    await expect(matches).toHaveCount(1)
    await mine.click()
    await expect(field).toHaveValue('M17-SEC')
    await expect(mine).toHaveAttribute('aria-pressed', 'true')
    await axeClean(page)
    // One of yours is a listed reflector: nothing warns about it.
    await expect(tile.getByTestId('link-error-m17-reflector')).toHaveCount(0)
    // Yours: the one-letter field, focused, with no warning (#844).
    const letter = tile.getByLabel('Module (A–Z)')
    await expect(letter).toBeFocused()
    await letter.fill('c')
    await expect(tile.getByTestId('link-warning-m17-module')).toHaveCount(0)
    await expect(tile.getByRole('button', { name: 'Link to M17-SEC C' })).toBeEnabled()
  })
}

test('a name that is not listed offers your own entries, which opens the M17 row of Host files', { annotation: issue(740) }, async ({ page }) => {
  const { tile, field } = await openM17(page)
  await field.fill('m17-nope')
  await field.press('Enter')
  const error = tile.getByTestId('link-error-m17-reflector')
  await expect(error).toHaveText("M17-NOPE isn't in the M17 reflector list. Pick one from the matches. Add it to your own entries")
  await axeClean(page)
  // Reached with Tab right after the field it is about.
  await expect(field).toBeFocused()
  await page.keyboard.press('Tab')
  const link = error.getByRole('link', { name: 'Add it to your own entries' })
  await expect(link).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/settings\/hostfiles#m17$/)
  const row = page.getByRole('button', { name: /^M17 reflectors/ })
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  await expect(row).toBeFocused()
})

test('390 px: a long address of yours wraps inside its match, nothing scrolls sideways', { annotation: issue(740) }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { tile, field } = await openM17(page)
  await field.fill('m17-s')
  const mine = tile.getByRole('button', { name: `M17-SEC, ${LONG}, yours` })
  await expect(mine).toBeVisible()
  const [inner, outer] = await Promise.all([mine.boundingBox(), tile.boundingBox()])
  expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width)
  expect(await mine.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect((await mine.boundingBox())!.height).toBeGreaterThanOrEqual(44)
})
