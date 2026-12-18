import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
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
})

describe('App', () => {
  it('shows backend health and config status', async () => {
    mockFetch({
      '/api/v1/health': { status: 'ok', version: '0.1.0' },
      '/api/v1/config/status': { present: true, valid: true },
    })
    render(<App />)
    const health = screen.getByTestId('health')
    expect(await within(health).findByText('Online')).toBeInTheDocument()
    expect(within(health).getByText('Version 0.1.0')).toBeInTheDocument()
    const config = screen.getByTestId('config')
    expect(await within(config).findByText('Valid')).toBeInTheDocument()
    expect(config.querySelector('.badge')).toHaveAttribute('data-tone', 'ok')
  })

  it('reports an unreachable backend as an error', async () => {
    mockFetch({})
    render(<App />)
    const health = screen.getByTestId('health')
    expect(await within(health).findByText('Unreachable')).toBeInTheDocument()
    expect(within(health).getByText(/HTTP 404/)).toBeInTheDocument()
    expect(health.querySelector('.badge')).toHaveAttribute('data-tone', 'error')
  })
})

describe('live feed', () => {
  it('renders the snapshot: status rows, services and last heard', () => {
    mockFetch({})
    render(<App />)
    const es = FakeEventSource.last
    expect(es?.url).toBe('/api/v1/status/stream')
    expect(within(screen.getByTestId('feed')).getByText('Connecting')).toBeInTheDocument()

    es?.emit('status', SNAPSHOT)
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

    const rows = within(screen.getByTestId('last-heard')).getAllByRole('row')
    expect(rows).toHaveLength(3) // header + 2 calls
    const [, active, ended] = rows as [HTMLElement, HTMLElement, HTMLElement]
    expect(active).toHaveAttribute('data-active', 'true')
    expect(within(active).getByText('N0CALL')).toBeInTheDocument()
    expect(within(active).getByText('DMR TS2')).toBeInTheDocument()
    expect(within(active).getByText(/On air/)).toBeInTheDocument()
    expect(within(ended).getByText('Net')).toBeInTheDocument()
    expect(within(ended).getByText('6.9 s')).toBeInTheDocument()
    expect(within(ended).getByText('Lost')).toBeInTheDocument()
    expect(within(ended).getByText('0.4 %')).toBeInTheDocument()
  })

  it('shows a lost stream and an empty last-heard list', () => {
    mockFetch({})
    render(<App />)
    const es = FakeEventSource.last
    es?.emit('status', { connected: false, services: {}, last_heard: [] })
    expect(within(screen.getByTestId('feed')).getByText('Broker unreachable')).toBeInTheDocument()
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

describe('radio and system split', () => {
  const httpsOff = {
    mode: 'off',
    state: 'off',
    port: null,
    redirect_http: false,
    overridden_by_env: [],
    certificate: null,
    next_renewal: null,
    last_error: null,
    last_error_at: null,
    activity: null,
    dns_secret_set: false,
    challenge_port: null,
    saved: null,
  }
  const healthy = {
    '/api/v1/health': { status: 'ok', version: '0.1.0' },
    '/api/v1/config/status': { present: true, valid: true },
    '/api/v1/https': httpsOff,
  }

  it('folds System to one line while everything is healthy', async () => {
    mockFetch(healthy)
    render(<App />)
    FakeEventSource.last?.emit('status', SNAPSHOT)
    const summary = await screen.findByText('All OK')
    expect(summary.closest('[data-testid="system-summary"]')).toHaveAttribute('data-tone', 'ok')
    const system = screen.getByTestId('system')
    expect(system).not.toHaveAttribute('data-degraded')
    expect(system.querySelector('details')).not.toHaveAttribute('open')
    // Radio state lives in its own card.
    const radio = screen.getByRole('region', { name: 'Radio' })
    expect(within(radio).getByTestId('modem')).toBeInTheDocument()
    expect(within(radio).queryByTestId('health')).toBeNull()
  })

  it('opens and highlights System when something is degraded', async () => {
    mockFetch({
      '/api/v1/config/status': { present: true, valid: true },
      '/api/v1/https': httpsOff,
    })
    render(<App />)
    FakeEventSource.last?.emit('status', SNAPSHOT)
    expect(await screen.findByText('1 problem')).toBeInTheDocument()
    const system = screen.getByTestId('system')
    expect(system).toHaveAttribute('data-degraded', 'true')
    await waitFor(() => expect(system.querySelector('details')).toHaveAttribute('open'))
    expect(within(screen.getByTestId('health')).getByText('Unreachable')).toBeInTheDocument()
  })

  it('keeps a manual fold until the degraded state changes', async () => {
    mockFetch(healthy)
    render(<App />)
    FakeEventSource.last?.emit('status', SNAPSHOT)
    await screen.findByText('All OK')
    const details = screen.getByTestId('system').querySelector('details')
    if (!details) throw new Error('System has no <details>')
    const toggle = (open: boolean) => {
      details.open = open
      fireEvent(details, new Event('toggle'))
    }
    expect(details.open).toBe(false)

    FakeEventSource.last?.emit('status', { ...SNAPSHOT, connected: false })
    expect(details.open).toBe(true)

    // Still degraded: a new event must not undo the user's choice.
    toggle(false)
    FakeEventSource.last?.emit('status', { ...SNAPSHOT, connected: false, mode: 'YSF' })
    expect(details.open).toBe(false)

    toggle(true)
    FakeEventSource.last?.emit('status', SNAPSHOT)
    expect(details.open).toBe(false)

    FakeEventSource.last?.emit('status', { ...SNAPSHOT, connected: false })
    expect(details.open).toBe(true)
  })

  it('re-fetches health, config and HTTPS status when the window regains focus', async () => {
    mockFetch(healthy)
    render(<App />)
    await screen.findByText('Online')
    const calls = () => vi.mocked(fetch).mock.calls.length
    const before = calls()
    fireEvent.focus(window)
    await waitFor(() => expect(calls()).toBe(before + 3))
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
    const snap = { connected: true, services: {}, last_heard: [] }
    expect(modemStatus({ stream: 'open', snapshot: snap }).text).toBe('No report yet')
    expect(
      modemStatus({
        stream: 'open',
        snapshot: { ...snap, modem_open: false, modem_problem: 'no reply' },
      }),
    ).toEqual({ tone: 'error', text: 'Closed', detail: 'no reply' })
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
    ).toEqual({ tone: 'error', text: 'Invalid', detail: 'bad callsign' })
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
