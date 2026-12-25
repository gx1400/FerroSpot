// Re-render isolation (#35): each dashboard card subscribes to its own slice of
// the live feed, so a frame that changes one card's fields re-renders that
// card alone. Measured with render counters around each card component: a
// count goes up only when the card is rendered by its subscriber, not when it
// re-renders itself for the 1 s clock.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentType } from 'react'
import App from '../App.tsx'
import type { Call, Snapshot } from '../feed.ts'
import { BATCH_MS } from '../stream.ts'

const renders: Record<string, number> = {}

vi.mock('./cards.tsx', async (importOriginal) => {
  const real = await importOriginal<typeof import('./cards.tsx')>()
  const counted = <P extends object>(name: string, Card: ComponentType<P>) =>
    function Counted(props: P) {
      renders[name] = (renders[name] ?? 0) + 1
      return <Card {...props} />
    }
  return {
    ...real,
    NowCard: counted('now', real.NowCard),
    ActivityCard: counted('activity', real.ActivityCard),
    RadioCard: counted('radio', real.RadioCard),
    NetworksCard: counted('networks', real.NetworksCard),
    ServicesCard: counted('services', real.ServicesCard),
    HealthCard: counted('health', real.HealthCard),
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

const CALL: Call = {
  mode: 'DMR',
  source: 'rf',
  from: 'N0CALL',
  to: 'TG 91',
  started: '2026-12-18T10:00:00Z',
  duration_s: 4,
  rssi_dbm: -63,
  state: 'end',
}

const BASE: Snapshot = {
  connected: true,
  mode: 'DMR',
  modem_open: true,
  ysf_link: 'DEMO',
  services: { 'mmdvm-host': '2026-12-18T10:00:00Z', 'dmr-gateway': '2026-12-18T10:00:01Z' },
  last_heard: [CALL],
}

const frame = (s: Snapshot) => FakeEventSource.last?.emit('snapshot', { status: s })
const CARDS = ['now', 'activity', 'radio', 'networks', 'services', 'health'] as const

/** Which cards rendered since the last call. */
function rendered(): string[] {
  const out = CARDS.filter((c) => (renders[c] ?? 0) > 0)
  for (const c of CARDS) renders[c] = 0
  return out
}

beforeEach(async () => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response('not found', { status: 404 }))),
  )
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
  render(<App />)
  FakeEventSource.last?.emit('open')
  frame(BASE)
  // Let the REST requests settle, so only the frames below count.
  await act(() => new Promise((r) => setTimeout(r, 0)))
  expect(screen.getByRole('region', { name: 'Radio' })).toBeInTheDocument()
  rendered()
})

afterEach(() => {
  vi.unstubAllGlobals()
  FakeEventSource.last = undefined
})

describe('per-card feed slices', () => {
  it('a mode change re-renders only the Radio card', () => {
    frame({ ...BASE, mode: 'YSF' })
    expect(rendered()).toEqual(['radio'])
    expect(screen.getByTestId('mode')).toHaveTextContent('YSF')
  })

  it('a reflector change re-renders only the Networks card', () => {
    frame({ ...BASE, ysf_link: 'OTHER' })
    expect(rendered()).toEqual(['networks'])
    expect(screen.getByTestId('ysf-link')).toHaveTextContent('Linked to OTHER')
  })

  it('a service message re-renders only the cards that read services', () => {
    frame({ ...BASE, services: { ...BASE.services, 'ysf-gateway': '2026-12-18T10:00:02Z' } })
    expect(rendered()).toEqual(['networks', 'services'])
  })

  it('the broker link re-renders only System health', () => {
    frame({ ...BASE, connected: false })
    expect(rendered()).toEqual(['health'])
    expect(screen.getByTestId('feed')).toHaveTextContent('Radio not reporting')
  })

  it('a new call re-renders the cards that show calls, not the others', () => {
    frame({ ...BASE, last_heard: [{ ...CALL, from: 'K0NEW', started: '2026-12-18T10:01:00Z' }, CALL] })
    expect(rendered()).toEqual(['now', 'activity', 'radio'])
  })

  it("D-Star link events reach the live Networks card (#634)", async () => {
    // Through the stream, the store and the card's slice (events.ts
    // FIELDS.link, fields.ts NETWORKS_FIELDS), not a snapshot handed in.
    const link = async (data: unknown) => {
      FakeEventSource.last?.emit('link', data)
      await act(() => new Promise((r) => setTimeout(r, BATCH_MS * 2)))
    }
    frame({ ...BASE, modes: { 'D-Star': { enabled: true } } })
    expect(screen.getByTestId('dstar-link')).toHaveTextContent('No report')
    rendered()
    await link({ dstar_links: [{ reflector: 'REF030 C', protocol: 'dplus', linked: true, outgoing: true }] })
    expect(rendered()).toContain('networks')
    expect(screen.getByTestId('dstar-link')).toHaveTextContent('Linked to REF030 C')
    await link({ dstar_gateway: { ref_hosts: 12, dplus_reply: 'OKRO' } })
    expect(rendered()).toEqual(['networks'])
    expect(screen.getByTestId('dstar-ref-login-link')).toHaveTextContent('Read-only')
    await link({ dstar_gateway: { ref_hosts: 12, dplus_reply: 'OKRW' } })
    expect(rendered()).toEqual(['networks'])
    expect(screen.queryByTestId('dstar-ref-login-link')).toBeNull()
  })

  it('a frame equal to the last one re-renders nothing', () => {
    frame(structuredClone(BASE))
    expect(rendered()).toEqual([])
  })

  it('losing the stream re-renders every live card once', () => {
    FakeEventSource.last?.emit('error')
    expect(rendered()).toEqual([...CARDS])
  })
})
