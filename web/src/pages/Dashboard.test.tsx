// Dashboard (docs/ux.md, "Dashboard" and "Small screens: curate, then page"):
// cards, skeletons and error boundaries, the desktop layout manager, and the
// curated, paged phone and tablet dashboards.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import { GRACE_MS } from '../connection.ts'
import { CARD_IDS, layoutKey, NARROW_KEY, packHeight, pageKey } from '../dashboard/layout.ts'
import { layoutRevision, resetLayoutSync, SAVE_DELAY_MS } from '../dashboard/layoutSync.ts'
import { deviceClass } from '../deviceClass.ts'
import type { Call, Snapshot } from '../feed.ts'
import { WIRE } from '../gps/fixture.ts'
import { decodeGps, gpsStore, setGps } from '../gps/gps.ts'
import { setStationLookup } from '../lookupSite.ts'
import { DISPLAY_DEFAULTS, DISPLAY_KEY, displayPref } from '../prefs/display.ts'

// A tile that crashes while drawing: the feed's decoders stop bad data before
// it reaches a tile (#62), so a component that throws stands in for a bug.
vi.mock('../tiles/Callsign.tsx', async (importOriginal) => {
  const { default: Real } = await importOriginal<typeof import('../tiles/Callsign.tsx')>()
  return {
    default: (props: { callsign: string; id?: number }) => {
      if (props.callsign === 'BOOM') throw new Error('tile bug')
      return <Real {...props} />
    },
  }
})

class FakeEventSource {
  static last: FakeEventSource | undefined
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  constructor() {
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {}
  emit(type: string, data?: unknown) {
    const ev =
      data === undefined ? new Event(type) : new MessageEvent(type, { data: JSON.stringify(data) })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
}

/** Viewport width for `matchMedia` (min-width queries), its height for the
 * short class (#713), and reduced motion. */
const changeListeners = new Set<() => void>()
let width = 1280
let height = 900
let reduce = false
function mockViewport(px: number, reducedMotion = false, tall = 900) {
  width = px
  height = tall
  reduce = reducedMotion
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (q: string) => ({
      matches: q.includes('reduce')
        ? reduce
        : q.includes('max-height')
          ? width < 1024 && height <= 500
          : width >= Number(/(\d+)px/.exec(q)?.[1]),
      addEventListener: (_: string, fn: () => void) => changeListeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => changeListeners.delete(fn),
    }),
  })
}

/** When this file was loaded: the calls below start before it, and a test that reads their age pins the clock
 * here (#836), as the file's later tests run long after. */
const LOADED = Date.now()
const started = (agoS: number) => new Date(LOADED - agoS * 1000).toISOString()

const CALLS: Call[] = [
  { mode: 'DMR', source: 'rf', slot: 2, from: 'N0CALL', from_id: 1234567, to: 'TG 91', started: started(3), ber_pct: 0.4, rssi_dbm: -63, state: 'start' },
  { mode: 'YSF', source: 'network', from: 'K0DEMO', to: 'DEMO-REFLECTOR', started: started(90), duration_s: 6, ber_pct: 0.1, loss_pct: 0.2, state: 'end' },
  { mode: 'DMR', source: 'network', slot: 2, from: 'W0SIM', from_id: 3456789, to: 'TG 3100', started: started(120), duration_s: 4, ber_pct: 0, loss_pct: 3.1, state: 'lost' },
  { mode: 'DMR', source: 'rf', slot: 2, from: 'AB0SIM', to: 'TG 9', started: started(200), duration_s: 5, ber_pct: 6.8, rssi_dbm: -98, state: 'end' },
]

const SNAP: Snapshot = {
  connected: true,
  mode: 'DMR',
  modem_open: true,
  ysf_link: 'DEMO-REFLECTOR',
  services: { 'mmdvm-host': started(1), 'dmr-gateway': started(2) },
  last_heard: CALLS,
}

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response('not found', { status: 404 }))),
  )
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  window.localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  act(() => {
    displayPref.set(DISPLAY_DEFAULTS)
    setStationLookup(undefined)
  })
  act(() => gpsStore.set(undefined))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  FakeEventSource.last = undefined
  // Back to no matchMedia: the desktop layout.
  delete (window as { matchMedia?: unknown }).matchMedia
  changeListeners.clear()
})

const activity = () => screen.getByRole('region', { name: 'Activity' })
const feed = (data: unknown = SNAP) => FakeEventSource.last?.emit('snapshot', { status: data })

describe('device class', () => {
  it('maps the width to phone, tablet or desktop; desktop without matchMedia', () => {
    const at = (px: number) => (q: string) => px >= Number(/(\d+)px/.exec(q)?.[1])
    expect(deviceClass(at(390))).toBe('phone')
    expect(deviceClass(at(600))).toBe('tablet')
    expect(deviceClass(at(1023))).toBe('tablet')
    expect(deviceClass(at(1024))).toBe('desktop')
    expect(deviceClass(undefined)).toBe('desktop')
  })
})

describe('cards (desktop)', () => {
  it('shows a skeleton until the first snapshot, then the calls', () => {
    render(<App />)
    expect(activity()).toHaveAttribute('aria-busy', 'true')
    expect(within(activity()).getByText('Loading…')).toBeInTheDocument()
    feed({ connected: true, services: {}, last_heard: [] })
    expect(activity()).not.toHaveAttribute('aria-busy')
    expect(within(activity()).queryByTestId('skeleton')).toBeNull()
    expect(within(activity()).getByText('No radio activity yet.')).toBeInTheDocument()
    expect(within(activity()).getByText('No calls in the last hour')).toBeInTheDocument()
    expect(screen.getByText('Nobody heard yet. The live caller shows here.')).toBeInTheDocument()
  })

  it('says what happens next when the feed fails before any snapshot', () => {
    render(<App />)
    FakeEventSource.last?.emit('error')
    expect(activity()).not.toHaveAttribute('aria-busy')
    expect(within(activity()).getByText('Radio activity shows here once the live feed reconnects.')).toBeInTheDocument()
  })

  it('keeps the last snapshot on screen when the feed drops later', () => {
    render(<App />)
    feed({ connected: true, services: {}, last_heard: [] })
    FakeEventSource.last?.emit('error')
    expect(within(activity()).getByText('No radio activity yet.')).toBeInTheDocument()
  })

  it('lays the cards out in the default order', () => {
    render(<App />)
    feed()
    const titles = [...document.querySelectorAll('.card-slot h2')].map((h) => h.textContent)
    expect(titles).toEqual(['Now', 'Activity', 'Radio', 'Networks', 'Modes', 'Services', 'System health'])
  })

  it('shows the live caller large in Now, with on-air time, RSSI and BER', () => {
    render(<App />)
    feed()
    const now = screen.getByRole('region', { name: 'Now' })
    expect(within(now).getByText('N0CALL')).toBeInTheDocument()
    expect(within(now).getByText('RX', { exact: false })).toBeInTheDocument()
    expect(within(now).getByText('On air')).toBeInTheDocument()
    expect(within(now).getByText('−63 dBm')).toBeInTheDocument()
    expect(within(now).getByText('0.4 %')).toBeInTheDocument()
    expect(within(now).queryByText('Packet loss')).toBeNull()
  })

  it('shows packet loss for a live network call in Now, never RSSI or BER (#343)', () => {
    render(<App />)
    const net: Call = { ...CALLS[2]!, started: started(3), duration_s: undefined, state: 'start' }
    feed({ ...SNAP, last_heard: [net, CALLS[3]] })
    const now = screen.getByRole('region', { name: 'Now' })
    expect(within(now).getByText('On air')).toBeInTheDocument()
    expect(within(now).getByText('Packet loss').nextSibling).toHaveTextContent('3.1 %')
    expect(within(now).queryByText('RSSI')).toBeNull()
    expect(within(now).queryByText('BER')).toBeNull()
  })

  it('leaves the signal slot out of Now for a network call without packet loss (#343)', () => {
    render(<App />)
    const net: Call = { ...CALLS[2]!, started: started(3), duration_s: undefined, loss_pct: undefined, state: 'start' }
    feed({ ...SNAP, last_heard: [net, CALLS[3]] })
    const now = screen.getByRole('region', { name: 'Now' })
    expect(within(now).getByText('On air')).toBeInTheDocument()
    expect(within(now).queryByText('RSSI')).toBeNull()
    expect(within(now).queryByText('Packet loss')).toBeNull()
    expect(within(now).queryByText('No data')).toBeNull()
  })

  it('names the caller from the DMR ID database in Now, the rows and the detail sheet', () => {
    render(<App />)
    const named: Call = {
      ...CALLS[0]!,
      from: 'W6IDK',
      from_id: 3212661,
      name: 'Jason',
      location: 'Frenchtown, Montana, United States',
      lookup: 'found',
    }
    const unknown: Call = { ...CALLS[2]!, from: '3027335', from_id: 3027335, lookup: 'not_found' }
    feed({ ...SNAP, last_heard: [named, unknown, CALLS[3]] })
    const now = screen.getByRole('region', { name: 'Now' })
    expect(within(now).getByText('W6IDK')).toBeInTheDocument()
    expect(now.querySelector('.now-name')).toHaveTextContent('Jason · Frenchtown, Montana, United States')
    const row = within(activity()).getByRole('button', { name: /W6IDK\s*Jason.* DMR/ })
    expect(row).toHaveTextContent('W6IDK Jason')
    fireEvent.click(row)
    let sheet = screen.getByRole('dialog', { name: 'W6IDK' })
    expect(within(sheet).getByText('Frenchtown, Montana, United States')).toBeInTheDocument()
    // The lookup link sits beside the callsign (#297).
    const look = within(sheet).getByRole('link', { name: /^Look up on QRZ\s*\(opens in a new tab\)$/ })
    expect(look).toHaveAttribute('href', 'https://www.qrz.com/db/W6IDK')
    expect(within(sheet).getByRole('link', { name: 'RadioID.net' })).toHaveAttribute('href', 'https://radioid.net/')
    fireEvent.keyDown(sheet, { key: 'Escape' })
    // An ID the database doesn't know stays a number and says so.
    fireEvent.click(within(activity()).getByRole('button', { name: /3027335.* DMR/ }))
    sheet = screen.getByRole('dialog', { name: '3027335' })
    expect(within(sheet).getByText('Not in the RadioID.net database')).toBeInTheDocument()
    expect(within(sheet).queryByRole('link', { name: 'RadioID.net' })).toBeNull()
  })

  it('links the caller to their QRZ page from Now, per the display settings (#297)', () => {
    render(<App />)
    feed({ ...SNAP, last_heard: [{ ...CALLS[0]!, from: 'NZ0P-DEREK' }, CALLS[1]!] })
    const now = () => screen.getByRole('region', { name: 'Now' })
    const link = within(now()).getByRole('link', { name: 'QRZ profile for NZ0P, opens in a new tab' })
    expect(link).toHaveAttribute('href', 'https://www.qrz.com/db/NZ0P')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link).toHaveAttribute('title', 'QRZ profile for NZ0P, opens in a new tab')
    // Not in the card's rows: the detail sheet is one click away.
    expect(within(activity()).queryByRole('link', { name: /profile for/ })).toBeNull()
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, lookup: 'hamqth' }))
    expect(within(now()).getByRole('link', { name: /^HamQTH profile for NZ0P/ })).toHaveAttribute(
      'href',
      'https://www.hamqth.com/NZ0P',
    )
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, lookup: 'off' }))
    expect(within(now()).queryByRole('link')).toBeNull()
    fireEvent.click(within(activity()).getAllByRole('button', { name: /NZ0P-DEREK/ })[0]!)
    expect(within(screen.getByRole('dialog', { name: 'NZ0P-DEREK' })).queryByTestId('lookup-link')).toBeNull()
  })

  it('follows the station default until this browser picks its own (#304)', () => {
    render(<App />)
    const now = () => screen.getByRole('region', { name: 'Now' })
    const station = (lookup: string) => ({ dmr_id: 3100000, modem: 'serial', lookup })
    const calls = [{ ...CALLS[0]!, from: 'NZ0P' }]
    // The station default from the status: no links.
    feed({ ...SNAP, station: station('off'), last_heard: calls })
    expect(within(now()).queryByTestId('lookup-link')).toBeNull()
    // Another default, sent live after a change in Settings → Station.
    feed({ ...SNAP, station: station('hamqth'), last_heard: calls })
    expect(within(now()).getByTestId('lookup-link')).toHaveAttribute('href', 'https://www.hamqth.com/NZ0P')
    // This browser's own choice wins, QRZ.com included.
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, lookup: 'qrz' }))
    expect(within(now()).getByTestId('lookup-link')).toHaveAttribute('href', 'https://www.qrz.com/db/NZ0P')
    // Reset: the station again.
    act(() => displayPref.set(DISPLAY_DEFAULTS))
    expect(within(now()).getByTestId('lookup-link')).toHaveAttribute('href', 'https://www.hamqth.com/NZ0P')
    // A value this UI doesn't know says nothing: QRZ.com.
    feed({ ...SNAP, station: station('callbook'), last_heard: calls })
    expect(within(now()).getByTestId('lookup-link')).toHaveAttribute('href', 'https://www.qrz.com/db/NZ0P')
  })

  it('has no lookup link for a placeholder or a bare DMR ID', () => {
    render(<App />)
    feed({ ...SNAP, last_heard: [{ ...CALLS[0]!, from: '3027335', from_id: 3027335, lookup: 'not_found' }] })
    expect(within(screen.getByRole('region', { name: 'Now' })).queryByTestId('lookup-link')).toBeNull()
    feed({ ...SNAP, last_heard: [CALLS[0]!] })
    expect(within(screen.getByRole('region', { name: 'Now' })).getByText('N0CALL')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Now' })).queryByTestId('lookup-link')).toBeNull()
  })

  it('says names come with the database while the hotspot has none', () => {
    render(<App />)
    feed({ ...SNAP, last_heard: [{ ...CALLS[0]!, state: 'end', duration_s: 3 }] })
    expect(screen.getByRole('region', { name: 'Now' }).querySelector('.now-name')).toBeNull()
    fireEvent.click(within(activity()).getByRole('button', { name: /N0CALL.* DMR/ }))
    const sheet = screen.getByRole('dialog', { name: 'N0CALL' })
    expect(within(sheet).getByText(/once the hotspot has downloaded the DMR ID database/)).toBeInTheDocument()
  })

  it('shows a name without a location, and a location without a name', () => {
    render(<App />)
    feed({ ...SNAP, last_heard: [{ ...CALLS[1]!, name: 'Kim', lookup: 'found' }] })
    expect(screen.getByRole('region', { name: 'Now' }).querySelector('.now-name')).toHaveTextContent(/^Kim$/)
    feed({ ...SNAP, last_heard: [{ ...CALLS[1]!, location: 'Omaha', lookup: 'found' }] })
    expect(screen.getByRole('region', { name: 'Now' }).querySelector('.now-name')).toHaveTextContent(/^Omaha$/)
  })

  it('shows the last caller and how long ago when idle', () => {
    vi.useFakeTimers({ now: LOADED, toFake: ['Date'] })
    render(<App />)
    feed({ ...SNAP, last_heard: CALLS.slice(1) })
    const now = screen.getByRole('region', { name: 'Now' })
    // Idle has one home, the status bar (#130): the card shows who and when.
    expect(within(now).queryByText('Idle')).toBeNull()
    expect(within(now).getByText('Last heard')).toBeInTheDocument()
    expect(within(now).getByText('K0DEMO')).toBeInTheDocument()
    expect(within(now).getByTestId('now-last')).toHaveTextContent('1 min ago · lasted 6.0 s')
    // RF or Network as an icon with the word; the earlier calls with the slot (#130).
    expect(now.querySelector('.now-meta .src-icon')).toHaveTextContent('Network')
    expect(now.querySelector('.now-earlier')).toHaveTextContent('W0SIMDMR TS2')
  })

  it('filters activity by RF or network and summarises the heartbeat bar', () => {
    render(<App />)
    feed()
    expect(within(activity()).getByTestId('heartbeat')).toHaveTextContent('4 calls in the last hour, 3 DMR, 1 YSF')
    const rows = () => within(activity()).getAllByRole('listitem')
    expect(rows()).toHaveLength(4)
    fireEvent.click(within(activity()).getByRole('button', { name: 'RF' }))
    expect(within(activity()).getByRole('button', { name: 'RF' })).toHaveAttribute('aria-pressed', 'true')
    expect(rows()).toHaveLength(2)
    fireEvent.click(within(activity()).getByRole('button', { name: 'Network' }))
    expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('K0DEMO'), expect.stringContaining('W0SIM')])
    feed({ ...SNAP, last_heard: CALLS.slice(3) })
    expect(within(activity()).getByText('No network calls in the recent list.')).toBeInTheDocument()
    fireEvent.click(within(activity()).getByRole('button', { name: 'RF' }))
    feed({ ...SNAP, last_heard: CALLS.slice(1, 3) })
    expect(within(activity()).getByText('No RF calls in the recent list.')).toBeInTheDocument()
    expect(within(activity()).getByRole('link', { name: 'Show all' })).toHaveAttribute('href', '/activity')
  })

  it("marks the minutes before a busy hotspot's last 50 calls as not known (#383)", () => {
    render(<App />)
    // 50 calls, one every 25 s: they reach back 20 min 25 s, not the hour.
    const busy = Array.from({ length: 50 }, (_, i): Call => ({ ...CALLS[3]!, started: started(i * 25) }))
    feed({ ...SNAP, last_heard: busy })
    const bar = within(activity()).getByTestId('heartbeat')
    const text = /^50 calls in the last (\d+) minutes, 50 DMR; earlier minutes not known$/
    const summary = bar.querySelector('.heartbeat-summary')!.textContent!
    expect(summary).toMatch(text)
    const known = Number(text.exec(summary)![1])
    // 20 or 21 whole minutes and the one the oldest call is in, by the clock.
    expect([21, 22]).toContain(known)
    const slots = [...bar.querySelectorAll('.heartbeat-bar > span')]
    expect(slots.filter((s) => s.hasAttribute('data-unknown'))).toHaveLength(60 - known)
    expect(slots.slice(0, 60 - known).every((s) => s.hasAttribute('data-unknown') && !s.hasAttribute('data-mode'))).toBe(true)
    // Fewer than the cap (a restarted server): it has sent all it heard, so
    // the page knows the whole hour, with the calls it kept.
    feed({ ...SNAP, last_heard: busy.slice(0, 10) })
    expect(bar).toHaveTextContent('50 calls in the last hour, 50 DMR')
    expect(bar.querySelector('[data-unknown]')).toBeNull()
  })

  it('opens a call in a detail sheet and closes it with Escape', () => {
    render(<App />)
    feed()
    const row = within(activity()).getByRole('button', { name: /W0SIM/ })
    row.focus()
    fireEvent.click(row)
    const sheet = screen.getByRole('dialog', { name: 'W0SIM' })
    expect(within(sheet).getByText('Lost')).toBeInTheDocument()
    expect(within(sheet).getByText('3.1 %')).toBeInTheDocument()
    expect(within(sheet).getByText('TX')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(row).toHaveFocus()
    // An active call's sheet runs its timer; it stays open across snapshots.
    fireEvent.click(within(activity()).getByRole('button', { name: /N0CALL/ }))
    expect(within(screen.getByRole('dialog')).getByText(/^On air/)).toBeInTheDocument()
    feed({ ...SNAP })
    expect(screen.getByRole('dialog', { name: 'N0CALL' })).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows radio sparklines, networks and services with drill-downs', () => {
    render(<App />)
    feed()
    const radio = screen.getByRole('region', { name: 'Radio' })
    expect(within(radio).getByText(/RSSI, recent RF calls: /)).toBeInTheDocument()
    const nets = screen.getByRole('region', { name: 'Networks' })
    expect(within(nets).getByTestId('dmr-link')).toHaveTextContent('Gateway reporting')
    // Changing the reflector needs a session (#241): not for this viewer.
    expect(within(nets).queryByRole('button', { name: /Change reflector/ })).toBeNull()
    expect(within(nets).getByRole('link', { name: 'Open Networks' })).toHaveAttribute('href', '/networks')
    const services = screen.getByRole('region', { name: 'Services' })
    expect(within(services).getByText('2/3 reporting')).toBeInTheDocument()
    feed({ ...SNAP, services: {} })
    expect(within(nets).getByTestId('dmr-link')).toHaveTextContent('No report')
    // The network login (#193): upstream's `linking` reads as logged in.
    feed({ ...SNAP, dmr_networks: { BM: { action: 'linking', state: 'logged_in', reason: 'network', since: 't' } } })
    expect(within(nets).getByTestId('dmr-link-BM')).toHaveTextContent('Logged in')
  })

  it('shows a chip per mode, faults in the header, and says when none is on (#38)', () => {
    render(<App />)
    const modes = () => screen.getByRole('region', { name: 'Modes' })
    expect(modes()).toHaveAttribute('aria-busy', 'true')
    feed({ ...SNAP, modes: { DMR: { enabled: true, supported: true }, YSF: { enabled: false } } })
    expect(within(modes()).getByTestId('mode-dmr')).toHaveTextContent('DMREnabledIn use')
    expect(within(modes()).getByTestId('mode-ysf')).toHaveTextContent('YSFDisabled')
    expect(within(modes()).queryByText(/No modes are on/)).toBeNull()
    feed({ ...SNAP, modes: { DMR: { enabled: true, fault: 'modem_closed' }, YSF: { enabled: true, fault: 'error' } } })
    expect(within(modes()).getByText('2 faults')).toBeInTheDocument()
    expect(within(modes()).getByTestId('mode-dmr')).toHaveAttribute('data-state', 'fault')
    expect(within(modes()).getByText(/The modem is closed/)).toBeInTheDocument()
    feed({ ...SNAP, modes: { DMR: { enabled: true, fault: 'modem_closed' }, YSF: { enabled: true } } })
    expect(within(modes()).getByText('1 fault')).toBeInTheDocument()
    feed({ ...SNAP, modes: { DMR: { enabled: false }, YSF: { enabled: false } } })
    expect(within(modes()).getByText('No modes are on. Turn one on in Settings → Modes.')).toBeInTheDocument()
  })

  it('says the modes come back with the feed when it fails first', () => {
    render(<App />)
    FakeEventSource.last?.emit('error')
    expect(within(screen.getByRole('region', { name: 'Modes' })).getByText(/once the live feed reconnects/)).toBeInTheDocument()
  })

  it('lists the radio facts and the TRX state (#38)', () => {
    render(<App />)
    feed({
      ...SNAP,
      radio: { rx_frequency_hz: 438_650_000, tx_frequency_hz: 433_650_000, duplex: true },
      modem: { protocol: 1, firmware: 'MMDVM_HS_Dual_Hat-v1.6.1 20231115 14.7456MHz dual ADF7021', port: '/dev/ttyAMA0', connection: 'uart', speed: 115200 },
      station: {
        dmr_id: 3137136,
        modem: 'serial',
        dmr: { color_code: 1, slots: [1, 2], networks: [{ name: 'BM', enabled: true, address: '3104.master.brandmeister.network', port: 62031 }] },
      },
    })
    const radio = screen.getByRole('region', { name: 'Radio' })
    // N0CALL is on air from RF: the hotspot receives.
    expect(within(radio).getByTestId('trx')).toHaveTextContent('RXDMR from a radio')
    expect(within(radio).getByTestId('trx').querySelector('.dir-tag')).toHaveAttribute('data-dir', 'RX')
    expect(within(radio).getByTestId('fact-rx')).toHaveTextContent('438.650000 MHz')
    expect(within(radio).getByTestId('fact-duplex')).toHaveTextContent('DuplexTX 5.000 MHz below RX')
    expect(within(radio).getByTestId('fact-modem-kind')).toHaveTextContent('MMDVM_HS_Dual_Hat')
    expect(within(radio).getByTestId('fact-tcxo')).toHaveTextContent('14.7456 MHz')
    expect(within(radio).getByTestId('fact-dmr-id')).toHaveTextContent('3137136')
    expect(within(radio).getByTestId('fact-slots')).toHaveTextContent('TS1 + TS2')
    expect(within(radio).getByTestId('fact-masters')).toHaveTextContent('BM: 3104.master.brandmeister.network:62031')
    feed({ ...SNAP, last_heard: CALLS.slice(1) })
    expect(within(radio).getByTestId('trx')).toHaveTextContent('Listening')
  })

  it('says when no network row applies, and lists the modes that are off (#415)', () => {
    render(<App />)
    feed({ ...SNAP, modes: { DMR: { enabled: false }, YSF: { enabled: false } } })
    const card = screen.getByRole('region', { name: 'Networks' })
    expect(within(card).getByTestId('networks-none-on')).toHaveTextContent(/^No mode with a network is on\./)
    const off = within(card).getByRole('list', { name: 'Off:' })
    expect(within(off).getAllByRole('listitem').map((li) => li.textContent?.replace('·', ''))).toEqual(['DMR', 'YSF'])
    // The off row is the body's last line, above Open Networks (line 4).
    expect(within(card).getByTestId('off-modes').nextElementSibling).toHaveClass('tile-footer')
    expect(card.querySelector('.tile-footer')).toHaveTextContent('Open Networks')
  })

  it('has rows only for the modes that are on, with the off ones as quiet pills (#415)', () => {
    render(<App />)
    feed({ ...SNAP, modes: { DMR: { enabled: true }, YSF: { enabled: false } } })
    const card = screen.getByRole('region', { name: 'Networks' })
    expect(within(card).queryByTestId('ysf-link')).toBeNull()
    expect(within(card).getByRole('list', { name: 'Off:' })).toHaveTextContent('YSF')
    expect(within(card).queryByTestId('networks-none-on')).toBeNull()
  })

  it('names only M17 when no network row applies on an M17 hotspot (#275)', () => {
    render(<App />)
    feed({ ...SNAP, modes: { DMR: { enabled: false }, YSF: { enabled: false }, M17: { enabled: false } } })
    const card = screen.getByRole('region', { name: 'Networks' })
    expect(within(card).getByTestId('networks-none-on')).toHaveTextContent(/^No mode with a network is on\./)
    expect(within(card).getByRole('list', { name: 'Off:' })).toHaveTextContent('M17')
    expect(card).not.toHaveTextContent(/DMR|YSF/)
  })

  it('waits in Networks before the first snapshot', () => {
    render(<App />)
    expect(within(screen.getByRole('region', { name: 'Networks' })).getByTestId('dmr-link')).toHaveTextContent('Waiting')
  })
})

describe('activity noise reduction (#178)', () => {
  const short = (from: string, agoS: number, over: Partial<Call> = {}): Call => ({
    ...CALLS[3]!,
    from,
    started: started(agoS),
    duration_s: 0.3,
    ...over,
  })

  it('leaves kerchunks out of the card and links to them; a late entry stays', () => {
    render(<App />)
    feed({ ...SNAP, last_heard: [...CALLS, short('KER1', 210), short('LATE1', 220, { late_entry: true })] })
    const rows = () => within(activity()).getAllByRole('listitem')
    expect(rows()).toHaveLength(5)
    expect(within(activity()).queryByText('KER1')).toBeNull()
    expect(within(activity()).getByRole('button', { name: /LATE1\s*Late\s*entry/ })).toHaveTextContent('Late entry')
    const link = within(activity()).getByRole('link', { name: '1 short key-up (under 1.5 s) hidden' })
    expect(link).toHaveAttribute('href', '/activity?kerchunks=show')
    expect(within(activity()).getByTestId('heartbeat')).toHaveTextContent('(1 short key-up)')
    feed({ ...SNAP, last_heard: [short('KER1', 10), short('KER2', 20)] })
    expect(within(activity()).getByText('Only short key-ups in the recent list.')).toBeInTheDocument()
    expect(within(activity()).getByTestId('kerchunks-hidden')).toHaveTextContent('2 short key-ups')
  })

  it('lists the number of calls chosen in the display settings, live call first', () => {
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, rows: 5, clock: '12h' }))
    render(<App />)
    const many = Array.from({ length: 10 }, (_, i) => ({ ...CALLS[1]!, from: `K${i}DEMO`, started: started(i) }))
    feed({ ...SNAP, last_heard: [...many, { ...CALLS[0]!, started: started(60) }] })
    const rows = within(activity()).getAllByRole('listitem')
    expect(rows).toHaveLength(5)
    expect(rows[0]).toHaveAttribute('data-active', 'true')
    expect(within(rows[0]!).getByRole('button')).toHaveAccessibleName(/^[\d:]+\s*[AP]M N0CALL.* On air/)
    expect(document.documentElement.dataset.clock).toBe('12h')
  })

  it("labels the sparklines' latest reading, unit, range and BER limit (#130)", () => {
    vi.useFakeTimers({ now: LOADED, toFake: ['Date'] })
    render(<App />)
    feed()
    const radio = screen.getByRole('region', { name: 'Radio' })
    const [rssi, ber] = [...radio.querySelectorAll('.spark-stat')] as HTMLElement[]
    // RSSI has no limit: the reading alone, in the neutral style.
    expect(rssi!.querySelector('.spark-now')).toHaveTextContent('\u221298 dBm')
    expect(rssi!.querySelector('.spark-now')).not.toHaveAttribute('data-tone')
    expect(rssi!.querySelector('.spark-threshold')).toBeNull()
    expect(rssi).toHaveTextContent('Last RF call, from 3 min ago')
    // BER from 1 % up: the warning tone, an icon and words; a dashed line at the limit.
    expect(ber!.querySelector('.spark-now')).toHaveAttribute('data-tone', 'warn')
    expect(ber!.querySelector('.spark-now')).toHaveTextContent('6.8 %High: 1.0 % or more')
    expect(ber!.querySelector('.spark-now .tone-icon, .spark-now svg')).not.toBeNull()
    expect(ber!.querySelector('.spark-threshold')).not.toBeNull()
    // The line itself keeps the neutral accent.
    expect(ber!.querySelector('.sparkline')).not.toHaveAttribute('data-tone')
  })

  it('shows a dash and no range before the first RF reading (#130)', () => {
    render(<App />)
    feed({ ...SNAP, last_heard: CALLS.slice(1, 3) })
    const radio = screen.getByRole('region', { name: 'Radio' })
    const rssi = radio.querySelector('.spark-stat')!
    expect(rssi.querySelector('.spark-now')).toHaveTextContent('—')
    expect(rssi.querySelector('.spark-range')).toBeNull()
  })

  it('heads the Activity columns for screen readers too, badges in a column of their own (#130)', () => {
    render(<App />)
    feed()
    const list = within(activity()).getByTestId('last-heard')
    const head = document.getElementById(list.getAttribute('aria-describedby')!)!
    expect(head).toHaveTextContent('Time Callsign Mode Target Source Duration')
    expect(head).not.toHaveAttribute('aria-hidden')
    const row = within(activity()).getByRole('button', { name: /W0SIM/ })
    expect(row.querySelector('.call-badges')).toHaveTextContent('Lost')
    expect(row.querySelector('.call-who')).not.toHaveTextContent('Lost')
    expect(row.querySelector('.call-who')).toHaveTextContent('W0SIM ID 3456789')
    expect(row.querySelector('.src-icon')).toHaveAttribute('title', 'Network')
    expect(row).toHaveAccessibleName(/ Network /)
  })

  it("draws the heartbeat from the server's minute counters, stacked by mode (#130)", () => {
    render(<App />)
    const t = Math.floor(Date.now() / 60_000) * 60 - 600
    FakeEventSource.last?.emit('snapshot', {
      status: { ...SNAP, last_heard: [] },
      history: { calls: [], minutes: [{ t, calls: 4, modes: { DMR: 3, YSF: 1 } }, { t: t + 60, calls: 1, modes: { DMR: 1 } }] },
    })
    const bar = within(activity()).getByTestId('heartbeat')
    expect(bar.querySelector('.heartbeat-summary')).toHaveTextContent('5 calls in the last hour, 4 DMR, 1 YSF')
    const slots = [...bar.querySelectorAll('.heartbeat-bar > span')] as HTMLElement[]
    expect(slots).toHaveLength(60)
    const busy = slots.filter((s) => s.hasAttribute('data-calls'))
    expect(busy.map((s) => s.dataset.calls)).toEqual(['4', '1'])
    // As tall as its calls, the busiest full height; quiet minutes draw nothing.
    expect(busy.map((s) => s.style.height)).toEqual(['100%', '55%'])
    expect(slots[0]!.style.height).toBe('')
    const parts = [...busy[0]!.children] as HTMLElement[]
    expect(parts.map((p) => [p.dataset.mode, p.style.flexGrow])).toEqual([
      ['dmr', '3'],
      ['ysf', '1'],
    ])
  })

  it('shows BER only for RF calls: Now card, Radio sparkline and the sheet', () => {
    render(<App />)
    const net: Call = { ...CALLS[1]!, state: 'start', duration_s: undefined, started: started(2) }
    feed({ ...SNAP, last_heard: [net, ...CALLS.slice(1)] })
    const now = screen.getByRole('region', { name: 'Now' })
    expect(within(now).queryByText('BER')).toBeNull()
    expect(screen.getByText('BER, RF calls')).toBeInTheDocument()
    fireEvent.click(within(activity()).getByRole('button', { name: /W0SIM/ }))
    const sheet = screen.getByRole('dialog', { name: 'W0SIM' })
    expect(within(sheet).queryByText('BER')).toBeNull()
    expect(within(sheet).getByText('Packet loss')).toBeInTheDocument()
  })

  it('says an M17 hotspot reports no RSSI: Now card, Radio card and the sheet; links its reflector (#275)', () => {
    render(<App />)
    const m17: Call[] = [
      { mode: 'M17', source: 'rf', from: 'N0CALL', to: 'M17-M17 C', started: started(2), state: 'start' },
      { mode: 'M17', source: 'rf', from: 'KC0DEMO', to: 'M17-M17 C', started: started(60), duration_s: 9, ber_pct: 2.4, state: 'lost' },
      { mode: 'M17', source: 'network', from: 'K0DEMO', to: 'ALL', started: started(90), duration_s: 12, state: 'end', late_entry: true },
    ]
    feed({
      connected: true,
      mode: 'M17',
      modem_open: true,
      modem: { firmware: 'SX1255', modes: ['M17'], connection: 'spi', port: '/dev/spidev0.0' },
      modes: { DMR: { enabled: false }, YSF: { enabled: false }, M17: { enabled: true, supported: true } },
      m17_gateway: { action: 'linking', reason: 'established', reflector: 'M17-M17', module: 'C', since: started(600) },
      services: { 'm17-gateway': started(1) },
      last_heard: m17,
    })
    const now = screen.getByRole('region', { name: 'Now' })
    expect(within(now).getByText('RSSI').nextSibling).toHaveTextContent('Not reported')
    const radio = screen.getByRole('region', { name: 'Radio' })
    expect(within(radio).getByTestId('rssi-not-reported')).toHaveTextContent('Not reported: M17 calls carry no RSSI')
    expect(within(radio).queryByText(/RSSI, recent RF calls/)).toBeNull()
    expect(within(radio).getByTestId('fact-modem-kind')).toHaveTextContent('SX1255')
    expect(within(radio).getByTestId('fact-port')).toHaveTextContent('/dev/spidev0.0')
    const modes = screen.getByRole('region', { name: 'Modes' })
    expect(within(modes).getByTestId('mode-m17')).toHaveTextContent('M17')
    const nets = screen.getByRole('region', { name: 'Networks' })
    expect(within(nets).getByTestId('m17-link')).toHaveTextContent('Linked to M17-M17 C')
    expect(within(nets).queryByTestId('dmr-link')).toBeNull()
    const services = screen.getByRole('region', { name: 'Services' })
    expect(within(services).getByText('m17-gateway')).toBeInTheDocument()
    fireEvent.click(within(activity()).getByRole('button', { name: /KC0DEMO/ }))
    const sheet = screen.getByRole('dialog', { name: 'KC0DEMO' })
    expect(within(sheet).getByText('RSSI').nextSibling).toHaveTextContent('Not reported')
    expect(within(sheet).getByText('BER').nextSibling).toHaveTextContent('2.4 %')
    fireEvent.keyDown(document, { key: 'Escape' })
    // A network call has no RSSI in any mode: no row at all.
    fireEvent.click(within(activity()).getByRole('button', { name: /K0DEMO/ }))
    expect(within(screen.getByRole('dialog', { name: 'K0DEMO' })).queryByText('RSSI')).toBeNull()
  })

  it('leaves the duration empty when it is unknown', () => {
    render(<App />)
    feed({ ...SNAP, last_heard: [{ ...CALLS[2]!, duration_s: undefined }] })
    const row = within(activity()).getByRole('button', { name: /W0SIM/ })
    expect(row).toHaveAccessibleName(/ Duration unknown$/)
    // Said, not shown: the cell's only content is the hidden words.
    expect(row.querySelector('.call-dur')?.children).toHaveLength(1)
    expect(row.querySelector('.call-dur > .visually-hidden')).toHaveTextContent('Duration unknown')
  })
})

describe('per-tile error boundaries', () => {
  it('a malformed snapshot takes down only the tile that cannot show it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    render(<App />)
    // A caller whose row throws (Callsign mock above). Now shows the newest
    // call, so BOOM is second: only the Activity card draws it with Callsign.
    const boom = { ...CALLS[1]!, from: 'BOOM' }
    feed({ ...SNAP, last_heard: [CALLS[3], boom] })
    const failed = screen.getAllByTestId('tile-error')
    expect(failed).toEqual([activity()])
    expect(failed[0]).toHaveClass('activity')
    expect(within(screen.getByTestId('mode')).getByText('DMR')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Services' })).toBeInTheDocument()
    expect(screen.getByTestId('system')).toBeInTheDocument()
    // The status bar copes too.
    expect(screen.getByTestId('now')).toHaveTextContent('Idle')

    // Other callsigns still draw through the real component.
    feed({ ...SNAP, last_heard: [CALLS[3], CALLS[1]] })
    expect(within(screen.getByTestId('last-heard')).getByText('K0DEMO')).toBeInTheDocument()
    feed({ ...SNAP, last_heard: [CALLS[3], boom] })
    expect(screen.getByTestId('tile-error')).toBe(activity())

    // Data of the wrong shape no longer reaches a card: the decoder rejects
    // the frame, the last good snapshot stays and the Live feed row says so.
    feed({ connected: true, services: {}, last_heard: 'oops' })
    expect(within(screen.getByTestId('feed')).getByText('Unreadable update')).toBeInTheDocument()
    expect(screen.getAllByTestId('tile-error')).toHaveLength(1)
  })

  it('a failed tile comes back on its own with the next good snapshot', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<App />)
    const boom = { ...CALLS[1]!, from: 'BOOM' }
    feed({ connected: true, services: {}, last_heard: [CALLS[3], boom] })
    expect(screen.getByTestId('tile-error')).toBe(activity())
    feed({ connected: true, services: {}, last_heard: [] })
    expect(screen.queryByTestId('tile-error')).toBeNull()
    expect(within(activity()).getByText('No radio activity yet.')).toBeInTheDocument()
  })
})

describe('desktop layout manager', () => {
  const titles = () => [...document.querySelectorAll('.card-slot h2')].map((h) => h.textContent)
  const edit = () => fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
  /** An arrow key on a card's move or resize handle. */
  const press = (name: string, key: string, shiftKey = false) => fireEvent.keyDown(screen.getByRole('button', { name }), { key, shiftKey })
  const status = () => within(document.querySelector<HTMLElement>('.dash-toolbar')!).getByRole('status')
  const stored = (id: string) =>
    JSON.parse(window.localStorage.getItem(layoutKey('desktop'))!).items.find((i: { id: string }) => i.id === id)

  it('has a hidden page title and Edit layout as an icon button (#130)', () => {
    render(<App />)
    feed()
    // The sidebar says where you are; screen readers still get the h1.
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toHaveClass('visually-hidden')
    const button = screen.getByRole('button', { name: 'Edit layout' })
    expect(button).toHaveClass('icon-button')
    expect(button).toHaveAttribute('title', 'Edit layout')
    // Its name changes while editing, so it has no pressed state (#426).
    expect(button).not.toHaveAttribute('aria-pressed')
    expect(button).toHaveTextContent('')
    expect(button.querySelector('svg.icon')).not.toBeNull()
    // The same button says Done while editing, so focus stays on it.
    button.focus()
    fireEvent.click(button)
    expect(button).toHaveAccessibleName('Done')
    expect(button).not.toHaveAttribute('aria-pressed')
    expect(button).not.toHaveAttribute('title')
    expect(button).toHaveFocus()
  })

  it('moves, hides, restores and resets cards, saving per device', () => {
    render(<App />)
    feed()
    expect(screen.queryByRole('button', { name: 'Move Now' })).toBeNull()
    edit()
    // The grid's own controls replace the step up and down.
    expect(screen.queryByRole('button', { name: 'Move Now down' })).toBeNull()
    const now = screen.getByRole('button', { name: 'Move Now' })
    now.focus()
    press('Move Now', 'ArrowDown')
    expect(titles().slice(0, 3)).toEqual(['Radio', 'Activity', 'Networks'])
    expect(status()).toHaveTextContent('Now: column 1, row 19, 6 wide, 13 tall')
    // The cards are drawn in their new order; the handle keeps the focus.
    expect(now).toHaveFocus()
    press('Move Now', 'ArrowUp')
    expect(titles().slice(0, 3)).toEqual(['Now', 'Activity', 'Radio'])
    expect(status()).toHaveTextContent('Now: column 1, row 1, 6 wide, 13 tall; 1 card moved down')
    // Nothing to pass in the top row: said, and said again as a change.
    press('Move Now', 'ArrowUp')
    expect(status()).toHaveTextContent('Now is at the edge')
    const said = status().textContent
    press('Move Now', 'ArrowUp')
    expect(status()).toHaveTextContent('Now is at the edge')
    expect(status().textContent).not.toBe(said)
    // Any other key is the browser's.
    expect(press('Move Now', 'Tab')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Hide Radio' }))
    expect(titles()).not.toContain('Radio')
    expect(JSON.parse(window.localStorage.getItem(layoutKey('desktop')) ?? '{}').hidden).toEqual(['radio'])
    fireEvent.click(screen.getByRole('button', { name: 'Show Radio' }))
    expect(titles()).toContain('Radio')
    // Shown again, it takes the first free spot.
    const radio = JSON.parse(window.localStorage.getItem(layoutKey('desktop'))!).items.find((i: { id: string }) => i.id === 'radio')
    expect(radio).toEqual({ id: 'radio', x: 0, y: 22, w: 6, h: 18 })
    press('Move Services', 'ArrowUp')
    expect(titles().indexOf('Services')).toBeLessThan(titles().indexOf('Networks'))
    fireEvent.click(screen.getByRole('button', { name: 'Reset layout' }))
    expect(titles()).toEqual(['Now', 'Activity', 'Radio', 'Networks', 'Modes', 'Services', 'System health'])
    expect(window.localStorage.getItem(layoutKey('desktop'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('button', { name: 'Reset layout' })).toBeNull()
  })

  it('keeps the keyboard focus when a Show chip goes: next chip, previous chip, the card, then Done', () => {
    render(<App />)
    feed()
    edit()
    const show = (name: string) => {
      const chip = screen.getByRole('button', { name: `Show ${name}` })
      chip.focus()
      fireEvent.click(chip)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Hide Radio' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hide Modes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hide Services' }))
    // The next chip in Add card.
    show('Modes')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show Services' }))
    // The last chip: the one before it.
    show('Services')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show Radio' }))
    // None left: the shown card's own Hide button.
    show('Radio')
    expect(screen.queryByRole('group', { name: 'Add card' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Hide Radio' }))
    expect(within(document.querySelector<HTMLElement>('.dash-toolbar')!).getByRole('status')).toHaveTextContent(
      'Radio added to the dashboard',
    )
  })

  it('hands the focus of Hide to the new Show chip, which undoes it, and says where the card went (#426, #480)', () => {
    render(<App />)
    feed()
    edit()
    const hide = (name: string) => {
      const button = screen.getByRole('button', { name: `Hide ${name}` })
      button.focus()
      fireEvent.click(button)
    }
    expect(status()).toHaveTextContent(/^$/)
    hide('Radio')
    const chip = screen.getByRole('button', { name: 'Show Radio' })
    expect(chip).toHaveFocus()
    expect(status()).toHaveTextContent('Radio hidden. Show it again from Add card')
    // Enter on the chip puts the card back; its Hide button takes the focus.
    fireEvent.click(chip)
    expect(screen.getByRole('button', { name: 'Hide Radio' })).toHaveFocus()
    hide('Modes')
    expect(screen.getByRole('button', { name: 'Show Modes' })).toHaveFocus()
    expect(status()).toHaveTextContent('Modes hidden. Show it again from Add card')
    // Done empties the status line, and the next edit session starts silent.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(status()).toHaveTextContent(/^$/)
    edit()
    expect(status()).toHaveTextContent(/^$/)
  })

  it('says the same words again for a second hide that reads the same', () => {
    render(<App />)
    edit()
    fireEvent.click(screen.getByRole('button', { name: 'Hide Radio' }))
    const said = document.querySelector('.dash-toolbar [role="status"]')!.textContent
    fireEvent.click(screen.getByRole('button', { name: 'Show Radio' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hide Radio' }))
    expect(document.querySelector('.dash-toolbar [role="status"]')!.textContent).not.toBe(said)
    expect(document.querySelector('.dash-toolbar [role="status"]')).toHaveTextContent('Radio hidden.')
  })

  it('restores a saved layout on load', () => {
    window.localStorage.setItem(layoutKey('desktop'), JSON.stringify({ order: ['health', 'now'], hidden: ['services'] }))
    render(<App />)
    expect(titles()).toEqual(['System health', 'Now', 'Activity', 'Radio', 'Modes', 'Networks'])
  })

  it('places every card by its cell, in reading order, and stores the cells with the order beside them (#426)', () => {
    render(<App />)
    feed()
    const grid = document.querySelector<HTMLElement>('.grid')!
    expect(grid).toHaveAttribute('data-breakpoint', 'desktop')
    expect(grid.style.getPropertyValue('--grid-columns')).toBe('12')
    const cell = (id: string) => {
      const slot = document.querySelector<HTMLElement>(`[data-card="${id}"]`)!
      return [slot.style.gridColumn, slot.style.gridRow]
    }
    expect(cell('now')).toEqual(['1 / span 6', '1 / span 13'])
    expect(cell('activity')).toEqual(['7 / span 6', '1 / span 17'])
    expect(cell('radio')).toEqual(['1 / span 6', '14 / span 18'])
    expect(cell('modes')).toEqual(['10 / span 3', '18 / span 8'])
    edit()
    press('Move Radio', 'ArrowUp')
    expect(cell('radio')).toEqual(['1 / span 6', '1 / span 18'])
    expect(cell('now')).toEqual(['1 / span 6', '19 / span 13'])
    const saved = JSON.parse(window.localStorage.getItem(layoutKey('desktop'))!)
    expect(saved.version).toBe(2)
    expect(saved.items[0]).toEqual({ id: 'radio', x: 0, y: 0, w: 6, h: 18 })
    expect(saved.items[1].id).toBe('activity')
  })

  it('gives each card its edit bar and handles, and resizes from the keyboard within its limits (#426)', () => {
    render(<App />)
    feed()
    edit()
    const names = [...document.querySelectorAll('[data-card="networks"] button')].map((b) => b.getAttribute('aria-label'))
    expect(names.slice(0, 4)).toEqual(['Move Networks', 'Fit Networks to content', 'Position and size: Networks', 'Hide Networks'])
    expect(names.at(-1)).toBe('Resize Networks')
    for (const name of ['Move Networks', 'Resize Networks']) {
      expect(screen.getByRole('button', { name })).toHaveAccessibleDescription('Arrow keys move one cell. Shift and arrow keys change the size.')
    }
    // Shift and an arrow on the move handle, an arrow alone on the resize handle.
    press('Move Networks', 'ArrowDown', true)
    expect(stored('networks')).toEqual({ id: 'networks', x: 6, y: 17, w: 3, h: 9 })
    expect(status()).toHaveTextContent('Networks: column 7, row 18, 3 wide, 9 tall; 1 card moved down')
    press('Resize Networks', 'ArrowUp')
    expect(stored('networks').h).toBe(8)
    press('Resize Networks', 'ArrowLeft')
    expect(status()).toHaveTextContent('Networks is at its smallest size')
    press('Resize Activity', 'ArrowRight')
    expect(status()).toHaveTextContent('Activity is at the edge')
    press('Move Networks', 'ArrowRight')
    expect(stored('networks')).toMatchObject({ x: 7, y: 17 })
    // Modes was in its way: drawn under it.
    expect(document.querySelector<HTMLElement>('[data-card="modes"]')!.style.gridRow).toBe('26 / span 8')
    // A folded card (System health, while healthy) shows no content to fit to.
    const fit = screen.getByRole('button', { name: 'Fit System health to content' })
    expect(fit).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(fit)
    expect(stored('health').h).toBe(9)
  })

  it('moves and resizes a card by clicks alone in Position and size (WCAG 2.5.7)', () => {
    render(<App />)
    feed()
    edit()
    const open = screen.getByRole('button', { name: 'Position and size: Now' })
    expect(open).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(open)
    const box = screen.getByRole('dialog', { name: 'Position and size: Now' })
    const button = (name: string) => within(box).getByRole('button', { name })
    const values = () => [...box.querySelectorAll('.grid-place-value')].map((v) => v.textContent)
    expect(values()).toEqual(['1', '1', '6', '13'])
    // In the first column and row: marked disabled, still focusable, and it says why.
    expect(button('Column, smaller')).toHaveFocus()
    expect(button('Column, smaller')).toHaveAttribute('aria-disabled', 'true')
    expect(button('Row, smaller')).toHaveAttribute('aria-disabled', 'true')
    expect(button('Width, larger')).not.toHaveAttribute('aria-disabled')
    fireEvent.click(button('Column, smaller'))
    expect(status()).toHaveTextContent('Now is at the edge')
    fireEvent.click(button('Width, smaller'))
    fireEvent.click(button('Column, larger'))
    fireEvent.click(button('Height, larger'))
    expect(values()).toEqual(['2', '1', '5', '14'])
    expect(stored('now')).toEqual({ id: 'now', x: 1, y: 0, w: 5, h: 14 })
    expect(status()).toHaveTextContent('Now: column 2, row 1, 5 wide, 14 tall; 2 cards moved down')
    fireEvent.click(button('Row, larger'))
    expect(stored('now').y).toBeGreaterThan(0)
    // One box at a time; Escape and Done close it, the focus back on its button.
    fireEvent.click(screen.getByRole('button', { name: 'Position and size: Activity' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    const other = screen.getByRole('dialog', { name: 'Position and size: Activity' })
    fireEvent.keyDown(other, { key: 'ArrowDown' })
    expect(other).toBeInTheDocument()
    fireEvent.keyDown(other, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Position and size: Activity' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Position and size: Activity' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    // Hiding the card, or ending the edit, closes it too.
    fireEvent.click(screen.getByRole('button', { name: 'Position and size: Activity' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hide Activity' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show Activity' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Position and size: Activity' }))
    fireEvent.click(screen.getByTestId('edit-layout'))
    edit()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('fits a card to its content once, in whole rows (#426)', () => {
    const real = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) =>
      el.classList.contains('grid') ? ({ gridAutoRows: '24px', rowGap: '16px' } as CSSStyleDeclaration) : real(el, pseudo),
    )
    render(<App />)
    feed()
    edit()
    const fit = screen.getByRole('button', { name: 'Fit Activity to content' })
    // Nothing measured (no layout here): nothing changes.
    fireEvent.click(fit)
    expect(window.localStorage.getItem(layoutKey('desktop'))).toBeNull()
    // A 400 px card whose 300 px body holds 260 px: 360 px, ten rows.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: 0, bottom: this.classList.contains('tile-body-inner') ? 300 : 260 } as DOMRect
    })
    fit.focus()
    fireEvent.click(fit)
    expect(stored('activity')).toEqual({ id: 'activity', x: 6, y: 0, w: 6, h: 10 })
    expect(status()).toHaveTextContent('Activity: 10 tall, fits its content')
    expect(fit).toHaveFocus()
    // Already fitting: still enabled, and it says so again.
    const said = status().textContent
    fireEvent.click(fit)
    expect(status()).toHaveTextContent('Activity: 10 tall, fits its content')
    expect(status().textContent).not.toBe(said)
  })

  it('counts what <main> scrolls while a card is held, with or without the pointer moving (#956)', () => {
    // <main> is the desktop's scroller (decision 76); the window never scrolls.
    const real = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el.classList.contains('grid')
        ? ({ gridAutoRows: '24px', rowGap: '16px', direction: 'ltr' } as CSSStyleDeclaration)
        : el.tagName === 'MAIN'
          ? ({ ...real(el, pseudo), overflowY: 'auto' } as CSSStyleDeclaration)
          : real(el, pseudo),
    )
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 288, height: 304 } as DOMRect)
    mockViewport(1440)
    render(<App />)
    feed()
    edit()
    const main = document.querySelector('main')!
    let top = 0
    Object.defineProperty(main, 'scrollTop', { configurable: true, get: () => top })
    // Resizing: the card's height follows the pointer's travel (304 px drawn).
    const handle = screen.getByRole('button', { name: 'Resize Networks' })
    const networks = document.querySelector<HTMLElement>('[data-card="networks"]')!
    fireEvent.pointerDown(handle, { pointerId: 1, isPrimary: true, button: 0, clientX: 500, clientY: 100 })
    expect(networks.style.height).toBe('304px')
    // A wheel scrolls <main> 80 px with the pointer still.
    top = 80
    fireEvent.scroll(main)
    expect(networks.style.height).toBe('384px')
    // A pointer move afterwards keeps the scroll in its travel.
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 500, clientY: 112 })
    expect(networks.style.height).toBe('396px')
    fireEvent.pointerUp(handle, { pointerId: 1 })
    // 304 + 92 px: 10 rows of 40 px, not the 8 the pointer alone gives.
    expect(stored('networks')).toMatchObject({ h: 10 })
    // Dropped: a later scroll changes nothing.
    top = 0
    fireEvent.scroll(main)
    expect(networks.style.height).toBe('')
    expect(stored('networks')).toMatchObject({ h: 10 })
  })

  it('drags a card by its handles: cells, placeholder, push-down, Escape and the drop (#426)', () => {
    // A 1200 px grid of 24 px rows and 16 px gaps: a column every 101⅓ px, a row every 40.
    const real = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) =>
      el.classList.contains('grid') ? ({ gridAutoRows: '24px', rowGap: '16px', direction: 'ltr' } as CSSStyleDeclaration) : real(el, pseudo),
    )
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 288, height: 304 } as DOMRect)
    const col = (1200 - 11 * 16) / 12 + 16
    mockViewport(1440)
    render(<App />)
    feed()
    edit()
    const handle = (name: string) => screen.getByRole('button', { name })
    const row = (id: string) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!.style.gridRow
    const placeholder = () => document.querySelector<HTMLElement>('.grid-placeholder')
    const grab = (name: string, x: number, y: number) => {
      fireEvent.pointerDown(handle(name), { pointerId: 1, isPrimary: true, button: 0, clientX: 500, clientY: 100 })
      fireEvent.pointerMove(handle(name), { pointerId: 1, clientX: 500 + x, clientY: 100 + y })
    }
    expect(handle('Move Now')).toHaveAttribute('title', 'Drag to move')
    expect(handle('Resize Now')).toHaveAttribute('title', 'Drag to resize')
    expect(document.querySelector('.grid')).toHaveAttribute('data-guides')
    // Only the main button starts a drag.
    fireEvent.pointerDown(handle('Move Now'), { pointerId: 1, isPrimary: true, button: 2 })
    expect(placeholder()).toBeNull()
    // Now, to the other half: Activity is pushed down while the pointer moves.
    grab('Move Now', 6 * col, 0)
    expect(document.querySelector('.grid')).toHaveAttribute('data-dragging', 'move')
    expect(placeholder()!.style.gridColumn).toBe('7 / span 6')
    expect(row('activity')).toBe('14 / span 17')
    const now = document.querySelector<HTMLElement>('[data-card="now"]')!
    expect(now).toHaveAttribute('data-held')
    expect(now.style.transform).toBe(`translate(${6 * col}px)`)
    expect(now.style.gridColumn).toBe('1 / span 6')
    // Another pointer is not this drag; nothing is stored until the drop.
    fireEvent.pointerMove(handle('Move Now'), { pointerId: 2, clientX: 0, clientY: 900 })
    expect(placeholder()!.style.gridColumn).toBe('7 / span 6')
    expect(window.localStorage.getItem(layoutKey('desktop'))).toBeNull()
    fireEvent.keyDown(window, { key: 'Enter' })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(placeholder()).toBeNull()
    expect(row('activity')).toBe('1 / span 17')
    expect(status()).toHaveTextContent('Now: move cancelled, back at column 1, row 1')
    expect(window.localStorage.getItem(layoutKey('desktop'))).toBeNull()
    // A drop where it began changes nothing; one a cell away is stored and said.
    grab('Move Now', 10, 10)
    fireEvent.pointerUp(handle('Move Now'), { pointerId: 1 })
    expect(window.localStorage.getItem(layoutKey('desktop'))).toBeNull()
    grab('Move Now', 6 * col + 30, 15)
    fireEvent.pointerUp(handle('Move Now'), { pointerId: 1 })
    expect(stored('now')).toEqual({ id: 'now', x: 6, y: 0, w: 6, h: 13 })
    expect(status()).toHaveTextContent(/^Now: column 7, row 1, 6 wide, 13 tall; \d cards? moved down/)
    // The resize handle: the card follows within its limits, and lands on whole cells.
    grab('Resize Networks', 70, 52)
    const networks = document.querySelector<HTMLElement>('[data-card="networks"]')!
    expect(networks.style.width).toBe('358px')
    expect(networks.style.height).toBe('356px')
    fireEvent.pointerUp(handle('Resize Networks'), { pointerId: 1 })
    expect(stored('networks')).toMatchObject({ w: 4, h: 9 })
    // A lost pointer puts it back, as Escape does.
    grab('Resize Networks', 3 * col, 0)
    fireEvent.pointerCancel(handle('Resize Networks'), { pointerId: 1 })
    expect(placeholder()).toBeNull()
    expect(stored('networks')).toMatchObject({ w: 4, h: 9 })
    expect(status()).toHaveTextContent(/^Networks: move cancelled, back at column 7, row \d+/)
    // So does a window crossing into the narrow grid; editing goes on.
    grab('Move Now', -3 * col, 0)
    mockViewport(1100)
    act(() => changeListeners.forEach((fn) => fn()))
    expect(placeholder()).toBeNull()
    expect(status()).toHaveTextContent('Now: move cancelled, back at column 7, row 1')
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
  })

  it('edits the narrow grid\'s own layout, kept apart from the wide one, with its note (#426)', () => {
    const note = "You're editing the layout for narrow windows. Wider windows keep their own."
    const narrowItem = (id: string) =>
      JSON.parse(window.localStorage.getItem(NARROW_KEY)!).items.find((i: { id: string }) => i.id === id)
    mockViewport(1100)
    render(<App />)
    feed()
    expect(screen.queryByText(note)).toBeNull()
    edit()
    expect(screen.getByText(note)).toBeInTheDocument()
    // The same edit bar and handles as the wide grid, on its 8 columns.
    press('Move Networks', 'ArrowRight', true)
    expect(status()).toHaveTextContent(/^Networks: column 5, row \d+, 3 wide, 9 tall/)
    expect(narrowItem('networks')).toMatchObject({ x: 4, w: 3 })
    expect(window.localStorage.getItem(layoutKey('desktop'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hide Radio' }))
    expect(screen.getByRole('button', { name: 'Show Radio' })).toHaveFocus()
    // A wide window: its own layout, untouched, and no note.
    mockViewport(1400)
    act(() => changeListeners.forEach((fn) => fn()))
    expect(screen.queryByText(note)).toBeNull()
    expect(screen.getByRole('button', { name: 'Hide Radio' })).toBeInTheDocument()
    press('Move Now', 'ArrowRight')
    expect(stored('now')).toMatchObject({ x: 1 })
    // Back to narrow: the wide edit didn't reach it. Reset there resets only it.
    mockViewport(1100)
    act(() => changeListeners.forEach((fn) => fn()))
    expect(narrowItem('networks')).toMatchObject({ w: 3 })
    expect(screen.getByRole('button', { name: 'Show Radio' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reset layout' }))
    expect(window.localStorage.getItem(NARROW_KEY)).toBeNull()
    expect(stored('now')).toMatchObject({ x: 1 })
    expect(document.querySelector<HTMLElement>('[data-card="networks"]')!.style.gridColumn).toBe('5 / span 2')
  })

  it('draws the narrow grid below 1200 px: 8 columns, the wide layout scaled', () => {
    mockViewport(1100)
    render(<App />)
    feed()
    const grid = document.querySelector<HTMLElement>('.grid')!
    expect(grid).toHaveAttribute('data-breakpoint', 'desktopNarrow')
    expect(grid.style.getPropertyValue('--grid-columns')).toBe('8')
    const slot = (id: string) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!
    expect(slot('now').style.gridColumn).toBe('1 / span 4')
    expect(slot('activity').style.gridColumn).toBe('5 / span 4')
    expect(slot('modes').style.gridColumn).toBe('7 / span 2')
  })

  it('draws a folded card at its header, and moves up only the cards under it (decision 48)', async () => {
    render(<App />)
    feed()
    const row = (id: string) => document.querySelector<HTMLElement>(`[data-card="${id}"]`)!.style.gridRow
    // System health is folded while healthy.
    expect(row('health')).toBe('32 / span 2')
    expect(row('networks')).toBe('18 / span 8')
    // The grid reads the fold from what is drawn (a MutationObserver).
    const fold = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Activity details' }))
      await act(async () => {})
    }
    await fold()
    expect(row('activity')).toBe('1 / span 2')
    expect(row('networks')).toBe('3 / span 8')
    expect(row('radio')).toBe('14 / span 18')
    await fold()
    expect(row('activity')).toBe('1 / span 17')
    expect(row('networks')).toBe('18 / span 8')
  })

  it('gives a folded card the rows its header takes, and follows the header when it wraps', () => {
    const observers: { cb: () => void; seen: Element[] }[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        seen: Element[] = []
        constructor(cb: () => void) {
          observers.push({ cb, seen: this.seen })
        }
        observe(el: Element) {
          this.seen.push(el)
        }
        disconnect() {}
      },
    )
    const real = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) =>
      el.classList.contains('grid') ? ({ gridAutoRows: '24px', rowGap: '16px' } as CSSStyleDeclaration) : real(el, pseudo),
    )
    let header = 100
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('tile-header') ? header : 0
    })
    render(<App />)
    feed()
    const health = document.querySelector<HTMLElement>('[data-card="health"]')!
    // Two rows until the header's first size report, which comes before the paint.
    expect(health.style.gridRow).toBe('32 / span 2')
    const sizes = observers.find((o) => o.seen.includes(health.querySelector('.tile-header')!))!
    // Three lines of pills: 100 px and the gap take three 24 px rows.
    act(() => sizes.cb())
    expect(health.style.gridRow).toBe('32 / span 3')
    header = 22
    act(() => sizes.cb())
    expect(health.style.gridRow).toBe('32 / span 2')
  })

  it('marks a card taller than its cell as a scroll region, and keeps the fade in step', () => {
    const observers: { cb: () => void; seen: Element[] }[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        seen: Element[] = []
        constructor(cb: () => void) {
          observers.push({ cb, seen: this.seen })
        }
        observe(el: Element) {
          this.seen.push(el)
        }
        disconnect() {}
      },
    )
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.closest('[data-card="radio"]') ? 500 : 200
    })
    const { unmount } = render(<App />)
    feed()
    const body = (id: string) => document.querySelector<HTMLElement>(`[data-card="${id}"] .tile-body-inner`)!
    const sizes = observers.find((o) => o.seen.includes(body('radio')))!
    expect(sizes).toBeDefined()
    act(() => sizes.cb())
    expect(body('radio')).toHaveAttribute('role', 'region')
    expect(body('radio')).toHaveAttribute('aria-label', 'Radio, more to scroll')
    expect(body('radio')).toHaveAttribute('tabindex', '0')
    expect(body('radio')).toHaveAttribute('data-more')
    expect(body('radio').style.getPropertyValue('--tile-room')).toBe('200px')
    expect(body('modes')).not.toHaveAttribute('role')
    // Without the grid's row height (no CSS here) a folded header isn't measured.
    const health = document.querySelector<HTMLElement>('[data-card="health"]')!
    act(() => observers.find((o) => o.seen.includes(health.querySelector('.tile-header')!))!.cb())
    expect(health.style.gridRow).toBe('32 / span 2')
    // Scrolled to its end: no fade.
    body('radio').scrollTop = 300
    fireEvent.scroll(body('radio'))
    expect(body('radio')).not.toHaveAttribute('data-more')
    unmount()
  })

})

describe('Layout options: export and import (#426 part B6)', () => {
  const titles = () => [...document.querySelectorAll('.card-slot h2')].map((h) => h.textContent)
  const toolbar = () => within(document.querySelector<HTMLElement>('.dash-toolbar')!)
  const options = () => screen.getByRole('button', { name: 'Layout options' })
  const open = () => {
    render(<App />)
    feed()
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    fireEvent.click(options())
  }
  /** Choose `text` in the file picker. */
  const choose = async (text: string) => {
    const file = new File([text], 'layout.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(text) })
    await act(async () => {
      fireEvent.change(screen.getByTestId('layout-import'), { target: { files: [file] } })
    })
  }
  const RADIO_FIRST = JSON.stringify({ version: 2, desktop: { items: [{ id: 'radio', x: 0, y: 0, w: 6, h: 18 }], hidden: [] } })

  it('sits between Reset layout and Done, and opens a popover that Escape or a click outside closes', () => {
    open()
    const names = [...document.querySelectorAll('.dash-actions > button, .dash-options-wrap > button')].map((b) => b.textContent)
    expect(names).toEqual(['Reset layout', 'Layout options', 'Done'])
    expect(options()).toHaveAttribute('aria-expanded', 'true')
    const box = screen.getByRole('dialog', { name: 'Layout options' })
    expect(within(box).getByRole('heading', { name: 'Your layout' })).toBeInTheDocument()
    expect(within(box).getAllByRole('button').map((b) => b.textContent)).toEqual(['Export layout', 'Import layout…'])
    expect(within(box).getByRole('button', { name: 'Export layout' })).toHaveFocus()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(options()).toHaveFocus()
    fireEvent.click(options())
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    // Nothing of it outside edit mode.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('button', { name: 'Layout options' })).toBeNull()
  })

  it('downloads the layout at once and says the file name', async () => {
    const blobs: Blob[] = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => (blobs.push(b), 'blob:x'), revokeObjectURL: () => {} }))
    const names: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })
    window.localStorage.setItem(layoutKey('phone'), JSON.stringify({ pages: [['now']], hidden: [] }))
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Export layout' }))
    expect(names).toEqual([expect.stringMatching(/^ferrospot-layout-\d{4}-\d{2}-\d{2}\.json$/)])
    const file = JSON.parse(await blobs[0]!.text())
    expect(file.kind).toBe('ferrospot-layout')
    expect(file.layout.phone).toEqual({ pages: [['now']], hidden: [] })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(options()).toHaveFocus()
    expect(toolbar().getByRole('status')).toHaveTextContent(`Layout exported as ${names[0]}`)
  })

  it('imports a file at once, offers Undo import with the focus, and undoes the whole import', async () => {
    open()
    const before = titles()
    fireEvent.click(screen.getByRole('button', { name: 'Import layout…' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await choose(RADIO_FIRST)
    expect(titles()[0]).toBe('Radio')
    const undo = screen.getByRole('button', { name: 'Undo import' })
    expect(undo).toHaveFocus()
    expect(undo.closest('p')).toHaveTextContent('Layout imported')
    expect(toolbar().getByRole('status')).toHaveTextContent('Layout imported')
    fireEvent.click(undo)
    expect(titles()).toEqual(before)
    expect(window.localStorage.getItem(layoutKey('desktop'))).toBeNull()
    expect(options()).toHaveFocus()
    expect(toolbar().getByRole('status')).toHaveTextContent('Import undone')
    expect(screen.queryByRole('button', { name: 'Undo import' })).toBeNull()
    // The next change ends the offer.
    await choose(RADIO_FIRST)
    fireEvent.click(screen.getByRole('button', { name: 'Hide Radio' }))
    expect(screen.queryByRole('button', { name: 'Undo import' })).toBeNull()
  })

  it('says why a file was not imported, and leaves the layout as it was', async () => {
    open()
    const before = titles()
    const cases = [
      ['not json', "This file isn't a FerroSpot layout. Choose a file made with Export layout."],
      [JSON.stringify({ version: 3 }), 'This layout is from a newer FerroSpot. Update this hotspot, then import it again.'],
      [JSON.stringify({ version: 2, desktop: { items: [{ id: '<b>x</b>', x: 0, y: 0, w: 1, h: 1 }], hidden: [] } }), 'This layout file is damaged, so nothing was imported.'],
    ]
    for (const [text, said] of cases) {
      await choose(text!)
      expect(toolbar().getByRole('alert')).toHaveTextContent(said!)
      expect(titles()).toEqual(before)
      expect(options()).toHaveFocus()
    }
    // No text from the file reaches the page.
    expect(document.body.innerHTML).not.toContain('&lt;b&gt;x')
    // Done clears it.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    expect(toolbar().queryByRole('alert')).toBeNull()
  })

  it('opens the bottom sheet on a phone', () => {
    mockViewport(390)
    open()
    const sheet = screen.getByRole('dialog', { name: 'Layout options' })
    expect(sheet).toHaveAttribute('aria-modal', 'true')
    expect(within(sheet).getByRole('button', { name: 'Export layout' })).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Import layout…' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Layout options: this hotspot’s default (#426 part B6)', () => {
  const DEFAULT = { version: 2, desktop: { items: [{ id: 'radio', x: 0, y: 0, w: 6, h: 18 }], hidden: [] } }
  const toolbar = () => within(document.querySelector<HTMLElement>('.dash-toolbar')!)
  const options = () => screen.getByRole('button', { name: 'Layout options' })
  /** The hotspot holds `def` as its default; a change answers `answer`.
   * `source`: what `/layout/default/source` says (else set here or built in). */
  function hotspot(def: unknown, answer: number | 'offline' = 204, source?: object) {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/v1/layout/default/source') {
        return Promise.resolve(Response.json(source ?? { source: def ? 'here' : 'built_in', path: null, problem: null }))
      }
      if (url === '/api/v1/layout/default' && init?.method) {
        return answer === 'offline' ? Promise.reject(new TypeError('offline')) : Promise.resolve(new Response(null, { status: answer }))
      }
      if (url === '/api/v1/me/layout' && init?.method === 'PUT') return Promise.resolve(new Response(null, { status: 204 }))
      if (url === '/api/v1/me/layout') return Promise.resolve(Response.json(null))
      if (url === '/api/v1/layout/default') return Promise.resolve(def instanceof Response ? def : Response.json(def))
      return Promise.resolve(new Response('not found', { status: 404 }))
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }
  const changes = (f: ReturnType<typeof hotspot>) => f.mock.calls.filter(([url, init]) => url === '/api/v1/layout/default' && init?.method)
  async function open(role = 'admin') {
    resetAuth({ status: 'signed-in', user: { username: 'admin', role }, csrf: 'tok' })
    render(<App />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    fireEvent.click(options())
    await act(async () => {})
    return screen.getByRole('dialog', { name: 'Layout options' })
  }
  afterEach(() => {
    resetLayoutSync()
    resetAuth()
  })

  it('is for admins only', async () => {
    hotspot(null)
    const box = await open('viewer')
    expect(within(box).queryByRole('heading', { name: "This hotspot's default" })).toBeNull()
    expect(within(box).getAllByRole('button').map((b) => b.textContent)).toEqual(['Export layout', 'Import layout…'])
  })

  it('shows the heading only while the default can’t be read', async () => {
    hotspot(new Response('down', { status: 500 }))
    const box = await open()
    expect(within(box).getByRole('heading', { name: "This hotspot's default" })).toBeInTheDocument()
    expect(box).not.toHaveTextContent('Current default')
    expect(within(box).getAllByRole('button')).toHaveLength(2)
  })

  it('says the default is built in, and sets this layout as the default after a confirmation', async () => {
    const f = hotspot(null)
    const box = await open()
    expect(within(box).getByRole('heading', { name: "This hotspot's default" })).toBeInTheDocument()
    expect(box).toHaveTextContent('Current default: Built-in')
    // No reset while nothing was set here.
    expect(within(box).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Export layout',
      'Import layout…',
      'Export the default',
      'Use as the default…',
    ])
    fireEvent.click(within(box).getByRole('button', { name: 'Use as the default…' }))
    let ask = screen.getByRole('alertdialog', { name: "Use this layout as the hotspot's default?" })
    expect(ask).toHaveAttribute('aria-modal', 'true')
    expect(ask).toHaveAccessibleDescription(/Everyone who hasn't made their own layout will see it/)
    expect(within(ask).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    // Escape changes nothing, and gives the focus back.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(options()).toHaveFocus()
    expect(changes(f)).toEqual([])

    fireEvent.click(options())
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Use as the default…' }))
    ask = screen.getByRole('alertdialog')
    await act(async () => {
      fireEvent.click(within(ask).getByRole('button', { name: 'Use as default' }))
    })
    const init = changes(f)[0]![1]
    expect(init!.method).toBe('PUT')
    expect((init!.headers as Record<string, string>)['X-CSRF-Token']).toBe('tok')
    // The whole layout, every device class.
    expect(Object.keys(JSON.parse(init!.body as string)).sort()).toEqual(['desktop', 'desktop_narrow', 'folded', 'phone', 'tablet', 'version'])
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(options()).toHaveFocus()
    expect(toolbar().getByRole('status')).toHaveTextContent("This layout is now the hotspot's default.")
    // Still editing.
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
  })

  it('resets a default set here, after a confirmation', async () => {
    const f = hotspot(DEFAULT)
    const box = await open()
    expect(box).toHaveTextContent('Current default: Set here')
    fireEvent.click(within(box).getByRole('button', { name: 'Reset the default…' }))
    const ask = screen.getByRole('alertdialog', { name: "Reset the hotspot's default?" })
    expect(ask).toHaveAccessibleDescription(
      'The default goes back to the built-in layout. Everyone without their own layout sees it the next time they load the page.',
    )
    expect(within(ask).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await act(async () => {
      fireEvent.click(within(ask).getByRole('button', { name: 'Reset the default' }))
    })
    expect(changes(f).map(([, init]) => init!.method)).toEqual(['DELETE'])
    expect(options()).toHaveFocus()
    expect(toolbar().getByRole('status')).toHaveTextContent('The default is back to the built-in layout.')
  })

  it('names the config file the default comes from, and resets back to it (#426 part B6b)', async () => {
    const file = { source: 'file', path: '/config/layout.json', problem: null }
    hotspot(DEFAULT, 204, file)
    let box = await open()
    expect(box).toHaveTextContent('Current default: From the config file /config/layout.json')
    expect(within(box).getByText('/config/layout.json').tagName).toBe('CODE')
    expect(within(box).getByText('/config/layout.json')).toHaveAttribute('dir', 'ltr')
    // Only a default set here can be reset.
    expect(within(box).queryByRole('button', { name: 'Reset the default…' })).toBeNull()
    cleanup()
    resetLayoutSync()

    // Set here over a usable file: a reset goes back to the file.
    const f = hotspot(DEFAULT, 204, { ...file, source: 'here' })
    box = await open()
    expect(box).toHaveTextContent('Current default: Set here')
    fireEvent.click(within(box).getByRole('button', { name: 'Reset the default…' }))
    const ask = screen.getByRole('alertdialog', { name: "Reset the hotspot's default?" })
    expect(ask).toHaveAccessibleDescription(
      "The default goes back to the one in the hotspot's config file. Everyone without their own layout sees it the next time they load the page.",
    )
    await act(async () => {
      fireEvent.click(within(ask).getByRole('button', { name: 'Reset the default' }))
    })
    expect(changes(f).map(([, init]) => init!.method)).toEqual(['DELETE'])
    expect(toolbar().getByRole('status')).toHaveTextContent('The default is back to the config file.')
  })

  it('says when the config file isn’t used, with a way to System health', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    hotspot(null, 204, { source: 'built_in', path: '/config/layout.json', problem: 'damaged' })
    const box = await open()
    expect(box).toHaveTextContent("Current default: Built-in. The config file isn't used: see System health.")
    expect(box).not.toHaveTextContent('/config/layout.json')
    fireEvent.click(within(box).getByRole('button', { name: 'System health' }))
    expect(screen.queryByRole('dialog', { name: 'Layout options' })).toBeNull()
    expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('downloads the default as a file of its own', async () => {
    const blobs: Blob[] = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => (blobs.push(b), 'blob:x'), revokeObjectURL: () => {} }))
    const names: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download)
    })
    hotspot(DEFAULT)
    const box = await open()
    fireEvent.click(within(box).getByRole('button', { name: 'Export the default' }))
    expect(names).toEqual([expect.stringMatching(/^ferrospot-default-layout-\d{4}-\d{2}-\d{2}\.json$/)])
    const file = JSON.parse(await blobs[0]!.text())
    expect(file.layout.desktop).toEqual(DEFAULT.desktop)
    expect(file.layout.phone).toBeNull()
    expect(options()).toHaveFocus()
  })

  it('says why the default did not change', async () => {
    const cases: [number | 'offline', string][] = [
      [403, 'Only an admin can set the default layout.'],
      [401, 'Sign in again to change the default.'],
      [500, "The hotspot didn't save the default. Try again."],
      ['offline', "The hotspot didn't save the default. Try again."],
    ]
    for (const [answer, said] of cases) {
      hotspot(DEFAULT, answer)
      const box = await open()
      fireEvent.click(within(box).getByRole('button', { name: 'Reset the default…' }))
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Reset the default' }))
      })
      expect(toolbar().getByRole('alert')).toHaveTextContent(said)
      expect(options()).toHaveFocus()
      cleanup()
      resetLayoutSync()
    }
  })
})

describe('optional cards and Add card (#296 part B)', () => {
  const titles = () => [...document.querySelectorAll('.grid > .card-slot')].map((el) => (el as HTMLElement).dataset.card)
  const edit = () => fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
  const offer = (skyCard: boolean) => act(() => gpsStore.set(decodeGps({ ...WIRE, sky_card: skyCard })))

  it('draws Satellites while the hotspot offers it, and keeps its slot while it does not', async () => {
    window.localStorage.setItem(layoutKey('desktop'), JSON.stringify({ order: ['now', 'satellites', 'activity'], hidden: [] }))
    render(<App />)
    feed()
    // Not offered: not drawn, and its chunk is not loaded.
    expect(titles()).toEqual(['now', 'radio', 'activity', 'services', 'modes', 'networks', 'health'])
    expect(screen.queryByRole('region', { name: 'Satellites' })).toBeNull()
    // It keeps its slot, so edit mode says it is off with its mode (#426);
    // the unavailable line is for the hidden ones.
    expect(screen.queryByTestId('cards-mode-off')).toBeNull()
    edit()
    expect(screen.getByTestId('cards-mode-off')).toHaveTextContent('Not shown while their mode is off: Satellites')
    expect(screen.queryByTestId('cards-unavailable')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show Satellites' })).toBeNull()
    // Moving past its slot keeps it in place.
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move Activity' }), { key: 'ArrowUp' })
    expect(JSON.parse(window.localStorage.getItem(layoutKey('desktop'))!).items.map((i: { id: string }) => i.id).slice(0, 3)).toEqual([
      'activity',
      'satellites',
      'now',
    ])
    // Offered again: back where it was, with its own move and hide buttons.
    offer(true)
    expect(titles().slice(0, 3)).toEqual(['activity', 'satellites', 'now'])
    expect(await screen.findByRole('region', { name: 'Satellites' })).toBeInTheDocument()
    expect(screen.queryByTestId('cards-mode-off')).toBeNull()
    expect(screen.getByRole('button', { name: 'Hide Satellites' })).toBeInTheDocument()
    offer(false)
    expect(titles().slice(0, 2)).toEqual(['activity', 'radio'])
  })

  it('draws the offered card waiting for gpsd, keeping its height, before any fix or connection', async () => {
    act(() => gpsStore.set(decodeGps({ ...WIRE, connection: undefined, fix: undefined, clock: undefined, satellites: undefined })))
    render(<App />)
    feed()
    const card = await screen.findByRole('region', { name: 'Satellites' })
    expect(card).toHaveTextContent('Waiting for gpsd.')
    expect(within(card).getByTestId('satellites-fix')).toHaveTextContent('No fix')
    edit()
    expect(screen.getByRole('button', { name: 'Hide Satellites' }).closest('[data-card]')).toContainElement(card)
  })

  it('says each add again, even with the same words', async () => {
    render(<App />)
    feed()
    edit()
    const said = () => within(document.querySelector<HTMLElement>('.dash-toolbar')!).getByRole('status')
    fireEvent.click(screen.getByRole('button', { name: 'Hide Radio' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show Radio' }))
    const first = said()
    expect(first).toHaveTextContent('Radio added to the dashboard')
    fireEvent.click(screen.getByRole('button', { name: 'Hide Radio' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show Radio' }))
    // The same region, its text changed, so screen readers say it again.
    expect(said()).toBe(first)
    const second = first.textContent
    expect(second).toMatch(/^Radio added to the dashboard\u00a0$/)
    fireEvent.click(screen.getByRole('button', { name: 'Hide Radio' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show Radio' }))
    expect(said()).toBe(first)
    expect(first.textContent).toBe('Radio added to the dashboard')
    expect(first.textContent).not.toBe(second)
  })

  it('offers a hidden card in Add card, and says when it is back', async () => {
    offer(true)
    render(<App />)
    feed()
    expect(await screen.findByRole('region', { name: 'Satellites' })).toBeInTheDocument()
    edit()
    expect(screen.queryByRole('group', { name: 'Add card' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hide Satellites' }))
    expect(screen.queryByRole('region', { name: 'Satellites' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Add card' })).toBeInTheDocument()
    // Hidden and not offered: neither added nor said to be unavailable twice.
    offer(false)
    expect(screen.queryByRole('group', { name: 'Add card' })).toBeNull()
    expect(screen.getByTestId('cards-unavailable')).toHaveTextContent('Satellites')
    offer(true)
    expect(screen.getByRole('group', { name: 'Add card' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show Satellites' }))
    expect(await screen.findByRole('region', { name: 'Satellites' })).toBeInTheDocument()
    const said = () => within(document.querySelector<HTMLElement>('.dash-toolbar')!).getByRole('status')
    expect(said()).toHaveTextContent('Satellites added to the dashboard')
    // Said in edit mode only.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(said()).toHaveTextContent('')
  })

  it('says so when every card is hidden, and shows one again in the first free spot (#426)', () => {
    const empty = 'All cards are hidden. Choose Edit layout to show them again.'
    window.localStorage.setItem(
      layoutKey('desktop'),
      JSON.stringify({ version: 2, items: [], hidden: ['now', 'activity', 'radio', 'modes', 'networks', 'services', 'health', 'satellites'] }),
    )
    render(<App />)
    feed()
    expect(titles()).toEqual([])
    expect(screen.getByText(empty)).toBeInTheDocument()
    edit()
    expect(screen.queryByText(empty)).toBeNull()
    expect(document.querySelector('.grid')).toHaveAttribute('data-guides')
    fireEvent.click(screen.getByRole('button', { name: 'Show Radio' }))
    expect(document.querySelector<HTMLElement>('[data-card="radio"]')!.style.gridColumn).toBe('1 / span 6')
    expect(document.querySelector<HTMLElement>('[data-card="radio"]')!.style.gridRow).toBe('1 / span 18')
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByText(empty)).toBeNull()
  })

  it('does not say every card is hidden while a card keeps its slot with its mode off (#426)', () => {
    offer(false)
    window.localStorage.setItem(
      layoutKey('desktop'),
      JSON.stringify({
        version: 2,
        items: [{ id: 'satellites', x: 0, y: 0, w: 6, h: 18 }],
        hidden: ['now', 'activity', 'radio', 'modes', 'networks', 'services', 'health'],
      }),
    )
    render(<App />)
    feed()
    expect(titles()).toEqual([])
    expect(screen.queryByText('All cards are hidden. Choose Edit layout to show them again.')).toBeNull()
  })

  it('turns the old Satellites display setting into the layout before it is read', () => {
    offer(true)
    window.localStorage.setItem(DISPLAY_KEY, JSON.stringify({ satellites: 'hidden' }))
    render(<App />)
    expect(titles()).not.toContain('satellites')
    expect(window.localStorage.getItem(DISPLAY_KEY)).toBeNull()
    edit()
    expect(screen.getByRole('button', { name: 'Show Satellites' })).toBeInTheDocument()
  })

  it('leaves Satellites out of a phone\'s pages while the hotspot does not offer it, and says so while editing', () => {
    mockViewport(390)
    offer(false)
    render(<App />)
    feed()
    expect(document.querySelector('[data-card="satellites"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    expect(document.querySelector('[data-card="satellites"]')).toBeNull()
    expect(screen.getByTestId('cards-unavailable')).toHaveTextContent(
      'Unavailable on this hotspot: Satellites: turn on the Satellites card in Settings → GPS',
    )
  })

  it('puts Satellites on a phone\'s last page while offered, and brings a hidden one back from Add card', async () => {
    mockViewport(390)
    offer(true)
    render(<App />)
    feed()
    const pages = () => [...screen.getByTestId('pager').querySelectorAll('.pager-page')]
    expect(pages().at(-1)!.querySelector('[data-card]')).toHaveAttribute('data-card', 'satellites')
    expect(await screen.findByRole('region', { name: 'Satellites', hidden: true })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    expect(screen.queryByTestId('cards-unavailable')).toBeNull()
    // Its edit controls are on its own page, out of reach until that page is
    // turned to: from the keyboard, the arrow keys on the page tabs.
    const sky = () => document.querySelector('.pager-page:has(> [data-card="satellites"])')!
    expect(sky()).toHaveAttribute('inert')
    const skyTab = screen.getByRole('tab', { name: /: Satellites$/ })
    for (let i = 0; i < 8 && skyTab.getAttribute('aria-selected') !== 'true'; i++) {
      fireEvent.keyDown(screen.getByRole('tab', { selected: true }), { key: 'ArrowRight' })
    }
    expect(skyTab).toHaveAttribute('aria-selected', 'true')
    expect(sky()).not.toHaveAttribute('inert')
    fireEvent.click(screen.getByRole('button', { name: 'Hide Satellites' }))
    expect(document.querySelector('[data-card="satellites"]')).toBeNull()
    expect(JSON.parse(window.localStorage.getItem(layoutKey('phone'))!).hidden).toEqual(['satellites'])
    fireEvent.click(within(screen.getByRole('group', { name: 'Add card' })).getByRole('button', { name: 'Show Satellites' }))
    expect(pages().at(-1)!.querySelector('[data-card]')).toHaveAttribute('data-card', 'satellites')
  })
})

describe('phone dashboard: curated pages', () => {
  const tabs = () => screen.getAllByRole('tab')

  it('leaves out Services and System health and pages the rest', () => {
    mockViewport(390)
    render(<App />)
    feed()
    expect(screen.queryByRole('region', { name: 'Services' })).toBeNull()
    expect(screen.queryByTestId('system')).toBeNull()
    expect(screen.getByRole('tablist', { name: 'Dashboard pages' })).toBeInTheDocument()
    // In the desktop grid's reading order, with no order of its own (#426).
    expect(tabs().map((t) => t.getAttribute('aria-label'))).toEqual([
      'Page 1 of 4: Now',
      'Page 2 of 4: Activity',
      'Page 3 of 4: Radio',
      'Page 4 of 4: Networks & Modes',
    ])
    expect(tabs()[0]).toHaveAttribute('aria-selected', 'true')
    // The Now page carries the combined health line; compact cards drop extras.
    expect(screen.getByTestId('health-line')).toHaveTextContent('Normal')
    // Kept on the phone (#130): the only place its pills show at a glance, worded as they are.
    expect(screen.getByTestId('health-line')).toHaveTextContent('Modem · Open')
    // The modes' links are the Now card's Links block's (#606).
    expect(screen.getByTestId('health-line')).not.toHaveTextContent(/YSF|DMR/)
    expect(within(activity()).queryByRole('group', { name: 'Source' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Change reflector/ })).toBeNull()
    expect(screen.queryByText(/RSSI, recent RF calls/)).toBeNull()
    // Only the shown page is interactive.
    const panels = screen.getAllByRole('tabpanel', { hidden: true })
    expect(panels[0]).not.toHaveAttribute('inert')
    expect(panels[1]).toHaveAttribute('inert')
  })

  it('lists at most six calls on the Activity page', () => {
    mockViewport(390)
    render(<App />)
    const many = Array.from({ length: 10 }, (_, i) => ({ ...CALLS[1], from: `K${i}DEMO`, started: started(30 + i) }))
    feed({ ...SNAP, last_heard: many })
    expect(within(activity()).getAllByRole('listitem')).toHaveLength(6)
  })

  it('moves between pages with the buttons, the dots and the arrow keys, and remembers the page', () => {
    mockViewport(390)
    const scrollTo = vi.fn()
    HTMLElement.prototype.scrollTo = scrollTo
    const { unmount } = render(<App />)
    feed()
    const next = screen.getByRole('button', { name: 'Next page' })
    const prev = screen.getByRole('button', { name: 'Previous page' })
    expect(prev).toBeDisabled()
    fireEvent.click(next)
    expect(tabs()[1]).toHaveAttribute('aria-selected', 'true')
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: 'smooth' })
    expect(window.localStorage.getItem(pageKey('phone'))).toBe('1')
    fireEvent.keyDown(tabs()[1]!, { key: 'ArrowRight' })
    expect(tabs()[2]).toHaveAttribute('aria-selected', 'true')
    expect(tabs()[2]).toHaveFocus()
    fireEvent.keyDown(tabs()[2]!, { key: 'ArrowRight' })
    expect(tabs()[3]).toHaveAttribute('aria-selected', 'true')
    expect(next).toBeDisabled()
    fireEvent.keyDown(tabs()[3]!, { key: 'ArrowRight' })
    expect(tabs()[3]).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(tabs()[3]!, { key: 'ArrowLeft' })
    expect(tabs()[2]).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(tabs()[2]!, { key: 'Enter' })
    fireEvent.click(tabs()[3]!)
    unmount()
    render(<App />)
    expect(tabs()[3]).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(prev.isConnected ? prev : screen.getByRole('button', { name: 'Previous page' }))
    expect(tabs()[2]).toHaveAttribute('aria-selected', 'true')
  })

  it('keeps the shown page’s dot in view when the dots scroll at large text (#787)', () => {
    mockViewport(390)
    HTMLElement.prototype.scrollTo = vi.fn()
    render(<App />)
    feed()
    const row = screen.getByRole('tablist', { name: 'Dashboard pages' })
    // A 60 px row of 24 px dots: the third one sits at 48–72 px, past the
    // right edge, until the row scrolls it to its middle.
    Object.defineProperty(row, 'clientWidth', { configurable: true, value: 60 })
    Object.defineProperty(row, 'scrollWidth', { configurable: true, value: 96 })
    row.getBoundingClientRect = () => ({ left: 0, width: 60 }) as DOMRect
    tabs().forEach((t, i) => (t!.getBoundingClientRect = () => ({ left: i * 24 - row.scrollLeft, width: 24 }) as DOMRect))
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(tabs()[2]).toHaveAttribute('aria-selected', 'true')
    expect(row.scrollLeft).toBe(30)
  })

  it('snaps instantly when the user asks for reduced motion', () => {
    mockViewport(390, true)
    const scrollTo = vi.fn()
    HTMLElement.prototype.scrollTo = scrollTo
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: 'auto' })
  })

  it('follows a swipe (the snap container scrolling)', () => {
    mockViewport(390)
    render(<App />)
    const track = screen.getByTestId('pager')
    // jsdom has no layout: an unmeasured track is ignored.
    fireEvent.scroll(track)
    expect(tabs()[0]).toHaveAttribute('aria-selected', 'true')
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 360 })
    track.scrollLeft = 720
    fireEvent.scroll(track)
    expect(tabs()[2]).toHaveAttribute('aria-selected', 'true')
    fireEvent.scroll(track)
    expect(tabs()[2]).toHaveAttribute('aria-selected', 'true')
  })

  it('keeps the page it turns to while its own scroll passes the pages between', () => {
    mockViewport(390)
    HTMLElement.prototype.scrollTo = vi.fn()
    render(<App />)
    feed()
    const track = screen.getByTestId('pager')
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 360 })
    const panel = (i: number) => document.getElementById(`dash-page-${i}`)!
    tabs()[0]!.focus()
    fireEvent.keyDown(tabs()[0]!, { key: 'ArrowRight' })
    fireEvent.keyDown(tabs()[1]!, { key: 'ArrowRight' })
    fireEvent.keyDown(tabs()[2]!, { key: 'ArrowRight' })
    expect(tabs()[3]).toHaveAttribute('aria-selected', 'true')
    // The smooth scroll passes pages 2 and 3 on its way: the last page stays
    // the shown one, so it never turns inert under the keyboard focus.
    for (const left of [180, 360, 720, 900]) {
      track.scrollLeft = left
      fireEvent.scroll(track)
      expect(tabs()[3]).toHaveAttribute('aria-selected', 'true')
      expect(panel(3)).not.toHaveAttribute('inert')
    }
    track.scrollLeft = 1080
    fireEvent.scroll(track)
    expect(tabs()[3]).toHaveAttribute('aria-selected', 'true')
    // Arrived: the user's own swipes are followed again.
    track.scrollLeft = 360
    fireEvent.scroll(track)
    expect(tabs()[1]).toHaveAttribute('aria-selected', 'true')
    // A swipe that interrupts the turn is followed at once.
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(tabs()[2]).toHaveAttribute('aria-selected', 'true')
    fireEvent.touchStart(track)
    track.scrollLeft = 0
    fireEvent.scroll(track)
    expect(tabs()[0]).toHaveAttribute('aria-selected', 'true')
  })

  it('edits the phone layout: between pages, within a page, hide and show, saved apart from desktop', () => {
    mockViewport(390)
    render(<App />)
    feed()
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    expect(screen.queryByRole('button', { name: /^Drag/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Move Now to the previous page' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Move Modes up' }))
    expect(JSON.parse(window.localStorage.getItem(layoutKey('phone')) ?? '{}').pages[3]).toEqual(['modes', 'networks'])
    fireEvent.click(screen.getByRole('button', { name: 'Move Modes down' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move Now to the next page' }))
    expect(tabs().map((t) => t.getAttribute('aria-label'))[1]).toBe('Page 2 of 4: Now')
    fireEvent.click(screen.getByRole('button', { name: 'Move Radio to the previous page' }))
    expect(tabs()).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: 'Hide Activity' }))
    expect(screen.queryByRole('region', { name: 'Activity' })).toBeNull()
    // The card comes back on the last page, which isn't shown (inert): the
    // focus the chip had goes to Done.
    const chip = screen.getByRole('button', { name: 'Show Activity' })
    chip.focus()
    fireEvent.click(chip)
    expect(screen.getByRole('region', { name: 'Activity' })).toBeInTheDocument()
    expect(document.querySelector('[data-card="activity"]')!.closest('.pager-page')).toHaveAttribute('inert')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Done' }))
    expect(window.localStorage.getItem(layoutKey('desktop'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reset layout' }))
    expect(tabs()).toHaveLength(4)
    expect(window.localStorage.getItem(layoutKey('phone'))).toBeNull()
  })
})

describe('phone dashboard: focus after Hide (#480)', () => {
  const hide = (name: string) => {
    const button = screen.getByRole('button', { name: `Hide ${name}` })
    button.focus()
    fireEvent.click(button)
  }
  const status = () => within(document.querySelector<HTMLElement>('.dash-toolbar')!).getByRole('status')
  const phone = (pages: string[][], hidden: string[], page: number) => {
    window.localStorage.setItem(layoutKey('phone'), JSON.stringify({ pages, hidden }))
    window.localStorage.setItem(pageKey('phone'), String(page))
    mockViewport(390)
    render(<App />)
    feed()
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
  }

  it('goes to the next card on the shown page', () => {
    phone([['now'], ['modes', 'networks'], ['radio']], ['activity'], 1)
    hide('Modes')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Hide Networks' }))
    expect(status()).toHaveTextContent('Modes hidden. Show it again from Add card')
  })

  it('skips a next card on a page that isn’t shown (inert) for the one before', () => {
    phone([['now'], ['modes', 'networks'], ['radio']], ['activity'], 1)
    hide('Networks')
    expect(document.querySelector('[data-card="radio"]')!.closest('.pager-page')).toHaveAttribute('inert')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Hide Modes' }))
    expect(status()).toHaveTextContent('Networks hidden. Show it again from Add card')
  })

  it('goes to the new Show chip after the last card', () => {
    // A card alone on its page takes the page with it, and the next page is
    // shown: only the last card leaves no card to go to.
    phone([['now']], ['activity', 'radio', 'modes', 'networks'], 0)
    hide('Now')
    expect(document.querySelector('[data-card]')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show Now' }))
    expect(status()).toHaveTextContent('Now hidden. Show it again from Add card')
  })
})

describe('phone dashboard: card sizes (#811)', () => {
  const status = () => within(document.querySelector<HTMLElement>('.dash-toolbar')!).getByRole('status')
  const sizes = () => JSON.parse(window.localStorage.getItem(layoutKey('phone')) ?? '{}').sizes
  /** Size segment `name` of `card`. */
  const seg = (name: string, card = 'Activity') =>
    within(screen.getByRole('group', { name: `Size of ${card}` })).getByRole('radio', { name })
  const edit = (layout?: object) => {
    if (layout) window.localStorage.setItem(layoutKey('phone'), JSON.stringify(layout))
    mockViewport(390)
    render(<App />)
    feed({ ...SNAP, last_heard: Array.from({ length: 12 }, (_, i) => ({ ...CALLS[1], from: `K${i}DEMO`, started: started(30 + i) })) })
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
  }

  it('offers Compact · Normal · Tall in edit mode only, on the cards that have them', () => {
    edit()
    const group = screen.getByRole('group', { name: 'Size of Activity' })
    const radios = within(group).getAllByRole('radio')
    expect(radios.map((r) => r.closest('label')!.textContent)).toEqual(['Compact', 'Normal', 'Tall'])
    expect(within(group).getByRole('radio', { name: 'Normal' })).toBeChecked()
    // Its check icon marks the chosen one, not colour alone.
    expect(radios[1]!.closest('label')!.querySelector('svg')).not.toBeNull()
    expect(radios[0]!.closest('label')!.querySelector('svg')).toBeNull()
    // After the move buttons and Hide, in that order.
    const bar = group.closest('.edit-bar')!
    expect(bar.lastElementChild).toBe(group)
    // Not on the cards with Normal alone; nothing in view mode.
    expect(screen.queryByRole('group', { name: 'Size of Modes' })).toBeNull()
    // Now and Radio offer all three; Networks two (#811 line 8).
    for (const card of ['Now', 'Radio']) {
      const segs = within(screen.getByRole('group', { name: `Size of ${card}` })).getAllByRole('radio')
      expect(segs.map((r) => r.closest('label')!.textContent)).toEqual(['Compact', 'Normal', 'Tall'])
    }
    const networks = within(screen.getByRole('group', { name: 'Size of Networks' })).getAllByRole('radio')
    expect(networks.map((r) => r.closest('label')!.textContent)).toEqual(['Compact', 'Normal'])
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('radio')).toBeNull()
    expect(document.querySelector('[data-card="activity"]')!.textContent).not.toMatch(/Compact|Normal|Tall/)
  })

  it('draws Activity Compact and Tall at once, keeping the focus on the chosen segment', () => {
    edit()
    expect(within(activity()).getAllByRole('listitem')).toHaveLength(6)
    const compact = seg('Compact')
    compact.focus()
    fireEvent.click(compact)
    expect(sizes()).toEqual({ activity: 'compact' })
    // The last 3 calls: no heartbeat bar, no column headings.
    expect(within(activity()).getAllByRole('listitem')).toHaveLength(3)
    expect(within(activity()).queryByTestId('heartbeat')).toBeNull()
    expect(activity().querySelector('.calls-head')).toBeNull()
    expect(within(activity()).getByText('Show all')).toBeInTheDocument()
    expect(document.activeElement).toBe(seg('Compact'))
    // Tall: the heartbeat bar and twice the rows (12 calls in the feed).
    fireEvent.click(seg('Tall'))
    expect(within(activity()).getAllByRole('listitem')).toHaveLength(12)
    expect(within(activity()).getByTestId('heartbeat')).toBeInTheDocument()
    expect(document.activeElement).toBe(seg('Tall'))
    // Normal is stored as nothing again.
    fireEvent.click(seg('Normal'))
    expect(window.localStorage.getItem(layoutKey('phone'))).toBeNull()
  })

  it('follows a card that a new size moves to the next page, and says the new page count once on Done', () => {
    edit({ pages: [['modes', 'activity'], ['now'], ['radio'], ['networks']], hidden: [], sizes: { activity: 'compact' } })
    expect(screen.getAllByRole('tab')).toHaveLength(4)
    fireEvent.click(seg('Tall'))
    // Tall takes a page of its own: the next one, shown, with the focus.
    const page = document.querySelector('[data-card="activity"]')!.closest('.pager-page')!
    expect(page).not.toHaveAttribute('inert')
    expect(screen.getAllByRole('tab')).toHaveLength(5)
    expect(screen.getAllByRole('tab')[1]).toHaveAttribute('aria-selected', 'true')
    expect(document.activeElement).toBe(seg('Tall'))
    expect(status()).toHaveTextContent('')
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(status()).toHaveTextContent('Dashboard: 5 pages')
    // Editing again starts silent, and a Done that changes nothing says nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    expect(status()).toHaveTextContent('')
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(status()).toHaveTextContent('')
  })
})

describe('tablet dashboard', () => {
  it('pages two cards side by side and keeps Services and System health', () => {
    mockViewport(800)
    render(<App />)
    feed()
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('aria-label'))).toEqual([
      'Page 1 of 4: Now & Activity',
      'Page 2 of 4: Radio & Networks',
      'Page 3 of 4: Modes & Services',
      'Page 4 of 4: System health',
    ])
    expect(screen.getByRole('region', { name: 'Services' })).toBeInTheDocument()
    // Tablet Now is the full card (no health line).
    expect(screen.queryByTestId('health-line')).toBeNull()
  })

  it('switches layout when the viewport crosses a breakpoint', () => {
    mockViewport(800)
    render(<App />)
    expect(screen.getByRole('tablist')).toBeInTheDocument()
    act(() => {
      width = 1280
      changeListeners.forEach((fn) => fn())
    })
    expect(screen.queryByRole('tablist')).toBeNull()
  })
})

describe('layouts on the hotspot (#296)', () => {
  const titles = () => [...document.querySelectorAll('.card-slot h2')].map((h) => h.textContent)
  const signedIn = () => resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  /** The hotspot answers the layout routes with `me` and `def`. */
  function hotspot(me: unknown, def: unknown = null) {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/v1/me/layout' && init?.method === 'PUT') return Promise.resolve(new Response(null, { status: 204 }))
      if (url === '/api/v1/me/layout') return Promise.resolve(Response.json(me))
      if (url === '/api/v1/layout/default') return Promise.resolve(Response.json(def))
      return Promise.resolve(new Response('not found', { status: 404 }))
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }
  afterEach(() => {
    resetLayoutSync()
    resetAuth()
  })

  it('draws this browser’s layout first, then the account’s, without the cards it doesn’t know', async () => {
    window.localStorage.setItem(layoutKey('desktop'), JSON.stringify({ order: ['health'], hidden: [] }))
    hotspot({ version: 1, desktop: { order: ['activity', 'aprs', 'now'], hidden: ['m17-messages'] } })
    signedIn()
    render(<App />)
    expect(titles()[0]).toBe('System health')
    await act(async () => {})
    expect(titles()).toEqual(['Activity', 'Now', 'Radio', 'Modes', 'Networks', 'Services', 'System health'])
  })

  it('sends a moved card to the account, keeping the cards it doesn’t know', async () => {
    vi.useFakeTimers()
    // A card a later version adds, in a cell of its own (#426).
    const aprs = { id: 'aprs', x: 0, y: 40, w: 6, h: 8 }
    const wide = { items: [{ id: 'activity', x: 0, y: 0, w: 6, h: 17 }, aprs], hidden: [] }
    const narrow = { items: [{ id: 'now', x: 0, y: 0, w: 8, h: 13 }], hidden: [] }
    const fetchMock = hotspot({ version: 2, desktop: wide, desktop_narrow: narrow })
    signedIn()
    render(<App />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move Radio' }), { key: 'ArrowUp' })
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS))
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    const body = JSON.parse(put![1]!.body as string)
    expect(body.version).toBe(2)
    // The cells this page laid out, with the unknown card where it was, and
    // the narrow grid's own layout as the hotspot had it.
    expect(body.desktop.items[0]).toEqual(wide.items[0])
    expect(body.desktop.items).toContainEqual(aprs)
    expect(body.desktop.items.map((i: { id: string }) => i.id)).toContain('radio')
    expect(body.desktop_narrow).toEqual(narrow)
    vi.useRealTimers()
  })

  it('starts a viewer’s phone pages from the station default', async () => {
    mockViewport(390)
    hotspot(null, { version: 1, phone: { pages: [['activity'], ['now']], hidden: [] } })
    resetAuth({ status: 'viewer' })
    render(<App />)
    await act(async () => {})
    expect(screen.getAllByRole('tab')[0]).toHaveAttribute('aria-label', 'Page 1 of 4: Activity')
  })
})

describe('pages by height and the tall, wide viewport (decision 81)', () => {
  /** Lays out the pager in jsdom: the pager is `room` px tall, the nav 52 px
   * and each card as tall as `heights` says. */
  function mockLayout(room: number, heights: Record<string, number>) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('pager') ? room : 0
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('pager-nav')) return 52
      return heights[this.dataset.card ?? ''] ?? 0
    })
  }
  const labels = () => screen.queryAllByRole('tab').map((t) => t.getAttribute('aria-label'))

  // These pack by height: the pages are saved in the registry's order, so
  // the order the desktop grid gives a pager without one (#426) is tested
  // on its own (phone dashboard: curated pages).
  beforeEach(() => {
    for (const device of ['phone', 'tablet'] as const) {
      window.localStorage.setItem(layoutKey(device), JSON.stringify({ pages: [[...CARD_IDS]], hidden: [] }))
    }
  })
  afterEach(() => act(() => gpsStore.set(undefined)))

  it('packs a phone page with as many cards as fit, in order', () => {
    mockViewport(390)
    mockLayout(600, { now: 300, activity: 300, radio: 250, modes: 100, networks: 100 })
    render(<App />)
    feed()
    expect(labels()).toEqual(['Page 1 of 3: Now', 'Page 2 of 3: Activity', 'Page 3 of 3: Radio & Modes & Networks'])
  })

  it('packs a card folded after it was seen open at its open height, one folded from the start at its folded height', () => {
    const slot = document.createElement('div')
    slot.dataset.card = 'radio'
    slot.innerHTML = '<section class="tile"></section>'
    const tile = slot.querySelector('.tile')!
    let height = 414
    vi.spyOn(slot, 'offsetHeight', 'get').mockImplementation(() => height)
    const open = new Map<string, number>()
    expect(packHeight(slot, open)).toBe(414)
    tile.setAttribute('data-collapsed', 'true')
    height = 48
    expect(packHeight(slot, open)).toBe(414)
    expect(packHeight(slot, new Map())).toBe(48)
    delete slot.dataset.card
    expect(packHeight(slot, new Map())).toBe(48)
  })

  it('shows every card on one page, without the page nav, when they fit', () => {
    mockViewport(390)
    mockLayout(600, { now: 100, activity: 100, radio: 100, modes: 100, networks: 100 })
    render(<App />)
    feed()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.getByTestId('pager').querySelectorAll('.pager-page')).toHaveLength(1)
  })

  it('keeps the stored pages while editing', () => {
    mockViewport(390)
    mockLayout(600, { now: 100, activity: 100, radio: 100, modes: 100, networks: 100 })
    render(<App />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    expect(labels()).toHaveLength(4)
  })

  describe('tiles scroll within the tile (decision 90, #459)', () => {
    /** mockLayout, with the ResizeObserver callbacks kept to call by hand
     * and the room adjustable. */
    function bounded(heights: Record<string, number>) {
      const box = { room: 600 }
      const calls: (() => void)[] = []
      mockLayout(600, heights)
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.classList.contains('pager') ? box.room : 0
      })
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(cb: () => void) {
            calls.push(cb)
          }
          observe() {}
          disconnect() {}
        },
      )
      const resize = () => act(() => calls.forEach((cb) => cb()))
      return { box, resize }
    }
    const slotOf = (card: string) => document.querySelector<HTMLElement>(`.pager-page > [data-card="${card}"]`)!
    const bodyOf = (card: string) => slotOf(card).querySelector<HTMLElement>('.tile-body-inner')!

    it('bounds every card, and once the pager is touched a card that grows scrolls in place', () => {
      mockViewport(390)
      const heights = { now: 300, activity: 250, radio: 250, modes: 100, networks: 100 }
      const { resize } = bounded(heights)
      render(<App />)
      feed()
      const before = labels()
      expect(before).toEqual(['Page 1 of 3: Now', 'Page 2 of 3: Activity & Radio', 'Page 3 of 3: Modes & Networks'])
      expect(slotOf('now').style.maxHeight).toBe('300px')
      expect(bodyOf('activity')).not.toHaveAttribute('role')

      // Touched, then Activity grows past its page: nothing moves, it
      // takes the room Radio leaves (545 - 250) and scrolls in a region.
      fireEvent.pointerDown(screen.getByTestId('pager'))
      heights.activity = 400
      resize()
      expect(labels()).toEqual(before)
      expect(slotOf('activity').style.maxHeight).toBe('295px')
      expect(bodyOf('activity')).toHaveAttribute('role', 'region')
      expect(bodyOf('activity')).toHaveAttribute('aria-label', 'Activity, more to scroll')
      expect(bodyOf('activity')).toHaveAttribute('tabindex', '0')

      // A scroll in the pager keeps the fade in step.
      fireEvent.scroll(bodyOf('activity'))
      expect(bodyOf('activity')).not.toHaveAttribute('data-more')

      // Editing shows the stored pages, unbounded.
      fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
      expect(slotOf('activity').style.maxHeight).toBe('')
      expect(bodyOf('activity')).not.toHaveAttribute('role')
    })

    it('packs a card again when it draws into its slot (the lazy Satellites card)', async () => {
      mockViewport(360)
      act(() => gpsStore.set(decodeGps({ ...WIRE, sky_card: true })))
      // Packed while its slot was empty (its chunk still loading). No size
      // change is reported for it: the observer's callbacks are never called
      // here, as a slot bounded to its empty height doesn't resize.
      const heights = { now: 300, activity: 250, radio: 250, modes: 100, networks: 100, satellites: 0 }
      bounded(heights)
      render(<App />)
      feed()
      expect(labels().at(-1)).toMatch(/Networks & Satellites$/)
      // The card draws into the slot (done by hand: the chunk may already be
      // loaded by an earlier test).
      heights.satellites = 500
      act(() => slotOf('satellites').append(document.createElement('div')))
      await waitFor(() => expect(labels().at(-1)).toMatch(/: Satellites$/))
    })

    it('packs a late card by its content also when the pager was touched first', async () => {
      mockViewport(360)
      act(() => gpsStore.set(decodeGps({ ...WIRE, sky_card: true })))
      const heights = { now: 300, activity: 250, radio: 250, modes: 100, networks: 100, satellites: 0 }
      bounded(heights)
      render(<App />)
      feed()
      expect(labels().at(-1)).toMatch(/Networks & Satellites$/)
      // Touched before the chunk arrives: the pager is frozen with the empty
      // slot's 0, which the card's arrival must replace (decision 90 keeps
      // only heights measured with content).
      fireEvent.pointerDown(screen.getByTestId('pager'))
      heights.satellites = 500
      act(() => slotOf('satellites').append(document.createElement('div')))
      await waitFor(() => expect(labels().at(-1)).toMatch(/: Satellites$/))
    })

    it('repacks on growth until the pager is touched, and again once its size changes', () => {
      mockViewport(390)
      const heights = { now: 300, activity: 250, radio: 250, modes: 100, networks: 100 }
      const { box, resize } = bounded(heights)
      render(<App />)
      feed()
      // Untouched: a card that grows moves the cards after it on.
      heights.activity = 400
      resize()
      const grown = ['Page 1 of 3: Now', 'Page 2 of 3: Activity', 'Page 3 of 3: Radio & Modes & Networks']
      expect(labels()).toEqual(grown)

      // Touched by keyboard: kept, also when the cards shrink back.
      fireEvent.keyDown(screen.getByTestId('pager'), { key: 'Tab' })
      heights.activity = 250
      resize()
      expect(labels()).toEqual(grown)

      // A new size packs afresh.
      box.room = 700
      resize()
      expect(labels()).not.toEqual(grown)
    })

    it('packs afresh once on Done, also on a pager touched before (#811)', () => {
      mockViewport(390)
      const heights = { now: 300, activity: 250, radio: 250, modes: 100, networks: 100 }
      const { resize } = bounded(heights)
      render(<App />)
      feed()
      const before = labels()
      fireEvent.pointerDown(screen.getByTestId('pager'))
      heights.activity = 400
      resize()
      expect(labels()).toEqual(before)
      fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      expect(labels()).toEqual(['Page 1 of 3: Now', 'Page 2 of 3: Activity', 'Page 3 of 3: Radio & Modes & Networks'])
    })

    it('draws each card with its size, and packs a resized folded card at its new height (#811)', async () => {
      mockViewport(390)
      const heights = { now: 300, activity: 250, radio: 250, modes: 100, networks: 100 }
      bounded(heights)
      render(<App />)
      feed()
      const before = labels()
      expect(slotOf('activity')).not.toHaveAttribute('data-size')
      // Folded after it was seen open: it keeps its open room (decision 81).
      heights.activity = 40
      fireEvent.click(slotOf('activity').querySelector<HTMLElement>('.tile-toggle')!)
      await waitFor(() => expect(slotOf('activity').querySelector('.tile[data-collapsed]')).not.toBeNull())
      expect(labels()).toEqual(before)
      // A layout from the hotspot makes Activity Compact: its open room is
      // forgotten, so it packs folded, on Now's page.
      window.localStorage.setItem(
        layoutKey('phone'),
        JSON.stringify({ pages: [['now'], ['activity'], ['radio'], ['modes', 'networks']], hidden: [], sizes: { activity: 'compact' } }),
      )
      act(() => layoutRevision.set(layoutRevision.get() + 1))
      expect(slotOf('activity')).toHaveAttribute('data-size', 'compact')
      await waitFor(() => expect(labels()).toEqual(['Page 1 of 2: Now & Activity', 'Page 2 of 2: Radio & Modes & Networks']))
    })

    it('says the page count Done packs, measured with the new sizes (#811)', () => {
      mockViewport(390)
      const heights = { now: 300, activity: 250, radio: 250, modes: 100, networks: 100 }
      bounded(heights)
      render(<App />)
      feed()
      expect(labels()).toHaveLength(3)
      fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
      fireEvent.click(within(screen.getByRole('group', { name: 'Size of Activity' })).getByRole('radio', { name: 'Compact' }))
      heights.activity = 100
      fireEvent.click(screen.getByRole('button', { name: 'Done' }))
      expect(labels()).toEqual(['Page 1 of 2: Now & Activity', 'Page 2 of 2: Radio & Modes & Networks'])
      const toolbar = within(document.querySelector<HTMLElement>('.dash-toolbar')!)
      expect(toolbar.getByRole('status')).toHaveTextContent('Dashboard: 2 pages')
    })

    it('drops the Compact Now card’s health line while it says OK, never a problem (#811 line 2)', () => {
      mockViewport(390)
      window.localStorage.setItem(
        layoutKey('phone'),
        JSON.stringify({ pages: [['now'], ['activity'], ['radio'], ['modes', 'networks']], hidden: [], sizes: { now: 'compact' } }),
      )
      render(<App />)
      feed()
      expect(screen.getByRole('region', { name: 'Now' })).toBeInTheDocument()
      expect(screen.queryByTestId('health-line')).toBeNull()
      act(() => feed({ ...SNAP, modem_open: false }))
      expect(screen.getByTestId('health-line')).toHaveTextContent('Modem · Closed')
    })

    it('measures again when a card is opened from its fold', async () => {
      mockViewport(390)
      const heights = { now: 300, activity: 250, radio: 250, modes: 100, networks: 100 }
      bounded(heights)
      render(<App />)
      feed()
      fireEvent.pointerDown(screen.getByTestId('pager'))
      const toggle = slotOf('modes').querySelector<HTMLElement>('.tile-toggle')!
      fireEvent.click(toggle)
      heights.modes = 30
      fireEvent.click(toggle)
      await waitFor(() => expect(slotOf('modes').style.maxHeight).toBe('30px'))
    })
  })

  describe('the short class (#713)', () => {
    /** A short viewport `view` px tall around a 600 px pager; the
     * ResizeObserver callbacks kept to call by hand. */
    function short(heights: Record<string, number>, view = 390) {
      const calls: (() => void)[] = []
      mockLayout(600, heights)
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
        if (this === document.documentElement) return view
        return this.classList.contains('pager') ? 600 : 0
      })
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(cb: () => void) {
            calls.push(cb)
          }
          observe() {}
          disconnect() {}
        },
      )
      return () => act(() => calls.forEach((cb) => cb()))
    }
    const HEIGHTS = { now: 500, activity: 250, radio: 250, modes: 100, networks: 100, services: 100, health: 48 }
    const slotOf = (card: string) => document.querySelector<HTMLElement>(`.pager-page > [data-card="${card}"]`)!

    it('packs one column in card order by the screen, at natural height, unbounded', () => {
      mockViewport(844, false, 390)
      short(HEIGHTS)
      render(<App />)
      feed()
      expect(document.querySelector('.dashboard')).toHaveAttribute('data-short')
      // 390 px less the page nav (52) and 3: Now, taller, gets a page of its own.
      expect(labels()).toEqual([
        'Page 1 of 5: Now',
        'Page 2 of 5: Activity',
        'Page 3 of 5: Radio',
        'Page 4 of 5: Modes & Networks & Services',
        'Page 5 of 5: System health',
      ])
      expect(slotOf('now').style.maxHeight).toBe('')
      expect(slotOf('now').querySelector('.tile-body-inner')).not.toHaveAttribute('role')
    })

    it('is not short above 500 px tall, nor from 1024 px wide', () => {
      mockViewport(844, false, 501)
      short(HEIGHTS)
      const { unmount } = render(<App />)
      expect(document.querySelector('.dashboard')).not.toHaveAttribute('data-short')
      unmount()
      mockViewport(1024, false, 400)
      render(<App />)
      expect(document.querySelector('.dashboard')).not.toHaveAttribute('data-short')
      expect(document.querySelector('.dashboard')).toHaveAttribute('data-device', 'desktop')
    })

    it('starts a page turned to while scrolled down at its top, under the bar', () => {
      mockViewport(844, false, 390)
      short(HEIGHTS)
      render(<App />)
      feed()
      vi.spyOn(screen.getByTestId('pager').parentElement!, 'getBoundingClientRect').mockReturnValue({ top: -200 } as DOMRect)
      vi.spyOn(document.querySelector('.status-bar')!, 'getBoundingClientRect').mockReturnValue({ bottom: 48 } as DOMRect)
      fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
      expect(window.scrollTo).toHaveBeenCalledWith({ top: -248, behavior: 'smooth' })
    })
  })

  it('packs the Satellites card by its slot, before and after its chunk arrives', async () => {
    mockViewport(390)
    mockLayout(600, { now: 300, activity: 300, radio: 300, modes: 100, networks: 100, satellites: 300 })
    render(<App />)
    feed()
    act(() => setGps(WIRE))
    // A layout card: its slot is there (and measured) at once, with a page of its own.
    expect(labels().at(-1)).toBe('Page 4 of 4: Satellites')
    expect(screen.getByRole('region', { name: 'Satellites', hidden: true })).toBeInTheDocument()
    // While editing, the stored pages: Satellites is a layout card with a page of its own.
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    expect(labels()).toHaveLength(5)
  })

  it('puts the Satellites card last in the pager while the hotspot offers it', async () => {
    mockViewport(390)
    render(<App />)
    feed()
    act(() => setGps(WIRE))
    expect(labels().at(-1)).toBe('Page 5 of 5: Satellites')
    expect(await screen.findByRole('region', { name: 'Satellites', hidden: true })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }))
    expect(labels()).toHaveLength(5)
    expect(labels().at(-1)).toBe('Page 5 of 5: Satellites')
  })

  it('shows the grid on a tall, wide tablet viewport (a phone in desktop mode)', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (q: string) => ({
        matches: !q.includes('reduce') && !q.includes('1024px'),
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    })
    render(<App />)
    expect(screen.queryByTestId('pager')).toBeNull()
    expect(document.querySelector('.dashboard')).toHaveAttribute('data-device', 'desktop')
  })
})

describe('Now card Links block (#606)', () => {
  const linked: Snapshot = {
    ...SNAP,
    modes: { DMR: { enabled: true }, YSF: { enabled: true } },
    station: { dmr_id: 1234567, modem: 'serial', dmr: { color_code: 1, slots: [1, 2], networks: [] } },
    services: { ...SNAP.services, 'ysf-gateway': started(1) },
  }
  const many = [0, 1, 2, 3, 4, 5].map((i) => ({ ...CALLS[2]!, from: `W${i}ABC`, started: started(300 + i * 60) }))

  it('sits under the caller and above Before that, which gives up rows on the phone', () => {
    mockViewport(390)
    render(<App />)
    feed({ ...linked, last_heard: [CALLS[1]!, ...many] })
    const now = screen.getByRole('region', { name: 'Now' })
    const block = within(now).getByRole('region', { name: 'Links' })
    const call = now.querySelector('.now-call')!
    const before = within(now).getByRole('heading', { name: 'Before that' })
    expect(call.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(block.compareDocumentPosition(before) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(block).getByTestId('now-link-ysf')).toHaveTextContent('DEMO-REFLECTOR')
    // Three link rows: Before that keeps 3 of its 5.
    expect(now.querySelectorAll('.now-earlier li')).toHaveLength(3)
  })

  it('shows under Nobody heard yet too, and keeps 3 earlier calls on the desktop', () => {
    render(<App />)
    feed({ ...linked, last_heard: [] })
    const now = screen.getByRole('region', { name: 'Now' })
    expect(within(now).getByText(/Nobody heard yet/)).toBeInTheDocument()
    expect(within(now).getByRole('region', { name: 'Links' })).toBeInTheDocument()
    feed({ ...linked, last_heard: [CALLS[1]!, ...many] })
    expect(now.querySelectorAll('.now-earlier li')).toHaveLength(3)
  })

  it('keeps its last rows, with no text of its own, when the feed goes stale (line 18)', async () => {
    vi.useFakeTimers()
    render(<App />)
    feed({ ...linked, last_heard: [CALLS[1]!] })
    const now = screen.getByRole('region', { name: 'Now' })
    const block = within(now).getByRole('region', { name: 'Links' })
    const before = block.textContent
    FakeEventSource.last?.emit('error')
    await act(() => vi.advanceTimersByTimeAsync(GRACE_MS))
    expect(now).toHaveClass('stale')
    expect(within(now).getByRole('region', { name: 'Links' }).textContent).toBe(before)
    vi.useRealTimers()
  })
})
