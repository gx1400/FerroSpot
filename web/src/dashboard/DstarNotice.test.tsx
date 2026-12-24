// The Now card's D-Star notice (#633 UI criteria, line 27): each kind's
// text, repeats, replacement, Dismiss across a reload, clearing, the fold.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeEventSource, makeCall } from '../activity/test-feed.ts'
import App from '../App.tsx'
import type { DstarIgnored, Snapshot } from '../feed.ts'
import { CARD_DEFAULTS, cardPref } from './collapse.ts'
import { DISMISSED_KEY, dismissedPref, duplexFact, NOTICE_MAX_AGE_MS, shownNotice } from './dstarNotice.ts'

const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

/** The rig-zero header of 2026-12-22, a minute ago. */
const wrong = (over: Partial<DstarIgnored> = {}): DstarIgnored => ({
  kind: 'wrong_repeater',
  call: 'NZ0P',
  rpt1: 'NZ0P  B ',
  at: ago(60_000),
  ...over,
})

const SNAP: Snapshot = {
  connected: true,
  services: {},
  last_heard: [makeCall(600, { mode: 'D-Star', slot: undefined, from: 'N0CALL', to: 'CQCQCQ' })],
  radio: { rx_frequency_hz: 438_750_000, tx_frequency_hz: 438_750_000, duplex: false },
  modes: { 'D-Star': { enabled: true, supported: true } },
  station: { dmr_id: 1, modem: 'serial', dstar: { callsign: 'NZ0P', module: 'B' } },
}

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('not found', { status: 404 }))))
  window.localStorage.clear()
})

afterEach(() => {
  act(() => cardPref.set({ collapsed: [...CARD_DEFAULTS.collapsed], openOnProblems: [...CARD_DEFAULTS.openOnProblems] }))
  act(() => dismissedPref.set(null))
  vi.unstubAllGlobals()
  FakeEventSource.last = undefined
  window.localStorage.clear()
})

const feed = (s: Partial<Snapshot> = {}) => FakeEventSource.last?.emit('snapshot', { status: { ...SNAP, ...s } })
/** An event, and the frame the stream batches its changes in. */
const send = async (name: string, data: Record<string, unknown>) => {
  FakeEventSource.last?.emit(name, data)
  await act(() => new Promise((r) => setTimeout(r, 40)))
}
const modem = (data: Record<string, unknown>) => send('modem', data)
const now = () => screen.getByRole('region', { name: 'Now' })
const notice = () => within(now()).queryByTestId('dstar-notice')
const announced = () => screen.getByTestId('dstar-announce').textContent

describe('the D-Star notice', () => {
  it('shows a wrong RPT1 as sent, what the hotspot needs, and the rule', () => {
    render(<App />)
    feed({ dstar_ignored: wrong() })
    const n = notice()!
    expect(n).toHaveTextContent(/^D-Star call from NZ0P ignored · \S+/)
    expect(n).toHaveTextContent("RPT1 doesn't match this hotspot.")
    const [sent, needs] = within(n).getAllByRole('definition') as [HTMLElement, HTMLElement]
    expect(within(n).getAllByRole('term').map((e) => e.textContent)).toEqual(['Your radio sent', 'This hotspot needs'])
    // Exactly as received: 8 cells, the spaces real, the dots drawn by CSS.
    const cells = within(sent).getByTestId('call-field')
    expect(cells.textContent).toBe('NZ0P  B ')
    expect(cells).toHaveAttribute('aria-hidden', 'true')
    expect(cells.querySelectorAll('.call-space')).toHaveLength(3)
    expect(sent).toHaveTextContent('NZ0P + 2 spaces + B + 1 space')
    expect(within(sent).queryByRole('button')).toBeNull()
    expect(within(needs).getByTestId('call-field').textContent).toBe('NZ0P   B')
    expect(needs).toHaveTextContent('NZ0P + 3 spaces + B')
    expect(within(needs).getByRole('button', { name: 'Copy RPT1' })).toBeInTheDocument()
    expect(n).toHaveTextContent('The module letter must be the 8th character.')
    // Above the last call, and the call is still there.
    expect(now().textContent!.indexOf('ignored')).toBeLessThan(now().textContent!.indexOf('N0CALL'))
  })

  it('shows a plain DV header with RPT1 and the duplex the radio needs', () => {
    render(<App />)
    feed({ dstar_ignored: { kind: 'not_repeater', call: 'NZ0P', at: ago(1000) } })
    const n = notice()!
    expect(n).toHaveTextContent('Your radio sent a plain DV call. Use DR mode with this hotspot as the repeater.')
    expect(within(n).getAllByRole('term').map((e) => e.textContent)).toEqual(['RPT1 (repeater)', 'Duplex'])
    expect(n).toHaveTextContent('NZ0P + 3 spaces + B')
    expect(n).toHaveTextContent('DUP+, offset 0.000 MHz')
    expect(n).toHaveTextContent('Or Simplex, if your radio allows it in DR mode.')
    expect(n).not.toHaveTextContent('8th character')
    // Tab order: Copy RPT1, then Dismiss.
    expect(within(n).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Copy RPT1',
      'Dismiss D-Star notice',
    ])
  })

  it('spells a 7-character call with the module letter apart, the sent value as received (#637 line 3)', async () => {
    render(<App />)
    const station = { dmr_id: 1, modem: 'serial', dstar: { callsign: 'KD0ABCD', module: 'B' } }
    feed({ dstar_ignored: { kind: 'wrong_repeater', call: 'KD0ABCD', rpt1: 'KD0ABCDC', at: ago(1000) }, station })
    const [sent, needs] = within(notice()!).getAllByRole('definition') as [HTMLElement, HTMLElement]
    expect(sent.querySelector('.call-spelled')).toHaveTextContent(/^KD0ABCDC$/)
    expect(needs.querySelector('.call-spelled')).toHaveTextContent(/^KD0ABCD \+ B$/)
    await modem({ dstar_ignored: { kind: 'not_repeater', call: 'KD0ABCD', at: ago(500) } })
    const [rpt1] = within(notice()!).getAllByRole('definition') as [HTMLElement]
    expect(rpt1.querySelector('.call-spelled')).toHaveTextContent(/^KD0ABCD \+ B$/)
  })

  it('says it without the module when the hotspot has not reported one', () => {
    render(<App />)
    feed({ dstar_ignored: wrong(), station: { dmr_id: 1, modem: 'serial' } })
    expect(notice()).toHaveTextContent("The hotspot hasn't reported its D-Star module yet.")
    expect(notice()).toHaveTextContent('NZ0P + 2 spaces + B + 1 space')
  })

  it('announces a new notice once; a repeat only moves the time', async () => {
    render(<App />)
    feed()
    expect(notice()).toBeNull()
    await modem({ dstar_ignored: wrong({ at: ago(120_000) }) })
    expect(announced()).toBe("D-Star call from NZ0P ignored. RPT1 doesn't match this hotspot.")
    const before = notice()!.textContent
    const region = screen.getByTestId('dstar-announce').firstChild
    await modem({ dstar_ignored: wrong({ at: ago(1000) }) })
    expect(notice()!.textContent).not.toBe(before)
    // The live region's text node is untouched, so nothing is said again.
    expect(screen.getByTestId('dstar-announce').firstChild).toBe(region)
    expect(announced()).toBe("D-Star call from NZ0P ignored. RPT1 doesn't match this hotspot.")
    // A newer one of the other kind replaces it, announced.
    await modem({ dstar_ignored: { kind: 'not_repeater', call: 'NZ0P', at: ago(500) } })
    expect(within(now()).getAllByTestId('dstar-notice')).toHaveLength(1)
    expect(notice()).toHaveTextContent('plain DV')
    expect(announced()).toBe(
      'D-Star call from NZ0P ignored. Your radio sent a plain DV call. Use DR mode with this hotspot as the repeater.',
    )
  })

  it.each([
    ['Dismiss', () => fireEvent.click(screen.getByRole('button', { name: 'Dismiss D-Star notice' }))],
    ['the server clearing it', () => modem({ dstar_ignored: null })],
  ])('announces the same notice again after %s', async (_, clear) => {
    const sentence = "D-Star call from NZ0P ignored. RPT1 doesn't match this hotspot."
    render(<App />)
    feed()
    await modem({ dstar_ignored: wrong({ at: ago(120_000) }) })
    expect(announced()).toBe(sentence)
    await act(async () => void (await clear()))
    expect(notice()).toBeNull()
    expect(announced()).toBe('')
    await modem({ dstar_ignored: wrong({ at: ago(1000) }) })
    expect(announced()).toBe(sentence)
  })

  it('stays dismissed after a reload, and the next header shows again', async () => {
    const at = ago(60_000)
    const first = render(<App />)
    feed({ dstar_ignored: wrong({ at }) })
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss D-Star notice' }))
    expect(notice()).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Now' }))
    expect(window.localStorage.getItem(DISMISSED_KEY)).toBe(at)
    first.unmount()
    render(<App />)
    feed({ dstar_ignored: wrong({ at }) })
    expect(notice()).toBeNull()
    await modem({ dstar_ignored: wrong({ at: ago(1000) }) })
    expect(notice()).not.toBeNull()
  })

  it('clears when the server clears it, not on a call from someone else', async () => {
    render(<App />)
    feed({ dstar_ignored: wrong() })
    await send('call', {
      action: 'start',
      call: makeCall(0, { mode: 'D-Star', slot: undefined, from: 'N0CALL', to: 'CQCQCQ', state: 'start' }),
    })
    expect(notice()).not.toBeNull()
    // The server clears it for an accepted RF call from NZ0P.
    await modem({ dstar_ignored: null })
    expect(notice()).toBeNull()
  })

  it('opens a folded Now card', async () => {
    act(() => cardPref.set({ ...cardPref.get(), collapsed: ['now'] }))
    render(<App />)
    feed()
    expect(screen.getByRole('button', { name: 'Now details' })).toHaveAttribute('aria-expanded', 'false')
    await modem({ dstar_ignored: wrong() })
    const toggle = screen.getByRole('button', { name: 'Now details' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    // Folding it again is the user's choice.
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(cardPref.get().collapsed).toContain('now')
  })

  it('folds an open Now card with one click while a notice shows', async () => {
    render(<App />)
    feed()
    const toggle = screen.getByRole('button', { name: 'Now details' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await modem({ dstar_ignored: wrong() })
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(cardPref.get().collapsed).toContain('now')
  })

  it('copies the RPT1 the hotspot needs, with real spaces', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('isSecureContext', true)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<App />)
    feed({ dstar_ignored: wrong() })
    fireEvent.click(screen.getByRole('button', { name: 'Copy RPT1' }))
    expect(await screen.findByText('Copied.')).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith('NZ0P   B')
  })
})

describe('which notice shows', () => {
  const s = { ...SNAP, dstar_ignored: wrong({ at: '2026-12-22T18:36:55.000Z' }) }
  const t0 = Date.parse('2026-12-22T18:36:55.000Z')

  it('goes 30 minutes after the newest header, or with D-Star off', () => {
    expect(shownNotice(s, t0 + NOTICE_MAX_AGE_MS - 1, null)).toBe(s.dstar_ignored)
    expect(shownNotice(s, t0 + NOTICE_MAX_AGE_MS, null)).toBeUndefined()
    expect(shownNotice({ ...s, modes: {} }, t0, null)).toBeUndefined()
    expect(shownNotice({ ...s, dstar_ignored: wrong({ at: 'nonsense' }) }, t0, null)).toBeUndefined()
    expect(shownNotice(s, t0, '2026-12-22T18:36:55.000Z')).toBeUndefined()
    expect(shownNotice(undefined, t0, null)).toBeUndefined()
  })

  it('words the duplex as the Program your radio sheet does', () => {
    expect(duplexFact(undefined)).toBeUndefined()
    expect(duplexFact({ rx_frequency_hz: 438_800_000, tx_frequency_hz: 433_800_000, duplex: true })).toEqual({
      value: 'DUP+, offset 5.000 MHz',
      detail: 'Transmit is 5.000 MHz above receive.',
    })
    expect(duplexFact({ rx_frequency_hz: 433_800_000, tx_frequency_hz: 438_800_000, duplex: true })?.value).toBe(
      'DUP−, offset 5.000 MHz',
    )
  })
})
