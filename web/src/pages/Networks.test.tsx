// Networks page (#241): each mode's links, and the link control when signed in.
import { render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import type { Snapshot } from '../feed.ts'
import { resetLinks } from '../links/store.ts'
import { ROUTES } from '../routes.ts'
import Networks from './Networks.tsx'

const conn = vi.hoisted(() => ({ snapshot: undefined as Partial<Snapshot> | undefined }))
vi.mock('../connection.ts', () => ({
  feedSlice: (...keys: string[]) => keys,
  useFeedSlice: () => ({ stream: 'open', snapshot: conn.snapshot }),
}))

const route = ROUTES.find((r) => r.id === 'networks')!

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ providers: [] }), { status: 200 })))
})

afterEach(() => {
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
  resetAuth()
  resetLinks()
})

describe('Networks page', () => {
  it('shows an M17 hotspot its reflector with the link control under it, and nothing for a hotspot without M17 (#275, #704)', async () => {
    window.history.replaceState(null, '', '/networks')
    resetAuth({ status: 'signed-in', user: { username: 'a', role: 'admin' }, csrf: 't' })
    conn.snapshot = {
      services: { 'm17-gateway': '2026-12-20T20:00:00Z' },
      modes: { DMR: { enabled: false }, YSF: { enabled: false }, M17: { enabled: true, supported: true } },
      m17_gateway: { action: 'linking', reason: 'established', reflector: 'M17-M17', module: 'C', since: '2026-12-20T19:50:00Z' },
      last_heard: [],
    }
    const m17Provider = {
      mode: 'm17',
      call_mode: 'M17',
      capabilities: {
        how: 'restart',
        actions: ['link', 'unlink'],
        targets: { kind: 'm17-reflectors', reflectors: ['M17-M17'], current: { reflector: 'M17-M17', module: 'C' } },
      },
    }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ providers: [m17Provider] }), { status: 200 })))
    const { unmount } = render(<Networks route={route} />)
    const m17 = screen.getByRole('region', { name: 'M17' })
    expect(within(m17).getByTestId('networks-row-m17')).toHaveTextContent('Linked to M17-M17 C')
    // The control sits under the row, which stays the only state line.
    expect(await within(m17).findByLabelText('Find an M17 reflector')).toBeInTheDocument()
    expect(within(m17).getByRole('button', { name: 'Unlink' })).toBeInTheDocument()
    expect(within(m17).getAllByText(/Linked to/)).toHaveLength(1)
    // An M17 radio runs nothing else: no DMR or YSF section telling the
    // operator to turn on a mode it can't run.
    expect(screen.queryByRole('region', { name: 'DMR' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'YSF' })).toBeNull()
    expect(screen.queryByText(/Turn it on in Settings/)).toBeNull()
    unmount()
    conn.snapshot = { ...conn.snapshot, modes: { DMR: { enabled: true }, YSF: { enabled: true } }, m17_gateway: undefined }
    render(<Networks route={route} />)
    expect(screen.queryByRole('region', { name: 'M17' })).toBeNull()
  })

  it('lists only M17 as off on an M17 hotspot with M17 turned off, and nothing of DMR or YSF (#275, #415)', () => {
    conn.snapshot = {
      services: {},
      modes: { DMR: { enabled: false }, YSF: { enabled: false }, M17: { enabled: false } },
      last_heard: [],
    }
    render(<Networks route={route} />)
    expect(screen.queryByRole('region', { name: 'M17' })).toBeNull()
    expect(screen.getByRole('list', { name: 'Off:' })).toHaveTextContent('M17')
    expect(within(screen.getByRole('list', { name: 'Off:' })).getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByTestId('networks-none-on')).toHaveTextContent('No mode with a network is on.')
    expect(screen.queryByRole('region', { name: 'DMR' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'YSF' })).toBeNull()
  })

  it('has a tile only for a mode that is on, and lists the ones that are off as quiet pills (#415)', () => {
    resetAuth({ status: 'viewer' })
    conn.snapshot = {
      services: { 'dmr-gateway': '2026-12-20T20:00:00Z' },
      modes: { DMR: { enabled: true }, YSF: { enabled: false } },
      last_heard: [],
    }
    render(<Networks route={route} />)
    expect(screen.getByRole('region', { name: 'DMR' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'YSF' })).toBeNull()
    expect(screen.queryByText(/is off on this hotspot/)).toBeNull()
    // The row sits right under the heading, above the first tile (line 4),
    // and is a list named by its visible label (line 12).
    const page = screen.getByRole('region', { name: 'Networks' })
    expect(page.querySelector('h1 + *')).toHaveAttribute('data-testid', 'off-modes')
    expect(page.querySelector('h1 + * + *')).toHaveClass('networks-mode')
    const off = screen.getByRole('list', { name: 'Off:' })
    expect(within(off).getAllByRole('listitem').map((li) => li.textContent?.replace('·', ''))).toEqual(['YSF'])
    // Neutral, no icon, no warning words (line 6).
    expect(screen.getByTestId('off-mode-YSF')).toHaveAttribute('data-tone', 'neutral')
    expect(screen.getByTestId('off-mode-YSF').querySelector('.badge-icon')).toBeNull()
    expect(screen.getByTestId('off-modes')).not.toHaveTextContent(/Disabled/)
    // Signed out: plain text, no link, no sign-in prompt of its own (line 8).
    expect(within(off).queryByRole('link')).toBeNull()
    expect(screen.getByTestId('off-modes')).not.toHaveTextContent(/Sign in/)
    expect(screen.queryByTestId('networks-none-on')).toBeNull()
  })

  it('makes each off pill a link to Settings → Modes for someone signed in (#415)', () => {
    resetAuth({ status: 'signed-in', user: { username: 'a', role: 'admin' }, csrf: 't' })
    conn.snapshot = {
      services: {},
      modes: { 'D-Star': { enabled: false }, DMR: { enabled: false }, YSF: { enabled: false } },
      last_heard: [],
    }
    render(<Networks route={route} />)
    const off = screen.getByRole('list', { name: 'Off:' })
    // MODE_ORDER (line 5), the visible text first in the name (line 7).
    const links = within(off).getAllByRole('link')
    expect(links.map((a) => a.getAttribute('aria-label'))).toEqual([
      'D-Star, off. Open Settings → Modes',
      'DMR, off. Open Settings → Modes',
      'YSF, off. Open Settings → Modes',
    ])
    for (const a of links) {
      expect(a).toHaveAttribute('href', '/settings/modes')
      expect(a).toHaveAttribute('title', a.getAttribute('aria-label'))
      // Only the mode's name stays out of translation, not the link's label.
      expect(a.querySelector('.off-name')).toHaveAttribute('translate', 'no')
      expect(a.closest('[translate]')).toBeNull()
    }
    // Every networked mode off (line 9): the empty line, with the way to Modes.
    const none = screen.getByTestId('networks-none-on')
    expect(none).toHaveTextContent('No mode with a network is on. Turn one on in Settings → Modes.')
    expect(within(none).getByRole('link', { name: 'Settings → Modes' })).toHaveAttribute('href', '/settings/modes')
    expect(screen.queryByRole('region', { name: 'DMR' })).toBeNull()
  })

  it('shows both tiles, Waiting, and no off row before the config is known (#415 line 3)', () => {
    conn.snapshot = { services: {}, last_heard: [] }
    render(<Networks route={route} />)
    expect(screen.getByRole('region', { name: 'DMR' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'YSF' })).toBeInTheDocument()
    expect(screen.queryByTestId('off-modes')).toBeNull()
    expect(screen.queryByTestId('networks-none-on')).toBeNull()
  })

  it('keeps a tile with a problem, never moving it to the off row (#415 line 2)', () => {
    conn.snapshot = {
      services: {},
      modes: { DMR: { enabled: true }, YSF: { enabled: true } },
      ysf_gateway: { action: 'unlinked', since: '2026-12-20T20:00:00Z' },
      last_heard: [],
    }
    render(<Networks route={route} />)
    expect(screen.getByRole('region', { name: 'YSF' })).toBeInTheDocument()
    expect(screen.queryByTestId('off-modes')).toBeNull()
  })

  it('adds and drops tiles live, and moves focus to the heading when its tile leaves (#415 line 10)', async () => {
    resetAuth({ status: 'signed-in', user: { username: 'a', role: 'admin' }, csrf: 't' })
    conn.snapshot = { services: {}, modes: { DMR: { enabled: true }, YSF: { enabled: true } }, last_heard: [] }
    const { rerender } = render(<Networks route={route} />)
    const ysf = screen.getByRole('region', { name: 'YSF' })
    const heading = within(ysf).getByRole('heading', { level: 2 })
    heading.tabIndex = -1
    heading.focus()
    expect(document.activeElement).toBe(heading)
    conn.snapshot = { ...conn.snapshot, modes: { DMR: { enabled: true }, YSF: { enabled: false } } }
    rerender(<Networks route={route} />)
    expect(screen.queryByRole('region', { name: 'YSF' })).toBeNull()
    expect(screen.getByRole('list', { name: 'Off:' })).toHaveTextContent('YSF')
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Networks' }))
    // Back on: the tile returns, the row goes, focus stays where it is.
    conn.snapshot = { ...conn.snapshot, modes: { DMR: { enabled: true }, YSF: { enabled: true } } }
    rerender(<Networks route={route} />)
    expect(screen.getByRole('region', { name: 'YSF' })).toBeInTheDocument()
    expect(screen.queryByTestId('off-modes')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Networks' }))
  })

  it('leaves focus on the page body when a tile it left for nowhere goes later (#415 line 10)', async () => {
    conn.snapshot = { services: {}, modes: { DMR: { enabled: true }, YSF: { enabled: true } }, last_heard: [] }
    const { rerender } = render(<Networks route={route} />)
    const dmr = within(screen.getByRole('region', { name: 'DMR' })).getByRole('heading', { level: 2 })
    const ysf = within(screen.getByRole('region', { name: 'YSF' })).getByRole('heading', { level: 2 })
    dmr.tabIndex = -1
    ysf.tabIndex = -1
    // From one tile to the other: the page knows focus is in YSF now.
    dmr.focus()
    ysf.focus()
    // A click on empty space: focus goes to the body, with no new target.
    ysf.blur()
    await Promise.resolve()
    expect(document.activeElement).toBe(document.body)
    conn.snapshot = { ...conn.snapshot, modes: { DMR: { enabled: true }, YSF: { enabled: false } } }
    rerender(<Networks route={route} />)
    expect(document.activeElement).toBe(document.body)
  })

  it('leaves focus alone when a tile it isn\'t in leaves (#415 line 10)', () => {
    conn.snapshot = { services: {}, modes: { DMR: { enabled: true }, YSF: { enabled: true } }, last_heard: [] }
    const { rerender } = render(<Networks route={route} />)
    const dmr = within(screen.getByRole('region', { name: 'DMR' })).getByRole('heading', { level: 2 })
    dmr.tabIndex = -1
    dmr.focus()
    conn.snapshot = { ...conn.snapshot, modes: { DMR: { enabled: true }, YSF: { enabled: false } } }
    rerender(<Networks route={route} />)
    expect(document.activeElement).toBe(dmr)
  })

  it('shows the links to a viewer, without controls', async () => {
    window.history.replaceState(null, '', '/networks')
    resetAuth({ status: 'viewer' })
    conn.snapshot = {
      services: { 'ysf-gateway': '2026-12-20T20:00:00Z' },
      ysf_link: 'US-KCWide',
      ysf_gateway: { action: 'linking', reflector: 'US-KCWide', since: '2026-12-20T20:00:00Z' },
      modes: { DMR: { enabled: false }, YSF: { enabled: true } },
      last_heard: [],
    }
    const ysfProvider = { mode: 'ysf', call_mode: 'YSF', capabilities: { how: 'live', actions: ['link', 'unlink'] }, state: {} }
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ providers: [ysfProvider] }), { status: 200 }))
    render(<Networks route={route} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Networks' })).toBeInTheDocument()
    // No lead line under the h1 (#575): only the quiet off row (#415).
    expect(screen.getByRole('region', { name: 'Networks' }).querySelector('h1 + *')).toHaveAttribute('data-testid', 'off-modes')
    const ysf = screen.getByRole('region', { name: 'YSF' })
    expect(within(ysf).getByTestId('networks-row-ysf')).toHaveTextContent('US-KCWide')
    expect(screen.queryByRole('region', { name: 'DMR' })).toBeNull()
    expect(screen.getByRole('list', { name: 'Off:' })).toHaveTextContent('DMR')
    // What's linked shows signed out too (#509), once: in the row's pill, not
    // again in the link control (#415 line 20). The controls are a sign-in line.
    expect(await within(ysf).findByTestId('link-sign-in-ysf')).toHaveTextContent('Sign in to change links.')
    expect(within(ysf).queryByTestId('link-now-ysf')).toBeNull()
    expect(within(ysf).getAllByText(/US-KCWide/)).toHaveLength(1)
    // Signing in returns to this page (UI criteria E, line 16).
    expect(within(within(ysf).getByTestId('link-sign-in-ysf')).getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login?next=%2Fnetworks',
    )
    expect(within(ysf).queryByRole('searchbox')).toBeNull()
  })

  it('has the link control for someone signed in', async () => {
    resetAuth({ status: 'signed-in', user: { username: 'a', role: 'admin' }, csrf: 't' })
    conn.snapshot = undefined
    render(<Networks route={route} />)
    expect(screen.queryByText('Sign in to change links.')).toBeNull()
    expect(within(screen.getByRole('region', { name: 'DMR' })).getByTestId('networks-row-dmr')).toBeInTheDocument()
    expect(await screen.findAllByText('Checking what this hotspot can change…')).toHaveLength(2)
  })
})
