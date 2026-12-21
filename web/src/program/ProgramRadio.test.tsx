// Program your radio (#439): the Radio card's button, the sheet, Copy as text and focus.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import { RadioCard } from '../dashboard/cards.tsx'
import type { Feed, Snapshot } from '../feed.ts'
import { resetLinks } from '../links/store.ts'
import ProgramRadioButton from './ProgramRadioButton.tsx'

const conn = vi.hoisted(() => ({ feed: { stream: 'connecting' } as Feed }))
vi.mock('../connection.ts', async (load) => ({
  ...(await load<typeof import('../connection.ts')>()),
  useFeedSlice: () => conn.feed,
  useStatusFeed: () => conn.feed,
  useConnectionLost: () => false,
}))

const SNAP: Snapshot = {
  connected: true,
  services: {},
  last_heard: [
    { mode: 'DMR', source: 'network', slot: 2, from: 'N0CALL', to: 'TG 313136', started: '2026-12-20T12:00:00Z', state: 'end' },
  ],
  radio: { rx_frequency_hz: 438_650_000, tx_frequency_hz: 433_650_000, duplex: true },
  station: { dmr_id: 1234567, modem: 'serial', dmr: { color_code: 1, slots: [1, 2], networks: [] } },
}

const show = (s: Snapshot | undefined) => {
  conn.feed = s ? { stream: 'open', snapshot: s } : { stream: 'connecting' }
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetAuth()
  resetLinks()
})

const openSheet = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Program your radio' }))
  return screen.findByRole('dialog', { name: 'Program your radio' })
}

describe('the Radio card button', () => {
  it('opens the sheet, and focus goes back to it on close', async () => {
    show(SNAP)
    render(<RadioCard feed={conn.feed} />)
    const button = screen.getByRole('button', { name: 'Program your radio' })
    expect(button).toHaveAttribute('aria-haspopup', 'dialog')
    button.focus()
    const sheet = await openSheet()
    expect(within(sheet).getByRole('heading', { name: 'Frequencies' })).toBeInTheDocument()
    expect(within(sheet).getByRole('region', { name: 'DMR' })).toBeInTheDocument()
    expect(within(sheet).getByText('Your radio transmits').nextSibling).toHaveTextContent('438.650 MHz')
    expect(within(sheet).getByTestId('program-fact-slots')).toHaveTextContent('TS1 and TS2')
    expect(within(sheet).getByTestId('program-fact-tg2')).toHaveTextContent('Heard: TG 313136')
    expect(within(sheet).getByTestId('program-fact-tg2').parentElement).toHaveAttribute('data-wide', 'true')
    expect(within(sheet).getByTestId('program-fact-cc').parentElement).not.toHaveAttribute('data-wide')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(button).toHaveFocus()
  })

  it('is not on the card before the radio is known', () => {
    show({ ...SNAP, radio: undefined })
    render(<RadioCard feed={conn.feed} />)
    expect(screen.queryByRole('button', { name: 'Program your radio' })).toBeNull()
  })
})

describe('the sheet', () => {
  it('says so while nothing is known, with nothing to copy', async () => {
    show(undefined)
    render(<ProgramRadioButton />)
    const sheet = await openSheet()
    expect(within(sheet).getByText("Nothing to program yet: the hotspot hasn't sent its settings.")).toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: 'Copy as text' })).toBeNull()
  })

  it("adds the parrot and the statics for someone signed in, from the hotspot's link providers", async () => {
    const providers = [
      {
        mode: 'dmr',
        capabilities: {
          how: 'live',
          targets: { slots: [{ slot: 2, how: 'radio', ranges: [], statics: [{ talkgroup: 91 }] }] },
          parrot: { how: 'radio', private_call: 9990, slots: [2] },
        },
        state: {},
      },
    ]
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ providers })))
    resetAuth({ status: 'signed-in', user: { username: 'a', role: 'admin' }, csrf: 't' })
    show(SNAP)
    render(<ProgramRadioButton />)
    const sheet = await openSheet()
    expect(await within(sheet).findByTestId('program-fact-parrot')).toHaveTextContent('Private call 9990on TS2')
    expect(within(sheet).getByTestId('program-fact-tg2')).toHaveTextContent('Static: TG 91 · Heard: TG 313136')
  })

  it('copies the facts as text and says so politely', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    vi.stubGlobal('isSecureContext', true)
    show(SNAP)
    render(<ProgramRadioButton />)
    const sheet = await openSheet()
    const copy = within(sheet).getByRole('button', { name: 'Copy as text' })
    fireEvent.click(copy)
    expect(await within(sheet).findByRole('status')).toHaveTextContent(
      "Copied. Paste it beside your radio's programming software.",
    )
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^Program your radio\n\nFrequencies\nYour radio receives: 433\.650 MHz\n/))
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('\nTalkgroups on TS2: Heard: TG 313136\n'))
  })

  it('keeps focus on Copy as text over plain HTTP, and says when copying is refused', async () => {
    vi.stubGlobal('isSecureContext', false)
    const exec = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true })
    show(SNAP)
    render(<ProgramRadioButton />)
    const sheet = await openSheet()
    const copy = within(sheet).getByRole('button', { name: 'Copy as text' })
    copy.focus()
    await act(async () => {
      fireEvent.click(copy)
    })
    expect(exec).toHaveBeenCalledWith('copy')
    expect(copy).toHaveFocus()
    expect(within(sheet).getByRole('status')).toHaveTextContent('Copied.')
    exec.mockReturnValue(false)
    fireEvent.click(copy)
    await waitFor(() =>
      expect(within(sheet).getByRole('status')).toHaveTextContent(
        'Copying was refused: select the facts above and copy them by hand.',
      ),
    )
  })
})
