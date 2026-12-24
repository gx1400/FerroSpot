// The dashboard's way into setup (#127): signed in, an unconfigured or
// invalid hotspot sends the tab to /setup once; a viewer is never sent.
import { render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import type { Snapshot } from '../feed.ts'
import SetupEntry from './entry.tsx'
import { REDIRECTED_KEY, resetSent, sentBefore } from './redirect.ts'

const feed = vi.hoisted(() => ({ snapshot: undefined as Partial<Snapshot> | undefined }))
vi.mock('../connection.ts', () => ({
  feedSlice: () => ({}),
  useFeedSlice: () => ({ stream: 'open', snapshot: feed.snapshot }),
}))

function configStatus(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
  )
}

beforeEach(() => {
  sessionStorage.clear()
  resetSent()
  feed.snapshot = undefined
  window.history.replaceState(null, '', '/')
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetAuth()
})

describe('signed in', () => {
  it('sends the tab to setup once when there is no config', async () => {
    configStatus({ present: false, valid: false })
    const { unmount } = render(<SetupEntry />)
    await waitFor(() => expect(window.location.pathname).toBe('/setup'))
    expect(sessionStorage.getItem(REDIRECTED_KEY)).toBe('1')
    unmount()
    // Back on the dashboard: it stays.
    window.history.replaceState(null, '', '/')
    render(<SetupEntry />)
    await new Promise((r) => setTimeout(r, 20))
    expect(window.location.pathname).toBe('/')
  })

  it('sends it for a config with mistakes, not for a valid one', async () => {
    configStatus({ present: true, valid: true })
    const { unmount } = render(<SetupEntry />)
    await new Promise((r) => setTimeout(r, 20))
    expect(window.location.pathname).toBe('/')
    unmount()
    configStatus({ present: true, valid: false })
    render(<SetupEntry />)
    await waitFor(() => expect(window.location.pathname).toBe('/setup'))
  })

  it('sends it for a config that parses but breaks a rule: setup opens it and lists them', async () => {
    configStatus({
      present: true,
      valid: false,
      error: 'config failed validation: station.callsign: must be 3-8 uppercase letters and digits',
      errors: [
        { path: 'station.callsign', kind: 'invalid_value', message: 'must be 3-8 uppercase letters and digits' },
      ],
    })
    render(<SetupEntry />)
    await waitFor(() => expect(window.location.pathname).toBe('/setup'))
  })

  // Setup can't open a file that doesn't parse (`GET /config` answers 409):
  // sending the tab there would only send it back (NFR-11).
  it.each([
    ['a syntax error', 'syntax', 'line 3, column 8: expected `=`'],
    ['an unclosed table', 'unclosed_table', 'line 6, column 7: unclosed table, expected `]`'],
    ['an unknown key', 'unknown_key', 'line 9, column 1: unknown field `nope`'],
  ])('stays on the dashboard for a config with %s', async (_, kind, where) => {
    configStatus({
      present: true,
      valid: false,
      error: `config is not valid TOML: ${where}`,
      errors: [{ path: '', kind, line: 3, column: 8, message: 'a mistake' }],
    })
    render(<SetupEntry />)
    await new Promise((r) => setTimeout(r, 20))
    expect(window.location.pathname).toBe('/')
    expect(sessionStorage.getItem(REDIRECTED_KEY)).toBeNull()
  })
})

describe('anonymous viewer', () => {
  it('is never sent, nor while the session is checked', async () => {
    configStatus({ present: false, valid: false })
    for (const status of ['viewer', 'checking'] as const) {
      resetAuth({ status })
      const { container, unmount } = render(<SetupEntry />)
      await new Promise((r) => setTimeout(r, 20))
      expect(container).toBeEmptyDOMElement()
      expect(window.location.pathname).toBe('/')
      unmount()
    }
  })
})

describe('the once-per-tab rule', () => {
  it('falls back to once per page load without storage', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {},
    }
    expect(sentBefore(broken)).toBe(false)
    expect(sentBefore(broken)).toBe(true)
    resetSent()
    expect(sentBefore(undefined)).toBe(false)
  })
})
