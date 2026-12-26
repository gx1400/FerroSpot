import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import { resetAuth } from './auth/session.ts'
import { REDIRECTED_KEY } from './setup/redirect.ts'
import type { Snapshot } from './feed.ts'
import {
  configStatus,
  feedStatus,
  healthStatus,
  modemStatus,
  modeStatus,
  summaryStatus,
} from './status.ts'

/** Minimal EventSource stand-in (jsdom has none); tests push events by hand. */
class FakeEventSource {
  static last: FakeEventSource | undefined
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  closed = false
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.closed = true
  }
  emit(type: string, data?: unknown) {
    const ev =
      data === undefined ? new Event(type) : new MessageEvent(type, { data: JSON.stringify(data) })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
}

const SNAPSHOT: Snapshot = {
  connected: true,
  mode: 'DMR',
  modem_open: true,
  ysf_link: 'FCS00290',
  services: { 'mmdvm-host': new Date().toISOString() },
  last_heard: [
    {
      mode: 'DMR',
      source: 'rf',
      slot: 2,
      from: 'N0CALL',
      from_id: 1234567,
      to: 'TG 91',
      started: new Date().toISOString(),
      state: 'start',
    },
    {
      mode: 'YSF',
      source: 'network',
      from: 'N1CALL',
      to: 'FCS00290',
      started: '2026-12-16T16:40:00.000Z',
      duration_s: 6.9,
      ber_pct: 0.1,
      loss_pct: 0.4,
      state: 'lost',
    },
  ],
}

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  // Signed in: the Configuration row is for signed-in users (decision 53).
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  // These tests stay on the dashboard of an invalid config: this tab was
  // sent to setup before (#127, setup/entry.test.tsx).
  sessionStorage.setItem(REDIRECTED_KEY, '1')
})

function mockFetch(routes: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) => {
      const body = routes[path]
      return Promise.resolve(
        body === undefined
          ? new Response('not found', { status: 404 })
          : new Response(JSON.stringify(body), { status: 200 }),
      )
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  FakeEventSource.last = undefined
  vi.useRealTimers()
})

describe('App', () => {
  it('shows health and config status from the stream, without asking REST (#234)', async () => {
    mockFetch({})
    render(<App />)
    FakeEventSource.last?.emit('snapshot', {
      status: SNAPSHOT,
      health: { status: 'ok', version: '0.2.0', broker_connected: true },
      config: { present: true, valid: true },
    })
    const health = screen.getByTestId('health')
    expect(await within(health).findByText('Online')).toBeInTheDocument()
    expect(within(health).getByText('Version 0.2.0')).toBeInTheDocument()
    expect(within(screen.getByTestId('config')).getByText('Valid')).toBeInTheDocument()
    const rest = vi
      .mocked(fetch)
      .mock.calls.filter(([p]) => p === '/api/v1/health' || p === '/api/v1/config/status')
    expect(rest).toHaveLength(0)
  })

  it('shows backend health and config status over REST when the stream fails', async () => {
    mockFetch({
      '/api/v1/health': { status: 'ok', version: '0.1.0' },
      '/api/v1/config/status': { present: true, valid: true },
    })
    render(<App />)
    FakeEventSource.last?.emit('error')
    const health = screen.getByTestId('health')
    expect(await within(health).findByText('Online')).toBeInTheDocument()
    expect(within(health).getByText('Version 0.1.0')).toBeInTheDocument()
    const config = screen.getByTestId('config')
    expect(await within(config).findByText('Valid')).toBeInTheDocument()
    expect(config.querySelector('.badge')).toHaveAttribute('data-tone', 'ok')
  })

  it('shows a viewer no Configuration row, and never asks for it', async () => {
    resetAuth({ status: 'viewer' })
    mockFetch({ '/api/v1/health': { status: 'ok', version: '0.1.0' } })
    render(<App />)
    // A viewer's snapshot has no `config` (decision 53, `auth/viewer.rs`).
    FakeEventSource.last?.emit('snapshot', {
      status: SNAPSHOT,
      health: { status: 'ok', version: '0.1.0', broker_connected: true },
    })
    const health = screen.getByTestId('health')
    expect(await within(health).findByText('Online')).toBeInTheDocument()
    expect(screen.queryByTestId('config')).toBeNull()
    const asked = vi.mocked(fetch).mock.calls.map((c) => String(c[0]))
    expect(asked).not.toContain('/api/v1/config/status')
    // The header offers a sign-in, back to this page; nobody to sign out.
    expect(screen.getByTestId('sign-in')).toHaveAttribute('href', '/login')
    expect(screen.queryByTestId('sign-out')).toBeNull()
  })

  it('reports an unreachable backend as an error', async () => {
    mockFetch({})
    render(<App />)
    FakeEventSource.last?.emit('error')
    const health = screen.getByTestId('health')
    expect(await within(health).findByText('Unreachable')).toBeInTheDocument()
    // In plain words (#339): no path or status code on the page.
    expect(within(health).getByText(/doesn't offer this yet/)).toBeInTheDocument()
    expect(health.querySelector('.badge')).toHaveAttribute('data-tone', 'error')
  })
})

describe('live feed', () => {
  it('renders the snapshot: status rows, services and last heard', () => {
    mockFetch({})
    render(<App />)
    const es = FakeEventSource.last
    expect(es?.url).toBe('/api/v1/stream')
    expect(within(screen.getByTestId('feed')).getByText('Connecting')).toBeInTheDocument()

    es?.emit('snapshot', { status: SNAPSHOT })
    expect(within(screen.getByTestId('feed')).getByText('Live')).toBeInTheDocument()
    expect(within(screen.getByTestId('modem')).getByText('Open')).toBeInTheDocument()
    expect(within(screen.getByTestId('mode')).getByText('DMR')).toBeInTheDocument()
    expect(
      within(screen.getByTestId('ysf-link')).getByText('Linked to FCS00290'),
    ).toBeInTheDocument()
    expect(
      within(screen.getByTestId('service-mmdvm-host')).getByText('Reporting'),
    ).toBeInTheDocument()
    expect(
      within(screen.getByTestId('service-ysf-gateway')).getByText('No messages yet'),
    ).toBeInTheDocument()

    const rows = within(screen.getByTestId('last-heard')).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveAttribute('data-active', 'true')
    expect(within(rows[0]!).getByText('N0CALL')).toBeInTheDocument()
    expect(within(rows[0]!).getByText('DMR TS2')).toBeInTheDocument()
    expect(within(rows[0]!).getByText(/On air/)).toBeInTheDocument()
    expect(within(rows[0]!).getByRole('button')).toHaveAccessibleName(/^[\d:]+ N0CALL\s*(ID \d+)?\s*DMR TS2 to\s*TG 91 RF On air\s*\d/)
    expect(within(rows[1]!).getByTitle('Network')).toHaveTextContent('Network')
    expect(within(rows[1]!).getByText('6.9 s')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('Lost')).toBeInTheDocument()
    // Loss and BER are in the call's detail sheet.
    fireEvent.click(within(rows[1]!).getByRole('button'))
    const sheet = screen.getByRole('dialog', { name: 'N1CALL' })
    expect(within(sheet).getByText('0.4 %')).toBeInTheDocument()
    expect(within(sheet).getByText('Network')).toBeInTheDocument()
  })

  it('shows a lost stream and an empty last-heard list', () => {
    mockFetch({})
    render(<App />)
    const es = FakeEventSource.last
    es?.emit('snapshot', { status: { connected: false, services: {}, last_heard: [] } })
    expect(within(screen.getByTestId('feed')).getByText('Radio not reporting')).toBeInTheDocument()
    expect(screen.getByText('No radio activity yet.')).toBeInTheDocument()
    es?.emit('error')
    expect(within(screen.getByTestId('feed')).getByText('Disconnected')).toBeInTheDocument()
  })

  it('closes the stream on unmount', () => {
    mockFetch({})
    const { unmount } = render(<App />)
    const es = FakeEventSource.last
    unmount()
    expect(es?.closed).toBe(true)
  })
})

describe('services card', () => {
  it('shows each service\'s run state, with the last message as detail', async () => {
    // A still clock on a whole second: the shared ticker's "now" (whole
    // seconds) and the reply's fetch time agree, so "Up 10 min" never reads
    // "Up 9 min" for a fraction of a second.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 11, 18, 12))
    mockFetch({
      '/api/v1/services': {
        services: [
          { name: 'mosquitto', state: 'running', for_secs: 600 },
          { name: 'mmdvm-host', state: 'running', for_secs: 120 },
          { name: 'dmrgateway', state: 'restarting', for_secs: 0 },
          { name: 'ysfgateway', state: 'stopped', for_secs: 30 },
        ],
      },
    })
    render(<App />)
    // A snapshot without the run state: the card asks REST for it.
    FakeEventSource.last?.emit('snapshot', { status: SNAPSHOT })
    const row = (id: string) => screen.getByTestId(`service-${id}`)
    expect(
      await within(await screen.findByTestId('service-mqtt-broker')).findByText('Running'),
    ).toBeInTheDocument()
    expect(within(row('mqtt-broker')).getByText('Up 10 min')).toBeInTheDocument()
    expect(within(row('mmdvm-host')).getByText('Running')).toBeInTheDocument()
    expect(within(row('mmdvm-host')).getByText(/^Up 2 min · Last message/)).toBeInTheDocument()
    expect(within(row('dmr-gateway')).getByText('Restarting')).toBeInTheDocument()
    expect(within(row('ysf-gateway')).getByText('Stopped')).toBeInTheDocument()
    expect(row('ysf-gateway').querySelector('.badge')).toHaveAttribute('data-tone', 'error')
  })

  it('shows services waiting for a config, and hides an unknown broker', async () => {
    mockFetch({})
    render(<App />)
    // The run state as the stream sends it (#146).
    const since = Math.floor(Date.now() / 1000) - 10
    FakeEventSource.last?.emit('snapshot', {
      status: SNAPSHOT,
      services: {
        run: [
          { name: 'mosquitto', state: 'unknown', since: null },
          { name: 'mmdvm-host', state: 'waiting_for_config', since },
          { name: 'dmrgateway', state: 'off', since },
          { name: 'ysfgateway', state: 'starting', since },
        ],
      },
    })
    const row = (id: string) => screen.getByTestId(`service-${id}`)
    expect(await within(row('mmdvm-host')).findByText('Waiting for setup')).toBeInTheDocument()
    expect(within(row('dmr-gateway')).getByText('Off')).toBeInTheDocument()
    expect(within(row('ysf-gateway')).getByText('Starting')).toBeInTheDocument()
    expect(screen.queryByTestId('service-mqtt-broker')).not.toBeInTheDocument()
  })
})

describe('radio and system split', () => {
  const healthy = {
    '/api/v1/health': { status: 'ok', version: '0.1.0' },
    '/api/v1/config/status': { present: true, valid: true },
  }
  /** A snapshot as the server sends it: health and config status too. */
  const full = (status: Snapshot, config: object = { present: true, valid: true }) => ({
    status,
    health: { status: 'ok', version: '0.1.0', broker_connected: status.connected },
    config,
  })

  it('folds System to one line while everything is healthy', async () => {
    mockFetch({})
    render(<App />)
    FakeEventSource.last?.emit('snapshot', full(SNAPSHOT))
    const summary = await screen.findByText('All OK')
    expect(summary.closest('[data-testid="system-summary"]')).toHaveAttribute('data-tone', 'ok')
    const system = screen.getByTestId('system')
    expect(system).not.toHaveAttribute('data-degraded')
    expect(system).toHaveAttribute('data-collapsed')
    expect(within(system).getByRole('button', { name: 'System health details' })).toHaveAttribute('aria-expanded', 'false')
    // Radio state lives in its own card.
    const radio = screen.getByRole('region', { name: 'Radio' })
    expect(within(radio).getByTestId('modem')).toBeInTheDocument()
    expect(within(radio).queryByTestId('health')).toBeNull()
  })

  it('opens and highlights System when something is degraded', async () => {
    mockFetch({})
    render(<App />)
    FakeEventSource.last?.emit('snapshot', full(SNAPSHOT, { present: true, valid: false, error: 'bad' }))
    expect(await screen.findByText('1 problem')).toBeInTheDocument()
    const system = screen.getByTestId('system')
    expect(system).toHaveAttribute('data-degraded', 'true')
    await waitFor(() =>
      expect(within(system).getByRole('button', { name: 'System health details' })).toHaveAttribute('aria-expanded', 'true'),
    )
    expect(within(screen.getByTestId('config')).getByText('Invalid')).toBeInTheDocument()
  })

  it('shows a Clock row while the clock is not synchronised, and drops it by itself (#442)', async () => {
    mockFetch({})
    render(<App />)
    const snapshot = full(SNAPSHOT)
    const health = { status: 'ok', version: '0.1.0', broker_connected: true }
    // Unsynced: the row, as a warning.
    FakeEventSource.last?.emit('snapshot', { ...snapshot, health: { ...snapshot.health, clock_synced: false } })
    const row = await screen.findByTestId('clock')
    expect(within(row).getByText('Not synchronised yet')).toBeInTheDocument()
    expect(row).toHaveTextContent('networks may refuse it')
    expect(screen.getByText('Clock')).toBeInTheDocument()
    expect(screen.getByTestId('system')).toHaveAttribute('data-degraded', 'true')
    expect(screen.getByText('1 problem')).toBeInTheDocument()
    // Synced: it clears by itself.
    act(() => FakeEventSource.last?.emit('health', { ...health, clock_synced: true }))
    await screen.findByText('All OK')
    expect(screen.queryByTestId('clock')).toBeNull()
    // Back, then unreadable (the field left out): no row either.
    act(() => FakeEventSource.last?.emit('health', { ...health, clock_synced: false }))
    await screen.findByTestId('clock')
    act(() => FakeEventSource.last?.emit('health', health))
    await screen.findByText('All OK')
    expect(screen.queryByTestId('clock')).toBeNull()
  })

  it('shows a Power row with supply advice once the Pi reported under-voltage (#443)', async () => {
    mockFetch({})
    render(<App />)
    const snapshot = full(SNAPSHOT)
    FakeEventSource.last?.emit('snapshot', { ...snapshot, health: { ...snapshot.health, under_voltage: 'ok' } })
    await screen.findByText('All OK')
    expect(screen.queryByTestId('power')).toBeNull()
    act(() =>
      FakeEventSource.last?.emit('health', { status: 'ok', version: '0.1.0', broker_connected: true, under_voltage: 'seen' }),
    )
    const row = await screen.findByTestId('power')
    expect(within(row).getByText('Under-voltage seen')).toBeInTheDocument()
    expect(row).toHaveTextContent('Use the official 5 V supply (2.5 A for a Zero 2 W or 3B+)')
    expect(screen.getByText('Power')).toBeInTheDocument()
    expect(screen.getByTestId('system')).toHaveAttribute('data-degraded', 'true')
    expect(screen.getByText('1 problem')).toBeInTheDocument()
  })

  it('keeps a manual fold until the degraded state changes', async () => {
    mockFetch({})
    render(<App />)
    FakeEventSource.last?.emit('snapshot', full(SNAPSHOT))
    await screen.findByText('All OK')
    const button = within(screen.getByTestId('system')).getByRole('button', { name: 'System health details' })
    const open = () => button.getAttribute('aria-expanded') === 'true'
    expect(open()).toBe(false)

    act(() => FakeEventSource.last?.emit('snapshot', { status: { ...SNAPSHOT, connected: false } }))
    expect(open()).toBe(true)

    // Still degraded: a new event must not undo the user's choice.
    fireEvent.click(button)
    act(() => FakeEventSource.last?.emit('snapshot', { status: { ...SNAPSHOT, connected: false, mode: 'YSF' } }))
    expect(open()).toBe(false)

    fireEvent.click(button)
    expect(open()).toBe(true)
    act(() => FakeEventSource.last?.emit('snapshot', { status: SNAPSHOT }))
    expect(open()).toBe(false)

    act(() => FakeEventSource.last?.emit('snapshot', { status: { ...SNAPSHOT, connected: false } }))
    expect(open()).toBe(true)
  })

  it('re-fetches health and config status on focus only while the stream is down (#234)', async () => {
    mockFetch(healthy)
    render(<App />)
    FakeEventSource.last?.emit('snapshot', full(SNAPSHOT))
    await screen.findByText('Online')
    // Health and config status (the services poll and the session check
    // have their own tests).
    const calls = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([path]) => path === '/api/v1/health' || path === '/api/v1/config/status')
        .length
    fireEvent.focus(window)
    await act(async () => {})
    expect(calls()).toBe(0)
    // The stream fails: REST takes over at once, and on focus.
    FakeEventSource.last?.emit('error')
    await waitFor(() => expect(calls()).toBe(2))
    fireEvent.focus(window)
    await waitFor(() => expect(calls()).toBe(4))
    // Back up: the stream sends them again.
    FakeEventSource.last?.emit('open')
    fireEvent.focus(window)
    await act(async () => {})
    expect(calls()).toBe(4)
  })
})

describe('status mapping', () => {
  it('summarises a group: worst tone wins, problems counted', () => {
    const ok = { tone: 'ok' as const, text: 'x' }
    expect(summaryStatus([ok, ok])).toEqual({ tone: 'ok', text: 'All OK' })
    expect(summaryStatus([ok, { tone: 'pending', text: 'x' }]).text).toBe('Checking')
    expect(summaryStatus([{ tone: 'warn', text: 'x' }, { tone: 'error', text: 'y' }, ok])).toEqual({
      tone: 'error',
      text: '2 problems',
    })
  })
  it('maps feed, modem and mode states', () => {
    expect(feedStatus({ stream: 'connecting' }).tone).toBe('pending')
    const snap: Snapshot = { connected: true, services: {}, last_heard: [] }
    expect(modemStatus({ stream: 'open', snapshot: snap }).text).toBe('No report yet')
    expect(
      modemStatus({
        stream: 'open',
        snapshot: { ...snap, modem_open: false, modem_problem: 'no reply' },
      }),
    ).toEqual({
      tone: 'error',
      text: 'Closed',
      detail: 'no reply. Check the modem board is seated and its port in Settings → Radio; System → Logs says more.',
    })
    expect(modeStatus({ stream: 'open', snapshot: { ...snap, mode: 'idle' } }).text).toBe('Idle')
    expect(modeStatus({ stream: 'open', snapshot: { ...snap, mode: 'lockout' } }).tone).toBe('warn')
  })

  it('maps every config state to a tone and text', () => {
    expect(configStatus({ state: 'loading' })).toEqual({
      tone: 'pending',
      text: 'Checking',
    })
    expect(configStatus({ state: 'ok', data: { present: false, valid: false } })).toMatchObject({
      tone: 'warn',
      text: 'Not configured',
    })
    expect(
      configStatus({
        state: 'ok',
        data: { present: true, valid: false, error: 'bad callsign' },
      }),
    ).toEqual({ tone: 'error', text: 'Invalid', detail: "The config file has a mistake the hotspot couldn't point to. Open Settings to check it; System → Logs has what the hotspot found." })
  })

  it('treats a non-ok health status as degraded', () => {
    expect(
      healthStatus({
        state: 'ok',
        data: { status: 'starting', version: '0.1.0' },
      }),
    ).toMatchObject({ tone: 'warn', text: 'Degraded' })
  })
})
