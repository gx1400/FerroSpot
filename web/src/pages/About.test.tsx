/// <reference types="node" />
// About and Attributions pages (#259): the lockup, the version facts and
// Copy, the update check, the links, the notices, and how to get there
// (sidebar, phone status sheet, palette).
import { readFileSync } from 'node:fs'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { BUILD } from '../about/info.test.ts'
import { copyText } from '../about/copy.ts'
import { lockupUrl } from '../brand.ts'
import BrandLockup from '../BrandLockup.tsx'
import { STATIC_ITEMS } from '../palette.ts'
import { THEME_KEY } from '../theme.ts'
import { resetAuth } from '../auth/session.ts'
import About, { Attributions } from './About.tsx'

class InertEventSource {
  addEventListener() {}
  close() {}
}

const SHA = '0123456789abcdef0123456789abcdef01234567'
const NEWER = 'fedcba9876543210fedcba9876543210fedcba98'

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let routes: Record<string, () => Response | Promise<Response>>
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.stubGlobal('EventSource', InertEventSource)
  routes = {
    'GET /api/v1/about': () => reply({ build: BUILD, updates: { check_daily: false, url: 'https://api.github.com/repos/gx1400/FerroSpot' } }),
    'POST /api/v1/about/check-update': () =>
      reply({
        checked_at: 1_766_167_200,
        automatic: false,
        status: 'update_available',
        branch: { name: 'main', commit: NEWER, newer: true, url: `https://github.com/gx1400/FerroSpot/compare/${SHA}...${NEWER}` },
      }),
  }
  fetchMock = vi.fn(async (path: string, init?: RequestInit) => {
    const handler = routes[`${init?.method ?? 'GET'} ${path}`]
    return handler ? handler() : new Promise<Response>(() => {})
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  window.localStorage.clear()
  // Signed in: the update settings and the check are for signed-in users.
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
  document.documentElement.removeAttribute('data-theme')
})

describe('brand lockup', () => {
  it('ships the artwork unchanged from img/brand', () => {
    for (const f of [
      'ferrospot-lockup-tagline.svg',
      'ferrospot-lockup-tagline-dark.svg',
      'ferrospot-lockup-stacked.svg',
      'ferrospot-lockup-stacked-dark.svg',
    ]) {
      const shipped = readFileSync(`public/brand/${f}`, 'utf8')
      const source = readFileSync(`../img/brand/svg/${f}`, 'utf8')
      expect(shipped, f).toBe(source)
    }
  })

  it('follows the theme toggle and the system setting', () => {
    window.localStorage.setItem(THEME_KEY, 'dark')
    const { unmount } = render(<BrandLockup />)
    expect(screen.getByRole('img')).toHaveAttribute('src', lockupUrl('tagline', true))
    expect(document.querySelector('source')).toBeNull()
    unmount()

    window.localStorage.clear()
    let listener: () => void = () => {}
    const media = {
      matches: true,
      addEventListener: (_: string, fn: () => void) => (listener = fn),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('matchMedia', vi.fn(() => media))
    const view = render(<BrandLockup stack />)
    expect(screen.getByRole('img')).toHaveAttribute('src', '/brand/ferrospot-lockup-tagline-dark.svg')
    media.matches = false
    act(() => listener())
    expect(screen.getByRole('img')).toHaveAttribute('src', '/brand/ferrospot-lockup-tagline.svg')
    view.unmount()
    expect(media.removeEventListener).toHaveBeenCalled()
  })
})

describe('About page', () => {
  it('shows a viewer the build and the links, without the update check', async () => {
    resetAuth({ status: 'viewer' })
    routes['GET /api/v1/about'] = () => reply({ build: BUILD })
    render(<About />)
    expect(await screen.findByTestId('about-version')).toHaveTextContent('0.1.0')
    expect(screen.queryByRole('heading', { name: 'Updates' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull()
    expect(screen.getByRole('link', { name: /Source code on GitHub/ })).toBeInTheDocument()
  })

  it('shows the lockup, the build and the links', async () => {
    render(<About />)
    expect(screen.getByRole('heading', { level: 1, name: 'About' })).toBeInTheDocument()
    const facts = await screen.findByTestId('about-version')
    // The version first, then the short commit (#420).
    expect(facts).toHaveTextContent('FerroSpot0.1.0-dev.42 (0123456)')
    expect(facts).toHaveTextContent('ghcr.io/gx1400/ferrospot:main')
    expect(within(facts).getAllByRole('link', { name: /0123456/ })[0]).toHaveAttribute(
      'href',
      `https://github.com/gx1400/FerroSpot/commit/${SHA}`,
    )
    expect(facts).toHaveTextContent('Not recorded in this build') // DMRGateway has no commit
    expect(facts).toHaveTextContent('Not reported yet') // no modem firmware yet
    expect(screen.getByTestId('update-status')).toHaveTextContent('Not checked yet.')
    expect(screen.getByText(/Daily check:/)).toHaveTextContent('Daily check: off')
    for (const name of [/Source code on GitHub/, /Report a problem/, /^LICENSE/, /Contributors/, /AI declaration/, /Code of conduct/]) {
      const link = screen.getByRole('link', { name })
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noreferrer')
    }
    expect(screen.getByRole('link', { name: /Report a problem/ }).getAttribute('href')).toContain(
      encodeURIComponent('FerroSpot 0.1.0-dev.42 (0123456)'),
    )
    expect(screen.getByRole('link', { name: 'Attributions' })).toHaveAttribute('href', '/about/attributions')
  })

  it('runs the update check and says what it found', async () => {
    render(<About />)
    const button = await screen.findByRole('button', { name: 'Check for updates' })
    button.focus()
    fireEvent.click(button)
    expect(screen.getByTestId('update-status')).toHaveTextContent('Checking…')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveFocus()
    await waitFor(() => expect(screen.getByTestId('update-status')).toHaveTextContent('Update available: main is at fedcba9.'))
    expect(screen.getByTestId('update-status')).toHaveAttribute('data-tone', 'warn')
    expect(screen.getByRole('link', { name: /What changed/ })).toHaveAttribute(
      'href',
      expect.stringContaining('/compare/'),
    )
    expect(screen.getByText(/^Checked /)).toBeInTheDocument()

    routes['POST /api/v1/about/check-update'] = () => reply({}, 500)
    fireEvent.click(button)
    await waitFor(() => expect(screen.getByTestId('update-status')).toHaveAttribute('data-tone', 'error'))
    expect(screen.getByTestId('update-status')).toHaveTextContent('ran into a problem')
  })

  it('shows the last daily check and a build with little known', async () => {
    routes['GET /api/v1/about'] = () =>
      reply({
        build: { version: '0.1.0-dev+unknown', channel: 'dev', arch: 'amd64', upstream: [] },
        updates: {
          check_daily: true,
          url: 'https://api.github.com/repos/gx1400/FerroSpot',
          last: { checked_at: 1_766_167_200, automatic: true, status: 'up_to_date' },
        },
      })
    render(<About />)
    expect(await screen.findByTestId('update-status')).toHaveTextContent('Up to date; no release has been published yet.')
    expect(screen.getByText(/by the daily check/)).toBeInTheDocument()
    expect(screen.getByText(/Daily check:/)).toHaveTextContent('Daily check: on')
    expect(screen.getByTestId('about-version')).toHaveTextContent('Not a published image')
    // A build that didn't say its version: no build metadata shown.
    expect(screen.getByTestId('about-version')).not.toHaveTextContent('+unknown')
    expect(screen.getByTestId('about-version')).toHaveTextContent('Not recorded')
  })

  it('says when the hotspot did not answer, and a thrown non-error', async () => {
    routes['GET /api/v1/about'] = () => reply({}, 500)
    render(<About />)
    expect(await screen.findByRole('alert')).toHaveTextContent('ran into a problem')
    expect(screen.getByRole('alert')).not.toHaveTextContent('HTTP')
    expect(screen.getByRole('link', { name: /Report a problem/ }).getAttribute('href')).toContain(
      encodeURIComponent('version unknown'),
    )
  })

  it('reports a check that throws something odd', async () => {
    render(<About />)
    routes['POST /api/v1/about/check-update'] = () => {
      throw 'odd'
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Check for updates' }))
    await waitFor(() => expect(screen.getByTestId('update-status')).toHaveTextContent('did not answer'))
  })

  it('copies the version text', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    vi.stubGlobal('isSecureContext', true)
    render(<About />)
    fireEvent.click(await screen.findByTestId('copy-version'))
    await screen.findByText('Copied.')
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('FerroSpot 0.1.0-dev.42 (0123456)\nCommit:'))
    expect(screen.getByText('Show as text')).toBeInTheDocument()
  })
})

describe('copy', () => {
  it('falls back to execCommand over plain HTTP, and says when that fails', async () => {
    vi.stubGlobal('isSecureContext', false)
    const exec = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true })
    expect(await copyText('x')).toBe(true)
    expect(exec).toHaveBeenCalledWith('copy')
    expect(document.querySelector('.copy-buffer')).toBeNull()
    exec.mockReturnValue(false)
    expect(await copyText('x')).toBe(false)
    exec.mockImplementation(() => {
      throw new Error('no')
    })
    expect(await copyText('x')).toBe(false)
    // A clipboard that refuses falls back too.
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) } })
    exec.mockImplementation(() => true)
    expect(await copyText('x')).toBe(true)
  })

  it('tells the user to copy by hand when it fails', async () => {
    vi.stubGlobal('isSecureContext', false)
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true })
    render(<About />)
    fireEvent.click(await screen.findByTestId('copy-version'))
    expect(await screen.findByText(/select the text below/)).toBeInTheDocument()
  })
})

describe('Attributions page', () => {
  const npm = {
    source: 'package-lock.json',
    packages: [
      { name: 'react', version: '19.3.1', license: 'MIT', url: 'https://github.com/facebook/react' },
      { name: 'scheduler', version: '0.28.0', license: 'MIT' },
    ],
    texts: [{ license: 'MIT', text: 'MIT License\n\nCopyright Meta', packages: [0, 1, 9] }],
  }

  it('lists the components, the npm notices and says the crates are missing', async () => {
    routes['GET /third-party/npm.json'] = () => reply(npm)
    routes['GET /third-party/rust.json'] = () => reply({ error: 'none' }, 404)
    render(<Attributions />)
    expect(screen.getByRole('heading', { level: 1, name: 'Attributions' })).toBeInTheDocument()
    expect(screen.getByText('WPSD Nextion screens')).toBeInTheDocument()
    expect(screen.getByText('OFL-1.1')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /DVRef reflector data/ })).toHaveAttribute('href', 'https://dvref.com/')
    expect(await screen.findByText(/2 packages, listed by package-lock.json/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /react/ })).toHaveAttribute('href', 'https://github.com/facebook/react')
    expect(await screen.findByText(/the container image build makes it/)).toBeInTheDocument()
    const text = screen.getByText(/react, scheduler/).closest('details')!
    expect(within(text).queryByText(/Copyright Meta/)).toBeNull()
    text.open = true
    fireEvent(text, new Event('toggle'))
    expect(await within(text).findByText(/Copyright Meta/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'About' })).toHaveAttribute('href', '/about')
  })

  it('holds the place of the Version list with a skeleton while it loads (#339)', () => {
    routes['GET /api/v1/about'] = () => new Promise<Response>(() => {})
    render(<About />)
    const loading = screen.getByTestId('about-loading')
    expect(loading).toHaveAttribute('aria-busy', 'true')
    expect(within(loading).getByRole('heading', { name: 'Version' })).toBeInTheDocument()
    expect(within(loading).getByText('Loading the version details…')).toBeInTheDocument()
    expect(loading.querySelectorAll('.about-fact-skeleton')).toHaveLength(10)
  })

  it('asks again after a failed load with Try again', async () => {
    routes['GET /api/v1/about'] = () => reply({}, 500)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    render(<About />)
    const alert = await screen.findByRole('alert')
    routes['GET /api/v1/about'] = () =>
      reply({ build: BUILD, updates: { check_daily: false, url: 'https://api.github.com/repos/gx1400/FerroSpot' } })
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('about-version')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('asks again for a list that failed', async () => {
    let fail = true
    routes['GET /third-party/npm.json'] = () =>
      fail ? reply({}, 500) : reply({ source: 'package-lock.json', packages: [], texts: [] })
    routes['GET /third-party/rust.json'] = () => new Promise<Response>(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    render(<Attributions />)
    const alert = await screen.findByRole('alert')
    fail = false
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/0 packages, listed by package-lock.json/)).toBeInTheDocument()
  })

  it('says when a list could not be read', async () => {
    routes['GET /third-party/npm.json'] = () => reply({}, 500)
    routes['GET /third-party/rust.json'] = () => {
      throw 'odd'
    }
    render(<Attributions />)
    expect(await screen.findByText(/^The hotspot ran into a problem/)).toBeInTheDocument()
    expect(await screen.findByText('odd')).toBeInTheDocument()
  })

  it('stops reading when left', () => {
    const { unmount } = render(<Attributions />)
    unmount()
  })
})

describe('getting there', () => {
  it('opens /about and /about/attributions from the address bar', async () => {
    window.history.replaceState(null, '', '/about')
    const { unmount } = render(<App />)
    // The lockup comes before the page's chunk, fetched first (#259).
    expect(screen.getByRole('img', { name: /FerroSpot: digital voice hotspot/ })).toHaveAttribute('fetchpriority', 'high')
    expect(await screen.findByRole('heading', { level: 1, name: 'About' })).toBeInTheDocument()
    expect(document.title).toBe('About · FerroSpot')
    expect(screen.getByTestId('about-link')).toHaveAttribute('aria-current', 'page')
    unmount()
    window.history.replaceState(null, '', '/about/attributions')
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Attributions' })).toBeInTheDocument()
    expect(screen.getByTestId('about-link')).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('img', { name: /digital voice hotspot/ })).toBeNull()
  })

  it('links from the sidebar, the phone status sheet and the palette', async () => {
    render(<App />)
    expect(screen.getByTestId('about-link')).not.toHaveAttribute('aria-current')
    fireEvent.click(screen.getByTestId('health-pill'))
    const sheet = screen.getByTestId('status-sheet')
    fireEvent.click(within(sheet).getByRole('link', { name: /About/ }))
    expect(screen.queryByTestId('status-sheet')).toBeNull()
    expect(await screen.findByRole('heading', { level: 1, name: 'About' })).toBeInTheDocument()
    expect(STATIC_ITEMS.find((i) => i.id === 'go-about')).toMatchObject({ to: '/about', group: 'Go to' })
  })
})
