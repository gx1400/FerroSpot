// Demo prototypes (docs/ux.md, "Prototypes and requirements discovery"):
// every page carries the Prototype marker and saves nothing.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Feed } from '../../feed.ts'
import { routeTable, SETTINGS_PAGES } from '../../routes.ts'
import { setServiceActivity, useServiceActivity } from '../../serviceActivity.ts'
import Prototype from './index.tsx'

/** The demo build's routes: prototypes have none in a release (#575). */
const ROUTES = routeTable(true)

// The shared connection (connection.ts) is replaced by a fixed feed.
const conn = vi.hoisted(() => ({ feed: { stream: 'connecting' } as Feed, lost: false }))
vi.mock('../../connection.ts', () => ({
  useStatusFeed: () => conn.feed,
  useConnectionLost: () => conn.lost,
  retryNow: () => {},
}))

const FEED: Feed = {
  stream: 'open',
  snapshot: {
    connected: true,
    mode: 'idle',
    modem_open: true,
    services: { 'mmdvm-host': new Date().toISOString() },
    last_heard: [
      { mode: 'DMR', source: 'rf', from: 'N0CALL', to: 'TG 91', started: new Date().toISOString(), state: 'start' },
      { mode: 'YSF', source: 'network', from: 'K0DEMO', to: 'DEMO', started: new Date().toISOString(), duration_s: 2, state: 'end' },
    ],
  },
}

function Activity() {
  const a = useServiceActivity()
  return <p data-testid="activity">{a.state === 'restarting' ? a.services.join(',') : a.state}</p>
}

function show(path: string, feed: Feed = FEED) {
  const route = ROUTES.find((r) => r.path === path)
  if (!route) throw new Error(path)
  conn.feed = feed
  return render(
    <>
      <Prototype route={route} />
      <Activity />
    </>,
  )
}

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  act(() => setServiceActivity({ state: 'idle' }))
})

const flag = () => screen.getAllByText('Prototype')[0]

describe('prototype pages', () => {
  it.each(ROUTES.filter((r) => r.prototype).map((r) => r.path))('%s shows the Prototype marker and a heading', (path) => {
    show(path)
    expect(flag()).toBeVisible()
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
    // Only the tag: the demo banner says the data is simulated and nothing is saved (#130).
    expect(flag()?.closest('.proto-flag')).toHaveTextContent(/^Prototype$/)
    expect(document.body.textContent).not.toMatch(/clickable mock/)
  })
})

describe('settings prototype', () => {
  it('lists every settings page and drills down', () => {
    show('/settings')
    const list = screen.getByRole('navigation', { name: 'Settings' })
    expect(within(list).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(
      SETTINGS_PAGES.map((p) => `/settings/${p.page}`),
    )
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Pick a page' })).toBeInTheDocument()
  })

  it.each(['station', 'radio', 'modes', 'networks', 'mqtt', 'hostfiles', 'screen', 'advanced'])(
    '%s: a mock form whose Save saves nothing',
    (page) => {
      show(`/settings/${page}`)
      expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings')
      const current = within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('link', { current: 'page' })
      expect(current.getAttribute('href')).toBe(`/settings/${page}`)
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(screen.getByRole('status')).toHaveTextContent('Saved: demo only, nothing was saved.')
    },
  )

  it('masks credentials until asked', () => {
    show('/settings/networks')
    const pw = screen.getByLabelText('Hotspot password')
    expect(pw).toHaveAttribute('type', 'password')
    // One name that says which field; aria-pressed carries the state.
    const reveal = screen.getByRole('button', { name: 'Show Hotspot password' })
    expect(reveal).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(reveal)
    expect(pw).toHaveAttribute('type', 'text')
    expect(reveal).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(reveal)
    expect(pw).toHaveAttribute('type', 'password')
  })

  it('ties the unit and the hint to their field', () => {
    const described = (el: HTMLElement) =>
      (el.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((i) => document.getElementById(i)?.textContent)
        .join(' | ')
    show('/settings/radio')
    expect(described(screen.getByLabelText('RX frequency'))).toBe('MHz')
    expect(described(screen.getByLabelText('TX frequency'))).toBe('MHz | Same as RX for a simplex hotspot.')
    show('/settings/station')
    expect(described(screen.getByLabelText('Callsign'))).toBe('Shown on networks and in the status bar.')
    show('/settings/modes')
    expect(described(screen.getByRole('switch', { name: 'DMR' }))).toBe('Through DMRGateway.')
  })

  it('shows modes as switches with their hue, and the raw TOML', () => {
    show('/settings/modes')
    expect(screen.getByRole('switch', { name: 'DMR' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'M17' })).not.toBeChecked()
    expect(screen.getByLabelText('Mode hang time')).toHaveValue('20')
  })

  it('shows the TOML and host-file freshness', () => {
    const { unmount } = show('/settings/advanced')
    expect((screen.getByLabelText('ferrospot.toml') as HTMLTextAreaElement).value).toContain('[station]')
    unmount()
    show('/settings/hostfiles')
    expect(screen.getByText('Stale')).toBeInTheDocument()
    expect(screen.getByLabelText('Update every')).toHaveValue('1 day')
  })

  it('shows the screen settings in plain words, with the host preparation', () => {
    show('/settings/screen')
    expect(screen.getByRole('heading', { level: 1, name: 'Screen' })).toBeInTheDocument()
    expect(screen.getByLabelText('Screen type')).toHaveValue('Small OLED (128×64, I2C)')
    expect(screen.getByLabelText('OLED model')).toHaveValue('0.96″ SSD1306')
    expect(screen.getByLabelText('Brightness')).toHaveValue('0')
    expect(screen.getByRole('switch', { name: 'Upside down' })).not.toBeChecked()
    expect(screen.getByRole('switch', { name: 'Logo while idle' })).toBeChecked()
    expect(screen.getByText(/host preparation, step 10/)).toBeInTheDocument()
    // Plain language: the models by size and chip, not MMDVM-Display's type numbers.
    expect([...(screen.getByLabelText('OLED model') as HTMLSelectElement).options].map((o) => o.text)).toEqual(['0.96″ SSD1306', '1.3″ SH1106'])
  })

  it('switches profiles without saving', () => {
    show('/settings/profiles')
    expect(screen.getByText('Active')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Activate' })[0]!)
    expect(screen.getByRole('status')).toHaveTextContent('Switched to Portable: demo only')
  })
})
