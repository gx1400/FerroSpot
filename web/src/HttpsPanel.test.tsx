import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpsPanel } from './HttpsPanel.tsx'
import type { HttpsStatus } from './https.ts'
import { HTTPS_BUSY_MS, HTTPS_REFRESH_MS, useHttps } from './useHttps.ts'

const NOW = Date.UTC(2027, 0, 10, 12)
const nowS = NOW / 1000
const DAY = 86_400

const OFF: HttpsStatus = {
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
  saved: { mode: 'off', port: 8443, redirect_http: false, extra_names: [] },
}

const SERVING: HttpsStatus = {
  ...OFF,
  mode: 'self_signed',
  state: 'serving',
  port: 8443,
  redirect_http: true,
  certificate: {
    names: ['localhost', 'hotspot.local'],
    not_before: nowS - DAY,
    not_after: nowS + 300 * DAY,
    fingerprint_sha256: 'AB:CD:EF',
    issuer: 'CN=FerroSpot hotspot',
    self_signed: true,
  },
  next_renewal: nowS + 270 * DAY,
}

/** Record every request; answer each path from `routes` (default 200 {}). */
function mockFetch(routes: Record<string, [number, unknown?]> = {}) {
  const fn = vi.fn((path: string, _init?: RequestInit) => {
    const [status, body] = routes[path] ?? [200, {}]
    return Promise.resolve(
      new Response(body === undefined ? null : JSON.stringify(body), { status }),
    )
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function show(data: HttpsStatus) {
  const reload = vi.fn()
  render(<HttpsPanel load={{ state: 'ok', data }} now={NOW} reload={reload} />)
  return reload
}

function openForm() {
  fireEvent.click(screen.getByText('Change HTTPS settings'))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('HttpsPanel', () => {
  it('renders nothing until the status is known', () => {
    const { container } = render(
      <HttpsPanel load={{ state: 'loading' }} now={NOW} reload={() => {}} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('explains that HTTPS is optional while off', () => {
    show(OFF)
    expect(screen.getByText(/Optional\. The dashboard works over plain HTTP/)).toBeInTheDocument()
    expect(screen.queryByTestId('https-details')).toBeNull()
    expect(screen.queryByText('Try again now')).toBeNull()
  })

  it('asks for the station settings first when there is no config', () => {
    show({ ...OFF, saved: null })
    expect(screen.getByText(/Save the station settings first/)).toBeInTheDocument()
    expect(screen.queryByText('Change HTTPS settings')).toBeNull()
  })

  it('shows the certificate, address and renewal while serving', () => {
    show(SERVING)
    const d = screen.getByTestId('https-details')
    expect(within(d).getByText('Self-signed certificate')).toBeInTheDocument()
    expect(within(d).getByText('localhost, hotspot.local')).toBeInTheDocument()
    expect(within(d).getByText('AB:CD:EF')).toBeInTheDocument()
    expect(within(d).getByText('Itself (self-signed)')).toBeInTheDocument()
    expect(within(d).getByText(/compare the fingerprint/)).toBeInTheDocument()
    expect(within(d).getByText('in 300 days')).toBeInTheDocument()
    expect(within(d).getByText('in 270 days')).toBeInTheDocument()
    expect(within(d).getByText('Plain HTTP redirects here')).toBeInTheDocument()
    const link = within(d).getByRole('link')
    expect(link.getAttribute('href')).toMatch(/^https:\/\/[^/:]+:8443\/$/)
  })

  it('shows a CA-issued certificate by its issuer', () => {
    show({
      ...SERVING,
      mode: 'acme',
      redirect_http: false,
      certificate: { ...SERVING.certificate!, self_signed: false, issuer: "CN=Let's Encrypt R11" },
      activity: 'Requesting a certificate from the ACME server…',
    })
    expect(screen.getByText("CN=Let's Encrypt R11")).toBeInTheDocument()
    expect(screen.queryByText('Plain HTTP redirects here')).toBeNull()
    expect(screen.getByText('Requesting a certificate from the ACME server…')).toBeInTheDocument()
    // ACME can always be retried.
    expect(screen.getByText('Try again now')).toBeInTheDocument()
  })

  it('shows the problem, its next step and a retry', async () => {
    const fetch = mockFetch()
    const reload = show({
      ...OFF,
      mode: 'files',
      state: 'error',
      last_error: { message: "The key doesn't match.", next_step: 'Choose the matching key.' },
      last_error_at: nowS - 60,
    })
    const p = screen.getByTestId('https-problem')
    expect(p).toHaveAttribute('role', 'alert')
    expect(within(p).getByText("The key doesn't match.")).toBeInTheDocument()
    expect(within(p).getByText('Choose the matching key.')).toBeInTheDocument()
    expect(within(p).getByText(/^Since /)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Try again now'))
    await waitFor(() => expect(reload).toHaveBeenCalled())
    expect(fetch).toHaveBeenCalledWith(
      '/api/v1/https/retry',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('reports a refused retry', async () => {
    mockFetch({ '/api/v1/https/retry': [500] })
    show({ ...OFF, mode: 'acme', state: 'error', last_error: { message: 'x', next_step: '' } })
    fireEvent.click(screen.getByText('Try again now'))
    expect(
      await screen.findByText("The station didn't accept this (HTTP 500)."),
    ).toBeInTheDocument()
  })
})

describe('HTTPS settings form', () => {
  const body = (fetch: ReturnType<typeof mockFetch>, path: string) => {
    const call = fetch.mock.calls.find(([p]) => p === path)
    return call ? JSON.parse(String(call[1]?.body)) : undefined
  }

  it('saves a Let’s Encrypt setup with DNS-01', async () => {
    const fetch = mockFetch()
    const reload = show(OFF)
    openForm()
    // Off: no port or redirect fields yet.
    expect(screen.queryByLabelText('HTTPS port')).toBeNull()
    fireEvent.click(screen.getByLabelText(/Let's Encrypt \(ACME\)/))
    fireEvent.change(screen.getByLabelText('Domain names'), {
      target: { value: 'hotspot.example.org' },
    })
    fireEvent.change(screen.getByLabelText('Contact email (optional)'), {
      target: { value: 'op@example.org' },
    })
    fireEvent.click(screen.getByLabelText(/Through your DNS server/))
    fireEvent.change(screen.getByLabelText('Server'), { target: { value: 'ns.example.org' } })
    fireEvent.change(screen.getByLabelText('Zone'), { target: { value: 'example.org' } })
    fireEvent.change(screen.getByLabelText('TSIG key name'), { target: { value: 'ferrospot' } })
    fireEvent.change(screen.getByLabelText('TSIG algorithm'), {
      target: { value: 'hmac-sha512' },
    })
    fireEvent.click(screen.getByLabelText(/Send plain HTTP visitors to HTTPS/))
    fireEvent.click(screen.getByLabelText(/I accept the certificate authority/))
    fireEvent.click(screen.getByText('Save HTTPS settings'))
    expect(await screen.findByText('Saved. HTTPS updates in a moment.')).toBeInTheDocument()
    expect(reload).toHaveBeenCalled()
    expect(body(fetch, '/api/v1/https/settings')).toMatchObject({
      mode: 'acme',
      port: 8443,
      redirect_http: true,
      acme: {
        domains: ['hotspot.example.org'],
        contact_email: 'op@example.org',
        accept_terms: true,
        challenge: 'dns-01',
        http01_port: 8081,
        dns: { server: 'ns.example.org', zone: 'example.org', tsig_algorithm: 'hmac-sha512' },
      },
    })
  })

  it('asks for a separate challenge port for HTTP-01, never the dashboard port', async () => {
    const fetch = mockFetch()
    show(OFF)
    openForm()
    fireEvent.click(screen.getByLabelText(/Let's Encrypt \(ACME\)/))
    // DNS-01 is first and preselected; HTTP-01 needs the challenge port.
    expect(screen.getByLabelText(/DNS-01, recommended/)).toBeChecked()
    expect(screen.queryByLabelText('Challenge port')).toBeNull()
    fireEvent.click(screen.getByLabelText(/Over the internet \(HTTP-01\)/))
    // Back to DNS-01 and over again: the choice follows each click.
    fireEvent.click(screen.getByLabelText(/DNS-01, recommended/))
    expect(screen.getByLabelText(/DNS-01, recommended/)).toBeChecked()
    expect(screen.queryByLabelText('Challenge port')).toBeNull()
    fireEvent.click(screen.getByLabelText(/Over the internet \(HTTP-01\)/))
    expect(screen.getByText(/never forward the dashboard's own port/)).toBeInTheDocument()
    const port = screen.getByLabelText('Challenge port')
    expect(port).toHaveValue('8081')
    fireEvent.change(port, { target: { value: '8090' } })
    fireEvent.change(screen.getByLabelText('Domain names'), {
      target: { value: 'hotspot.example.org' },
    })
    fireEvent.click(screen.getByLabelText(/I accept the certificate authority/))
    fireEvent.click(screen.getByText('Save HTTPS settings'))
    await screen.findByText('Saved. HTTPS updates in a moment.')
    expect(body(fetch, '/api/v1/https/settings')).toMatchObject({
      acme: { challenge: 'http-01', http01_port: 8090, dns: null },
    })
  })

  it('shows the challenge listener only while an order has it open', () => {
    show({ ...SERVING, mode: 'acme', challenge_port: 8081 })
    const d = screen.getByTestId('https-details')
    const chip = within(d).getByTestId('https-challenge')
    expect(chip).toHaveTextContent('Challenge listener open on :8081')
    expect(chip).toHaveAttribute('data-tone', 'warn')
    expect(within(d).getByText(/Open only while the certificate authority/)).toBeInTheDocument()
    expect(within(d).getByText(/Forward\s+port 80 on your router here/)).toBeInTheDocument()
  })

  it('says nothing about the challenge listener between orders', () => {
    show({ ...SERVING, mode: 'acme', challenge_port: null })
    const d = screen.getByTestId('https-details')
    expect(within(d).queryByText(/Challenge listener open/)).toBeNull()
  })

  it('shows the redirect as opt-in and off by default', () => {
    show({ ...SERVING, redirect_http: false, saved: { ...OFF.saved!, mode: 'self_signed' } })
    openForm()
    const box = screen.getByLabelText(/Send plain HTTP visitors to HTTPS/)
    expect(box).not.toBeChecked()
    expect(screen.getByText(/Off by default: plain HTTP keeps working/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Extra names (optional)'), {
      target: { value: 'hotspot.lan' },
    })
  })

  it('asks for the file paths in own-files mode', () => {
    show(OFF)
    openForm()
    fireEvent.click(screen.getByLabelText(/My own certificate files/))
    expect(screen.getByLabelText('Certificate file')).toBeInTheDocument()
    expect(screen.getByLabelText('Private key file')).toBeInTheDocument()
  })

  it('marks fields the server refuses', async () => {
    mockFetch({
      '/api/v1/https/settings': [
        422,
        {
          applied: false,
          errors: [
            { path: 'web.https.acme.domains[0]', message: 'must be a domain name' },
            { path: 'station.callsign', message: 'is missing' },
          ],
        },
      ],
    })
    show(OFF)
    openForm()
    fireEvent.click(screen.getByLabelText(/Let's Encrypt \(ACME\)/))
    fireEvent.click(screen.getByText('Save HTTPS settings'))
    expect(await screen.findByText('must be a domain name')).toBeInTheDocument()
    expect(screen.getByLabelText('Domain names')).toHaveAttribute('aria-invalid', 'true')
    // A problem outside the form is the form's message.
    expect(screen.getByTestId('https-save-result')).toHaveTextContent('is missing')
  })

  it('checks number fields before sending', () => {
    const fetch = mockFetch()
    show({ ...OFF, saved: { ...OFF.saved!, mode: 'self_signed' } })
    openForm()
    fireEvent.change(screen.getByLabelText('HTTPS port'), { target: { value: 'abc' } })
    fireEvent.click(screen.getByText('Save HTTPS settings'))
    expect(screen.getByText('Enter a whole number.')).toBeInTheDocument()
    expect(screen.getByTestId('https-save-result')).toHaveTextContent('need fixing')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('locks settings fixed by the environment', () => {
    show({
      ...OFF,
      overridden_by_env: ['FSP_HTTPS_MODE', 'FSP_HTTPS_PORT'],
      saved: { ...OFF.saved!, mode: 'files' },
    })
    openForm()
    expect(screen.getByLabelText(/Self-signed certificate/)).toBeDisabled()
    expect(
      screen.getByText(/Fixed by the container's environment \(FSP_HTTPS_MODE\)/),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('HTTPS port')).toBeDisabled()
    expect(screen.getByLabelText('Certificate file')).toBeEnabled()
  })

  it('saves and removes the TSIG secret without showing it again', async () => {
    const fetch = mockFetch()
    const dns = {
      ...OFF.saved!,
      mode: 'acme' as const,
      acme: {
        domains: ['h.example.org'],
        directory_url: 'https://acme.example/dir',
        accept_terms: true,
        challenge: 'dns-01' as const,
        http01_port: 8081,
        renew_days_before: 30,
      },
    }
    const reload = show({ ...OFF, mode: 'acme', saved: dns, dns_secret_set: true })
    openForm()
    const input = screen.getByLabelText('TSIG secret')
    expect(input).toHaveAttribute('type', 'password')
    expect(input).toHaveValue('')
    expect(screen.getByText(/A secret is saved\./)).toBeInTheDocument()
    expect(screen.getByText('Save secret')).toBeDisabled()
    fireEvent.change(input, { target: { value: 'c2VjcmV0c2VjcmV0c2VjcmV0' } })
    fireEvent.click(screen.getByText('Save secret'))
    expect(await screen.findByText('Done.')).toBeInTheDocument()
    expect(input).toHaveValue('')
    expect(body(fetch, '/api/v1/https/dns-secret')).toEqual({ secret: 'c2VjcmV0c2VjcmV0c2VjcmV0' })
    fireEvent.click(screen.getByText('Remove'))
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        '/api/v1/https/dns-secret',
        expect.objectContaining({ method: 'DELETE' }),
      ),
    )
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('says why a secret was refused', async () => {
    mockFetch({ '/api/v1/https/dns-secret': [422, { error: 'the secret must be base64' }] })
    const dns = {
      ...OFF.saved!,
      mode: 'acme' as const,
      acme: {
        domains: ['h.example.org'],
        directory_url: 'https://acme.example/dir',
        accept_terms: true,
        challenge: 'dns-01' as const,
        http01_port: 8081,
        renew_days_before: 30,
      },
    }
    show({ ...OFF, saved: dns })
    openForm()
    expect(screen.getByText(/No secret saved yet\./)).toBeInTheDocument()
    expect(screen.queryByText('Remove')).toBeNull()
    fireEvent.change(screen.getByLabelText('TSIG secret'), { target: { value: 'x' } })
    fireEvent.click(screen.getByText('Save secret'))
    expect(await screen.findByText('the secret must be base64')).toBeInTheDocument()
    expect(screen.getByLabelText('TSIG secret')).toHaveValue('x')
  })
})

describe('useHttps', () => {
  it('loads, polls faster while starting and reloads on focus', async () => {
    const every = vi.spyOn(window, 'setInterval')
    let reply: HttpsStatus = { ...OFF, state: 'starting', mode: 'acme' }
    const fetch = vi.fn(() => Promise.resolve(new Response(JSON.stringify(reply))))
    vi.stubGlobal('fetch', fetch)
    const { result, unmount } = renderHook(() => useHttps())
    expect(result.current[0]).toEqual({ state: 'loading' })
    await waitFor(() => expect(result.current[0].state).toBe('ok'))
    expect(every).toHaveBeenCalledWith(expect.any(Function), HTTPS_BUSY_MS)
    reply = OFF
    act(() => result.current[1]())
    await waitFor(() =>
      expect(result.current[0]).toMatchObject({ state: 'ok', data: { state: 'off' } }),
    )
    expect(every).toHaveBeenLastCalledWith(expect.any(Function), HTTPS_REFRESH_MS)
    const before = fetch.mock.calls.length
    fireEvent.focus(window)
    await waitFor(() => expect(fetch.mock.calls.length).toBe(before + 1))
    unmount()
  })

  it('polls faster while a renewal runs or the challenge listener is open', async () => {
    const intervals = (ms: number) => every.mock.calls.filter(([, t]) => t === ms).length
    const every = vi.spyOn(window, 'setInterval')
    let reply: HttpsStatus = { ...SERVING, mode: 'acme', challenge_port: 8081 }
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(reply)))),
    )
    const { result, unmount } = renderHook(() => useHttps())
    await waitFor(() => expect(result.current[0].state).toBe('ok'))
    expect(intervals(HTTPS_BUSY_MS)).toBe(1)
    const slow = intervals(HTTPS_REFRESH_MS)
    reply = { ...SERVING, mode: 'acme', activity: 'Requesting a certificate…' }
    act(() => result.current[1]())
    await waitFor(() => expect(result.current[0]).toMatchObject({ data: { challenge_port: null } }))
    // Still busy: no new timer.
    expect(intervals(HTTPS_BUSY_MS)).toBe(1)
    expect(intervals(HTTPS_REFRESH_MS)).toBe(slow)
    reply = { ...SERVING, mode: 'acme' }
    act(() => result.current[1]())
    await waitFor(() => expect(result.current[0]).toMatchObject({ data: { activity: null } }))
    expect(intervals(HTTPS_REFRESH_MS)).toBe(slow + 1)
    unmount()
  })

  it('reports a failed fetch', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    )
    const { result } = renderHook(() => useHttps())
    await waitFor(() => expect(result.current[0]).toEqual({ state: 'error', message: 'offline' }))
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject('down')),
    )
    act(() => result.current[1]())
    await waitFor(() => expect(result.current[0]).toEqual({ state: 'error', message: 'down' }))
  })
})
