// Settings → Security (decision 53): the anonymous view on or off.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { authState, resetAuth } from '../auth/session.ts'
import { decodeSecurity, saveSecurity } from '../auth/settings.ts'
import { DISPLAY_DEFAULTS, displayPref } from '../prefs/display.ts'
import { clearQueries } from '../query.ts'
import Security from './Security.tsx'

class InertEventSource {
  addEventListener() {}
  close() {}
}

const reply = (body: unknown, status = 200) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let stored: boolean
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  stored = true
  vi.stubGlobal('EventSource', InertEventSource)
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    if (path !== '/api/v1/auth/settings') return new Promise<Response>(() => {})
    if (init?.method === 'PUT') {
      stored = (JSON.parse(init.body as string) as { anonymous_view: boolean }).anonymous_view
      return reply({ applied: true })
    }
    return reply({ anonymous_view: stored })
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  clearQueries()
  window.history.replaceState(null, '', '/')
})

describe('Security settings', () => {
  it('turns the anonymous view off and on again', async () => {
    render(<Security />)
    const box = await screen.findByRole('checkbox', { name: 'Show the dashboard without signing in' })
    expect(box).toBeChecked()
    const save = screen.getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()

    fireEvent.click(box)
    expect(save).toBeEnabled()
    fireEvent.click(save)
    expect(await screen.findByText('Saved. Every page now needs a sign-in.')).toBeInTheDocument()
    expect(stored).toBe(false)
    const put = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT')!
    expect((put[1] as RequestInit).headers).toMatchObject({ 'X-CSRF-Token': 'tok' })

    fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/^Saved. Anyone who opens the dashboard/)).toBeInTheDocument()
    expect(stored).toBe(true)
  })

  it('says one line, with the rest behind the (i) (#571, criterion 8)', async () => {
    render(<Security />)
    const box = await screen.findByRole('checkbox', { name: 'Show the dashboard without signing in' })
    expect(box).toHaveAccessibleDescription('Anyone who can reach this hotspot can view the dashboard, Activity and network status.')
    const about = screen.getByRole('button', { name: 'About Show the dashboard without signing in' })
    fireEvent.click(about)
    expect(document.getElementById(about.getAttribute('aria-controls')!)).toHaveTextContent(
      'On by default. Settings, logs and every change always need a sign-in. In ferrospot.toml this is anonymous_view under [auth].',
    )
  })

  it('says the (i) under the line with Help text: Detailed', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    try {
      render(<Security />)
      const box = await screen.findByRole('checkbox')
      expect(screen.queryByRole('button', { name: /^About/ })).toBeNull()
      expect(box).toHaveAccessibleDescription(/network status\. On by default\. .* anonymous_view under \[auth\]\.$/)
    } finally {
      displayPref.set({ ...DISPLAY_DEFAULTS })
    }
  })

  it('says why a save failed', async () => {
    render(<Security />)
    const box = await screen.findByRole('checkbox')
    fetchMock.mockImplementationOnce(async () => reply({ applied: false, error: 'Set up the station first.' }, 409))
    fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Set up the station first.')).toBeInTheDocument()
    expect(stored).toBe(true)
  })

  it('shows a load error', async () => {
    fetchMock.mockImplementationOnce(async () => reply({}, 500))
    render(<Security />)
    expect(await screen.findByRole('alert')).toHaveTextContent('ran into a problem')
  })

  it('opens in the Settings shell, beside the list (#429)', async () => {
    window.history.replaceState(null, '', '/settings/security')
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Security' })).toBeInTheDocument()
    expect(screen.getByTestId('page-settings-security')).toHaveTextContent('Who may look at the dashboard')
    expect(screen.getByRole('link', { name: 'Settings' , current: false })).toBeInTheDocument()
    const list = screen.getByRole('navigation', { name: 'Settings pages' })
    expect(within(list).getByRole('link', { current: 'page' })).toHaveAttribute('href', '/settings/security')
    expect(await screen.findByTestId('anonymous-view')).toBeChecked()
  })
})

describe('saveSecurity', () => {
  it('reports every way it can fail', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    expect(await saveSecurity({ anonymous_view: false })).toMatch(/did not answer/)
    fetchMock.mockResolvedValueOnce(new Response('nope', { status: 500 }))
    expect(await saveSecurity({ anonymous_view: false })).toBe(
      'The hotspot ran into a problem answering. Open System → Logs to see why, then try again.',
    )
    fetchMock.mockResolvedValueOnce(reply({ error: 'internal server error' }, 500))
    expect(await saveSecurity({ anonymous_view: false })).toMatch(/Open System → Logs/)
    fetchMock.mockResolvedValueOnce(reply({ error: 'Sign in first.' }, 401))
    expect(await saveSecurity({ anonymous_view: false })).toMatch(/Sign in again/)
    expect(authState()).toEqual({ status: 'signed-out', expired: true })
    // Without a session there is no CSRF token to send.
    fetchMock.mockResolvedValueOnce(reply({ applied: true }))
    expect(await saveSecurity({ anonymous_view: true })).toBeUndefined()
    expect((fetchMock.mock.lastCall![1] as RequestInit).headers).not.toHaveProperty('X-CSRF-Token')
  })

  it('reads only the setting', () => {
    expect(decodeSecurity({ anonymous_view: false })).toEqual({ anonymous_view: false })
    expect(() => decodeSecurity({ anonymous_view: 'no' })).toThrow()
  })
})
