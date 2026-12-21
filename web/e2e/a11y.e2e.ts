// Accessibility (decision 54): axe-core on every route in light and dark
// mode, plus the first-start and invalid-config states and the sheets,
// palette and edit mode; an accessible name on every control; keyboard
// reach, operation and visible focus.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { BUDGETS } from './budgets.ts'
import { AXE_GAPS } from './gaps.ts'
import { triage } from './lib/axe.ts'
import { unnamed } from './lib/names.ts'
import { wentPast } from './lib/tab.ts'
import {
  ACTIVITY_ROWS,
  CALL_ROWS,
  openRoute,
  report,
  waitForActivity,
  waitForCalls,
  waitForRouteData,
} from './lib/browser.ts'
import { ROUTES, type Route } from './routes.ts'
import { issue, TARGETS } from './targets.ts'

/** Every WCAG 2.0, 2.1 and 2.2 level A and AA rule axe has. */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
/** Rules axe ships turned off, switched on here: `target-size` (WCAG 2.5.8,
 * 24 px targets) is tagged wcag22aa but disabled by default in axe 4.x, so
 * the tags alone never ran it. */
const ALSO = { 'target-size': { enabled: true } }

/** Let opening animations (a sheet fading in, ≤ 200 ms) end, so contrast is
 * measured on what people read, not on a half-transparent first frame.
 * Endless ones (the on-air pulse) are left running. */
async function animationsDone(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  )
}

async function analyze(page: Page) {
  await animationsDone(page)
  // options() replaces the options object, so it goes before withTags().
  return (await new AxeBuilder({ page }).options({ rules: ALSO }).withTags(WCAG).analyze()).violations
}

/** Fail on serious or critical axe findings that are not a known gap;
 * `soft` checks every step before failing. */
async function axe(page: Page, { soft = false } = {}) {
  const violations = await analyze(page)
  report('axe violations (all impacts)', violations.length)
  for (const v of violations) {
    test.info().annotations.push({
      type: `axe ${v.impact}`,
      description: `${v.id}: ${v.help} (${v.nodes.length} element(s)) ${v.helpUrl}`,
    })
  }
  const { fresh, known } = triage(violations, BUDGETS.a11yFailImpacts, AXE_GAPS)
  for (const g of known) {
    test.info().annotations.push({
      type: 'axe known gap',
      description: `${g.rule} on ${g.target}: https://github.com/gx1400/FerroSpot/issues/${g.issue}`,
    })
  }
  const check = soft ? expect.soft : expect
  check(fresh, 'serious or critical axe violations').toEqual([])
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`axe, ${scheme} mode`, () => {
    test.use({ colorScheme: scheme })
    for (const route of ROUTES) {
      test(`${route.name} (${route.path})`, async ({ page }) => {
        await openRoute(page, TARGETS.sim, route)
        await waitForRouteData(page, route)
        await axe(page)
      })
    }
    test('first start (no config)', async ({ page }) => {
      await page.goto(TARGETS.fresh)
      await expect(page.getByTestId('config')).toHaveAttribute('aria-busy', 'false')
      await axe(page)
    })
    test('invalid config', async ({ page }) => {
      await page.goto(TARGETS.invalid)
      await expect(page.getByTestId('config')).toHaveAttribute('aria-busy', 'false')
      await axe(page)
    })
  })
}

/** Fail on any control, link, field, dialog, image or landmark without a
 * name, or with a generic one ("button", "icon"), in the page as the
 * accessibility tree exposes it. */
async function named(page: Page) {
  const missing = unnamed(await page.locator('body').ariaSnapshot())
  report('elements without a name', missing.length)
  expect(missing.map((m) => m.line), 'elements without a useful accessible name').toEqual([])
}

test.describe('accessible names', () => {
  for (const route of ROUTES) {
    test(`${route.name} (${route.path})`, async ({ page }) => {
      await openRoute(page, TARGETS.sim, route)
      await waitForRouteData(page, route)
      await named(page)
    })
  }
  test('first start and invalid config', async ({ page }) => {
    for (const target of [TARGETS.fresh, TARGETS.invalid]) {
      await page.goto(target)
      await expect(page.getByTestId('config')).toHaveAttribute('aria-busy', 'false')
      await named(page)
    }
  })
  test('sheets, palette and edit mode', async ({ page }) => {
    await page.goto(TARGETS.sim)
    await waitForCalls(page, 2)
    for (const open of OPEN_STATES) {
      await test.step(open.name, async () => {
        await open.open(page)
        await named(page)
        await open.close(page)
      })
    }
  })
})

/** Dashboard states beyond the first paint: each opens and closes itself. */
const OPEN_STATES: { name: string; open: (p: Page) => Promise<unknown>; close: (p: Page) => Promise<unknown> }[] = [
  {
    name: 'call sheet',
    open: async (p) => {
      await p.locator(`${CALL_ROWS} button`).first().click()
      await expect(p.getByRole('dialog')).toBeVisible()
    },
    close: (p) => p.keyboard.press('Escape'),
  },
  {
    name: 'command palette',
    open: async (p) => {
      await p.keyboard.press('Control+k')
      await expect(p.getByRole('dialog', { name: 'Command palette' })).toBeVisible()
    },
    close: (p) => p.keyboard.press('Escape'),
  },
  {
    name: 'display settings',
    open: async (p) => {
      await p.getByRole('button', { name: 'Display settings' }).first().click()
      await expect(p.getByRole('dialog')).toBeVisible()
    },
    close: (p) => p.keyboard.press('Escape'),
  },
  {
    name: 'program your radio',
    open: async (p) => {
      await p.getByTestId('program-radio').click()
      await expect(p.getByRole('dialog', { name: 'Program your radio' })).toBeVisible()
    },
    close: (p) => p.keyboard.press('Escape'),
  },
  {
    name: 'edit layout',
    open: async (p) => {
      await p.getByRole('button', { name: 'Edit layout' }).click()
      await expect(p.getByRole('button', { name: /^Move .* down$/ }).first()).toBeVisible()
    },
    close: (p) => p.getByRole('button', { name: 'Done' }).click(),
  },
]

for (const scheme of ['light', 'dark'] as const) {
  test(`axe on the sheets, palette and edit mode, ${scheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await page.goto(TARGETS.sim)
    await waitForCalls(page, 2)
    for (const open of OPEN_STATES) {
      await test.step(open.name, async () => {
        await open.open(page)
        await axe(page, { soft: true })
        await open.close(page)
      })
    }
  })
}

const TAB_ID = 'data-ux-tab'

/**
 * Every element a keyboard user should be able to reach. Each is tagged with
 * an id, because live content (a call row's name changes when the call ends)
 * would make its markup a moving key.
 */
async function focusables(page: Page): Promise<{ id: string; html: string }[]> {
  return page.evaluate((attr) => {
    const sel =
      'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
    return [...document.querySelectorAll<HTMLElement>(sel)]
      .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')
      // tabindex="-1" takes a control out of the Tab order on purpose: the
      // rows of a roving-tabindex list (Activity) are one Tab stop, then the
      // arrow keys, which their own test covers.
      .filter((el) => el.tabIndex >= 0)
      .map((el, i) => {
        el.setAttribute(attr, String(i))
        return { id: String(i), html: el.outerHTML.slice(0, 120) }
      })
  }, TAB_ID)
}

/** The focused element and whether it shows a visible focus indicator, and
 * the tagged elements out of the Tab order right now (`out`). */
async function focused(page: Page) {
  return page.evaluate((attr) => {
    const out = [...document.querySelectorAll<HTMLElement>(`[${attr}]`)]
      .filter(
        (el) =>
          el.getClientRects().length === 0 || getComputedStyle(el).visibility === 'hidden' || el.tabIndex < 0,
      )
      .map((el) => el.getAttribute(attr) ?? '')
    const el = document.activeElement as HTMLElement | null
    if (!el || el === document.body) return { id: '', html: '', visible: false, out }
    const s = getComputedStyle(el)
    const outline = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0
    const ring = s.boxShadow !== 'none'
    return {
      id: el.getAttribute(attr) ?? '',
      html: el.outerHTML.slice(0, 120),
      visible: outline || ring,
      out,
    }
  }, TAB_ID)
}

/** Ids of tagged elements still on the page, shown and in the Tab order. A
 * call row can drop off the end of the live list while we tab, and a new call
 * at the top takes the Activity list's one Tab stop from the row that had it
 * (roving tabindex, before the list has had focus): neither can be reached
 * then. The row that took the stop is reached in its place, and the list's
 * keyboard test checks that it stays one Tab stop. */
async function stillShown(page: Page): Promise<Set<string>> {
  const ids = await page.evaluate(
    (attr) =>
      [...document.querySelectorAll<HTMLElement>(`[${attr}]`)]
        .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')
        .filter((el) => el.tabIndex >= 0)
        .map((el) => el.getAttribute(attr) ?? ''),
    TAB_ID,
  )
  return new Set(ids)
}

async function tabThrough(page: Page, route: Route) {
  const want = await focusables(page)
  const reached = new Set<string>()
  const invisible: string[] = []
  // Live content can take a control out of the Tab order for a while and
  // put it back: the status bar's health pill shows only while the bar is
  // folded (#324), which comes and goes with the calls. One that was out of
  // the order when Tab went past it could not be reached then, so it does
  // not count as missed.
  const skipped = new Set<string>()
  let last = -1
  // Live content may add tab stops while we go; allow for them, and stop
  // once everything has been reached.
  for (let i = 0; i < want.length * 2 + 10 && reached.size < want.length; i++) {
    await page.keyboard.press('Tab')
    const f = await focused(page)
    if (!f.html) continue
    if (!f.visible) invisible.push(f.html)
    if (f.id) {
      reached.add(f.id)
      const at = Number(f.id)
      for (const x of f.out) if (wentPast(last, at, Number(x))) skipped.add(x)
      last = at
    }
  }
  const shown = await stillShown(page)
  report(`${route.name}: focusable elements`, want.length)
  expect(
    want.filter((w) => !reached.has(w.id) && shown.has(w.id) && !skipped.has(w.id)).map((w) => w.html),
    'not reachable with Tab',
  ).toEqual([])
  expect(invisible, 'focused without a visible focus indicator').toEqual([])
}

test.describe('keyboard', () => {
  for (const route of ROUTES) {
    test(`${route.name} (${route.path}): every control is reachable with visible focus`, async ({
      page,
    }) => {
      await openRoute(page, TARGETS.sim, route)
      await waitForRouteData(page, route)
      await tabThrough(page, route)
    })
  }

  test('the System card opens and closes with the keyboard', async ({ page }) => {
    await page.goto(TARGETS.sim)
    // Its chevron (#260; every card has one, e2e/cards.e2e.ts).
    const toggle = page.getByTestId('system').getByRole('button', { name: 'System health details' })
    await toggle.focus()
    const isOpen = async () => (await toggle.getAttribute('aria-expanded')) === 'true'
    const before = await isOpen()
    await page.keyboard.press('Enter')
    await expect.poll(isOpen).toBe(!before)
    await page.keyboard.press('Space')
    await expect.poll(isOpen).toBe(before)
  })

  test('a call opens its details with Enter and Escape closes them', async ({ page }) => {
    await page.goto(TARGETS.sim)
    await waitForCalls(page, 3)
    const row = page.locator(`${CALL_ROWS} button`).nth(1)
    await row.focus()
    await page.keyboard.press('Enter')
    const sheet = page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('term').first()).toBeVisible()
    await axe(page)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    // Focus goes back where it was, so a keyboard user keeps their place.
    await expect.poll(() => page.evaluate(() => document.activeElement?.className)).toBe('call-row')
  })

  test('Activity: one Tab stop for the list, arrow keys move, Enter opens a call', async ({
    page,
  }) => {
    await page.goto(`${TARGETS.sim}/activity`)
    await waitForActivity(page, 3)
    // Calls keep arriving at the top while this runs, so a row's index can
    // change under the test: check the focused row, not an index.
    const focusedRow = () =>
      page.evaluate(() => {
        const b = document.activeElement
        const li = b?.closest('[data-testid="activity-list"] > li')
        return li && b?.classList.contains('arow')
          ? { pos: Number(li.getAttribute('aria-posinset')), size: Number(li.getAttribute('aria-setsize')), text: b.textContent }
          : undefined
      })
    // Roving tabindex: only one row is a Tab stop.
    await expect(page.locator(`${ACTIVITY_ROWS} button[tabindex="0"]`)).toHaveCount(1)
    await page.locator(`${ACTIVITY_ROWS} button`).first().focus()
    const before = await focusedRow()
    expect(before, 'a call row has focus').toBeDefined()
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => (await focusedRow())?.text, 'ArrowDown moves to another call').not.toBe(before?.text)
    // End reaches the last call, which the window had not drawn.
    await page.keyboard.press('End')
    await expect
      .poll(async () => {
        const f = await focusedRow()
        return f && f.pos === f.size
      }, 'End focuses the last call')
      .toBe(true)
    await page.keyboard.press('Home')
    await expect.poll(async () => (await focusedRow())?.pos ?? 99, 'Home goes back to the top').toBeLessThanOrEqual(2)
    await page.keyboard.press('Enter')
    const sheet = page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('term').first()).toBeVisible()
    await axe(page)
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    // Focus goes back to a call row, so a keyboard user keeps their place.
    await expect.poll(focusedRow, 'focus back on the call').toBeDefined()
  })

  test('the command palette opens with Ctrl+K and goes to a page with Enter', async ({ page }) => {
    await page.goto(TARGETS.sim)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard')
    await page.keyboard.press('Control+k')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    await expect(palette).toBeVisible()
    await expect(palette.getByRole('combobox')).toBeFocused()
    await axe(page)
    await page.keyboard.type('system')
    await page.keyboard.press('Enter')
    await expect(palette).toBeHidden()
    await expect(page).toHaveURL(/\/system$/)
    // In-app navigation moves focus to the new page's heading.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('System')
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
    // Escape closes it without going anywhere.
    await page.keyboard.press('Control+k')
    await expect(palette).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(palette).toBeHidden()
    await expect(page).toHaveURL(/\/system$/)
  })

  test('the dashboard pages on a phone switch with the arrow keys', async ({ page }) => {
    await page.setViewportSize({ width: BUDGETS.device.narrowWidthPx, height: 740 })
    await page.goto(TARGETS.sim)
    await waitForCalls(page, 1)
    const tabs = page.getByRole('tablist', { name: 'Dashboard pages' }).getByRole('tab')
    expect(await tabs.count(), 'more than one dashboard page').toBeGreaterThan(1)
    await tabs.first().focus()
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('ArrowRight')
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(tabs.nth(1)).toBeFocused()
    // The page shown is the one selected, and nothing else is reachable.
    await expect(page.locator('#dash-page-1')).toBeInViewport()
    await expect(page.locator('#dash-page-0')).toHaveAttribute('inert', '')
    await page.keyboard.press('ArrowLeft')
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('#dash-page-0')).toBeInViewport()
  })
})

// The route checks above open each page at desktop size; the phone dashboard
// is a different layout (curated, paged cards), so it gets its own.
test.describe(`axe, dashboard on a ${BUDGETS.device.narrowWidthPx} px phone`, () => {
  test.use({ viewport: { width: BUDGETS.device.narrowWidthPx, height: 740 } })
  for (const scheme of ['light', 'dark'] as const) {
    test(`every page, ${scheme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto(TARGETS.sim)
      await waitForCalls(page, 1)
      const tabs = page.getByRole('tablist', { name: 'Dashboard pages' }).getByRole('tab')
      const n = await tabs.count()
      for (let i = 0; i < n; i++) {
        await tabs.nth(i).click()
        await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true')
        await expect(page.locator(`#dash-page-${i}`)).toBeInViewport()
        await test.step(`page ${i + 1} of ${n}`, () => axe(page, { soft: true }))
      }
    })
  }
})

// A known gap that no longer shows is fixed: remove it from AXE_GAPS so the
// check covers those elements again.
test.describe('known axe gaps are still open', () => {
  for (const gap of AXE_GAPS) {
    test(`#${gap.issue}: ${gap.rule} on ${gap.path}`, { annotation: issue(gap.issue) }, async ({
      page,
    }) => {
      if (gap.width) await page.setViewportSize({ width: gap.width, height: 740 })
      await page.emulateMedia({ colorScheme: gap.scheme ?? 'light' })
      const instance = gap.instance ?? 'sim'
      await page.goto(TARGETS[instance] + gap.path)
      if (instance === 'sim' && gap.path === '/') await waitForCalls(page, 1)
      else await expect(page.getByTestId('config')).toHaveAttribute('aria-busy', 'false')
      const { known } = triage(await analyze(page), BUDGETS.a11yFailImpacts, AXE_GAPS)
      expect(known, `#${gap.issue} looks fixed: remove it from AXE_GAPS in e2e/gaps.ts`).toContain(gap)
    })
  }
})
