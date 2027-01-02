// The M17 module choice (#844 part B, UI criteria lines 5–6 and 14–17): a
// reflector's modules as wrapping segments (M17-XOR), nine or more as a
// native select (M17-M17), and a URF's *Other module* field with the amber
// warning for a module its list doesn't name (URF018 Q); each with no axe
// findings in either theme (decision 54).
//
// Deterministic, as links-m17-yours.e2e.ts: the suite's hotspots don't run
// M17, so the simulator's first snapshot is rewritten in the browser (M17
// on and linked) and later status events are dropped; `GET /api/v1/links`
// and the reflector list (`GET /api/v1/hostfiles/m17-reflectors`) are
// fixtures with the demo's cases (`src/demo/m17Links.ts`), as
// `links/m17.rs` and `app/targets.rs` answer them.
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { issue, TARGETS } from './targets.ts'

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
const REFLECTORS = ['M17-DEMO', 'M17-M17', 'M17-XOR', 'URF018']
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
          reflectors: REFLECTORS,
          own: [],
          modules: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
          current: { reflector: 'M17-DEMO', module: 'C' },
        },
      },
      state: {},
    },
  ],
}
/** `[name, title, country, description, modules, encrypted, type]`. */
const LIST = {
  state: 'ok',
  generated_at: '2026-12-29T00:00:00Z',
  modified: 1_798_502_400,
  entries: [
    ['M17-DEMO', 'FerroSpot demo', 'US', '', [], '', 'm17'],
    [
      'M17-M17',
      'M17 Project',
      'US',
      '',
      [
        ['A', 'Main'],
        ['B', 'Tech talk'],
        ['C', 'Chat'],
        ['D', ''],
        ['E', 'Europe'],
        ['F', ''],
        ['G', 'Nets'],
        ['H', ''],
        ['T', 'Test'],
      ],
      '',
      'm17',
    ],
    [
      'M17-XOR',
      'XOR reflector',
      'GB',
      '',
      [
        ['A', 'Main'],
        ['C', 'Club net'],
      ],
      '',
      'm17',
    ],
    [
      'URF018',
      'URF018 multimode',
      'US',
      '',
      [
        ['A', 'All modes'],
        ['D', 'D-Star bridge'],
      ],
      '',
      'urf',
    ],
  ],
}

type Listener = EventListenerOrEventListenerObject

/** Runs in the page before the app: the first snapshot says M17 is on and
 * linked, later status events are dropped (as in links-m17-yours.e2e.ts). */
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

/** Networks with the M17 tile, and its search field once the list is in. */
async function openM17(page: Page) {
  await page.addInitScript(pinStream)
  await page.route('**/api/v1/links', (route) => route.fulfill({ json: LINKS }))
  await page.route('**/api/v1/hostfiles/m17-reflectors', (route) => route.fulfill({ json: LIST }))
  const listed = page.waitForResponse('**/api/v1/hostfiles/m17-reflectors')
  await page.goto(`${TARGETS.sim}/networks`)
  const tile = page.getByTestId('networks-m17')
  const field = tile.getByRole('searchbox', { name: 'Find an M17 reflector' })
  await expect(field).toBeEnabled()
  await listed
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
  test(`segments, the select and the URF field with its warning, with no axe findings (${scheme})`, { annotation: issue(844) }, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    const { tile, field } = await openM17(page)
    const link = tile.getByTestId('link-m17-link')

    // Two named modules: wrapping segments, none chosen (line 5).
    await field.fill('M17-XOR')
    const group = tile.getByRole('group', { name: 'Module of M17-XOR' })
    await expect(group.getByRole('radio')).toHaveCount(2)
    await expect(group.getByRole('radio', { name: 'A, Main' })).not.toBeChecked()
    await group.getByText('Club net').click()
    await expect(group.getByRole('radio', { name: 'C, Club net' })).toBeChecked()
    await expect(link).toHaveAccessibleName('Link to M17-XOR C')
    await axeClean(page)

    // Nine: a native select, Choose a module first (line 6).
    await field.fill('M17-M17')
    const select = tile.getByRole('combobox', { name: 'Module of M17-M17' })
    await expect(select.locator('option').first()).toHaveText('Choose a module')
    await axeClean(page)
    await select.selectOption('T')
    await expect(link).toHaveAccessibleName('Link to M17-M17 T')
    await axeClean(page)

    // A URF: its label in the matches, Other module, and the amber warning
    // for a module its list doesn't name (lines 15–17).
    await field.fill('URF018')
    await expect(tile.getByRole('button', { name: 'URF018, URF, multi-mode' })).toBeVisible()
    await tile.getByRole('button', { name: 'Other module' }).click()
    const letter = tile.getByLabel('Module (A–Z)')
    await expect(letter).toBeFocused()
    await expect(letter).toHaveValue('')
    await letter.fill('q')
    const warning = tile.getByTestId('link-warning-m17-module')
    await expect(warning).toHaveText("URF018 doesn't list module Q. If it doesn't have one, the link fails and M17 stays unlinked.")
    await expect(letter).toHaveAccessibleDescription(/URF018 doesn't list module Q\./)
    await expect(link).toHaveAccessibleName('Link to URF018 Q')
    await axeClean(page)
  })
}
