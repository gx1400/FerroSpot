// The Now card's Links block (#606): rows, words for screen readers, and the
// polite announcement on a change only.
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import type { Snapshot } from '../feed.ts'
import { resetLinks } from '../links/store.ts'
import NowLinks, { ANNOUNCE_MS } from './NowLinks.tsx'

const feed = vi.hoisted(() => {
  let snapshot: Partial<Snapshot> | undefined
  const subs = new Set<() => void>()
  return {
    get: () => snapshot,
    set(s: Partial<Snapshot> | undefined) {
      snapshot = s
      subs.forEach((f) => f())
    },
    subscribe(f: () => void) {
      subs.add(f)
      return () => subs.delete(f)
    },
  }
})

vi.mock('../connection.ts', () => ({
  feedSlice: (...keys: string[]) => keys,
  useFeedSlice: () => ({ stream: 'open', snapshot: useSyncExternalStore(feed.subscribe, feed.get) }),
}))

const since = '2026-12-22T00:00:00Z'
const linked = (reflector: string): Snapshot['ysf_gateway'] => ({ action: 'linking', reason: 'established', reflector, since })

const SNAP: Partial<Snapshot> = {
  modes: { DMR: { enabled: true }, YSF: { enabled: true }, P25: { enabled: true } },
  station: { dmr_id: 1, modem: 'serial', dmr: { color_code: 1, slots: [1, 2], networks: [{ name: 'BM', enabled: true }] } },
  dmr_networks: { BM: { action: 'linking', state: 'logged_in', since } },
  ysf_gateway: linked('US-KCWide'),
  services: { 'ysf-gateway': since },
}

const PROVIDERS = {
  providers: [
    {
      mode: 'dmr',
      call_mode: 'DMR',
      capabilities: {
        how: 'live',
        actions: ['link'],
        targets: {
          kind: 'talkgroups',
          slots: [
            { slot: 1, how: 'radio', statics: [{ talkgroup: 3100, name: 'USA' }] },
            { slot: 2, how: 'live', statics: [{ talkgroup: 312752 }, { talkgroup: 91, name: 'World' }, { talkgroup: 9 }] },
          ],
          profile: { network: 'BM', fetched_at: 1 },
        },
      },
      state: { selected: {} },
    },
  ],
}

function answer(body: unknown, status = 200) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))
}

beforeEach(() => {
  resetLinks()
  feed.set(SNAP)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetAuth()
})

const announced = () => screen.getByTestId('now-links-announce').textContent

describe('Now card Links block', () => {
  it('lists each enabled mode, the talkgroups shortened on screen and whole in words', async () => {
    answer(PROVIDERS)
    resetAuth({ status: 'viewer' })
    render(<NowLinks />)
    const block = screen.getByRole('region', { name: 'Links' })
    // Checking until the links API answers; YSF at once.
    expect(within(block).getByTestId('now-link-dmr-1')).toHaveTextContent('Checking…')
    expect(within(block).getByTestId('now-link-dmr-1').querySelector('dd')).toHaveAttribute('aria-busy', 'true')
    expect(within(block).getByTestId('now-link-ysf')).toHaveTextContent('US-KCWide')
    const ts2 = within(block).getByTestId('now-link-dmr-2')
    await waitFor(() => expect(ts2).toHaveTextContent('and 1 more'))
    expect(ts2.querySelector('dt .visually-hidden')).toHaveTextContent('DMR slot 2')
    expect(ts2.querySelector('[aria-hidden]')).toHaveTextContent('DMR TS2')
    const shown = [...ts2.querySelectorAll('dd [aria-hidden] > span')].map((s) =>
      s.children.length > 0 ? [...s.children].map((c) => c.textContent) : [s.textContent],
    )
    expect(shown).toEqual([['TG 312752'], ['·', 'TG 91', 'World'], ['+1']])
    expect(ts2).toHaveTextContent('TG 312752, TG 91 World and 1 more')
    expect(within(block).getByTestId('now-link-dmr-1')).toHaveTextContent('TG 3100 USA')
    // P25 has no link target: no row. The only control is Open Networks.
    expect(within(block).queryByText(/P25/)).toBeNull()
    expect(within(block).getByRole('link', { name: 'Open Networks' })).toHaveAttribute('href', '/networks')
    expect(within(block).getAllByRole('link')).toHaveLength(1)
    expect(announced()).toBe('')
  })

  it('reads Not reported for DMR when the links API fails, never Not linked', async () => {
    answer({ error: 'no' }, 500)
    resetAuth({ status: 'signed-in', user: { username: 'a', role: 'admin' }, csrf: 't' })
    render(<NowLinks />)
    // Shown and spoken, on both slots.
    expect(await screen.findAllByText('Not reported')).toHaveLength(4)
    expect(screen.queryByText('Not linked')).toBeNull()
  })

  it('signed out with the anonymous view off: Not reported, without asking the links API', () => {
    answer(PROVIDERS)
    resetAuth({ status: 'signed-out' })
    render(<NowLinks />)
    expect(screen.getByTestId('now-link-dmr-1')).toHaveTextContent('Not reported')
    expect(screen.getByTestId('now-link-ysf')).toHaveTextContent('US-KCWide')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('draws nothing without modes, or with no mode that has a link target on', () => {
    resetAuth({ status: 'signed-out' })
    feed.set({ ...SNAP, modes: undefined })
    const { container } = render(<NowLinks />)
    expect(container).toBeEmptyDOMElement()
    act(() => feed.set({ ...SNAP, modes: { P25: { enabled: true } } }))
    expect(container).toBeEmptyDOMElement()
  })

  it('announces a change once, combined, and stays quiet on Linking and replays', () => {
    vi.useFakeTimers()
    resetAuth({ status: 'signed-out' })
    render(<NowLinks />)
    expect(announced()).toBe('')
    // Linking says nothing; the result does, after the 2 s window.
    act(() => feed.set({ ...SNAP, ysf_gateway: { action: 'linking', reflector: 'FCS00290', since } }))
    expect(screen.getByTestId('now-link-ysf')).toHaveTextContent('Linking to FCS00290')
    act(() => feed.set({ ...SNAP, ysf_gateway: linked('FCS00290') }))
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS - 1))
    expect(announced()).toBe('')
    act(() => feed.set({ ...SNAP, ysf_gateway: { action: 'unlinked', since } }))
    act(() => vi.advanceTimersByTime(1))
    expect(announced()).toBe('YSF linked to FCS00290. YSF not linked')
    expect(screen.getByTestId('now-links-announce')).toHaveAttribute('aria-live', 'polite')
    // The same values again (a reconnect): nothing new.
    act(() => feed.set({ ...SNAP, ysf_gateway: { action: 'unlinked', since } }))
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS))
    expect(announced()).toBe('YSF linked to FCS00290. YSF not linked')
  })

  it('shows a failed link or login as a chip', () => {
    resetAuth({ status: 'signed-out' })
    feed.set({
      ...SNAP,
      dmr_networks: { BM: { action: 'failed', state: 'failed', reason: 'login', since } },
      ysf_gateway: { action: 'relinking', reflector: 'US-KCWide', since },
    })
    render(<NowLinks />)
    const chip = (id: string) => screen.getByTestId(id).querySelector('.badge')
    expect(chip('now-link-dmr-1')).toHaveAttribute('data-tone', 'error')
    expect(chip('now-link-dmr-1')).toHaveTextContent('Login failed')
    expect(chip('now-link-ysf')).toHaveAttribute('data-tone', 'warn')
    expect(chip('now-link-ysf')).toHaveTextContent('Relinking to US-KCWide')
  })

  it('shows the M17 and D-Star links from the stream, and says a change', () => {
    vi.useFakeTimers()
    resetAuth({ status: 'signed-out' })
    const m17 = (reflector: string): Snapshot['m17_gateway'] => ({ action: 'linking', reason: 'established', reflector, module: 'C', since })
    const base: Partial<Snapshot> = {
      modes: { 'D-Star': { enabled: true }, M17: { enabled: true } },
      services: { 'm17-gateway': since },
      m17_gateway: m17('M17-M17'),
    }
    // DStarGateway hasn't answered yet: not known.
    feed.set(base)
    render(<NowLinks />)
    const row = (id: string) => screen.getByTestId(`now-link-${id}`)
    expect(screen.getAllByRole('term').map((dt) => dt.querySelector('.visually-hidden')?.textContent)).toEqual(['D-Star', 'M17'])
    expect(row('dstar')).toHaveTextContent('Not reported')
    expect(row('m17').querySelector('bdi.mono')).toHaveTextContent('M17-M17 C')
    expect(row('m17').querySelector('bdi')).toHaveAttribute('translate', 'no')
    // Its first answer is the baseline, then a change is said once.
    act(() => feed.set({ ...base, dstar_links: [{ reflector: 'XRF757 C', protocol: 'dextra', linked: true, outgoing: true }] }))
    expect(row('dstar').querySelector('bdi.mono')).toHaveTextContent('XRF757 C')
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS))
    expect(announced()).toBe('')
    act(() => feed.set({ ...base, dstar_links: [], m17_gateway: m17('M17-USA') }))
    expect(row('dstar')).toHaveTextContent('Not linked')
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS))
    expect(announced()).toBe('D-Star not linked. M17 linked to M17-USA C')
  })
})
