// Activity page on a phone (decision 71): the filters other than the
// callsign search fold behind *Filters*, so the first calls are on screen
// without scrolling, and a link that brings filters opens them.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { ACTIVITY_ROWS, waitForActivity } from './lib/browser.ts'
import { TARGETS } from './targets.ts'

/** Every WCAG 2.x level A and AA rule, as a11y.e2e.ts runs them. */
const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']

type Listener = EventListenerOrEventListenerObject
type Hear = (from: string, secondsAgo?: number) => void

/** Runs in the page before the app: the history is two calls, and after them
 * only those that `window.hear` sends arrive, not the simulator's. */
function ownCalls() {
  const Orig = window.EventSource
  const call = (from: string, secondsAgo = 0) => {
    const started = new Date(Date.now() - secondsAgo * 1000).toISOString()
    return { mode: 'DMR', source: 'rf', slot: 1, from, to: 'TG 3100', started, state: 'end', duration_s: 3 }
  }
  let deliver: (ev: Event) => void = () => {}
  const hear: Hear = (from, secondsAgo) =>
    deliver(new MessageEvent('call', { data: JSON.stringify({ call: call(from, secondsAgo) }) }))
  function Own(url: string | URL, init?: EventSourceInit): EventSource {
    const source = new Orig(url, init)
    const add = source.addEventListener.bind(source) as (type: string, l: Listener, o?: boolean | AddEventListenerOptions) => void
    source.addEventListener = ((type: string, l: Listener | null, o?: boolean | AddEventListenerOptions) => {
      if (!l) return
      const on = (ev: Event) => (typeof l === 'function' ? l.call(source, ev) : l.handleEvent(ev))
      if (type === 'call') deliver = on
      else if (type !== 'snapshot') add(type, l, o)
      else {
        add(type, (ev) => {
          const snap = JSON.parse((ev as MessageEvent<string>).data) as { status: object; history?: object }
          const calls = [call('N1CALL', 60), call('N2CALL', 120)]
          const own = { ...snap, status: { ...snap.status, last_heard: calls }, history: { ...snap.history, calls } }
          on(new MessageEvent('snapshot', { data: JSON.stringify(own) }))
        }, o)
      }
    }) as EventSource['addEventListener']
    return source
  }
  window.EventSource = Object.assign(Own, { CONNECTING: 0, OPEN: 1, CLOSED: 2 } as const) as unknown as typeof EventSource
  Object.assign(window, { hear })
}

test('Latest per station: the focus stays on a station that calls again (#966)', async ({ page }) => {
  await page.addInitScript(ownCalls)
  await page.goto(`${TARGETS.sim}/activity?view=stations`)
  const rows = page.locator(ACTIVITY_ROWS)
  const callers = rows.locator('.callsign')
  await expect(callers).toHaveText([/N1CALL/, /N2CALL/])
  await rows.last().getByRole('button').focus()

  await page.evaluate(() => (window as unknown as { hear: Hear }).hear('N2CALL'))
  await expect(callers).toHaveText([/N2CALL/, /N1CALL/])
  await expect(rows.first().getByRole('button')).toBeFocused()
})

test.describe('Activity page on a phone', () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true })

  test('the first calls show without scrolling; Filters opens the rest', async ({ page }) => {
    await page.goto(`${TARGETS.sim}/activity`)
    await waitForActivity(page, 1)
    await expect(page.locator(ACTIVITY_ROWS).first()).toBeInViewport()
    const toggle = page.getByRole('button', { name: 'Filters', exact: true })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByLabel('Mode')).toBeHidden()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByLabel('Mode')).toBeVisible()
    await page.getByRole('button', { name: 'RF', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Filters (1)' })).toBeVisible()
  })

  for (const scheme of ['light', 'dark'] as const) {
    test(`axe with the filters folded and open, ${scheme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto(`${TARGETS.sim}/activity`)
      await waitForActivity(page, 1)
      const scan = async () =>
        (await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).withTags(WCAG).analyze())
          .violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
      expect(await scan(), 'folded').toEqual([])
      await page.getByRole('button', { name: 'Filters', exact: true }).click()
      await expect(page.getByLabel('Mode')).toBeVisible()
      expect(await scan(), 'open').toEqual([])
    })
  }

  test('a link with filters opens them', async ({ page }) => {
    await page.goto(`${TARGETS.sim}/activity?view=stations`)
    await waitForActivity(page, 1)
    await expect(page.getByRole('button', { name: 'Filters (1)' })).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('checkbox', { name: 'Latest per station' })).toBeChecked()
  })
})
