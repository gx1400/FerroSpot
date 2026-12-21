// Logged in, but nothing came back from the parrot (#446).
import { act, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import type { Call, NetworkLink, Snapshot } from '../feed.ts'
import { NetworksCard } from './cards.tsx'
import { parrotWait, REPLY_WINDOW_MS, RETURN_TRAFFIC_HELP, useNoReply, withNoReply } from './parrotReply.ts'
import { networkRows } from './tiles.ts'

const T0 = Date.parse('2026-12-20T12:00:00.000Z')
const at = (s: number) => new Date(T0 + s * 1000).toISOString()

/** The RF parrot call on slot 2, 60 s after BM logged in: 3 s long. */
const parrot = (over: Partial<Call> = {}): Call => ({
  mode: 'DMR',
  source: 'rf',
  slot: 2,
  from: 'N0CALL',
  to: '9990',
  started: at(60),
  duration_s: 3,
  state: 'end',
  ...over,
})

const net = (startedS: number, over: Partial<Call> = {}): Call => ({
  mode: 'DMR',
  source: 'network',
  slot: 2,
  from: '9990',
  to: '1234567',
  started: at(startedS),
  duration_s: 3,
  state: 'end',
  ...over,
})

const loggedIn = (sinceS = 0): NetworkLink => ({ action: 'linking', state: 'logged_in', since: at(sinceS) })

type Snap = Pick<Snapshot, 'connected' | 'services' | 'station' | 'dmr_networks' | 'last_heard' | 'modes'>

/** A simplex BM hotspot whose slot 2 parrot calls go to BM, newest call first. */
const snap = (calls: Call[], over: Partial<Snap> = {}): Snap => ({
  connected: true,
  services: { 'dmr-gateway': at(0) },
  modes: { DMR: { enabled: true }, YSF: { enabled: false } },
  station: {
    dmr_id: 1234567,
    modem: 'serial',
    dmr: {
      color_code: 1,
      slots: [2],
      networks: [
        { name: 'BM', enabled: true },
        { name: 'TGIF', enabled: true },
      ],
      parrot: [{ slot: 2, private_call: 9990, network: 'BM' }],
    },
  },
  dmr_networks: { BM: loggedIn(), TGIF: loggedIn() },
  last_heard: calls,
  ...over,
})

const DUE = T0 + (60 + 3) * 1000 + REPLY_WINDOW_MS

describe('an unanswered parrot call', () => {
  it('waits for its window once the call ends', () => {
    expect(parrotWait(snap([parrot()]))).toEqual({ network: 'BM', due: DUE })
    // The window counts from the end of the call, so a long call waits longer.
    expect(parrotWait(snap([parrot({ duration_s: 20 })]))?.due).toBe(DUE + 17_000)
    // A lost or timed-out call went out too.
    expect(parrotWait(snap([parrot({ state: 'lost' })]))?.network).toBe('BM')
    // Only the newest parrot call counts.
    expect(parrotWait(snap([parrot({ started: at(120) }), net(70), parrot()]))?.due).toBe(DUE + 60_000)
  })

  it('is answered by anything from the network after it started', () => {
    expect(parrotWait(snap([net(65), parrot()]))).toBeUndefined()
    // Not only the echo: another talkgroup, another slot, still on air.
    expect(parrotWait(snap([net(64, { from: 'W0SIM', to: 'TG 91', slot: 1, state: 'start', duration_s: undefined }), parrot()]))).toBeUndefined()
    // Traffic before the call, from RF, or in another mode doesn't answer it.
    expect(parrotWait(snap([parrot(), net(30)]))?.network).toBe('BM')
    expect(parrotWait(snap([net(65, { source: 'rf' }), parrot()]))?.network).toBe('BM')
    expect(parrotWait(snap([net(65, { mode: 'YSF' }), parrot()]))?.network).toBe('BM')
    expect(parrotWait(snap([net(65, { started: 'garbled' }), parrot()]))?.network).toBe('BM')
  })

  it('is never a group call: a quiet talkgroup is normal', () => {
    expect(parrotWait(snap([parrot({ to: 'TG 91' })]))).toBeUndefined()
    expect(parrotWait(snap([parrot({ to: 'TG 9990' })]))).toBeUndefined()
    // Nor a private call to anyone else, nor a parrot call heard from the network.
    expect(parrotWait(snap([parrot({ to: '3100' })]))).toBeUndefined()
    expect(parrotWait(snap([parrot({ source: 'network' })]))).toBeUndefined()
  })

  it('waits for the call to end and to go out', () => {
    expect(parrotWait(snap([parrot({ state: 'start', duration_s: undefined })]))).toBeUndefined()
    expect(parrotWait(snap([parrot({ state: 'rejected' })]))).toBeUndefined()
    expect(parrotWait(snap([parrot({ started: 'garbled' })]))).toBeUndefined()
  })

  it('needs its network logged in since before the call', () => {
    const unlinked: NetworkLink = { action: 'unlinked', state: 'unlinked', reason: 'timeout', since: at(80) }
    expect(parrotWait(snap([parrot()], { dmr_networks: { BM: unlinked } }))).toBeUndefined()
    // Logged in again after the call: a new session, the check starts over.
    expect(parrotWait(snap([parrot()], { dmr_networks: { BM: loggedIn(70) } }))).toBeUndefined()
    expect(parrotWait(snap([parrot()], { dmr_networks: { BM: { ...loggedIn(), since: 'garbled' } } }))).toBeUndefined()
    expect(parrotWait(snap([parrot()], { dmr_networks: {} }))).toBeUndefined()
    expect(parrotWait(snap([parrot()], { dmr_networks: undefined }))).toBeUndefined()
  })

  it('needs the server to know where the call went', () => {
    // Several networks or a rewrite on the slot: the server names no route.
    const dmr = snap([]).station!.dmr!
    expect(parrotWait(snap([parrot()], { station: { dmr_id: 1, modem: 'serial', dmr: { ...dmr, parrot: undefined } } }))).toBeUndefined()
    // The slot without a route.
    expect(parrotWait(snap([parrot({ slot: 1 })]))).toBeUndefined()
    expect(parrotWait(snap([parrot()], { station: undefined }))).toBeUndefined()
    expect(parrotWait(undefined)).toBeUndefined()
  })
})

describe('the Networks rows', () => {
  it('say so on that network’s row only', () => {
    const rows = networkRows(snap([]))
    expect(withNoReply(rows, undefined)).toBe(rows)
    const marked = withNoReply(rows, 'BM')
    expect(marked.find((r) => r.id === 'dmr-BM')?.status).toEqual({
      tone: 'warn',
      text: 'No reply',
      detail: 'Logged in, but nothing came back from your parrot call. A router or firewall may be blocking the return traffic.',
    })
    expect(marked.find((r) => r.id === 'dmr-TGIF')).toBe(rows.find((r) => r.id === 'dmr-TGIF'))
  })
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
  emit(type: string, data: unknown) {
    const ev = new MessageEvent(type, { data: JSON.stringify(data) })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
}

const feed = (s: Snap) => FakeEventSource.last?.emit('snapshot', { status: s })
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms))

/** What the live Networks card is handed. */
function Probe() {
  return <p data-testid="no-reply">{useNoReply() ?? 'none'}</p>
}
const shown = () => screen.getByTestId('no-reply').textContent

describe('useNoReply', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 404 }))))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    FakeEventSource.last = undefined
  })

  it('names the network once the window closes with nothing back, and clears on traffic', () => {
    // The call ended just now.
    vi.setSystemTime(T0 + 63_000)
    const { unmount } = render(<Probe />)
    feed(snap([parrot()]))
    expect(shown()).toBe('none')
    advance(REPLY_WINDOW_MS - 1)
    expect(shown()).toBe('none')
    advance(1)
    expect(shown()).toBe('BM')
    // A second unanswered call: still the one line, for the newer call.
    feed(snap([parrot({ started: at(100) }), parrot()]))
    expect(shown()).toBe('none')
    advance(REPLY_WINDOW_MS + 40_000)
    expect(shown()).toBe('BM')
    // Anything from the network clears it at once.
    feed(snap([net(130), parrot({ started: at(100) })]))
    expect(shown()).toBe('none')
    unmount()
  })

  it('an answer within the window never shows it; a logout or relink clears it', () => {
    vi.setSystemTime(T0 + 63_000)
    const { unmount } = render(<Probe />)
    feed(snap([parrot()]))
    advance(2_000)
    feed(snap([net(65), parrot()]))
    advance(REPLY_WINDOW_MS * 2)
    expect(shown()).toBe('none')
    feed(snap([parrot()]))
    expect(shown()).toBe('BM')
    feed(snap([parrot()], { dmr_networks: { BM: { action: 'unlinked', state: 'unlinked', since: at(90) } } }))
    expect(shown()).toBe('none')
    feed(snap([parrot()], { dmr_networks: { BM: loggedIn(91) } }))
    expect(shown()).toBe('none')
    unmount()
  })

  it('a key-up too short to carry voice never shows it', () => {
    vi.setSystemTime(T0 + 60_500)
    const { unmount } = render(<Probe />)
    feed(snap([parrot({ duration_s: 0.5 })]))
    advance(REPLY_WINDOW_MS * 4)
    expect(shown()).toBe('none')
    unmount()
  })

  it('a 1 s call shows it once its window closes', () => {
    vi.setSystemTime(T0 + 61_000)
    const { unmount } = render(<Probe />)
    feed(snap([parrot({ duration_s: 1 })]))
    advance(REPLY_WINDOW_MS - 1)
    expect(shown()).toBe('none')
    advance(1)
    expect(shown()).toBe('BM')
    unmount()
  })

  it('goes by the hotspot’s clock', () => {
    vi.setSystemTime(T0 + 63_000)
    const { unmount } = render(<Probe />)
    // The hotspot is 20 s ahead of this browser: the window has closed there.
    FakeEventSource.last?.emit('heartbeat', { interval_ms: 5_000, server_ms: Date.now() + 20_000, version: '0.1.0' })
    feed(snap([parrot()]))
    expect(shown()).toBe('BM')
    unmount()
  })
})

describe('the Networks card', () => {
  afterEach(() => resetAuth())
  const card = (noReply?: string) =>
    render(<NetworksCard feed={{ stream: 'open', snapshot: snap([]) as Snapshot }} noReply={noReply} />)

  it('shows the line and the advice on that row, to a viewer too', () => {
    resetAuth({ status: 'viewer' })
    card('BM')
    const row = screen.getByTestId('dmr-link-BM')
    expect(row).toHaveTextContent('No reply')
    expect(row).toHaveTextContent('nothing came back from your parrot call')
    const help = within(row).getByRole('link', { name: /^Router and firewall advice\s*\(opens in a new tab\)$/ })
    expect(help).toHaveAttribute('href', RETURN_TRAFFIC_HELP)
    expect(help).toHaveAttribute('target', '_blank')
    expect(screen.getAllByTestId('no-reply-help')).toHaveLength(1)
    expect(screen.getByTestId('dmr-link-TGIF')).toHaveTextContent('Logged in')
  })

  it('has neither while nothing is missing', () => {
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    card()
    expect(screen.getByTestId('dmr-link-BM')).toHaveTextContent('Logged in')
    expect(screen.queryByTestId('no-reply-help')).toBeNull()
  })
})
