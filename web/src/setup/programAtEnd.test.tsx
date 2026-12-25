// The end of first-run setup (#439, UI criteria line 27): once the apply has
// succeeded, the Radio card's *Program your radio* button sits before *Done*,
// opens the same sheet, and focus goes back to it on close.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import { demoConfigResponse, resetDemoConfig } from '../demo/config.ts'
import { demoResponse, resetDemoSetupDraft } from '../demo/install.ts'
import type { Feed, Snapshot } from '../feed.ts'
import { CHECK_DELAY_MS, resetEditor } from '../settings/store.ts'

const conn = vi.hoisted(() => ({ feed: { stream: 'connecting' } as Feed }))
vi.mock('../connection.ts', async (load) => ({
  ...(await load<typeof import('../connection.ts')>()),
  useFeedSlice: () => conn.feed,
  useStatusFeed: () => conn.feed,
  useConnectionLost: () => false,
}))

class InertEventSource {
  addEventListener() {}
  close() {}
}

const SNAP: Snapshot = {
  connected: true,
  services: {},
  last_heard: [],
  host: 'ferro-pi5',
  radio: { rx_frequency_hz: 438_800_000, tx_frequency_hz: 433_800_000, duplex: true },
  station: { dmr_id: 1234567, modem: 'serial', dmr: { color_code: 1, slots: [1, 2], networks: [] } },
}

async function settle(ms = CHECK_DELAY_MS) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms + 20))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

const steps = () => within(screen.getByRole('navigation', { name: 'Setup steps' }))
const program = () => screen.queryByRole('button', { name: 'Program your radio' })

/** Opens setup, changes the callsign and goes to the review. */
async function toReview() {
  window.history.replaceState(null, '', '/setup')
  render(<App />)
  fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0NEW' } })
  fireEvent.click(steps().getByRole('button', { name: /Review and apply/ }))
  await settle()
}

async function apply() {
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
  await settle()
  expect(await screen.findByText(/^Applied/)).toBeInTheDocument()
}

beforeEach(() => {
  resetDemoConfig()
  resetDemoSetupDraft()
  resetEditor()
  conn.feed = { stream: 'open', snapshot: SNAP }
  vi.stubGlobal('EventSource', InertEventSource)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : undefined
      const r = await demoConfigResponse(method, url, body, () => 0, init?.signal ?? undefined)
      return r ?? demoResponse(method, url.pathname, 0, body)
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('Program your radio at the end of setup', () => {
  it('shows only once the apply has succeeded, before Done', async () => {
    await toReview()
    expect(screen.getByRole('button', { name: 'Apply' })).toBeInTheDocument()
    expect(program()).toBeNull()
    await apply()
    const button = program()!
    expect(button).toHaveAttribute('aria-haspopup', 'dialog')
    const actions = button.parentElement!
    const names = within(actions)
      .getAllByRole('button')
      .map((b) => b.textContent)
    expect(names).toEqual(['Program your radio', 'Done'])
  })

  it('opens the same sheet, and focus goes back to the button on close', async () => {
    await toReview()
    await apply()
    const button = program()!
    // A real click focuses the button; fireEvent doesn't.
    button.focus()
    fireEvent.click(button)
    const sheet = await screen.findByRole('dialog', { name: 'Program your radio' })
    expect(within(sheet).getByText('433.800 MHz')).toBeInTheDocument()
    fireEvent.keyDown(sheet, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Program your radio' })).toBeNull())
    expect(program()).toHaveFocus()
  })

  it('is left out while the hotspot has not reported its frequencies', async () => {
    conn.feed = { stream: 'open', snapshot: { ...SNAP, radio: undefined } }
    await toReview()
    await apply()
    expect(program()).toBeNull()
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
  })
})
