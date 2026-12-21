// Cards keep their content inside the card (#428), in a one-column desktop
// card (~305 px) and on a phone, in both themes. Now: a long name and
// location wrap under the callsign, and the *Before that* times stay in.
// Satellites: with the list open and a full sky (BeiDou's three-digit PRNs,
// twenty rows) the table scrolls sideways in its own named, focusable region.
import { expect, test, type Page } from '@playwright/test'
import { resetLayout } from './auth.ts'
import { WIRE } from '../src/gps/fixture.ts'
import { issue, TARGETS } from './targets.ts'

/** Worst case for width: 14 used of 20 visible, BeiDou PRNs 201-220. */
const SKY = {
  ...WIRE,
  fix: { ...WIRE.fix, used: 14, visible: 20 },
  satellites: Array.from({ length: 20 }, (_, i) => [201 + i, 3, (i * 37) % 360, 10 + ((i * 7) % 80), 23 + i, i < 14]),
}

const NAME = 'Kevin'
const LOCATION = 'Ormond Beach, Florida, United States'

/** Runs in the page before the app: the stream's snapshot carries `gps`
 * (the card offered, `[gps] sky_card`) and a last caller with a long name
 * and location plus several earlier calls; later `gps` and `call` events are
 * dropped, so the content stays the worst case. */
function pinStream({ gps, name, location }: { gps: typeof SKY; name: string; location: string }) {
  const Orig = window.EventSource
  const at = (ago: number) => new Date(Date.now() - ago * 1000).toISOString()
  const call = (from: string, ago: number, extra: object = {}) => ({
    mode: 'DMR',
    slot: 2,
    from,
    to: 'TG 3100999',
    source: 'network',
    started: at(ago),
    state: 'end',
    duration_s: 3.2,
    ...extra,
  })
  const calls = [
    call('KD9ABCD', 27, { from_id: 3_123_456, name, location, lookup: 'found' }),
    call('N0CALL', 40),
    call('W1AW', 60),
    call('VE3XYZ', 90),
    call('K0ABC', 120),
  ]
  function Offering(url: string | URL, init?: EventSourceInit): EventSource {
    const source = new Orig(url, init)
    const add = source.addEventListener.bind(source) as (
      type: string,
      listener: EventListenerOrEventListenerObject,
      opts?: boolean | AddEventListenerOptions,
    ) => void
    source.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      opts?: boolean | AddEventListenerOptions,
    ) => {
      if (!listener || type === 'gps' || type === 'call') return
      if (type !== 'snapshot') return add(type, listener, opts)
      const deliver = (ev: Event) => (typeof listener === 'function' ? listener.call(source, ev) : listener.handleEvent(ev))
      add(
        type,
        (ev) => {
          const m = ev as MessageEvent<string>
          const snap = JSON.parse(m.data) as { status: Record<string, unknown> }
          const status = { ...snap.status, last_heard: calls }
          const data = JSON.stringify({ ...snap, status, gps, history: { calls, minutes: [], samples: [] } })
          deliver(new MessageEvent('snapshot', { data, lastEventId: m.lastEventId }))
        },
        opts,
      )
    }) as EventSource['addEventListener']
    return source
  }
  window.EventSource = Object.assign(Offering, { CONNECTING: 0, OPEN: 1, CLOSED: 2 } as const) as unknown as typeof EventSource
}

/** What pokes past a card's right edge (outside a scroll region of its
 * own), the card's width, and its scroll region's sizes if it has one. */
const overflow = (page: Page, id: string) =>
  page.evaluate((id) => {
    const card = document.querySelector<HTMLElement>(`[data-card="${id}"] .card`)!
    const right = card.getBoundingClientRect().right
    const scroller = card.querySelector<HTMLElement>('.table-scroll')
    const out = [...card.querySelectorAll<Element>('*')]
      .filter((el) => !scroller || !scroller.contains(el) || el === scroller)
      .filter((el) => el.getBoundingClientRect().right > right + 0.5)
      .map((el) => `${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''}`)
    return { out, width: card.getBoundingClientRect().width, scroll: scroller?.scrollWidth ?? 0, client: scroller?.clientWidth ?? 0 }
  }, id)

const VIEWS = [
  // A wide window with ~305 px grid columns, as on the maintainer's rig.
  { name: 'desktop one-column card', viewport: { width: 1840, height: 1000 }, mobile: false, column: 305, earlier: 3 },
  { name: 'phone 360x640', viewport: { width: 360, height: 640 }, mobile: true, column: 0, earlier: 4 },
] as const

test.beforeEach(({ request }) => resetLayout(request, TARGETS.sim))
test.afterEach(({ request }) => resetLayout(request, TARGETS.sim))

for (const colorScheme of ['light', 'dark'] as const) {
  for (const v of VIEWS) {
    test.describe(`Satellites card, ${v.name}, ${colorScheme}`, () => {
      test.use({ viewport: v.viewport, colorScheme, isMobile: v.mobile, hasTouch: v.mobile })

      test('the caller line and satellite list stay inside the card', { annotation: issue(428) }, async ({ page }) => {
        await page.addInitScript(pinStream, { gps: SKY, name: NAME, location: LOCATION })
        await page.goto(TARGETS.sim + '/')
        const now = page.locator('[data-card="now"] .card')
        await expect(now).toHaveCount(1, { timeout: 30_000 })
        // Pin the grid's columns to the rig's width, whatever the sidebar
        // (through the CSSOM: the page's CSP forbids an injected stylesheet).
        if (v.column)
          await page.evaluate((px) => {
            document.querySelector<HTMLElement>('.grid')!.style.gridTemplateColumns = `repeat(auto-fill, ${px}px)`
          }, v.column)

        // Now: the whole name and location, wrapped rather than cut, and the
        // right-aligned "Before that" times stay in.
        const line = now.locator('.now-name')
        await expect(line).toHaveText(`${NAME} · ${LOCATION}`)
        await expect(now.locator('.now-earlier li')).toHaveCount(v.earlier)
        const n = await overflow(page, 'now')
        // The pin took: the card is one column wide (a sub-pixel under).
        if (v.column) expect(n.width).toBeGreaterThan(v.column - 2)
        if (v.column) expect(n.width).toBeLessThanOrEqual(v.column + 0.5)
        expect(n.out, 'Now: elements past the card edge').toEqual([])
        expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5)).toBe(true)

        // The Satellites card sits in the desktop grid only (docs/ux.md: not
        // on the phone/tablet pages), so its table is checked there.
        if (v.mobile) return
        const card = page.locator('[data-card="satellites"] .card')
        await expect(card).toHaveCount(1)
        await expect(card.getByTestId('sat-count')).toHaveText('14 used, 20 visible')
        await card.locator('summary', { hasText: 'Satellite list' }).click()
        await expect(card.getByTestId('sat-table').locator('tbody tr')).toHaveCount(20)

        const m = await overflow(page, 'satellites')
        if (v.column) expect(m.width).toBeGreaterThan(v.column - 2)
        if (v.column) expect(m.width).toBeLessThanOrEqual(v.column + 0.5)
        expect(m.out, 'Satellites: elements past the card edge').toEqual([])
        // The table is wider than the card: it scrolls in its region.
        expect(m.scroll).toBeGreaterThan(m.client)

        // The region is named after the summary and takes keyboard focus.
        const region = card.getByRole('region', { name: 'Satellite list' })
        await expect(region).toHaveAttribute('tabindex', '0')
        await region.focus()
        await page.keyboard.press('ArrowRight')
        await expect.poll(() => region.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
      })
    })
  }
}
