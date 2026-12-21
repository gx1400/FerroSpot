// The Networks card links a DMR network's *Auth failed* row to its login
// fields in Settings, for someone signed in only (#440).
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import type { NetworkLink, Snapshot } from '../feed.ts'
import { NetworksCard } from './cards.tsx'
import { authFailedNetworks, type NetworksSnapshot } from './tiles.ts'

const link = (over: Partial<NetworkLink>): NetworkLink => ({ action: 'linking', since: 't', ...over })

const snapshot = (reports: Record<string, NetworkLink>, enabled = true): NetworksSnapshot & Pick<Snapshot, 'connected'> => ({
  connected: true,
  services: { 'dmr-gateway': 't' },
  modes: { DMR: { enabled: true, supported: true }, YSF: { enabled: false, supported: true } },
  station: {
    dmr_id: 1234567,
    modem: 'serial',
    dmr: {
      networks: [
        { name: 'BM', enabled, address: 'master.brandmeister.network', port: 62031 },
        { name: 'TGIF', enabled: true, address: 'tgif.network', port: 62031 },
      ],
    },
  } as NetworksSnapshot['station'],
  dmr_networks: reports,
})

afterEach(() => {
  resetAuth()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('networks whose password was refused', () => {
  it('are the configured, enabled ones reporting Auth failed', () => {
    const failed = link({ action: 'failed', reason: 'auth' })
    expect([...authFailedNetworks(snapshot({ BM: failed, TGIF: link({ state: 'logged_in' }) }))]).toEqual(['BM'])
    // Another refusal, an older report, a network turned off: none.
    expect(authFailedNetworks(snapshot({ BM: link({ action: 'failed', reason: 'login' }) })).size).toBe(0)
    expect(authFailedNetworks(snapshot({ BM: link({ action: 'unlinked', reason: 'auth' }) })).size).toBe(0)
    expect(authFailedNetworks(snapshot({ BM: failed }, false)).size).toBe(0)
    // A network the gateway reports that isn't in the config has no fields.
    expect(authFailedNetworks(snapshot({ Other: failed })).size).toBe(0)
    expect(authFailedNetworks({ services: {}, dmr_networks: { BM: failed } }).size).toBe(0)
    expect(authFailedNetworks(undefined).size).toBe(0)
  })
})

describe('the Networks card', () => {
  const card = (s: NetworksSnapshot) => render(<NetworksCard feed={{ stream: 'open', snapshot: s as Snapshot }} />)

  it('links Auth failed to that network’s password in Settings, signed in', () => {
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    card(snapshot({ BM: link({ action: 'failed', reason: 'auth' }), TGIF: link({ action: 'failed', reason: 'login' }) }))
    const a = within(screen.getByTestId('dmr-link-BM')).getByRole('link', { name: 'Check the password for BM' })
    expect(a).toHaveAttribute('href', '/settings/networks?network=BM')
    // Login failed (not the password) has no link.
    expect(within(screen.getByTestId('dmr-link-TGIF')).queryByRole('link')).toBeNull()
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    act(() => {
      fireEvent.click(a)
    })
    expect(window.location.pathname + window.location.search).toBe('/settings/networks?network=BM')
  })

  it('has no link for a viewer, or once the login works', () => {
    resetAuth({ status: 'viewer' })
    const { unmount } = card(snapshot({ BM: link({ action: 'failed', reason: 'auth' }) }))
    expect(screen.getByTestId('dmr-link-BM')).toHaveTextContent('Auth failed')
    expect(screen.queryByRole('link', { name: /Check the password/ })).toBeNull()
    unmount()
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    card(snapshot({ BM: link({ state: 'logged_in' }) }))
    expect(screen.queryByRole('link', { name: /Check the password/ })).toBeNull()
  })
})
