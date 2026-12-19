// Status bar (docs/ux.md, "Status bar"): derivation from the feed, and the bar itself.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Link } from './connection.ts'
import type { Call, Feed, Snapshot } from './feed.ts'
import StatusBar from './StatusBar.tsx'
import { linkPills, modeKey, nowSlot, statusBarModel } from './statusBar.ts'
import { resetPillCache, STATUS_BAR_KEY } from './statusBarPrefs.ts'

// The shared connection (connection.ts) is replaced by a fixed feed.
const conn = vi.hoisted(() => ({
  feed: { stream: 'connecting' } as Feed,
  lost: false,
  link: { beats: 0, intervalMs: 5000, reconnects: 0, stale: false, silent: false } as Link,
  retries: 0,
}))
vi.mock('./connection.ts', () => ({
  useStatusFeed: () => conn.feed,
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
    expect(m.modem).toEqual({ tone: 'error', text: 'Closed', detail: 'No reply' })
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
    expect(statusBarModel(open(snap({ connected: false })), NOW).connection.text).toBe('Broker unreachable')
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
    expect(screen.getByTestId('sb-modem')).toHaveTextContent('ModemOpen')
    expect(screen.getByTestId('sb-link-ysf')).toHaveTextContent('YSFDEMO-REFLECTOR')
    expect(screen.getByTestId('sb-link-dmr')).toHaveTextContent('DMRGateway up')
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
    fireEvent.click(screen.getByRole('button', { name: 'Search (Ctrl+K)' }))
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
    expect(screen.getByTestId('sb-feed')).toHaveTextContent('FeedBroker unreachable')
    expect(statusBarModel({ stream: 'error', snapshot: snap() }, NOW).feedProblem).toBeUndefined()
    expect(statusBarModel({ stream: 'open', snapshot: snap(), unreadable: true }, NOW).feedProblem?.text).toBe(
      'Unreadable update',
    )
  })

  it('shows problem details on the pill as a tooltip', () => {
    renderBar(open(snap({ modem_open: true, modem_problem: 'TX timeout' })))
    expect(screen.getByTestId('sb-modem')).toHaveAttribute('title', 'TX timeout')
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
  const radio = { rx_frequency_hz: 438_650_000, tx_frequency_hz: 433_650_000, duplex: true, dmr_color_code: 1 }
  const full = () =>
    open(
      snap({
        host: 'ferro-pi5',
        radio,
        dmr_networks: { BM: { action: 'linking', state: 'logged_in', since: 't' } },
        last_heard: [{ ...active('network'), to: 'TG 313136', state: 'end' }],
      }),
    )
  const show = (feed: Feed) => {
    conn.feed = feed
    return render(<StatusBar onSearch={() => {}} />)
  }
  const setWidth = (px: number | undefined) => {
    if (px === undefined) {
      // @ts-expect-error jsdom has no matchMedia; tests add and remove it.
      delete window.matchMedia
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
    window.localStorage.clear()
    resetPillCache()
  })

  it('shows host, frequency and mode values, each with a detail sheet', () => {
    show(full())
    const host = screen.getByRole('button', { name: 'Hotspot ferro-pi5' })
    expect(host).toHaveTextContent('ferro-pi5')
    const freq = screen.getByRole('button', { name: 'Transmit 433.650 MHz, receive 438.650 MHz' })
    expect(freq).toHaveTextContent('TX 433.650 · RX 438.650 MHz')
    expect(screen.getByTestId('sb-link-dmr')).toHaveTextContent('DMRBM· CC1· TS2 313136')
    expect(screen.getByTestId('sb-link-ysf')).toHaveTextContent('YSFDEMO-REFLECTOR')
    expect(screen.queryByTestId('sb-more')).toBeNull()

    fireEvent.click(freq)
    const sheet = screen.getByRole('dialog', { name: 'Frequency' })
    expect(within(sheet).getByText('Your radio transmits').nextSibling).toHaveTextContent('438.650 MHz')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: /^DMR BM, colour code 1/ }))
    const dmr = screen.getByRole('dialog', { name: 'DMR' })
    expect(within(dmr).getByText('Time slot 2').nextSibling).toHaveTextContent('TG 313136')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(host)
    expect(within(screen.getByRole('dialog', { name: 'This hotspot' })).getByText('ferro-pi5')).toBeInTheDocument()
  })

  it('leaves pills out that it has nothing for', () => {
    show(open(snap({ modes: { DMR: { enabled: true }, YSF: { enabled: false } } })))
    expect(screen.queryByTestId('sb-host')).toBeNull()
    expect(screen.queryByTestId('sb-freq')).toBeNull()
    expect(screen.queryByTestId('sb-link-ysf')).toBeNull()
    expect(screen.getByTestId('sb-link-dmr')).toBeInTheDocument()
  })

  it('turns pills off per browser and back on, from the bar and from a pill sheet', () => {
    show(full())
    fireEvent.click(screen.getByRole('button', { name: 'Customise status bar' }))
    const prefs = screen.getByRole('dialog', { name: 'Customise status bar' })
    const showAll = within(prefs).getByRole('button', { name: 'Show all' })
    expect(showAll).toBeDisabled()
    fireEvent.click(within(prefs).getByRole('checkbox', { name: 'Frequency' }))
    fireEvent.click(within(prefs).getByRole('checkbox', { name: 'Live connection' }))
    fireEvent.click(within(prefs).getByRole('checkbox', { name: 'Modem' }))
    expect(screen.queryByTestId('sb-freq')).toBeNull()
    expect(screen.queryByTestId('sb-live')).toBeNull()
    expect(screen.queryByTestId('sb-modem')).toBeNull()
    expect(window.localStorage.getItem(STATUS_BAR_KEY)).toBe('["live","freq","modem"]')
    fireEvent.click(showAll)
    expect(screen.getByTestId('sb-freq')).toBeInTheDocument()
    expect(window.localStorage.getItem(STATUS_BAR_KEY)).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })

    // A pill's sheet leads to the same place.
    fireEvent.click(screen.getByTestId('sb-host'))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Customise status bar' }))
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

  it('folds less on a tablet', () => {
    setWidth(800)
    show(full())
    expect(screen.getByTestId('sb-more')).toHaveTextContent('+3')
  })
})
