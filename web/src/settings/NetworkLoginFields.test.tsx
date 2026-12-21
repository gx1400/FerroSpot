// Settings → Network logins: help per network kind, password warnings and the
// link from the Networks card (#440), against the demo's config API.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import { demoConfigResponse, resetDemoConfig } from '../demo/config.ts'
import Settings from './Settings.tsx'
import { resetEditor } from './store.ts'

class InertEventSource {
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  resetDemoConfig()
  resetEditor()
  vi.stubGlobal('EventSource', InertEventSource)
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost')
      const body = typeof init?.body === 'string' ? init.body : undefined
      const r = await demoConfigResponse(init?.method ?? 'GET', url, body, () => 0, init?.signal ?? undefined)
      return r ?? new Promise<Response>(() => {})
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

const field = (path: string) => document.querySelector<HTMLElement>(`[data-path="${path}"]`)

describe('Settings → Network logins help', () => {
  it('names the secret of the network the typed address points at', async () => {
    render(<Settings page="networks" />)
    const server = await screen.findByLabelText('Server')
    const help = () => field('dmr.networks[0].password')!.querySelector('.cfg-help')!.textContent
    expect(help()).toBe("The hotspot password from your network's self-care page.")
    fireEvent.change(server, { target: { value: '3104.master.brandmeister.network' } })
    expect(help()).toMatch(/^Your “Hotspot Security” password from BrandMeister SelfCare/)
    // The saved password's *Change* button is described by the new help.
    expect(screen.getByRole('button', { name: 'Change' })).toHaveAccessibleDescription(/Hotspot Security/)
    fireEvent.change(server, { target: { value: 'tgif.network' } })
    expect(help()).toMatch(/^The “Hotspot Security Key” from your TGIF account/)
    fireEvent.change(server, { target: { value: 'freedmr.example.org' } })
    expect(help()).toBe("The hotspot password from your network's self-care page.")
    expect(screen.getByLabelText('Network ID')).toHaveAccessibleDescription(/same ID knock each other off/)
  })

  it('warns while typing, never quoting the password, and still takes it', async () => {
    render(<Settings page="networks" />)
    fireEvent.change(await screen.findByLabelText('Server'), { target: { value: 'master.brandmeister.network' } })
    const box = field('dmr.networks[0].password')!
    // The saved password can't be read: nothing to say about it.
    expect(box.querySelector('.cfg-warn')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    const pw = screen.getByLabelText('Password')
    const secret = ' S3cret-value-that-is-long '
    fireEvent.change(pw, { target: { value: secret } })
    const warn = box.querySelector('.cfg-warn')!
    expect(warn).toHaveTextContent(/starts or ends with a space/)
    expect(warn).toHaveTextContent(/up to 20 characters/)
    expect(warn).toHaveTextContent(/special characters/)
    expect(warn.textContent).not.toContain(secret.trim())
    expect(pw).toHaveAccessibleDescription(/starts or ends with a space/)
    expect(pw).not.toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(pw, { target: { value: 'Abc123' } })
    expect(box.querySelector('.cfg-warn')).toBeNull()
    expect(pw).not.toHaveAccessibleDescription(/space/)
  })

  it('shows the server’s error for a missing password under the field, with no warning (#457)', async () => {
    const message = 'BM 2: enter your Hotspot Security password from BrandMeister SelfCare. DMRGateway can’t start a network without one.'
    const demo = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/v1/config/validate')) {
        const errors = [{ path: 'dmr.networks[1].password', kind: 'missing_key', message }]
        return new Response(JSON.stringify({ valid: false, errors, warnings: [], more: 0 }), {
          status: 422,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return demo(input, init)
    })
    render(<Settings page="networks" />)
    await screen.findByLabelText('Server')
    fireEvent.click(screen.getByRole('button', { name: 'Add a DMR network' }))
    fireEvent.change(screen.getAllByLabelText('Server')[1]!, { target: { value: 'master.brandmeister.network' } })
    const box = field('dmr.networks[1].password')!
    await waitFor(() => expect(box.querySelector('.cfg-error')).toHaveTextContent(message))
    expect(box.querySelector('.cfg-warn')).toBeNull()
    expect(screen.getAllByLabelText('Password').at(-1)).toHaveAttribute('aria-invalid', 'true')
  })
})

describe('Settings → Network logins opened from the Networks card', () => {
  it('brings the named network’s password into view and focuses it', async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    window.history.replaceState(null, '', '/settings/networks?network=BM')
    render(<Settings page="networks" />)
    const change = await screen.findByRole('button', { name: 'Change' })
    await waitFor(() => expect(change).toHaveFocus())
    expect(scrolled).toHaveBeenCalledWith({ block: 'center' })
    // Once per link: typing elsewhere keeps the focus there.
    const name = screen.getByLabelText('Name')
    act(() => name.focus())
    fireEvent.change(name, { target: { value: 'BM2' } })
    fireEvent.change(name, { target: { value: 'BM' } })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(name).toHaveFocus()
    delete (Element.prototype as Partial<Element>).scrollIntoView
  })

  it('does nothing for a network that is not in the list', async () => {
    window.history.replaceState(null, '', '/settings/networks?network=TGIF')
    render(<Settings page="networks" />)
    const change = await screen.findByRole('button', { name: 'Change' })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(change).not.toHaveFocus()
  })
})
