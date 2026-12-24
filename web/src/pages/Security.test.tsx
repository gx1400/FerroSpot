// Settings → Security (decision 53): the anonymous view on or off.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { authState, resetAuth } from '../auth/session.ts'
import { decodeSecurity, saveSecurity } from '../auth/settings.ts'
import { demoHttps, type DemoHttpsState } from '../demo/https.ts'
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

  it('says why a save failed', async () => {
    render(<Security />)
    const box = await screen.findByRole('checkbox')
    fetchMock.mockImplementationOnce(async () => reply({ applied: false, error: 'Set up the station first.' }, 409))
    fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Set up the station first.')).toBeInTheDocument()
    expect(stored).toBe(true)
  })

  it('shows a load error in its own section, with Try again', async () => {
    const answer = fetchMock.getMockImplementation() as (path: string, init?: RequestInit) => Promise<Response>
    let failed = false
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/v1/auth/settings' && !failed) {
        failed = true
        return reply({}, 500)
      }
      return answer(path, init)
    })
    render(<Security />)
    const signIn = screen.getByRole('region', { name: 'Sign-in' })
    expect(await within(signIn).findByRole('alert')).toHaveTextContent('ran into a problem')
    expect(within(screen.getByRole('region', { name: 'HTTPS' })).queryByRole('alert')).toBeNull()
    fireEvent.click(within(signIn).getByRole('button', { name: 'Try again' }))
    expect(await within(signIn).findByRole('checkbox')).toBeChecked()
  })

  it('opens in the Settings shell, beside the list (#429)', async () => {
    window.history.replaceState(null, '', '/settings/security')
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Security' })).toBeInTheDocument()
    expect(screen.getByTestId('page-settings-security')).toHaveTextContent('Sign-in and HTTPS.')
    expect(screen.getByRole('link', { name: 'Settings' , current: false })).toBeInTheDocument()
    const list = screen.getByRole('navigation', { name: 'Settings pages' })
    expect(within(list).getByRole('link', { current: 'page' })).toHaveAttribute('href', '/settings/security')
    expect(await screen.findByTestId('anonymous-view')).toBeChecked()
  })
})

describe('HTTPS section (#100 part C1)', () => {
  const NOW = Date.UTC(2026, 11, 21, 15, 0)
  const serve = (state: DemoHttpsState | 'fail') => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path === '/api/v1/auth/settings') return reply({ anonymous_view: true })
      if (path !== '/api/v1/https') return new Promise<Response>(() => {})
      return state === 'fail' ? reply({}, 500) : reply(demoHttps(state, NOW))
    })
  }
  const section = () => screen.getByRole('region', { name: 'HTTPS' })

  it('comes after Sign-in, each under its own heading, with Save only in Sign-in', async () => {
    serve('on')
    render(<Security />)
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(headings).toEqual(['Sign-in', 'HTTPS'])
    expect(await within(section()).findByTestId('https-state')).toHaveTextContent('On, port 8443. Own certificate files.')
    expect(within(section()).queryByRole('button', { name: 'Save' })).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Sign-in' })).getByRole('button', { name: 'Save' })).toBeInTheDocument()
  })

  it('shows only the state line when off', async () => {
    serve('off')
    render(<Security />)
    const line = await within(section()).findByTestId('https-state')
    expect(line).toHaveTextContent('Off. The dashboard is served over plain HTTP.')
    expect(section().querySelectorAll('p')).toHaveLength(1)
  })

  it('shows a degraded state with the problem, its next step and since when', async () => {
    serve('degraded')
    render(<Security now={() => NOW} />)
    const line = await within(section()).findByTestId('https-state')
    expect(line).toHaveAttribute('data-tone', 'warn')
    expect(line).toHaveTextContent('On, with a problem. Still serving the certificate it had.')
    expect(line.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    const lines = [...within(section()).getByTestId('https-problem').querySelectorAll('p')].map((p) => p.textContent)
    expect(lines[0]).toBe("The private key doesn't belong to the certificate.")
    expect(lines[1]).toBe('Choose the key file that was created together with this certificate.')
    expect(lines[2]).toMatch(/^Since \d/)
    expect(within(section()).queryByRole('link', { name: 'Open over HTTPS' })).toBeNull()
  })

  it('shows Not serving with the problem in the reader’s words', async () => {
    serve('error')
    render(<Security />)
    expect(await within(section()).findByTestId('https-state')).toHaveTextContent(/^Not serving\.$/)
    expect(within(section()).getByTestId('https-problem')).toHaveTextContent('Port 8443 is already used by another program.')
  })

  it('offers Open over HTTPS while on, from a plain-HTTP page', async () => {
    serve('on')
    window.history.replaceState(null, '', '/settings/security')
    render(<Security />)
    const link = await within(section()).findByRole('link', { name: 'Open over HTTPS' })
    // jsdom's page is http://localhost:3000, which the certificate doesn't name.
    expect(link).toHaveAttribute('href', 'https://hotspot.example.net:8443/settings/security')
  })

  it('keeps a failed HTTPS read to its own section, with Try again', async () => {
    serve('fail')
    render(<Security />)
    expect(await within(section()).findByRole('alert')).toHaveTextContent('ran into a problem')
    expect(await screen.findByRole('checkbox', { name: 'Show the dashboard without signing in' })).toBeChecked()
    serve('starting')
    fireEvent.click(within(section()).getByRole('button', { name: 'Try again' }))
    expect(await within(section()).findByTestId('https-state')).toHaveTextContent('Starting…')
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
