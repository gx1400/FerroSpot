// Status bar (docs/ux.md, "Status bar"): derivation from the feed, and the bar itself.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Link } from './connection.ts'
import type { Call, Feed, Snapshot } from './feed.ts'
import { DisplaySettingsHost } from './DisplaySettings.tsx'
import { displaySheet } from './displaySheet.ts'
import StatusBar from './StatusBar.tsx'
import { linkPills, modeKey, nowSlot, statusBarModel } from './statusBar.ts'
import { barClass, foldOrder, resetPills, STATUS_BAR_KEY } from './statusBarPrefs.ts'

// The shared connection (connection.ts) is replaced by a fixed feed.
const conn = vi.hoisted(() => ({
  feed: { stream: 'connecting' } as Feed,
  lost: false,
  link: { beats: 0, intervalMs: 5000, reconnects: 0, stale: false, silent: false } as Link,
  retries: 0,
}))
vi.mock('./connection.ts', () => ({
  useStatusFeed: () => conn.feed,
  // The Program your radio sheet and the link providers read slices of it.
  feedSlice: (...keys: string[]) => keys,
  useFeedSlice: () => conn.feed,
  useConnectionLost: () => conn.lost,
  useLink: () => conn.link,
  retryNow: () => {
    conn.retries++
  },
}))

const NOW = Date.parse('2026-12-17T12:00:00.000Z')

const active = (source: 'rf' | 'network'): Call => ({
  mode: 'DMR',
  source,
  slot: 2,
  from: 'N0CALL',
  to: 'TG 91',
  started: new Date(NOW - 12_000).toISOString(),
  state: 'start',
})

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  connected: true,
  mode: 'idle',
  modem_open: true,
  ysf_link: 'DEMO-REFLECTOR',
  services: { 'dmr-gateway': new Date(NOW).toISOString() },
  last_heard: [],
  ...over,
})

const open = (s: Snapshot): Feed => ({ stream: 'open', snapshot: s })

afterEach(() => {
  vi.useRealTimers()
  conn.lost = false
  conn.link = { beats: 0, intervalMs: 5000, reconnects: 0, stale: false, silent: false }
  conn.retries = 0
})

describe('status bar model', () => {
  it('is idle with nothing on air', () => {
    const m = statusBarModel(open(snap()), NOW)
    expect(m.now).toEqual({ active: false, text: 'Idle' })
    expect(m.modem).toMatchObject({ tone: 'ok', text: 'Open' })
    expect(m.connection).toMatchObject({ tone: 'ok', text: 'Live' })
    expect(m.health).toEqual({ tone: 'ok', text: 'Healthy' })
  })

  it('shows an RF call as RX (green) and a network call as TX (red), with a running timer', () => {
    expect(nowSlot(open(snap({ last_heard: [active('rf')] })), NOW)).toEqual({
      active: true,
      dir: 'RX',
      mode: 'DMR TS2',
      modeKey: 'dmr',
      from: 'N0CALL',
      to: 'TG 91',
      timer: '12.0 s',
    })
    expect(nowSlot(open(snap({ last_heard: [active('network')] })), NOW)).toMatchObject({ dir: 'TX' })
  })

  it('reports a modem problem in the health pill', () => {
    const m = statusBarModel(open(snap({ modem_open: false, modem_problem: 'No reply' })), NOW)
    expect(m.modem).toMatchObject({ tone: 'error', text: 'Closed', detail: expect.stringMatching(/^No reply\. Check the modem board/) })
    expect(m.health).toEqual({ tone: 'error', text: '1 problem' })
  })

  it('shows an unlinked reflector without calling it a fault', () => {
    const m = statusBarModel(open(snap({ ysf_link: undefined, services: {} })), NOW)
    expect(m.links).toEqual([
      { id: 'dmr', label: 'DMR', status: { tone: 'pending', text: 'No report' } },
      { id: 'ysf', label: 'YSF', status: { tone: 'pending', text: 'Unlinked' } },
    ])
    expect(m.health.tone).toBe('ok')
  })

  it('shows the DMR network login state (#193)', () => {
    const link = (state: string, reason?: string) => ({
      dmr_networks: { BM: { action: state === 'logged_in' ? 'linking' : state, state, since: 't', ...(reason && { reason }) } },
    })
    const dmr = (over: Partial<Snapshot>) => statusBarModel(open(snap(over)), NOW).links[0]!.status
    expect(dmr(link('logged_in'))).toEqual({ tone: 'ok', text: 'BM' })
    const failed = statusBarModel(open(snap(link('failed', 'auth'))), NOW)
    expect(failed.links[0]!.status).toMatchObject({ tone: 'error', text: 'Login failed' })
    expect(failed.links[0]!.status.detail).toMatch(/refused the password/)
    expect(failed.health).toEqual({ tone: 'error', text: '1 problem' })
    expect(dmr(link('unlinked', 'stopped'))).toMatchObject({ tone: 'warn', text: 'Not logged in' })
    // A server from before #193 sends only upstream's action.
    expect(dmr({ dmr_networks: { BM: { action: 'linking', since: 't' } } })).toEqual({ tone: 'ok', text: 'BM' })
  })

  it('waits before the first snapshot', () => {
    expect(linkPills({ stream: 'connecting' }).map((l) => l.status.text)).toEqual(['Waiting', 'Waiting'])
    expect(statusBarModel({ stream: 'connecting' }, NOW).health.text).toBe('Checking')
    expect(nowSlot({ stream: 'connecting' }, NOW).active).toBe(false)
  })

  it('takes the connection slot from the shared connection state (#111)', () => {
    // Within the grace period: reconnecting, not yet lost.
    expect(statusBarModel({ stream: 'error' }, NOW).connection).toMatchObject({ tone: 'warn', text: 'Reconnecting' })
    const lost = statusBarModel(open(snap()), NOW, true)
    expect(lost.connection).toMatchObject({ tone: 'error', text: 'Not live' })
    expect(lost.health.tone).toBe('error')
    expect(statusBarModel(open(snap()), NOW).connection.text).toBe('Live')
    expect(statusBarModel(open(snap({ connected: false })), NOW).connection.text).toBe('Radio not reporting')
  })

  it('keys mode hues by name', () => {
    expect(modeKey('D-Star')).toBe('dstar')
    expect(modeKey('M17')).toBe('m17')
  })
})

describe('StatusBar', () => {
  const renderBar = (feed: Feed, props: { callsign?: string } = {}) => {
    const onSearch = vi.fn()
    conn.feed = feed
    render(<StatusBar onSearch={onSearch} {...props} />)
    return onSearch
  }

  it('shows the station, Now, modem, links and connection', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    renderBar(open(snap({ last_heard: [active('network')] })), { callsign: 'N0CALL' })
    expect(screen.getByTestId('station-callsign')).toHaveTextContent('N0CALL')
    const now = screen.getByTestId('now')
    expect(now).toHaveAttribute('data-active', 'TX')
    expect(now).toHaveTextContent('TX')
    expect(now).toHaveTextContent('DMR TS2')
    expect(now).toHaveTextContent('N0CALL')
    expect(now).toHaveTextContent(/to → TG 91/)
    expect(screen.getByTestId('sb-modem')).toHaveTextContent('Modem Open')
    expect(screen.getByTestId('sb-link-ysf')).toHaveTextContent('YSF DEMO-REFLECTOR')
    expect(screen.getByTestId('sb-link-dmr')).toHaveTextContent('DMR Gateway up')
    expect(screen.getByTestId('sb-live')).toHaveTextContent('Live')
    // A live stream needs no Feed pill; a broker problem behind it does.
    expect(screen.queryByTestId('sb-feed')).toBeNull()
    expect(screen.getByRole('banner')).toBeInTheDocument()
  })

  it('leaves the station slot out until the callsign is known; idle does not pulse', () => {
    renderBar(open(snap()))
    expect(screen.queryByTestId('station')).toBeNull()
    expect(screen.getByTestId('now')).not.toHaveAttribute('data-active')
    expect(screen.getByTestId('now')).toHaveTextContent('Idle')
  })

  it('opens the palette from the search button', () => {
    const onSearch = renderBar(open(snap()))
    fireEvent.click(screen.getByRole('button', { name: 'Search, Ctrl K' }))
    expect(onSearch).toHaveBeenCalledOnce()
  })

  it('opens a sheet with every slot from the combined health pill, and closes it', () => {
    renderBar(open(snap({ modem_open: false, last_heard: [active('rf')] })))
    const pill = screen.getByTestId('health-pill')
    expect(pill).toHaveTextContent('1 problem')
    expect(pill.firstElementChild).toHaveAttribute('data-tone', 'error')
    pill.focus()
    fireEvent.click(pill)
    const sheet = screen.getByRole('dialog', { name: 'Hotspot status' })
    expect(sheet).toHaveAttribute('aria-modal', 'true')
    expect(within(sheet).getByText('Now').nextSibling).toHaveTextContent('RX DMR TS2 N0CALL → TG 91')
    expect(within(sheet).getByText('Closed')).toBeInTheDocument()
    expect(within(sheet).getByText('DEMO-REFLECTOR')).toBeInTheDocument()
    expect(within(sheet).getByTestId('theme-toggle')).toBeInTheDocument()
    // Focus starts in the sheet and Escape closes it, returning focus.
    expect(sheet.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pill).toHaveFocus()
  })

  it('closes the sheet from its backdrop but not from inside', () => {
    renderBar(open(snap()))
    fireEvent.click(screen.getByTestId('health-pill'))
    expect(within(screen.getByRole('dialog')).getByText('Idle')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('sheet-backdrop'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows a Feed pill only for a problem behind a live stream', () => {
    renderBar(open(snap({ connected: false })))
    expect(screen.getByTestId('sb-feed')).toHaveTextContent('Feed Radio not reporting')
    expect(statusBarModel({ stream: 'error', snapshot: snap() }, NOW).feedProblem).toBeUndefined()
    expect(statusBarModel({ stream: 'open', snapshot: snap(), unreadable: true }, NOW).feedProblem?.text).toBe(
      'Unreadable update',
    )
  })

  it('shows problem details on the pill as a tooltip', () => {
    renderBar(open(snap({ modem_open: true, modem_problem: 'TX timeout' })))
    expect(screen.getByTestId('sb-modem')).toHaveAttribute('title', 'TX timeout. See System → Logs for what the modem reported.')
  })
})

describe('Live pill (#187)', () => {
  const show = (feed: Feed, link: Partial<Link> = {}, lost = false) => {
    conn.feed = feed
    conn.lost = lost
    conn.link = { ...conn.link, ...link }
    return render(<StatusBar onSearch={() => {}} />)
  }

  it('is live with a dot that pulses once per heartbeat, and says how fresh it is', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const { rerender } = show(open(snap()), { beats: 3, lastEvent: NOW - 2000, lastBeat: NOW - 2000 })
    const pill = screen.getByTestId('sb-live')
    expect(pill).toHaveAccessibleName('Live connection, last update 2 seconds ago')
    expect(pill).toHaveTextContent('Live')
    expect(pill.firstElementChild).toHaveAttribute('data-state', 'live')
    const dot = pill.querySelector('.beat-dot')!
    expect(dot).toHaveAttribute('data-beat')
    // A frame that isn't a heartbeat keeps the dot (no pulse)...
    rerender(<StatusBar onSearch={() => {}} />)
    expect(pill.querySelector('.beat-dot')).toBe(dot)
    // ...a heartbeat replaces it, so its one-shot CSS pulse plays again.
    conn.link = { ...conn.link, beats: 4 }
    rerender(<StatusBar onSearch={() => {}} />)
    expect(pill.querySelector('.beat-dot')).not.toBe(dot)
    // Before the first heartbeat nothing pulses.
    conn.link = { ...conn.link, beats: 0 }
    rerender(<StatusBar onSearch={() => {}} />)
    expect(pill.querySelector('.beat-dot')).not.toHaveAttribute('data-beat')
  })

  it('goes stale, offline and reconnecting with words and icons, and announces only stale and back', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const { rerender } = show(open(snap()), { beats: 1, lastEvent: NOW - 1000 })
    const announcement = screen.getByTestId('live-announcement')
    expect(announcement).toBeEmptyDOMElement()
    const pill = screen.getByTestId('sb-live')
    const again = (link: Partial<Link>, feed: Feed = open(snap()), lost = false) => {
      conn.link = { ...conn.link, ...link }
      conn.feed = feed
      conn.lost = lost
      rerender(<StatusBar onSearch={() => {}} />)
    }
    again({ stale: true, lastEvent: NOW - 12_000 })
    expect(pill).toHaveTextContent('Stale')
    expect(pill).toHaveAccessibleName('Stale connection, last update 12 seconds ago')
    expect(pill.querySelector('.beat-dot')).toBeNull()
    expect(announcement).toHaveTextContent('Connection stale: values may be out of date')
    again({ stale: false, lastEvent: NOW })
    expect(announcement).toHaveTextContent('Connection live again')
    again({ silent: true, stale: true, lastEvent: NOW - 31_000 })
    expect(pill).toHaveTextContent('Offline')
    expect(pill).toHaveAccessibleName('Offline, last update 31 seconds ago')
    expect(announcement).toBeEmptyDOMElement()
    again({ silent: false, stale: false }, { stream: 'error', snapshot: snap() })
    expect(pill).toHaveTextContent('Reconnecting')
    again({}, { stream: 'connecting' })
    expect(pill).toHaveAccessibleName('Connecting to the hotspot')
    again({}, open(snap()), true)
    expect(pill).toHaveTextContent('Offline')
  })

  it('opens a sheet with the heartbeat details and a Retry now action', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    show(open(snap()), {
      beats: 9,
      lastEvent: NOW - 3000,
      lastBeat: NOW - 3000,
      since: NOW - 60_000,
      reconnects: 2,
      skewMs: 2500,
      version: '0.1.0',
      stale: true,
    })
    fireEvent.click(screen.getByTestId('sb-live'))
    const sheet = screen.getByRole('dialog', { name: 'Connection' })
    const row = (k: string) => within(sheet).getByText(k).nextSibling
    expect(row('State')).toHaveTextContent(/^Stale/)
    expect(row('Last heartbeat')).toHaveTextContent(/^3 seconds ago \(/)
    expect(row('Connected since')).not.toHaveTextContent('Not connected yet')
    expect(row('Reconnects')).toHaveTextContent('2')
    expect(row('Clock')).toHaveTextContent('Hotspot clock 2.5 s ahead of this device')
    expect(row('Hotspot version')).toHaveTextContent('0.1.0')
    expect(row('Heartbeat')).toHaveTextContent('Every 5 seconds')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Retry now' }))
    expect(conn.retries).toBe(1)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('has no Retry now while live, and says what it does not know yet', () => {
    show(open(snap()))
    fireEvent.click(screen.getByTestId('sb-live'))
    const sheet = screen.getByRole('dialog', { name: 'Connection' })
    expect(within(sheet).queryByRole('button', { name: 'Retry now' })).toBeNull()
    expect(within(sheet).getByText('Last heartbeat').nextSibling).toHaveTextContent('None yet')
    expect(within(sheet).getByText('Connected since').nextSibling).toHaveTextContent('Not connected yet')
    expect(within(sheet).getByText('Clock').nextSibling).toHaveTextContent('Not known yet')
    expect(within(sheet).getByText('Hotspot version').nextSibling).toHaveTextContent('Not known yet')
  })
})

describe('radio pills (#186)', () => {
  const radio = { rx_frequency_hz: 438_650_000, tx_frequency_hz: 433_650_000, duplex: true }
  const station = { dmr_id: 1234567, modem: 'serial', dmr: { color_code: 1, slots: [1, 2], networks: [] } }
  const full = () =>
    open(
      snap({
        host: 'ferro-pi5',
        radio,
        station,
        dmr_networks: { BM: { action: 'linking', state: 'logged_in', since: 't' } },
        last_heard: [{ ...active('network'), to: 'TG 313136', state: 'end' }],
      }),
    )
  const show = (feed: Feed) => {
    conn.feed = feed
    return render(
      <>
        <StatusBar onSearch={() => {}} />
        <DisplaySettingsHost />
      </>,
    )
  }
  const jsdomMatchMedia = window.matchMedia
  const setWidth = (px: number | undefined) => {
    if (px === undefined) {
      window.matchMedia = jsdomMatchMedia
      return
    }
    window.matchMedia = ((q: string) => ({
      matches: Number(/min-width: (\d+)px/.exec(q)?.[1] ?? 0) <= px,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia
  }
  afterEach(() => {
    setWidth(undefined)
    act(() => {
      resetPills()
      displaySheet.set(false)
    })
    window.localStorage.clear()
  })

  it('shows host, frequency and mode values, each with a detail sheet', () => {
    // jsdom's window is 1024 px wide: the full bar needs 1280.
    setWidth(1440)
    show(full())
    const host = screen.getByRole('button', { name: 'Hotspot ferro-pi5' })
    expect(host).toHaveTextContent('ferro-pi5')
    const freq = screen.getByRole('button', { name: 'Frequency TX 433.650 · RX 438.650 MHz' })
    expect(freq).toHaveTextContent('TX 433.650 · RX 438.650 MHz')
    expect(screen.getByTestId('sb-link-dmr')).toHaveTextContent('DMR BM · CC1 · TS2 313136')
    expect(screen.getByTestId('sb-link-ysf')).toHaveTextContent('YSF DEMO-REFLECTOR')
    expect(screen.queryByTestId('sb-more')).toBeNull()

    fireEvent.click(freq)
    const sheet = screen.getByRole('dialog', { name: 'Frequency' })
    expect(within(sheet).getByText('Your radio transmits').nextSibling).toHaveTextContent('438.650 MHz')
    fireEvent.keyDown(document, { key: 'Escape' })
    const dmrButton = screen.getByRole('button', { name: /^DMR\s*BM/ })
    expect(dmrButton).not.toHaveAttribute('aria-label')
    expect(screen.getByTestId('sb-link-dmr')).toHaveAttribute('title', 'DMR BM, colour code 1, time slot 2 talkgroup 313136')
    fireEvent.click(dmrButton)
    const dmr = screen.getByRole('dialog', { name: 'DMR' })
    expect(within(dmr).getByText('Time slot 2').nextSibling).toHaveTextContent('TG 313136')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(host)
    expect(within(screen.getByRole('dialog', { name: 'This hotspot' })).getByText('ferro-pi5')).toBeInTheDocument()
  })

  it('opens Program your radio from the frequency sheet, in its place, and focus returns to the pill (#439)', async () => {
    setWidth(1440)
    show(full())
    const freq = screen.getByRole('button', { name: 'Frequency TX 433.650 · RX 438.650 MHz' })
    freq.focus()
    fireEvent.click(freq)
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Frequency' })).getByRole('button', { name: 'Program your radio' }))
    const sheet = await screen.findByRole('dialog', { name: 'Program your radio' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(within(sheet).getByText('Your radio receives').nextSibling).toHaveTextContent('433.650 MHz')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(freq).toHaveFocus()
    // Only the frequency's sheet offers it.
    fireEvent.click(screen.getByRole('button', { name: 'Hotspot ferro-pi5' }))
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Program your radio' })).toBeNull()
  })

  it('leaves pills out that it has nothing for', () => {
    show(open(snap({ modes: { DMR: { enabled: true }, YSF: { enabled: false } } })))
    expect(screen.queryByTestId('sb-host')).toBeNull()
    expect(screen.queryByTestId('sb-freq')).toBeNull()
    expect(screen.queryByTestId('sb-link-ysf')).toBeNull()
    expect(screen.getByTestId('sb-link-dmr')).toBeInTheDocument()
  })

  it('turns pills off per browser in the display settings, from the bar and from a pill sheet', () => {
    show(full())
    fireEvent.click(screen.getByRole('button', { name: 'Customise status bar' }))
    const prefs = screen.getByRole('dialog', { name: 'Display settings' })
    fireEvent.click(within(prefs).getByRole('checkbox', { name: 'Frequency' }))
    fireEvent.click(within(prefs).getByRole('checkbox', { name: 'Live connection' }))
    fireEvent.click(within(prefs).getByRole('checkbox', { name: 'Modem' }))
    expect(screen.queryByTestId('sb-freq')).toBeNull()
    expect(screen.queryByTestId('sb-live')).toBeNull()
    expect(screen.queryByTestId('sb-modem')).toBeNull()
    expect(window.localStorage.getItem(STATUS_BAR_KEY)).toBe('["live","freq","modem"]')
    fireEvent.click(within(prefs).getByRole('button', { name: 'Reset to defaults' }))
    expect(screen.getByTestId('sb-freq')).toBeInTheDocument()
    expect(window.localStorage.getItem(STATUS_BAR_KEY)).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()

    // A pill's sheet leads to the same place, and closes first.
    fireEvent.click(screen.getByTestId('sb-host'))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Customise status bar' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hotspot name' }))
    expect(screen.queryByTestId('sb-host')).toBeNull()
  })

  it('folds what a phone cannot show into +N on the health pill, whose sheet lists it', () => {
    setWidth(360)
    show(full())
    expect(screen.getByTestId('sb-host')).toBeInTheDocument()
    // Frequency, modem, DMR and YSF.
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+4')
    const pill = screen.getByTestId('health-pill')
    expect(pill).toHaveTextContent(/, 4 more/)
    fireEvent.click(pill)
    const sheet = screen.getByRole('dialog', { name: 'Hotspot status' })
    expect(within(sheet).getByText('Hotspot').nextSibling).toHaveTextContent('ferro-pi5')
    expect(within(sheet).getByText('Frequency').nextSibling).toHaveTextContent('TX 433.650 · RX 438.650 MHz')
    expect(within(sheet).getByText('DMR').nextSibling).toHaveTextContent('CC1 · TS2 313136')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Customise status bar' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'YSF (room)' }))
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+3')
  })

  it('gives a phone\'s bar to Now while a call is on air, folding the host pill', () => {
    setWidth(360)
    show(
      open(
        snap({
          host: 'ferro-pi5',
          radio,
          station,
          last_heard: [active('rf')],
        }),
      ),
    )
    expect(screen.queryByTestId('sb-host')).toBeNull()
    expect(screen.getByTestId('now')).toHaveAttribute('data-active', 'RX')
    // Host, frequency, modem, DMR and YSF.
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+5')
  })

  it('folds the host pill on the tablet bar too while a call is on air (#269)', () => {
    setWidth(800)
    show(open(snap({ host: 'ferro-pi5', radio, station, last_heard: [active('rf')] })))
    expect(screen.queryByTestId('sb-host')).toBeNull()
    expect(screen.getByRole('banner')).toHaveAttribute('data-on-air')
    // A healthy pill can show just its tick: the words are still its name.
    expect(screen.getByTestId('health-pill')).toHaveAccessibleName(/^Status: Healthy, 4 more$/)
    // Host, modem, DMR and YSF.
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+4')
  })

  it('renders both frequency forms on the full bar while on air, for the CSS to pick by width', () => {
    setWidth(1440)
    const { container } = show(open(snap({ host: 'ferro-pi5', radio, station, last_heard: [active('rf')] })))
    expect(screen.getByTestId('sb-host')).toBeInTheDocument()
    expect(container.querySelector('.sb-freq-long')).toHaveTextContent('TX 433.650 · RX 438.650 MHz')
    expect(container.querySelector('.sb-freq-short')).toHaveTextContent('433.650 ↔ 438.650')
  })

  it('is not on air when idle, with one frequency form', () => {
    setWidth(1440)
    const { container } = show(full())
    expect(screen.getByRole('banner')).not.toHaveAttribute('data-on-air')
    expect(container.querySelector('.sb-freq-short')).toBeNull()
  })

  it('folds less on a tablet', () => {
    setWidth(800)
    show(full())
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+3')
    expect(screen.getByTestId('sb-freq')).toHaveTextContent('433.650 ↔ 438.650')
  })

  it('keeps the tablet bar on a desktop narrower than 1280 px, where the sidebar takes room', () => {
    setWidth(1100)
    show(full())
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+3')
    expect(barClass('desktop', false)).toBe('tablet')
    expect(barClass('phone', false)).toBe('phone')
    expect(barClass('desktop', true)).toBe('desktop')
  })

  it('follows the window across the full-bar width', () => {
    let matches = false
    const listeners = new Set<() => void>()
    window.matchMedia = ((q: string) => ({
      matches: q === '(min-width: 1280px)' ? matches : true,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    })) as unknown as typeof window.matchMedia
    const { unmount } = show(full())
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+3')
    matches = true
    act(() => listeners.forEach((fn) => fn()))
    expect(screen.queryByTestId('sb-more')).toBeNull()
    unmount()
    expect(listeners.size).toBe(0)
  })

  it('folds the last pills into +N when they would push Search out of the full bar (#324)', async () => {
    setWidth(1440)
    // jsdom has no layout: the bar is 40 px too narrow while DMR and YSF
    // both show, and fits with one of them folded.
    const shownPills = (bar: HTMLElement) =>
      [...bar.querySelectorAll('[data-testid^="sb-link-"]')].filter((p) => !p.closest('[data-fold]')).length
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 960 + 20 * shownPills(this) : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 990 : 0
    })
    try {
      show(full())
      const bar = screen.getByRole('banner')
      expect(bar).not.toHaveAttribute('data-folded')
      // Measured in the next animation frame, not in React's commit.
      await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
      expect(bar).toHaveAttribute('data-folded')
      // YSF, the last pill, folds first; DMR stays.
      expect(screen.getByRole('button', { name: /^YSF/, hidden: true })).toHaveAttribute('data-fold')
      expect(screen.getByRole('button', { name: /^DMR/ })).not.toHaveAttribute('data-fold')
      expect(screen.getByTestId('health-pill')).toHaveAccessibleName('Status: Healthy, 1 more')
      fireEvent.click(screen.getByTestId('health-pill'))
      const sheet = screen.getByRole('dialog', { name: 'Hotspot status' })
      expect(within(sheet).getByText('YSF').nextSibling).toHaveTextContent('DEMO-REFLECTOR')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('folds the modem pill and the frequency too when the bar is narrower still (#324)', async () => {
    setWidth(1440)
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 2000 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('status-bar') ? 990 : 0
    })
    try {
      show(full())
      await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())))
      expect(screen.getByTestId('sb-modem')).toHaveAttribute('data-fold')
      expect(screen.getByTestId('sb-freq')).toHaveAttribute('data-fold')
      expect(screen.getByTestId('sb-host')).not.toHaveAttribute('data-fold')
      // Frequency, modem, DMR and YSF.
      expect(screen.getByTestId('sb-more')).toHaveTextContent('+4')
    } finally {
      vi.restoreAllMocks()
    }
  })
})

describe('foldOrder (#324)', () => {
  it('folds the bar\'s own pills, the last first, never Live or the host', () => {
    const all = ['live', 'host', 'freq', 'modem', 'dmr', 'ysf'] as const
    expect(foldOrder(all, 'desktop')).toEqual(['ysf', 'dmr', 'modem', 'freq'])
    expect(foldOrder(all, 'tablet')).toEqual(['freq'])
    expect(foldOrder(all, 'phone')).toEqual([])
  })
})
