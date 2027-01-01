// `/simple` (#36): the hero's states, Recent, the top strip, and the kiosk
// rules: nothing focusable, and call announcements only from the app's
// CallAnnouncer.
import { act, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeEventSource, makeCall, sendCalls } from '../activity/test-feed.ts'
import { announcePref } from '../announce.ts'
import App from '../App.tsx'
import type { Call, Snapshot } from '../feed.ts'
import { DISPLAY_DEFAULTS, displayPref } from '../prefs/display.ts'
import { BATCH_MS } from '../stream.ts'
import Simple from './Simple.tsx'

const NOW = new Date('2026-12-19T10:00:00Z')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  )
  window.history.replaceState(null, '', '/simple')
})

afterEach(() => {
  act(() => {
    displayPref.set(DISPLAY_DEFAULTS)
    announcePref.set(false)
  })
  vi.unstubAllGlobals()
  vi.useRealTimers()
  FakeEventSource.last = undefined
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

const onAir = (over: Partial<Call> = {}): Call =>
  makeCall(7, { from: 'AB0SIM', state: 'start', duration_s: undefined, rssi_dbm: -63, ber_pct: 0.4, ...over })

const EARLIER: Call[] = [
  makeCall(46, { from: 'N0CALL', to: 'TG 312752' }, NOW.getTime()),
  makeCall(120, { from: 'K0KERCH', duration_s: 0.4 }, NOW.getTime()),
  makeCall(200, { mode: 'YSF', slot: undefined, from: 'KD0SIM', from_id: undefined, source: 'network', to: 'DEMO' }, NOW.getTime()),
]

function renderWith(calls: Call[], open = true) {
  const view = render(<Simple />)
  if (open) FakeEventSource.last!.emit('open')
  sendCalls(calls)
  return view
}

const hero = () => screen.getByTestId('simple-now')

describe('simple view: hero', () => {
  it('says it is connecting until the first snapshot, without a Recent list', () => {
    render(<Simple />)
    expect(hero()).toHaveTextContent('Connecting to the hotspot…')
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Simple view')
  })

  it('says nothing was heard yet, and hides Recent completely', () => {
    renderWith([])
    expect(hero()).toHaveTextContent('Nothing heard yet')
    expect(screen.queryByRole('heading', { name: 'Recent' })).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('shows the call on air from the feed, and stops its timer when the stream drops', () => {
    renderWith([onAir(), ...EARLIER])
    expect(screen.getByRole('region', { name: 'On air' })).toBe(hero())
    expect(hero().querySelector('.simple-call')).toHaveTextContent('AB0SIM')
    expect(hero()).toHaveAttribute('data-live', 'true')
    expect(hero().querySelector('[data-stat="on-air"] dd')).toHaveTextContent('7.0 s')
    FakeEventSource.last!.emit('error')
    expect(hero().querySelector('[data-stat="on-air"] dd')).toHaveTextContent('Was on air when contact was lost')
    expect(hero()).not.toHaveAttribute('data-live')
  })

  it('shows the last caller while nobody is on air', () => {
    renderWith(EARLIER)
    expect(screen.getByRole('region', { name: 'Last heard' })).toBe(hero())
    expect(hero().querySelector('.simple-call')).toHaveTextContent('N0CALL')
  })
})

describe('simple view: Recent', () => {
  const items = () => within(screen.getByRole('region', { name: 'Recent' })).getAllByRole('listitem')

  it('lists the calls before the hero, newest first, without short key-ups', () => {
    renderWith([onAir(), ...EARLIER])
    expect(items().map((li) => li.querySelector('.simple-row-call')!.textContent)).toEqual(['N0CALL', 'KD0SIM'])
    expect(items()[0]!.querySelector('.simple-row')).toHaveTextContent('N0CALL46 sDMR TS2TG 312752')
  })

  it('shows key-ups when the Activity setting shows them', () => {
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, kerchunkS: 0 }))
    renderWith([onAir(), ...EARLIER])
    expect(items()).toHaveLength(3)
  })

  it('reads each row as one phrase and hides the cells from screen readers', () => {
    renderWith([onAir(), ...EARLIER])
    const [first, second] = items()
    expect(first!.querySelector('.visually-hidden')).toHaveTextContent('N0CALL, DMR slot 2, TG 312752, 46 seconds ago')
    expect(second!.querySelector('.visually-hidden')).toHaveTextContent('KD0SIM, YSF, DEMO, 3 minutes ago')
    expect(first!.querySelector('.simple-row')).toHaveAttribute('aria-hidden', 'true')
  })

  it('leaves the idle hero\'s caller out', () => {
    renderWith(EARLIER)
    expect(items().map((li) => li.querySelector('.simple-row-call')!.textContent)).toEqual(['KD0SIM'])
  })
})

describe('simple view: strip and kiosk rules', () => {
  it("names the hotspot in the strip and the hidden heading, with the clock in the display settings' style", () => {
    render(<Simple />)
    const snapshot: Snapshot = { connected: true, services: {}, last_heard: [], host: 'ferro-pi4' }
    FakeEventSource.last!.emit('snapshot', { status: snapshot })
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('ferro-pi4: simple view')
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('visually-hidden')
    expect(document.querySelector('.simple-station')).toHaveTextContent('ferro-pi4')
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, zone: 'utc' }))
    expect(document.querySelector('.simple-clock')).toHaveTextContent('10:00:00')
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, zone: 'utc', clock: '12h' }))
    expect(document.querySelector('.simple-clock')).toHaveTextContent(/^10:00:00\sAM$/)
  })

  it('shows the connection in the status bar\'s words, as a pill that is not a button', () => {
    render(<Simple />)
    const pill = () => screen.getByTestId('live-badge')
    expect(pill()).toHaveTextContent('Connecting')
    FakeEventSource.last!.emit('open')
    sendCalls([])
    expect(pill()).toHaveTextContent('Live')
    expect(pill().closest('button')).toBeNull()
  })

  it("shows the host's addresses after its name, follows a change, and says when there is none (#972)", () => {
    render(<Simple />)
    const strip = () => document.querySelector('.simple-host')!
    const base: Snapshot = { connected: true, services: {}, last_heard: [], host: 'ferro-cm4' }
    FakeEventSource.last!.emit('snapshot', { status: base })
    expect(strip()).toHaveTextContent(/^ferro-cm4$/)
    const two = [
      { name: 'eth0', ipv4: '192.168.1.20', ipv6: '2001:db8::20' },
      { name: 'wlan0', ipv4: '192.168.1.31' },
    ]
    act(() => FakeEventSource.last!.emit('snapshot', { status: { ...base, addresses: two } }))
    expect(screen.getByText('IP addresses: eth0 192.168.1.20, 2001:db8::20; wlan0 192.168.1.31')).toHaveClass('visually-hidden')
    const shown = document.querySelector('.simple-addresses-shown')!
    expect(shown).toHaveAttribute('aria-hidden', 'true')
    expect(shown.querySelectorAll('bdi[dir="ltr"][translate="no"]')).toHaveLength(2)
    expect(shown.textContent).toBe('eth0\u00a0192.168.1.20' + '2001:db8::20' + 'wlan0\u00a0192.168.1.31')
    // A DHCP renew arrives as a `modem` event: no reload, nothing announced.
    const modem = (data: unknown) =>
      act(() => {
        FakeEventSource.last!.emit('modem', data)
        vi.advanceTimersByTime(BATCH_MS * 2)
      })
    modem({ addresses: [{ name: 'eth0', ipv4: '192.168.1.21' }] })
    expect(screen.getByText('IP addresses: 192.168.1.21')).toBeInTheDocument()
    expect(document.querySelector('.simple-addresses-shown')!.textContent).toBe('192.168.1.21')
    modem({ addresses: [] })
    expect(document.querySelector('.simple-noaddress')).toHaveTextContent('No network address')
    expect(document.querySelector('.simple-noaddress svg')).toHaveAttribute('aria-hidden', 'true')
    // Unknown, or not for this viewer: the strip as it was.
    modem({ addresses: null })
    expect(strip()).toHaveTextContent(/^ferro-cm4$/)
    expect(document.querySelectorAll('[aria-live]')).toHaveLength(0)
  })

  it('counts the interfaces past three', () => {
    render(<Simple />)
    const addresses = ['eth0', 'wlan0', 'tailscale0', 'wg0', 'zt0'].map((name, i) => ({ name, ipv4: `10.0.${i}.1` }))
    FakeEventSource.last!.emit('snapshot', { status: { connected: true, services: {}, last_heard: [], addresses } })
    const shown = document.querySelector('.simple-addresses-shown')!
    expect(shown.querySelectorAll('bdi')).toHaveLength(3)
    expect(shown).toHaveTextContent(/\+2 more$/)
  })

  it('has nothing to focus or tap, and no live region of its own', () => {
    const { container } = renderWith([onAir(), ...EARLIER])
    expect(container.querySelectorAll('a, button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"]), [role="button"]')).toHaveLength(0)
    expect(container.querySelectorAll('[aria-live], [role="status"], [role="alert"], [role="log"], [role="timer"]')).toHaveLength(0)
  })
})

describe('simple view in the app', () => {
  beforeEach(() => vi.useRealTimers())

  it('replaces the placeholder: no navigation or status bar, and one call announcer that speaks once per new call', async () => {
    act(() => announcePref.set(true))
    render(<App />)
    const page = await screen.findByTestId('page-simple')
    expect(screen.queryByText('Not built yet.')).toBeNull()
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.queryByRole('banner')).toBeNull()
    expect(page.closest('main')).toHaveAttribute('data-kiosk', 'true')
    FakeEventSource.last!.emit('open')
    sendCalls([makeCall(30)])
    expect(screen.getAllByTestId('call-announcement')).toHaveLength(1)
    expect(screen.getByTestId('call-announcement')).toHaveTextContent('')
    const call = makeCall(1, { from: 'AB0SIM', state: 'start', duration_s: undefined })
    sendCalls([call, makeCall(30)])
    expect(screen.getByTestId('call-announcement')).toHaveTextContent('A B 0 S I M on DMR, TG 91')
    // The page itself holds no live region: the announcer is the only voice for calls.
    expect(page.querySelectorAll('[aria-live], [role="status"]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-testid="call-announcement"]')).toHaveLength(1)
  })
})
