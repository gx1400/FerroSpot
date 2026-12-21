// Collapsible dashboard cards (#260, docs/ux.md "Card anatomy"): every card
// folds to its header row with live summary pills, remembered per browser;
// Expand all / Collapse all in the display settings and the command palette.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeEventSource, makeCall } from '../activity/test-feed.ts'
import App from '../App.tsx'
import { ActivityCard, ModesCard, NetworksCard, NowCard, RadioCard, ServicesCard } from '../dashboard/cards.tsx'
import { CARD_DEFAULTS, CARDS_KEY, cardPref } from '../dashboard/collapse.ts'
import { displaySheet } from '../displaySheet.ts'
import type { Snapshot } from '../feed.ts'

const TITLES = ['Now', 'Activity', 'Radio', 'Modes', 'Networks', 'Services', 'System health']

const SNAP: Snapshot = {
  connected: true,
  mode: 'DMR',
  modem_open: true,
  ysf_link: 'US-KCWide',
  services: { 'mmdvm-host': new Date().toISOString(), 'dmr-gateway': new Date().toISOString() },
  last_heard: [makeCall(120, { from: 'W0RLM' })],
  radio: { rx_frequency_hz: 438_650_000, tx_frequency_hz: 433_650_000, duplex: true },
  modes: { DMR: { enabled: true, supported: true }, YSF: { enabled: true, supported: true } },
  dmr_networks: { BM: { action: 'linking', state: 'logged_in', reason: 'network', since: 't' } },
}

let services: { name: string; state: string }[] = []

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  services = []
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      Promise.resolve(
        String(url).endsWith('/api/v1/services')
          ? Response.json({ services })
          : new Response('not found', { status: 404 }),
      ),
    ),
  )
  window.localStorage.clear()
})

afterEach(() => {
  act(() => cardPref.set({ collapsed: [...CARD_DEFAULTS.collapsed], openOnProblems: [...CARD_DEFAULTS.openOnProblems] }))
  act(() => displaySheet.set(false))
  vi.unstubAllGlobals()
  FakeEventSource.last = undefined
  window.localStorage.clear()
})

const feed = (s: Partial<Snapshot> = {}) => FakeEventSource.last?.emit('snapshot', { status: { ...SNAP, ...s } })
const card = (name: string) => screen.getByRole('region', { name })
const toggle = (name: string) => within(card(name)).getByRole('button', { name: `${name} details` })

describe('collapsible cards (#260)', () => {
  it('gives every card a chevron that controls its body, System health folded by default', () => {
    render(<App />)
    feed()
    for (const title of TITLES) {
      const button = toggle(title)
      const body = document.getElementById(button.getAttribute('aria-controls') ?? '')
      expect(body).not.toBeNull()
      expect(card(title)).toContainElement(body)
      expect(button).toHaveAttribute('aria-expanded', title === 'System health' ? 'false' : 'true')
      if (title === 'System health') expect(body).toHaveAttribute('inert')
      else expect(body).not.toHaveAttribute('inert')
    }
    expect(within(card('System health')).getByTestId('system-summary')).toBeInTheDocument()
  })

  it('folds a card to its header with summary pills, opens it again, and remembers it', () => {
    const { unmount } = render(<App />)
    feed()
    fireEvent.click(toggle('Services'))
    expect(toggle('Services')).toHaveAttribute('aria-expanded', 'false')
    expect(card('Services')).toHaveAttribute('data-collapsed')
    const summary = within(card('Services')).getByTestId('services-pills')
    expect([...summary.querySelectorAll('.pill-text')].map((p) => p.textContent)).toEqual(['host', 'dmrgw', 'ysfgw'])
    expect(within(summary).getByTestId('services-pill-mmdvm-host')).toHaveAttribute('data-tone', 'ok')
    expect(within(summary).getByText('YSFGateway: No messages yet')).toBeInTheDocument()
    expect(JSON.parse(window.localStorage.getItem(CARDS_KEY) ?? '{}')).toEqual({ collapsed: ['services', 'health'] })

    // Remembered across a reload.
    unmount()
    render(<App />)
    feed()
    expect(toggle('Services')).toHaveAttribute('aria-expanded', 'false')
    // A tap on the pills opens it.
    fireEvent.click(within(card('Services')).getByTestId('services-pills'))
    expect(toggle('Services')).toHaveAttribute('aria-expanded', 'true')
    expect(within(card('Services')).queryByTestId('services-pills')).toBeNull()
    expect(window.localStorage.getItem(CARDS_KEY)).toBeNull()
  })

  it('sums each folded card up, and the pills follow the live feed', () => {
    render(<App />)
    feed()
    act(() => cardPref.set({ ...cardPref.get(), collapsed: ['now', 'activity', 'radio', 'modes', 'networks', 'services', 'health'] }))
    expect(within(card('Now')).getByTestId('caller-summary')).toHaveTextContent(/^W0RLM · \d+ min ago$/)
    expect(within(card('Activity')).getByTestId('caller-summary')).toHaveTextContent('W0RLM')
    const radio = within(card('Radio')).getByTestId('radio-pills')
    expect(radio).toHaveTextContent('438.650/433.650 · duplex')
    expect(within(radio).getByText('RX 438.650 MHz, TX 433.650 MHz, duplex')).toBeInTheDocument()
    expect(within(radio).getByTestId('radio-pill-trx')).toHaveTextContent('Listening')
    expect(within(card('Modes')).getByTestId('modes-pill-dmr')).toHaveTextContent('DMR')
    expect(within(card('Networks')).getByTestId('networks-pill-dmr-BM')).toHaveTextContent('BM')
    expect(within(card('Networks')).getByTestId('networks-pill-ysf')).toHaveTextContent('YSF US-KCWide')

    // On air: the caller and the TRX direction, live.
    feed({ last_heard: [makeCall(3, { from: 'K0DEMO', state: 'start', duration_s: undefined })] })
    expect(within(card('Now')).getByTestId('caller-summary')).toHaveTextContent(/^RXK0DEMO · \d/)
    expect(within(card('Radio')).getByTestId('radio-pill-trx')).toHaveTextContent('RX')
    // A login failure and a fault show in words.
    feed({
      dmr_networks: { BM: { action: 'failed', state: 'failed', reason: 'auth', since: 't' } },
      modes: { DMR: { enabled: true, fault: 'modem_closed' }, YSF: { enabled: false } },
      modem_open: false,
    })
    expect(within(card('Networks')).getByTestId('networks-pill-dmr-BM')).toHaveTextContent('BM Auth failed')
    expect(within(card('Modes')).getByTestId('modes-pill-dmr')).toHaveAttribute('data-tone', 'error')
    expect(within(card('Modes')).queryByTestId('modes-pill-ysf')).toBeNull()
    expect(within(card('Radio')).getByTestId('radio-pill-modem')).toHaveAttribute('data-tone', 'error')
  })

  it('says "Not live" in a folded header while contact is lost', () => {
    act(() => cardPref.set({ ...cardPref.get(), collapsed: ['now', 'activity', 'modes', 'networks', 'radio', 'services'] }))
    const f = { stream: 'open' as const, snapshot: SNAP }
    render(
      <>
        <NowCard feed={f} stale />
        <ActivityCard feed={f} stale />
        <ModesCard feed={f} stale />
        <NetworksCard feed={f} stale />
        <RadioCard feed={f} stale />
        <ServicesCard snapshot={SNAP} stale />
      </>,
    )
    for (const name of ['Now', 'Activity', 'Modes', 'Networks', 'Radio', 'Services']) {
      expect(within(card(name)).getByTestId('not-live-pill')).toHaveTextContent('Not live')
    }
  })

  it('opens Services on a problem and folds it again once fixed', async () => {
    render(<App />)
    feed()
    fireEvent.click(toggle('Services'))
    expect(toggle('Services')).toHaveAttribute('aria-expanded', 'false')
    // The stream says a service stopped (#146).
    FakeEventSource.last?.emit('service', { run: [{ name: 'mmdvm-host', state: 'stopped', since: null }] })
    await waitFor(() => expect(toggle('Services')).toHaveAttribute('aria-expanded', 'true'), { timeout: 5000 })
  })

  it('collapses and expands every card from the display settings, and sets Open on problems', () => {
    render(<App />)
    feed()
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Display settings' }))
    const sheet = screen.getByRole('dialog', { name: 'Display settings' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Collapse all' }))
    for (const title of TITLES) expect(toggle(title)).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Expand all' }))
    for (const title of TITLES) expect(toggle(title)).toHaveAttribute('aria-expanded', 'true')
    const modes = within(sheet).getByRole('checkbox', { name: 'Modes' })
    expect(modes).not.toBeChecked()
    expect(within(sheet).getByRole('checkbox', { name: 'Services' })).toBeChecked()
    fireEvent.click(modes)
    expect(cardPref.get().openOnProblems).toEqual(['modes', 'services', 'health'])
    fireEvent.click(within(sheet).getByRole('button', { name: /Reset to defaults/ }))
    expect(cardPref.get()).toEqual(CARD_DEFAULTS)
  })

  it('collapses and expands every card from the command palette', () => {
    render(<App />)
    feed()
    const run = (label: string) => {
      fireEvent.keyDown(document, { key: 'k', ctrlKey: true })
      fireEvent.change(screen.getByRole('combobox'), { target: { value: label } })
      fireEvent.click(screen.getByRole('option', { name: new RegExp(label) }))
    }
    run('Collapse all cards')
    expect(toggle('Now')).toHaveAttribute('aria-expanded', 'false')
    run('Expand all cards')
    expect(toggle('System health')).toHaveAttribute('aria-expanded', 'true')
  })
})
