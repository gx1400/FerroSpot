// The dashboard against bad or hostile data and a dropped feed (#62).
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import type { Call, Snapshot } from './feed.ts'
import { MAX_EXTRA_SERVICES } from './format.ts'

class FakeEventSource {
  static last: FakeEventSource | undefined
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  readyState = 0
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.readyState = 2
  }
  emitRaw(type: string, data?: string) {
    const ev = data === undefined ? new Event(type) : new MessageEvent(type, { data })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
  emit(type: string, data?: unknown) {
    this.emitRaw(type, data === undefined ? undefined : JSON.stringify(data))
  }
}

const es = () => {
  if (!FakeEventSource.last) throw new Error('no EventSource')
  return FakeEventSource.last
}

const CALL: Call = {
  mode: 'DMR',
  source: 'rf',
  slot: 2,
  from: 'N0CALL',
  from_id: 1234567,
  to: 'TG 91',
  started: new Date().toISOString(),
  state: 'start',
}
const SNAPSHOT: Snapshot = {
  connected: true,
  mode: 'DMR',
  services: { 'mmdvm-host': new Date().toISOString() },
  last_heard: [CALL],
}

const feedRow = () => screen.getByTestId('feed')
/** The calls in the dashboard's Activity card. */
const heardRows = () => within(screen.getByTestId('last-heard')).getAllByRole('listitem')

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response('not found', { status: 404 }))),
  )
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  FakeEventSource.last = undefined
})

describe('bad live-feed data', () => {
  it('keeps the last good snapshot and says the update was unreadable', () => {
    render(<App />)
    es().emit('snapshot', { status: SNAPSHOT })
    expect(within(feedRow()).getByText('Live')).toBeInTheDocument()

    es().emitRaw('snapshot', '{"status": {"connected": tru')
    expect(within(feedRow()).getByText('Unreadable update')).toBeInTheDocument()
    expect(within(feedRow()).getByText(/Showing the last good data\. Reload the page/)).toBeVisible()
    expect(within(screen.getByTestId('mode')).getByText('DMR')).toBeInTheDocument()
    expect(heardRows()).toHaveLength(1)

    es().emit('snapshot', { status: { ...SNAPSHOT, mode: 'YSF' } })
    expect(within(feedRow()).getByText('Live')).toBeInTheDocument()
    expect(within(screen.getByTestId('mode')).getByText('YSF')).toBeInTheDocument()
  })

  it('says so before any good snapshot arrived', () => {
    render(<App />)
    es().emit('snapshot', { status: { connected: true } })
    expect(within(feedRow()).getByText('Unreadable update')).toBeInTheDocument()
    expect(
      within(feedRow()).getByText('Reload the page; if this keeps happening, update FerroSpot.'),
    ).toBeInTheDocument()
  })

  it.each([
    ['a non-text mode', { ...SNAPSHOT, mode: 42 }],
    ['last_heard not a list', { ...SNAPSHOT, last_heard: 'none' }],
    ['a null call', { ...SNAPSHOT, last_heard: [null] }],
    ['a text duration', { ...SNAPSHOT, last_heard: [{ ...CALL, duration_s: 'long' }] }],
    ['a text BER', { ...SNAPSHOT, last_heard: [{ ...CALL, state: 'end', ber_pct: '1' }] }],
    ['an object for a caller', { ...SNAPSHOT, last_heard: [{ ...CALL, from: { x: 1 } }] }],
    ['services as a list', { ...SNAPSHOT, services: [1, 2] }],
  ])('never blanks the page for %s', (_, frame) => {
    render(<App />)
    es().emit('snapshot', { status: SNAPSHOT })
    es().emit('snapshot', { status: frame })
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeInTheDocument()
    expect(screen.queryByTestId('crash')).toBeNull()
    expect(within(feedRow()).getByText('Unreadable update')).toBeInTheDocument()
    expect(heardRows()).toHaveLength(1)
  })
})

describe('text from the air', () => {
  it('shows callers without BiDi tricks, isolated from the DMR ID', () => {
    render(<App />)
    es().emit('snapshot', {
      status: {
        ...SNAPSHOT,
        ysf_link: 'FCS\u202e00290',
        last_heard: [{ ...CALL, from: '\u202eLLAC0N\u0007', to: 'TG\n91' }],
      },
    })
    const [row] = heardRows()
    if (!row) throw new Error('no call row')
    const caller = within(row).getByText('LLAC0N')
    expect(caller.tagName).toBe('BDI')
    for (const ch of ['\u202e', '\u0007', '\n']) expect(row.textContent).not.toContain(ch)
    expect(within(row).getByText('TG 91').tagName).toBe('BDI')
    expect(within(screen.getByTestId('ysf-link')).getByText('Linked to FCS00290').tagName).toBe(
      'BDI',
    )
  })

  it('caps the list of other services and counts the rest', () => {
    const services: Record<string, string> = { ...SNAPSHOT.services }
    for (let i = 0; i < MAX_EXTRA_SERVICES + 40; i++) services[`flood-${i}`] = 'x'
    render(<App />)
    es().emit('snapshot', { status: { ...SNAPSHOT, services } })
    const list = screen.getByRole('region', { name: 'Services' })
    expect(within(list).getAllByRole('term')).toHaveLength(3 + MAX_EXTRA_SERVICES + 1)
    expect(within(screen.getByTestId('service-hidden')).getByText('40 more not shown')).toBeVisible()
  })

  it('renders two identical calls without a key clash', () => {
    const error = vi.spyOn(console, 'error')
    render(<App />)
    es().emit('snapshot', { status: { ...SNAPSHOT, last_heard: [CALL, CALL, { ...CALL, state: 'end' }] } })
    expect(heardRows()).toHaveLength(3)
    expect(error.mock.calls.flat().join(' ')).not.toMatch(/same key/)
  })
})

describe('a dropped feed', () => {
  it('stops the On air timer and marks the call as not known', () => {
    render(<App />)
    es().emit('snapshot', { status: SNAPSHOT })
    const [row] = heardRows()
    expect(row).toHaveAttribute('data-active', 'true')
    expect(within(row as HTMLElement).getByText(/On air/)).toBeInTheDocument()

    es().emit('error')
    const [stale] = heardRows()
    expect(stale).not.toHaveAttribute('data-active')
    expect(within(stale as HTMLElement).getByTestId('stale-call')).toHaveTextContent('Was on air')
    expect(within(stale as HTMLElement).queryByText(/On air/)).toBeNull()

    es().emit('open')
    expect(within(heardRows()[0] as HTMLElement).getByText(/On air/)).toBeInTheDocument()
  })

  it('reconnects by itself when the browser gives up on the stream', () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    render(<App />)
    const first = es()
    first.emit('snapshot', { status: SNAPSHOT })
    first.readyState = 2
    first.emit('error')
    expect(within(feedRow()).getByText('Disconnected')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(1000))
    expect(es()).not.toBe(first)
    es().emit('open')
    expect(within(feedRow()).getByText('Live')).toBeInTheDocument()
  })
})

describe('time that ticks', () => {
  it('updates "last message" each second without a page-wide timer per row', async () => {
    vi.useFakeTimers()
    const start = Date.now()
    render(<App />)
    es().emit('snapshot', {
      status: {
        ...SNAPSHOT,
        services: {
          'mmdvm-host': new Date(start).toISOString(),
          'dmr-gateway': new Date(start).toISOString(),
        },
        last_heard: [{ ...CALL, started: new Date(start).toISOString() }],
      },
    })
    // Let the first REST requests settle: their timeouts are not per-row timers.
    await act(() => vi.advanceTimersByTimeAsync(0))
    const timers = vi.getTimerCount()
    await act(() => vi.advanceTimersByTimeAsync(5000))
    expect(within(screen.getByTestId('service-mmdvm-host')).getByText('Last message 5 s ago'))
      .toBeInTheDocument()
    expect(heardRows()[0]).toHaveTextContent(/On air\s*5\.0 s/)
    // No timer per row: start-up one-shots may have gone, nothing was added.
    expect(vi.getTimerCount()).toBeLessThanOrEqual(timers)
  })
})

describe('REST refresh', () => {
  it('a focus while a request is in flight joins it instead of stacking a second (#35)', async () => {
    const replies: ((v: Response) => void)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (path: string) =>
          new Promise<Response>((resolve) => {
            if (path === '/api/v1/health') replies.push(resolve)
            else resolve(new Response('{}', { status: 404 }))
          }),
      ),
    )
    render(<App />)
    // The REST fallback, once the stream has failed.
    es().emitRaw('error')
    await waitFor(() => expect(replies).toHaveLength(1))
    fireEvent.focus(window)
    await act(() => new Promise((r) => setTimeout(r, 0)))
    expect(replies).toHaveLength(1)
    const health = (version: string) =>
      new Response(JSON.stringify({ status: 'ok', version }), { status: 200 })
    await act(async () => replies[0]?.(health('new')))
    expect(await within(screen.getByTestId('health')).findByText('FerroSpot new')).toBeVisible()
    // Once it has answered, a focus asks again.
    fireEvent.focus(window)
    await waitFor(() => expect(replies).toHaveLength(2))
  })
})
