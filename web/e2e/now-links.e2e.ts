// The Now card's Links block fits a narrow phone and larger text (#606, UI
// criteria line 24): nothing scrolls sideways, a talkgroup number, a state
// word or a reflector is never cut, and every value stays inside the card.
//
// Deterministic: the simulator's first snapshot is rewritten in the browser
// (two DMR networks, one failing its login, YSF relinking to a 16-character
// reflector, and a call on air, so the header carries its RX tag every run,
// #650) and later status events are dropped, as in statusbar.e2e.ts;
// `GET /api/v1/links` is a fixture with two talkgroups on slot 1, one of
// them 6 digits.
import { expect, test } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

const REFLECTOR = 'AMERICA-LINK-NET'
const slot = (n: number, statics: { talkgroup: number; name: string }[]) => ({ slot: n, how: 'live', statics })
const LINKS = {
  providers: [
    {
      mode: 'dmr',
      call_mode: 'DMR',
      capabilities: {
        how: 'live',
        actions: ['link'],
        targets: {
          kind: 'talkgroups',
          slots: [slot(1, [{ talkgroup: 312752, name: 'Missouri Statewide' }, { talkgroup: 3100, name: 'USA' }]), slot(2, [{ talkgroup: 91, name: 'World' }])],
          profile: { network: 'BM', fetched_at: Math.floor(Date.now() / 1000) },
        },
      },
      state: { selected: {} },
    },
  ],
}

type Listener = EventListenerOrEventListenerObject

/** Runs in the page before the app: the first snapshot gets the rows above,
 * later status events are dropped. */
function pinStream(reflector: string) {
  const DROP = new Set(['call', 'modem', 'link', 'health', 'service'])
  const Orig = window.EventSource
  const rewrite = (data: string): string => {
    const snap = JSON.parse(data) as { status: Record<string, unknown> & { station?: Record<string, unknown> } }
    const s = snap.status
    const since = new Date(Date.now() - 600_000).toISOString()
    s.modes = { DMR: { enabled: true, supported: true }, YSF: { enabled: true, supported: true } }
    const networks = [{ name: 'BM', enabled: true }, { name: 'TGIF', enabled: true }]
    s.station = { ...s.station, dmr: { ...(s.station?.dmr as object), slots: [1, 2], networks } }
    s.dmr_networks = {
      BM: { action: 'linking', state: 'logged_in', since },
      TGIF: { action: 'failed', state: 'failed', reason: 'login', since },
    }
    s.ysf_gateway = { action: 'relinking', reflector, since }
    // A call always on air, whatever the simulator had on air at that moment:
    // its RX tag is the widest the card's header gets (#650).
    const heard = (s.last_heard as Record<string, unknown>[] | undefined) ?? []
    const onAir: Record<string, unknown> = { ...heard[0], mode: 'DMR', source: 'rf', slot: 1, from: 'N0CALL', to: 'TG 3100', started: new Date().toISOString(), state: 'start' }
    delete onAir.duration_s
    s.last_heard = [onAir, ...heard.slice(1).filter((c) => c.state !== 'start')]
    return JSON.stringify({ ...snap, status: s })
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

for (const { width, text } of [
  { width: 320, text: 100 },
  { width: 320, text: 200 },
  { width: 390, text: 200 },
]) {
  test(`${width} px at ${text} % text: the Links block wraps, nothing is cut`, { annotation: issue(606) }, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.addInitScript(pinStream, REFLECTOR)
    await page.route('**/api/v1/links', (route) => route.fulfill({ json: LINKS }))
    await page.goto(`${TARGETS.sim}/`)
    // Larger text, as the browser's text size setting gives it, set through
    // the CSSOM (the CSP refuses an inline <style>).
    if (text !== 100) await page.evaluate((p) => (document.documentElement.style.fontSize = `${p}%`), text)
    const block = page.getByTestId('now-links')
    await expect(block.getByTestId('now-link-dmr-1')).toContainText('TG 312752')
    await expect(block.getByTestId('now-link-dmr-net-TGIF')).toContainText('Login failed')
    await expect(block.getByTestId('now-link-ysf')).toContainText(`Relinking to ${REFLECTOR}`)
    await expect(page.locator('#now-heading + .dir-tag')).toHaveText('RX')
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(300)
    await test.info().attach(`links-${width}px-${text}pct`, { body: await block.screenshot(), contentType: 'image/png' })

    const fit = await block.evaluate((el) => {
      const card = el.closest<HTMLElement>('.card')!
      const values = [...el.querySelectorAll<HTMLElement>('.now-link .mono, .now-link .badge-text')]
      // The card's body scrolls (decision 90): bring each value into view first.
      const outside = values.filter((v) => {
        v.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        const [c, r] = [card.getBoundingClientRect(), v.getBoundingClientRect()]
        return r.left < c.left - 0.5 || r.right > c.right + 0.5 || r.top < c.top - 0.5 || r.bottom > c.bottom + 0.5
      })
      // Which parts of the status bar and the tab bar end past the screen's edge.
      const wide = [...document.querySelectorAll<HTMLElement>('header *, nav *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1)
      return {
        values: values.length,
        page: Math.max(document.documentElement.scrollWidth - window.innerWidth, 0),
        card: card.scrollWidth - card.clientWidth + Math.max(el.scrollWidth - el.clientWidth, 0),
        cut: values.filter((v) => v.scrollWidth > v.clientWidth).map((v) => `${v.textContent}: ${v.scrollWidth} > ${v.clientWidth}`),
        outside: outside.map((v) => v.textContent),
        wide: [...new Set(wide.map((e) => e.getAttribute('class')).filter(Boolean))].slice(0, 6).join(', '),
      }
    })
    test.info().annotations.push({ type: 'past the screen edge, outside the Now card', description: `${fit.page} px: ${fit.wide}` })
    // TG 312752, TG 3100, TG 91, the Login failed chip, the Relinking chip.
    expect({ values: fit.values, card: fit.card, cut: fit.cut, outside: fit.outside }).toEqual({ values: 5, card: 0, cut: [], outside: [] })
    // At 200 % the status bar and the tab bar run past the edge (#523), not
    // this block; at the default size nothing scrolls sideways.
    if (text === 100) expect(fit.page).toBe(0)

    // Folded, the header's pills keep clear of the chevron and the card
    // still doesn't scroll sideways (#650). The fold isn't saved to the account.
    await page.route('**/api/v1/me/layout', (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 204 }) : route.continue()))
    const card = page.getByRole('region', { name: 'Now' })
    await card.locator('.tile-toggle').click()
    await expect(card).toHaveAttribute('data-collapsed', 'true')
    await expect(card.getByTestId('now-pills')).toBeVisible()
    await page.waitForTimeout(300)
    const folded = await card.evaluate((el) => {
      const toggle = el.querySelector('.tile-toggle')!.getBoundingClientRect()
      const hit = (r: DOMRect) => r.right > toggle.left + 0.5 && r.left < toggle.right - 0.5 && r.bottom > toggle.top + 0.5 && r.top < toggle.bottom - 0.5
      const parts = [...el.querySelectorAll<HTMLElement>('.tile-header h2, .tile-summary > *')]
      return { card: el.scrollWidth - el.clientWidth, underChevron: parts.filter((p) => hit(p.getBoundingClientRect())).map((p) => p.textContent) }
    })
    expect(folded).toEqual({ card: 0, underChevron: [] })
  })
}
