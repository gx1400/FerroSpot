// The lost-contact banner and the shared connection behind it (#111).
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { BACK_TEXT, LOST_TEXT, LOST_TITLE } from './ConnectionBanner.tsx'
import { feedSource, GRACE_MS } from './connection.ts'
import { isReachable, reportContact, subscribeContact } from './contact.ts'
import { navigate } from './location.ts'

class FakeEventSource {
  static all: FakeEventSource[] = []
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  readyState = 0
  closed = false
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.all.push(this)
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.closed = true
    this.readyState = 2
  }
  emit(type: string, data?: unknown) {
    if (type === 'open') this.readyState = 1
    const ev =
      data === undefined ? new Event(type) : new MessageEvent(type, { data: JSON.stringify(data) })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
  /** The network dropped; the browser keeps retrying by itself. */
  drop() {
    this.readyState = 0
    this.emit('error')
  }
  /** An error reply: the browser gives up, our own reconnect takes over. */
  fail() {
    this.readyState = 2
    this.emit('error')
  }
}

const es = () => {
  const last = FakeEventSource.all[FakeEventSource.all.length - 1]
  if (!last) throw new Error('no EventSource')
  return last
}

const SNAPSHOT = { connected: true, mode: 'DMR', services: {}, last_heard: [] }

/** What the API does: answer, fail like a dead network, or 502 from a proxy. */
let health: 'ok' | 'offline' | 'gateway' = 'ok'
const apiFetch = (path: string): Promise<Response> => {
  if (health === 'offline') return Promise.reject(new TypeError('Failed to fetch'))
  if (health === 'gateway') return Promise.resolve(new Response('bad gateway', { status: 502 }))
  const body =
    path === '/api/v1/health' ? { status: 'ok', version: '0.1.0' } : { present: true, valid: true }
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
}
const fetchMock = vi.fn(apiFetch)
const healthCalls = () => fetchMock.mock.calls.filter(([p]) => p === '/api/v1/health').length

const banner = () => screen.queryByTestId('connection-banner')
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  FakeEventSource.all = []
  health = 'ok'
  fetchMock.mockClear()
  fetchMock.mockImplementation(apiFetch)
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', fetchMock)
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('lost-contact banner', () => {
  it('appears after the grace period with plain words and a next step', async () => {
    render(<App />)
    es().emit('open')
    es().emit('snapshot', { status: SNAPSHOT })
    es().drop()
    await advance(GRACE_MS - 1)
    expect(banner()).toBeNull()
    await advance(1)
    const alert = screen.getByRole('alert')
    expect(alert).toBe(banner())
    expect(alert).toHaveTextContent(`${LOST_TITLE} ${LOST_TEXT}`)
    expect(LOST_TEXT).toMatch(/\. Check /)
    expect(within(alert).getByRole('button', { name: 'Try now' })).toBeInTheDocument()
    // Right under the status bar, above the page content (docs/ux.md).
    const header = screen.getByRole('banner')
    expect(alert.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    const main = screen.getByRole('main')
    expect(alert.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The status bar's connection pill says the same.
    expect(screen.getByTestId('sb-live')).toHaveTextContent('Offline')
  })

  it('marks the live cards as not live while it shows', async () => {
    render(<App />)
    es().emit('snapshot', { status: SNAPSHOT })
    expect(screen.queryAllByText('Not live: last known values')).toHaveLength(0)
    es().drop()
    await advance(GRACE_MS)
    for (const name of ['Now', 'Activity', 'Radio', 'Networks', 'Services']) {
      const card = screen.getByRole('region', { name })
      expect(card).toHaveClass('stale')
      expect(within(card).getByTestId('not-live')).toHaveTextContent('Not live: last known values')
    }
    expect(screen.getByTestId('system')).not.toHaveClass('stale')
  })

  it('marks nothing as not live before any values arrived', async () => {
    render(<App />)
    es().drop()
    await advance(GRACE_MS)
    expect(banner()).not.toBeNull()
    expect(screen.queryAllByText('Not live: last known values')).toHaveLength(0)
  })

  it('does not flash for a blip shorter than the grace period', async () => {
    render(<App />)
    es().emit('open')
    es().drop()
    await advance(GRACE_MS - 500)
    es().emit('open')
    await advance(GRACE_MS * 2)
    expect(banner()).toBeNull()
  })

  it('goes away by itself when the feed is back, and says so to screen readers', async () => {
    render(<App />)
    es().emit('open')
    es().drop()
    await advance(GRACE_MS)
    expect(banner()).not.toBeNull()
    expect(screen.getByTestId('connection-status')).toHaveTextContent('')
    es().emit('open')
    expect(banner()).toBeNull()
    expect(screen.getByTestId('connection-status')).toHaveTextContent(BACK_TEXT)
    expect(screen.queryAllByText('Not live: last known values')).toHaveLength(0)
    // Lost again: the old announcement is cleared so the next one is heard.
    es().drop()
    await advance(GRACE_MS)
    expect(screen.getByTestId('connection-status')).toHaveTextContent('')
  })

  it('reconnects with backoff after the browser gives up, then clears', async () => {
    render(<App />)
    es().emit('open')
    es().fail()
    await advance(GRACE_MS)
    expect(banner()).not.toBeNull()
    expect(FakeEventSource.all.length).toBeGreaterThanOrEqual(2)
    const before = FakeEventSource.all.length
    es().fail()
    await advance(2000)
    expect(FakeEventSource.all).toHaveLength(before + 1)
    es().emit('open')
    expect(banner()).toBeNull()
  })

  it('Try now reconnects at once', async () => {
    render(<App />)
    es().emit('open')
    es().fail()
    await advance(GRACE_MS)
    es().fail()
    const before = FakeEventSource.all.length
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }))
    expect(FakeEventSource.all).toHaveLength(before + 1)
  })

  it('Try now keeps the banner while the hotspot is still down', async () => {
    render(<App />)
    es().emit('open')
    es().fail()
    await advance(GRACE_MS)
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }))
    expect(screen.getByTestId('connection-status')).not.toHaveTextContent(BACK_TEXT)
    expect(banner()).not.toBeNull()
  })

  it('after Try now, the stream opening clears the banner and announces it once', async () => {
    render(<App />)
    es().emit('open')
    es().fail()
    await advance(GRACE_MS)
    const status = screen.getByTestId('connection-status')
    const seen: string[] = []
    const observer = new MutationObserver(() => seen.push(status.textContent ?? ''))
    observer.observe(status, { childList: true, characterData: true, subtree: true })
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }))
    await advance(GRACE_MS * 2) // still down: the banner stays, nothing announced
    expect(banner()).not.toBeNull()
    es().emit('open')
    await advance(GRACE_MS * 2)
    observer.disconnect()
    expect(banner()).toBeNull()
    expect(status).toHaveTextContent(BACK_TEXT)
    expect(seen.filter((t) => t === BACK_TEXT)).toHaveLength(1)
  })

  it('Try now on a page with no API requests keeps the banner until the feed opens', async () => {
    window.history.replaceState(null, '', '/activity')
    render(<App />)
    es().emit('open')
    es().drop()
    await advance(GRACE_MS)
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }))
    await advance(GRACE_MS * 2)
    expect(banner()).not.toBeNull()
    expect(screen.getByTestId('connection-status')).not.toHaveTextContent(BACK_TEXT)
    es().emit('snapshot', { status: SNAPSHOT })
    expect(banner()).toBeNull()
    expect(screen.getByTestId('connection-status')).toHaveTextContent(BACK_TEXT)
  })

  it('shows on every page, including the kiosk view, with one shared stream', async () => {
    render(<App />)
    expect(FakeEventSource.all).toHaveLength(1)
    act(() => navigate('/activity'))
    act(() => navigate('/simple'))
    expect(FakeEventSource.all).toHaveLength(1)
    es().emit('open')
    es().drop()
    await advance(GRACE_MS)
    expect(screen.getByRole('alert')).toHaveTextContent(LOST_TITLE)
    expect(screen.queryByRole('banner')).toBeNull() // no site header in kiosk view
  })

  it('closes the shared stream and starts fresh after the app unmounts', async () => {
    const { unmount } = render(<App />)
    const first = es()
    first.emit('open')
    first.drop()
    await advance(GRACE_MS)
    unmount()
    expect(first.closed).toBe(true)
    render(<App />)
    expect(es()).not.toBe(first)
    expect(banner()).toBeNull()
    expect(within(screen.getByTestId('feed')).getByText('Connecting')).toBeInTheDocument()
  })
})

describe('heartbeat watchdog (#187)', () => {
  const BEAT = { interval_ms: 5000, server_ms: 0, version: '0.1.0' }
  const pill = () => screen.getByTestId('sb-live')
  const beat = () => es().emit('heartbeat', { ...BEAT, server_ms: Date.now() + 3000 })

  it('stays live while heartbeats arrive, with the details in its sheet', async () => {
    render(<App />)
    es().emit('open')
    es().emit('snapshot', { status: SNAPSHOT })
    for (let i = 0; i < 4; i++) {
      await advance(5000)
      beat()
    }
    expect(pill()).toHaveTextContent('Live')
    expect(pill().querySelector('.beat-dot')).toHaveAttribute('data-beat')
    fireEvent.click(pill())
    const sheet = screen.getByRole('dialog', { name: 'Connection' })
    expect(within(sheet).getByText('Hotspot version').nextSibling).toHaveTextContent('0.1.0')
    expect(within(sheet).getByText('Clock').nextSibling).toHaveTextContent(
      'Hotspot clock 3.0 s ahead of this device',
    )
    expect(within(sheet).getByText('Reconnects').nextSibling).toHaveTextContent('0')
  })

  it('goes stale after two intervals, marks the cards, and recovers on the next event', async () => {
    render(<App />)
    es().emit('open')
    es().emit('snapshot', { status: SNAPSHOT })
    await advance(9_999)
    expect(pill()).toHaveTextContent('Live')
    await advance(1)
    expect(pill()).toHaveTextContent('Stale')
    expect(screen.getAllByText('Not live: last known values').length).toBeGreaterThan(0)
    expect(banner()).toBeNull()
    beat()
    expect(pill()).toHaveTextContent('Live')
    expect(screen.queryAllByText('Not live: last known values')).toHaveLength(0)
  })

  it('takes the interval from the heartbeat, within bounds', async () => {
    render(<App />)
    es().emit('open')
    es().emit('heartbeat', { ...BEAT, interval_ms: 60_000 })
    // Capped at 15 s: stale after 30 s, not after two minutes.
    await advance(29_999)
    expect(pill()).toHaveTextContent('Live')
    await advance(1)
    expect(pill()).toHaveTextContent('Offline')
    // An unreadable heartbeat still shows the stream is alive.
    es().emit('open')
    es().emit('heartbeat', { interval_ms: 'soon' })
    expect(pill()).toHaveTextContent('Live')
  })

  it('goes offline after 30 s of silence and reopens the stream, until an event arrives', async () => {
    render(<App />)
    const first = es()
    first.emit('open')
    first.emit('snapshot', { status: SNAPSHOT })
    await advance(30_000)
    expect(pill()).toHaveTextContent('Offline')
    // The browser never noticed: we closed it and reconnect with backoff.
    expect(first.closed).toBe(true)
    await advance(GRACE_MS)
    expect(banner()).not.toBeNull()
    await advance(1000)
    const second = es()
    expect(second).not.toBe(first)
    // Opening alone isn't proof the hotspot sends again.
    second.emit('open')
    expect(pill()).toHaveTextContent('Offline')
    second.emit('heartbeat', BEAT)
    expect(pill()).toHaveTextContent('Live')
    await advance(GRACE_MS)
    expect(banner()).toBeNull()
    fireEvent.click(pill())
    expect(
      within(screen.getByRole('dialog')).getByText('Reconnects').nextSibling,
    ).toHaveTextContent('1')
  })

  it('Retry now reopens a silent stream at once', async () => {
    render(<App />)
    es().emit('open')
    es().emit('snapshot', { status: SNAPSHOT })
    await advance(30_000)
    const stalled = FakeEventSource.all.length
    // Pretend our reconnect got as far as an open, silent stream.
    await advance(1000)
    es().emit('open')
    fireEvent.click(pill())
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Connection' })).getByRole('button', {
        name: 'Retry now',
      }),
    )
    expect(FakeEventSource.all.length).toBe(stalled + 2)
  })
})

describe('API contact', () => {
  it('shows the banner when requests cannot reach the Pi, and probes with backoff', async () => {
    health = 'offline'
    render(<App />)
    es().emit('open')
    await advance(0)
    expect(isReachable()).toBe(false)
    await advance(GRACE_MS)
    expect(banner()).not.toBeNull()
    const n = healthCalls()
    await advance(1000) // first probe after 1 s (GRACE_MS covered it already)
    await advance(2000)
    expect(healthCalls()).toBeGreaterThan(n)
    health = 'ok'
    await advance(15_000)
    expect(isReachable()).toBe(true)
    expect(banner()).toBeNull()
    const settled = healthCalls()
    await advance(5_000)
    expect(healthCalls()).toBe(settled) // probing stopped (30 s refresh not reached)
  })

  it('treats a gateway error as no contact, other errors as contact', async () => {
    health = 'gateway'
    render(<App />)
    await advance(0)
    expect(isReachable()).toBe(false)
    health = 'ok'
    await advance(1000)
    expect(isReachable()).toBe(true)
  })

  it('a live-feed frame counts as contact', async () => {
    health = 'offline'
    render(<App />)
    await advance(0)
    expect(isReachable()).toBe(false)
    es().emit('snapshot', { status: SNAPSHOT })
    expect(isReachable()).toBe(true)
  })

  it('Try now probes the API at once', async () => {
    health = 'offline'
    render(<App />)
    es().emit('open')
    await advance(GRACE_MS)
    await advance(0)
    const n = healthCalls()
    health = 'ok'
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }))
    await advance(0)
    expect(healthCalls()).toBe(n + 1)
    expect(banner()).toBeNull()
  })

  it('stops probing once the app unmounts, even with a probe in flight', async () => {
    health = 'offline'
    let release: (() => void) | undefined
    fetchMock.mockImplementation((path: string) => {
      if (path !== '/api/v1/health') return Promise.reject(new TypeError('Failed to fetch'))
      return new Promise((_, reject) => {
        release = () => reject(new TypeError('Failed to fetch'))
      })
    })
    const { unmount } = render(<App />)
    await act(async () => release?.()) // first request fails: contact lost
    await advance(1000) // the first probe is now in flight
    const n = healthCalls()
    await advance(GRACE_MS)
    // Try now while a probe is in flight starts no second one.
    fireEvent.click(screen.getByRole('button', { name: 'Try now' }))
    await advance(0)
    expect(healthCalls()).toBe(n)
    unmount()
    await act(async () => release?.())
    await advance(60_000)
    expect(healthCalls()).toBe(n)
    // The late failure was still reported; the next mount starts from "reachable".
    expect(isReachable()).toBe(false)
    render(<App />)
    expect(isReachable()).toBe(true)
  })
})

describe('contact store', () => {
  it('notifies only on a change', () => {
    reportContact(true)
    const fn = vi.fn()
    const stop = subscribeContact(fn)
    reportContact(true)
    expect(fn).not.toHaveBeenCalled()
    reportContact(false)
    reportContact(false)
    expect(fn).toHaveBeenCalledOnce()
    reportContact(true)
    expect(fn).toHaveBeenCalledTimes(2)
    stop()
    reportContact(false)
    expect(fn).toHaveBeenCalledTimes(2)
    reportContact(true)
  })
})

describe('typed stream extras (#146)', () => {
  const CALL = {
    mode: 'DMR',
    source: 'rf',
    slot: 2,
    from: 'N0CALL',
    to: 'TG 91',
    started: '2026-12-19T10:00:00Z',
    duration_s: 3,
    state: 'end',
  }

  it('keeps the history, and shows pushed health and config status without polling', async () => {
    render(<App />)
    es().emit('open')
    await advance(0)
    const asked = fetchMock.mock.calls.length
    es().emit('snapshot', {
      status: SNAPSHOT,
      history: { calls: [CALL] },
      health: { status: 'ok', version: '9.9.9', broker_connected: true },
      config: { present: true, valid: false, error: 'Pushed: the config has a mistake.' },
    })
    expect(feedSource.get().history).toEqual([CALL])
    await advance(0)
    expect(screen.getAllByText(/Pushed: the config has a mistake/).length).toBeGreaterThan(0)
    // A later status keeps the history it doesn't carry.
    es().emit('snapshot', { status: { ...SNAPSHOT, mode: 'YSF' } })
    expect(feedSource.get().history).toEqual([CALL])
    // Health and config status aren't polled: no request for them in the
    // next minutes (the services' run state still is, every 3 s).
    const polled = () =>
      fetchMock.mock.calls.filter(([p]) => p === '/api/v1/health' || p === '/api/v1/config/status')
        .length
    const before = polled()
    await advance(120_000)
    expect(polled()).toBe(before)
    expect(fetchMock.mock.calls.length).toBeGreaterThan(asked)
  })

  it('refreshes the run state when an apply finishes', async () => {
    render(<App />)
    es().emit('snapshot', { status: SNAPSHOT })
    await advance(0)
    const services = () => fetchMock.mock.calls.filter(([p]) => p === '/api/v1/services').length
    const before = services()
    es().emit('apply', { applied: true, restarted: ['dmrgateway'] })
    await advance(0)
    expect(services()).toBe(before + 1)
  })
})
