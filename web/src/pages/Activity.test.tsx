// `/activity` (#39): history, filters in the URL, the windowed list and its
// keyboard model, the detail sheet, and the loading / empty / stale states.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeEventSource, makeCall, sendCalls, sendHistory } from '../activity/test-feed.ts'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import type { Call } from '../feed.ts'
import { replace } from '../location.ts'
import { DISPLAY_DEFAULTS, displayPref } from '../prefs/display.ts'
import Activity from './Activity.tsx'

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  )
  window.history.replaceState(null, '', '/activity')
})

afterEach(() => {
  act(() => displayPref.set(DISPLAY_DEFAULTS))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  FakeEventSource.last = undefined
  window.history.replaceState(null, '', '/')
})

const list = () => screen.getByTestId('activity-list')
const rows = () => within(list()).getAllByRole('button')
const count = () => screen.getByTestId('activity-count')

const CALLS: Call[] = [
  makeCall(20, { from: 'N0CALL', to: 'TG 91' }),
  makeCall(200, { from: 'K0DEMO', from_id: 2345678, source: 'network', to: 'TG 3100', state: 'lost' }),
  makeCall(1200, { mode: 'YSF', slot: undefined, from: 'KD0SIM', from_id: undefined, source: 'network', to: 'DEMO' }),
  makeCall(7200, { from: 'W0SIM', from_id: 3456789 }),
]

function renderWith(calls: Call[] = CALLS) {
  const view = render(<Activity />)
  FakeEventSource.last!.emit('open')
  sendHistory(calls)
  return view
}

describe('Activity page: states', () => {
  it('shows a skeleton until the first snapshot, then the calls', () => {
    render(<Activity />)
    expect(screen.getByRole('heading', { level: 1, name: 'Activity' })).toBeInTheDocument()
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    sendCalls(CALLS)
    expect(screen.queryByText('Loading…')).toBeNull()
    expect(rows()).toHaveLength(4)
    expect(count()).toHaveTextContent('Showing all 4 calls')
    expect(screen.getByTestId('heartbeat')).toHaveTextContent('3 calls in the last hour, 2 DMR, 1 YSF')
    // The bar's key (#312): each mode heard, most first, with its hue and pattern.
    const key = screen.getByTestId('heartbeat').querySelector('.heartbeat-key')!
    expect([...key.querySelectorAll('.mode-tag')].map((t) => [t.textContent, t.getAttribute('data-mode')])).toEqual([
      ['DMR', 'dmr'],
      ['YSF', 'ysf'],
    ])
    expect(key.closest('[aria-hidden="true"]')).not.toBeNull()
  })

  it("marks minutes not known until the server's whole hour arrives (#383)", () => {
    render(<Activity />)
    // The oldest 12 min 45 s ago: 13 or 14 minutes known, by the clock.
    const busy = Array.from({ length: 50 }, (_, i) => makeCall(30 + i * 15))
    sendCalls(busy)
    const bar = screen.getByTestId('heartbeat')
    expect(bar).toHaveTextContent(/^50 calls in the last 1[34] minutes, 50 DMR; earlier minutes not known/)
    expect(bar.querySelectorAll('[data-unknown]').length).toBeGreaterThanOrEqual(46)
    FakeEventSource.last!.emit('snapshot', {
      status: { connected: true, services: {}, last_heard: busy },
      history: { calls: [...busy, makeCall(3000)] },
    })
    expect(bar).toHaveTextContent(/^51 calls in the last hour, 51 DMR/)
    expect(bar.querySelector('[data-unknown]')).toBeNull()
  })

  it('says when the feed is down before any data, and when nothing was heard', () => {
    render(<Activity />)
    FakeEventSource.last!.emit('error')
    expect(screen.getByText('Calls show here once the live feed reconnects.')).toBeInTheDocument()
    sendCalls([])
    expect(screen.getByText(/No radio activity yet/)).toBeInTheDocument()
    expect(screen.queryByTestId('activity-list')).toBeNull()
  })

  it('marks the page not live after contact is lost, and an active call as was on air', () => {
    vi.useFakeTimers()
    const active = makeCall(3, { from: 'N0CALL', state: 'start', duration_s: undefined })
    renderWith([active, ...CALLS])
    expect(rows()[0]).toHaveTextContent(/on air/)
    expect(screen.queryByTestId('not-live')).toBeNull()
    FakeEventSource.last!.emit('error')
    act(() => vi.advanceTimersByTime(2_500))
    expect(screen.getByTestId('not-live')).toHaveTextContent('Not live: last known values')
    expect(rows()[0]).toHaveTextContent('Was on air')
  })
})

describe('Activity page: rows', () => {
  it('names each row by its visible text, in order (no separate label)', () => {
    renderWith()
    const first = rows()[0]!
    expect(first).not.toHaveAttribute('aria-label')
    expect(first.textContent).toMatch(/^\d\d:\d\d:\d\dN0CALL ID 1234567DMR TS2to TG 91RF4\.0 s$/)
    expect(rows()[1]).toHaveTextContent(/K0DEMO.*Lost.*Network/)
    // The column heads are the list's description, read before the rows (#130).
    const [head, hint] = list().getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id))
    expect(head).toHaveTextContent('Time Callsign Mode Target Source Duration')
    expect(hint).toHaveTextContent(/arrow keys/)
    const items = within(list()).getAllByRole('listitem')
    expect(items[1]).toHaveAttribute('aria-posinset', '2')
    expect(items[1]).toHaveAttribute('aria-setsize', '4')
  })

  it('draws only the rows in view of a long history', () => {
    const many = Array.from({ length: 300 }, (_, i) => makeCall(10 + i * 30, { from: `K${i}ABC` }))
    renderWith(many)
    expect(count()).toHaveTextContent('Showing all 300 calls')
    const drawn = rows().length
    expect(drawn).toBeGreaterThan(10)
    expect(drawn).toBeLessThan(40)
  })
})

describe('Activity page: filters', () => {
  it('filters by callsign or DMR ID and keeps the filter in the URL', () => {
    renderWith()
    const search = screen.getByRole('searchbox', { name: 'Callsign or DMR ID' })
    fireEvent.change(search, { target: { value: 'sim' } })
    expect(window.location.search).toBe('?call=sim')
    expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('KD0SIM'), expect.stringContaining('W0SIM')])
    expect(count()).toHaveTextContent('Showing 2 of 4 calls')
    fireEvent.change(search, { target: { value: '2345' } })
    expect(rows()).toHaveLength(1)
  })

  it('filters by mode, target, time range and source', () => {
    renderWith()
    const form = screen.getByRole('search', { name: 'Filter calls' })
    fireEvent.change(within(form).getByLabelText('Mode'), { target: { value: 'YSF' } })
    expect(rows()).toHaveLength(1)
    fireEvent.change(within(form).getByLabelText('Mode'), { target: { value: '' } })
    expect(within(form).getByLabelText('Target')).toHaveDisplayValue('All targets')
    fireEvent.change(within(form).getByLabelText('Target'), { target: { value: 'TG 3100' } })
    expect(rows()).toHaveLength(1)
    fireEvent.change(within(form).getByLabelText('Target'), { target: { value: '' } })
    fireEvent.change(within(form).getByLabelText('Time'), { target: { value: '1h' } })
    expect(rows()).toHaveLength(3)
    expect(window.location.search).toBe('?range=1h')
    const source = within(form).getByRole('group', { name: 'Source' })
    fireEvent.click(within(source).getByRole('button', { name: 'RF' }))
    expect(within(source).getByRole('button', { name: 'RF' })).toHaveAttribute('aria-pressed', 'true')
    expect(rows()).toHaveLength(1)
    expect(window.location.search).toBe('?source=rf&range=1h')
    fireEvent.click(within(form).getByRole('button', { name: 'Clear filters' }))
    expect(window.location.search).toBe('')
    expect(rows()).toHaveLength(4)
    expect(within(form).queryByRole('button', { name: 'Clear filters' })).toBeNull()
  })

  it('folds the filters but the search behind a Filters button that counts them (decision 71)', () => {
    renderWith()
    const toggle = screen.getByRole('button', { name: 'Filters' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const more = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(more).not.toHaveAttribute('data-open')
    expect(within(more).getByLabelText('Mode')).toBeInTheDocument()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(more).toHaveAttribute('data-open')
    fireEvent.change(within(more).getByLabelText('Mode'), { target: { value: 'YSF' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Latest per station' }))
    expect(toggle).toHaveAccessibleName('Filters (2)')
    // The callsign search isn't one of them.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'K' } })
    expect(toggle).toHaveAccessibleName('Filters (2)')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens the folded filters when the link brings some', () => {
    window.history.replaceState(null, '', '/activity?source=rf')
    renderWith()
    const toggle = screen.getByRole('button', { name: 'Filters (1)' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })

  it('opens with the filters in the URL (the palette links to a callsign) and follows changes', () => {
    window.history.replaceState(null, '', '/activity?call=W0SIM&mode=M17')
    renderWith()
    expect(screen.getByRole('searchbox')).toHaveValue('W0SIM')
    // A mode no kept call has stays selectable, and nothing matches.
    expect(screen.getByLabelText('Mode')).toHaveDisplayValue('M17')
    expect(screen.getByText(/No calls match these filters/)).toBeInTheDocument()
    fireEvent.click(within(screen.getByText(/No calls match/)).getByRole('button', { name: 'Clear filters' }))
    expect(rows()).toHaveLength(4)
    act(() => replace('/activity?call=K0DEMO'))
    expect(rows()).toHaveLength(1)
  })

  it('never submits the filter form', () => {
    renderWith()
    const form = screen.getByRole('search')
    const submit = new Event('submit', { bubbles: true, cancelable: true })
    form.dispatchEvent(submit)
    expect(submit.defaultPrevented).toBe(true)
  })
})

describe('Activity page: detail sheet', () => {
  it('opens a call, follows its updates, and filters to its callsign', () => {
    const active = makeCall(3, { from: 'N0CALL', state: 'start', duration_s: undefined })
    renderWith([active, ...CALLS.slice(1)])
    fireEvent.click(rows()[0]!)
    const sheet = screen.getByTestId('call-sheet')
    expect(within(sheet).getByRole('heading', { name: 'N0CALL' })).toBeInTheDocument()
    expect(within(sheet).getByText(/^On air/)).toBeInTheDocument()
    sendCalls([{ ...active, state: 'end', duration_s: 7 }, ...CALLS.slice(1)])
    expect(within(sheet).getByText('7.0 s')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show calls from N0CALL' }))
    expect(screen.queryByTestId('call-sheet')).toBeNull()
    expect(window.location.search).toBe('?call=N0CALL')
    expect(rows()).toHaveLength(1)
    // Already filtered to it: no button.
    fireEvent.click(rows()[0]!)
    expect(within(screen.getByTestId('call-sheet')).queryByRole('button', { name: /Show calls from/ })).toBeNull()
  })

  it('keeps showing a call that left the history', () => {
    renderWith()
    fireEvent.click(rows()[3]!)
    sendCalls([makeCall(1, { from: 'NEW1' })])
    // Still kept (older than the new snapshot), so still found…
    expect(within(screen.getByTestId('call-sheet')).getByRole('heading', { name: 'W0SIM' })).toBeInTheDocument()
    fireEvent.click(within(screen.getByTestId('call-sheet')).getByRole('button', { name: 'Close' }))
    expect(screen.queryByTestId('call-sheet')).toBeNull()
  })
})

describe('Activity page: keyboard', () => {
  it('is one Tab stop; arrows, Home and End move between rows', () => {
    const many = Array.from({ length: 120 }, (_, i) => makeCall(10 + i * 30, { from: `K${i}ABC` }))
    renderWith(many)
    const tabbable = () => rows().filter((r) => r.tabIndex === 0)
    expect(tabbable()).toHaveLength(1)
    const first = rows()[0]!
    act(() => first.focus())
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toHaveTextContent('K1ABC')
    expect(tabbable()[0]).toBe(document.activeElement)
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement).toHaveTextContent('K119ABC')
    expect(document.activeElement!.closest('li')).toHaveAttribute('aria-posinset', '120')
    fireEvent.keyDown(document.activeElement!, { key: 'PageUp' })
    expect(document.activeElement!.closest('li')!.getAttribute('aria-posinset')).not.toBe('120')
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(document.activeElement).toHaveTextContent('K0ABC')
    // Other keys are left to the browser.
    const other = fireEvent.keyDown(document.activeElement!, { key: 'a' })
    expect(other).toBe(true)
  })

  it('moves from the focused call when new calls arrive above it', () => {
    const many = Array.from({ length: 5 }, (_, i) => makeCall(100 + i * 30, { from: `K${i}ABC` }))
    renderWith(many)
    act(() => rows()[1]!.focus())
    expect(document.activeElement).toHaveTextContent('K1ABC')
    // Two calls start while it has focus: it is now the fourth row.
    sendCalls([makeCall(5, { from: 'NEW1' }), makeCall(10, { from: 'NEW2' }), ...many])
    expect(document.activeElement).toHaveTextContent('K1ABC')
    expect(document.activeElement!.closest('li')).toHaveAttribute('aria-posinset', '4')
    // Still the one Tab stop, and the arrows move on from it.
    expect(rows().filter((r) => r.tabIndex === 0)).toEqual([document.activeElement])
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toHaveTextContent('K2ABC')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toHaveTextContent('K0ABC')
  })
})

describe('Activity page: windowing in the app shell', () => {
  it('follows the scroll of <main> and the measured row height', () => {
    const observed: Element[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(el: Element) {
          observed.push(el)
        }
        disconnect() {}
      },
    )
    // Rows are 40 px tall here; <main> shows 400 px.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'LI' ? 40 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'MAIN' ? 400 : 0
    })
    let scrolled = 0
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = this.tagName === 'UL' && this.classList.contains('activity-list') ? 100 - scrolled : 0
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) }
    })
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', () => {})

    render(<App />)
    FakeEventSource.last!.emit('open')
    sendHistory(Array.from({ length: 500 }, (_, i) => makeCall(10 + i * 30, { from: `K${i}ABC` })))
    // The list's one; the rail watches its own size (#713).
    expect(observed.filter((el) => !el.closest('.sidebar'))).toHaveLength(1)
    const main = screen.getByRole('main')
    // Scroll 4000 px down <main>: rows 97–107 are in view (the list starts 100 px down).
    scrolled = 4000
    fireEvent.scroll(main)
    fireEvent.scroll(main) // one frame for both
    expect(frames).toHaveLength(1)
    act(() => frames.shift()!(0))
    const posinsets = within(list())
      .getAllByRole('listitem')
      .map((li) => Number(li.getAttribute('aria-posinset')))
    expect(Math.min(...posinsets.slice(1))).toBeGreaterThan(80)
    expect(posinsets).toContain(1) // the focus row (roving tabindex) stays drawn
    expect(list().style.height).toBe(`${500 * 40}px`)
    const li = within(list()).getAllByRole('listitem').at(-1)!
    expect(li.style.top).toBe(`${(Number(li.getAttribute('aria-posinset')) - 1) * 40}px`)
  })
})

describe('Activity page: noise reduction (#178)', () => {
  const kerchunk = makeCall(30, { from: 'KERCHNK', duration_s: 0.3 })
  const lateShort = makeCall(40, { from: 'LATE1', duration_s: 0.6, late_entry: true })

  it('hides kerchunks unless unticked, still counting them in the heartbeat bar', () => {
    renderWith([kerchunk, lateShort, ...CALLS])
    expect(rows()).toHaveLength(5)
    expect(rows().some((r) => r.textContent?.includes('KERCHNK'))).toBe(false)
    // One count line, with the window it covers (#575); the bar's own count
    // is its text for screen readers only.
    expect(count()).toHaveTextContent(/^Showing 5 of 6 calls · 1 short key-up hidden$/)
    const hb = screen.getByTestId('heartbeat').querySelector('.heartbeat-summary')!
    expect(hb).toHaveTextContent('5 calls in the last hour, 4 DMR, 1 YSF (1 short key-up)')
    expect(hb).toHaveClass('visually-hidden')
    expect(screen.getByTestId('page-activity').querySelector('.page-summary')).toBeNull()
    // A late entry is never a kerchunk, and says so.
    const late = rows().find((r) => r.textContent?.includes('LATE1'))!
    expect(late).toHaveTextContent('Late entry')
    const box = screen.getByRole('checkbox', { name: 'Hide key-ups under 1.5 s' })
    expect(box).toBeChecked()
    fireEvent.click(box)
    expect(window.location.search).toBe('?kerchunks=show')
    expect(rows()).toHaveLength(6)
    expect(count()).toHaveTextContent('Showing all 6 calls')
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(rows()).toHaveLength(5)
  })

  it('keeps a focused or opened call that ends as a kerchunk, so focus and the sheet stay put', () => {
    const live = makeCall(1, { from: 'SHORT1', state: 'start', duration_s: undefined })
    const other = makeCall(2, { slot: 1, from: 'SHORT2', state: 'start', duration_s: undefined })
    renderWith([live, other, ...CALLS])
    const row = rows().find((r) => r.textContent?.includes('SHORT1'))!
    act(() => row.focus())
    fireEvent.click(row)
    sendCalls([{ ...live, state: 'end', duration_s: 0.4 }, { ...other, state: 'end', duration_s: 0.3 }, ...CALLS])
    // The opened one stays (with its sheet); the other short call is hidden.
    expect(rows().some((r) => r.textContent?.includes('SHORT1'))).toBe(true)
    expect(rows().some((r) => r.textContent?.includes('SHORT2'))).toBe(false)
    expect(count()).toHaveTextContent('1 short key-up hidden')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('call-sheet')).toBeNull()
    expect(document.activeElement).toHaveTextContent('SHORT1')
  })

  it('shows everything, with no checkbox, when the display settings turn kerchunks off', () => {
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, kerchunkS: 0 }))
    renderWith([kerchunk, ...CALLS])
    expect(rows()).toHaveLength(5)
    expect(screen.queryByTestId('hide-kerchunks')).toBeNull()
  })

  it('folds to the latest call per station, grouping YSF suffixes, shown as sent', () => {
    const ysf = { mode: 'YSF', slot: undefined, from_id: undefined, to: 'US-KCWIDE' }
    renderWith([
      makeCall(10, { ...ysf, from: 'NZ0P-DEREK' }),
      makeCall(60, { ...ysf, from: 'NZ0P', source: 'network' }),
      makeCall(90, { ...ysf, from: 'NZ0P', source: 'network' }),
      makeCall(120, { from: 'NZ0P', from_id: 3100001 }),
    ])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Latest per station' }))
    expect(window.location.search).toBe('?view=stations')
    expect(rows()).toHaveLength(2)
    expect(rows()[0]).toHaveTextContent('NZ0P-DEREK')
    expect(within(rows()[0]!).getByTestId('station-count')).toHaveTextContent('×3 calls')
    expect(within(rows()[1]!).queryByTestId('station-count')).toBeNull()
    expect(count()).toHaveTextContent('Showing all 4 calls, from 2 stations')
  })

  it('keeps the focus on a station that calls again, in its row and its link (#966)', () => {
    window.history.replaceState(null, '', '/activity?view=stations')
    let calls = [makeCall(20, { from: 'W1AW' }), makeCall(200, { from: 'W0SIM' }), makeCall(300, { from: 'KD0SIM' })]
    renderWith(calls)
    const hear = (seconds: number, call: Partial<Call>) => {
      calls = [makeCall(seconds, call), ...calls]
      sendHistory(calls)
    }
    const row = rows()[1]!
    act(() => row.focus())
    hear(15, { from: 'W0SIM' })
    expect(rows()[0]).toBe(row)
    expect(row).toHaveFocus()
    expect(within(row).getByTestId('station-count')).toHaveTextContent('×2 calls')
    // Another station calls, from below it and for the first time.
    hear(10, { from: 'KD0SIM' })
    hear(5, { from: 'N0CALL' })
    expect(rows()[2]).toBe(row)
    expect(row).toHaveFocus()
    // The arrow keys go on from where the row is now.
    fireEvent.keyDown(row, { key: 'ArrowUp' })
    expect(rows()[1]).toHaveFocus()

    const link = within(list()).getByRole('link', { name: /for KD0SIM/ })
    act(() => link.focus())
    hear(1, { from: 'KD0SIM' })
    expect(rows()[0]).toHaveTextContent('KD0SIM')
    expect(link).toHaveFocus()
  })

  it("keeps the sheet on the call it was opened for when the station calls again (#966)", () => {
    window.history.replaceState(null, '', '/activity?view=stations')
    const older = [makeCall(20, { from: 'W1AW' }), makeCall(200, { from: 'W0SIM', to: 'TG 91' })]
    renderWith(older)
    fireEvent.click(rows()[1]!)
    sendHistory([makeCall(1, { from: 'W0SIM', to: 'TG 3100' }), ...older])
    expect(rows()[0]).toHaveTextContent('TG 3100')
    expect(screen.getByTestId('call-sheet')).toHaveTextContent('TG 91')
  })

  it('keeps the Tab stop on a call when Latest per station is turned on and off', () => {
    renderWith([makeCall(10, { from: 'W1AW' }), makeCall(20, { from: 'W1AW' }), makeCall(30, { from: 'W0SIM' })])
    const stop = () => rows().filter((r) => r.tabIndex === 0)
    act(() => rows()[2]!.focus())
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByRole('checkbox', { name: 'Latest per station' }))
      expect(stop()).toHaveLength(1)
      expect(stop()[0]).toHaveTextContent('W0SIM')
    }
  })

  it('links each station to its lookup page in Latest per station only (#297)', () => {
    renderWith([makeCall(10, { from: 'NZ0P-DEREK' }), makeCall(60, { from: 'W0SIM' }), makeCall(90, { from: '3456789' })])
    expect(within(list()).queryByRole('link')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Latest per station' }))
    const links = within(list()).getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['https://www.qrz.com/db/NZ0P', 'https://www.qrz.com/db/W0SIM'])
    expect(links[0]).toHaveAccessibleName('QRZ profile for NZ0P, opens in a new tab')
    // A Tab stop only on the current row, right after it.
    expect(links.map((l) => l.tabIndex)).toEqual([0, -1])
    const items = within(list()).getAllByRole('listitem')
    expect(items[0]).toHaveAttribute('data-station', 'true')
    // A DMR ID has no link, but keeps the slot so the columns line up.
    expect(within(items[2]!).queryByRole('link')).toBeNull()
    expect(items[2]!.querySelector('.lookup-icon')).toHaveAttribute('aria-hidden', 'true')
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, lookup: 'off' }))
    expect(within(list()).queryByRole('link')).toBeNull()
    expect(list().querySelector('.lookup-icon')).toBeNull()
  })

  it('puts the live call on top, tinted, with its timer', () => {
    const live = makeCall(30, { slot: 1, from: 'LIVE1', state: 'start', duration_s: undefined })
    renderWith([makeCall(5, { from: 'NEWER' }), live])
    expect(rows()[0]).toHaveTextContent(/LIVE1.*on air \d+\.\d s/)
    expect(within(list()).getAllByRole('listitem')[0]).toHaveAttribute('data-active', 'true')
  })

  it('keeps to the history window and the clock style from the display settings', () => {
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, window: '1h', clock: '12h' }))
    renderWith()
    expect(rows()).toHaveLength(3)
    expect(count()).toHaveTextContent(/^Showing all 3 calls in the last hour$/)
    expect(rows()[0]!.textContent).toMatch(/^\d{1,2}:\d\d:\d\d\s?[AP]M/i)
    expect(screen.getByText(/from the last hour \(display settings\)/)).toBeInTheDocument()
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, window: '7d' }))
    expect(count()).toHaveTextContent(/^Showing all 4 calls$/)
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, window: 'all' }))
    expect(rows()).toHaveLength(4)
    expect(count()).toHaveTextContent(/^Showing all 4 calls$/)
    expect(screen.queryByText(/from the last/)).toBeNull()
  })

  it('leaves unknown cells empty and shows RF or Network as an icon named in words (#130)', () => {
    renderWith([makeCall(20, { duration_s: undefined, state: 'lost', source: 'network' })])
    const row = rows()[0]!
    expect(row.querySelector('.arow-dur')).toBeEmptyDOMElement()
    const src = row.querySelector('.src-icon')!
    expect(src).toHaveTextContent('Network')
    expect(src).toHaveAttribute('title', 'Network')
    expect(src.querySelector('.visually-hidden')).toHaveTextContent('Network')
    // The end state has a column of its own, apart from the callsign.
    expect(row.querySelector('.arow-badges')).toHaveTextContent('Lost')
    expect(row.querySelector('.arow-who')).not.toHaveTextContent('Lost')
  })
})

describe('call detail sheet: only what was measured (#178)', () => {
  it('lists BER and RSSI for RF calls, packet loss for network calls, and the late entry', () => {
    renderWith([
      // Known to the DMR ID database, without a name: no name rows (#184).
      makeCall(10, { from: 'RF1', ber_pct: 0.4, rssi_dbm: -63, loss_pct: 1, lookup: 'found' }),
      makeCall(20, { from: 'NET1', source: 'network', ber_pct: 0.2, loss_pct: 3.1, late_entry: true, lookup: 'found' }),
      makeCall(30, { from: 'NET2', source: 'network', lookup: 'found' }),
    ])
    const terms = () => within(screen.getByTestId('call-sheet')).getAllByRole('term').map((t) => t.textContent)
    fireEvent.click(rows()[0]!)
    expect(terms()).toEqual(['Callsign', 'Target', 'Source', 'Started', 'Duration', 'BER', 'RSSI'])
    fireEvent.click(within(screen.getByTestId('call-sheet')).getByRole('button', { name: 'Close' }))
    fireEvent.click(rows()[1]!)
    expect(terms()).toEqual(['Callsign', 'Target', 'Source', 'Started', 'Duration', 'Heard', 'Packet loss'])
    expect(within(screen.getByTestId('call-sheet')).getByText(/late entry/)).toBeInTheDocument()
    fireEvent.click(within(screen.getByTestId('call-sheet')).getByRole('button', { name: 'Close' }))
    fireEvent.click(rows()[2]!)
    expect(terms()).toEqual(['Callsign', 'Target', 'Source', 'Started', 'Duration'])
  })

  describe("a parrot call's BER verdict (#447)", () => {
    const station = {
      dmr_id: 1234567,
      modem: 'serial',
      dmr: { color_code: 1, slots: [1, 2], networks: [], parrot: [{ slot: 2, private_call: 9990, network: 'BM' }] },
    }
    const open = (calls: Call[]) => {
      render(<Activity />)
      FakeEventSource.last!.emit('open')
      FakeEventSource.last!.emit('snapshot', { status: { connected: true, services: {}, station, last_heard: calls } })
    }
    const berRow = () => [...screen.getByTestId('call-sheet').querySelectorAll('.status-row')].find((r) => r.textContent?.startsWith('BER'))!

    afterEach(() => resetAuth())

    it('judges an RF call to the parrot, and only that', () => {
      open([makeCall(10, { from: 'RF1', to: '9990', ber_pct: 1.4 }), makeCall(20, { from: 'RF2', to: 'TG 91', ber_pct: 1.4 })])
      fireEvent.click(rows()[0]!)
      expect(berRow()).toHaveTextContent('BER1.4 % Usable: aim for under 1 %')
      expect(berRow().querySelector('[data-tone="warn"] svg')).toHaveAttribute('aria-hidden', 'true')
      fireEvent.click(within(screen.getByTestId('call-sheet')).getByRole('button', { name: 'Close' }))
      fireEvent.click(rows()[1]!)
      expect(berRow()).toHaveTextContent(/^BER1\.4 %$/)
    })

    it('says Good, and no verdict for a call under a second', () => {
      // Kerchunks listed, so the short call has a row to open.
      act(() => displayPref.set({ ...DISPLAY_DEFAULTS, kerchunkS: 0 }))
      open([makeCall(10, { from: 'RF1', to: '9990', ber_pct: 0.2 }), makeCall(20, { from: 'RF2', to: '9990', ber_pct: 6, duration_s: 0.4 })])
      fireEvent.click(rows()[0]!)
      expect(berRow()).toHaveTextContent('Good: under 1 %')
      fireEvent.click(within(screen.getByTestId('call-sheet')).getByRole('button', { name: 'Close' }))
      fireEvent.click(rows()[1]!)
      expect(berRow()).toHaveTextContent(/^BER6\.0 %$/)
    })

    it('links a poor one to the calibration for someone signed in, closing the sheet', () => {
      resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
      open([makeCall(10, { from: 'RF1', to: '9990', ber_pct: 3.5 })])
      fireEvent.click(rows()[0]!)
      expect(berRow()).toHaveTextContent('3.5 % Poor: aim for under 1 %')
      const fix = within(screen.getByTestId('call-sheet')).getByRole('link', { name: "Check the radio's calibration" })
      expect(fix).toHaveAttribute('href', '/settings/radio?section=calibration')
      fireEvent.click(fix)
      expect(screen.queryByTestId('call-sheet')).toBeNull()
      expect(window.location.pathname).toBe('/settings/radio')
    })

    it('shows a viewer a poor one without the link', () => {
      resetAuth({ status: 'viewer' })
      open([makeCall(10, { from: 'RF1', to: '9990', ber_pct: 3.5 })])
      fireEvent.click(rows()[0]!)
      expect(berRow()).toHaveTextContent('Poor')
      expect(screen.queryByTestId('ber-fix')).toBeNull()
    })
  })
})
