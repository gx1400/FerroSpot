// The settings pages against the demo's config API (demo/config.ts), which
// answers as the server does: load, edit, check, review, apply.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import { DEMO_CONFIG, demoConfigResponse, resetDemoConfig, setDemoConfig } from '../demo/config.ts'
import { PERIOD_S, snapshotAt } from '../demo/scenario.ts'
import { filterItems, STATIC_ITEMS } from '../palette.ts'
import { DISPLAY_DEFAULTS, displayPref } from '../prefs/display.ts'
import { TYPING_PAUSE_MS } from './hostfiles/OwnEntries.tsx'
import Settings from './Settings.tsx'
import { CHECK_DELAY_MS, discard, editor, forgetDiscarded, isDirty, resetEditor, setLocalError } from './store.ts'
import type { Doc } from './toml.ts'
import { REFLECTORS_PATH, resetReflectors } from './ysf/reflectors.ts'

class InertEventSource {
  addEventListener() {}
  close() {}
}

/** A moment of the demo scenario with nobody on air, and one with a call. */
let now = 0
let fetchMock: ReturnType<typeof vi.fn>
let calls: { method: string; url: string; body?: string }[]

function serve(override?: (method: string, url: URL) => Response | undefined) {
  fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost')
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? init.body : undefined
    calls.push({ method, url: url.pathname + url.search, body })
    const own = override?.(method, url)
    if (own) return own
    const r = await demoConfigResponse(method, url, body, () => now, init?.signal ?? undefined)
    return r ?? new Promise<Response>(() => {})
  })
  vi.stubGlobal('fetch', fetchMock)
}

/** Let the debounced check run and its requests settle. */
async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, CHECK_DELAY_MS + 20))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

beforeEach(() => {
  calls = []
  now = idleMoment()
  resetDemoConfig()
  resetEditor()
  vi.stubGlobal('EventSource', InertEventSource)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  serve()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

/** A time in the scenario with no call on air, and one with a DMR call. */
function idleMoment(): number {
  return findMoment((busy) => busy.length === 0)
}
function busyMoment(): number {
  return findMoment((busy) => busy.includes('DMR'))
}
function findMoment(ok: (busy: string[]) => boolean): number {
  for (let s = 0; s < PERIOD_S; s++) {
    const t = s * 1000
    if (ok(onAirAt(t))) return t
  }
  throw new Error('no such moment')
}
const onAirAt = (t: number) => snapshotAt(t).last_heard.filter((c) => c.state === 'start').map((c) => c.mode)

describe('Settings', () => {
  it('lists the pages and opens one from the route table', async () => {
    window.history.replaceState(null, '', '/settings')
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Settings pages' })
    expect(within(nav).getByRole('link', { name: /Station/ })).toHaveAttribute('href', '/settings/station')
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    fireEvent.click(within(nav).getByRole('link', { name: /Radio/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Radio' })).toBeInTheDocument()
    expect(await screen.findByLabelText('Transmit frequency (TX)')).toHaveValue('433.800')
    expect(within(nav).getByRole('link', { name: /Radio/ })).toHaveAttribute('aria-current', 'page')
  })

  it('has no line under the page heading; the summary stays in the list and the search (#569)', async () => {
    render(<Settings page="station" />)
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Station' })
    expect(h1.nextElementSibling?.tagName).not.toBe('P')
    expect(document.querySelector('.cfg-content .page-summary')).toBeNull()
    // The list (the whole screen on a phone, at /settings) keeps it.
    const nav = screen.getByRole('navigation', { name: 'Settings pages' })
    expect(within(nav).getByRole('link', { name: /Station/ })).toHaveTextContent('Callsign, DMR ID, description and position.')
    const found = filterItems(STATIC_ITEMS, 'description and position')
    expect(found[0]?.label).toBe('Station')
  })

  it.each(['16', '300'])('says at once that a colour code of %s is outside 0 to 15, under the field (#569)', async (value) => {
    render(<Settings page="modes" />)
    const cc = await screen.findByLabelText('Colour code')
    fireEvent.change(cc, { target: { value } })
    fireEvent.blur(cc)
    // The browser's own range check (the schema's maximum), before the hotspot's check runs.
    expect(cc).toHaveAttribute('aria-invalid', 'true')
    expect(cc).toHaveAccessibleDescription(expect.stringContaining('Enter a number from 0 to 15.'))
    expect(cc.closest('.cfg-field')!.querySelector('.cfg-error')).toHaveTextContent('Enter a number from 0 to 15.')
    expect(screen.getByText("Must match your radio's channel.")).toBeInTheDocument()
  })

  it('edits, checks, reviews and applies a change', async () => {
    render(<Settings page="station" />)
    const callsign = await screen.findByLabelText('Callsign')
    expect(callsign).toHaveValue('N0CALL')
    fireEvent.change(callsign, { target: { value: 'n0rc' } })
    await settle()
    // Shown once the field is left.
    expect(screen.queryByText(/must be 3 to 8 upper-case/)).not.toBeInTheDocument()
    fireEvent.blur(callsign)
    expect(screen.getByText(/must be 3 to 8 upper-case letters and digits\. Enter your licence callsign/)).toBeInTheDocument()
    expect(callsign).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByTestId('config-bar')).toHaveTextContent('1 mistake to fix before applying')
    expect(screen.getByRole('button', { name: 'Review and apply' })).toBeDisabled()

    fireEvent.change(callsign, { target: { value: 'N0RC' } })
    await settle()
    expect(callsign).not.toHaveAttribute('aria-invalid')
    expect(screen.getByTestId('config-bar')).toHaveTextContent('1 change · DMR and YSF go off the air')
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    expect(within(sheet).getByText('Callsign')).toBeInTheDocument()
    expect(within(sheet).getByText('N0CALL → N0RC')).toBeInTheDocument()
    expect(within(sheet).getByText('DMR and YSF go off the air for a few seconds while MMDVM-Host, DMRGateway, and YSFGateway restart.')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }))
    expect(await within(sheet).findByRole('status')).toHaveTextContent('Applied. Restarted MMDVM-Host, DMRGateway, and YSFGateway.')
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.url).toBe('/api/v1/config?when=now')
    expect(put.body).toContain('callsign = "N0RC"')
    // The password went back as the placeholder; the server keeps it.
    expect(put.body).toContain('password = "********"')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('Applied.')
    // The next edit starts a new review.
    fireEvent.change(callsign, { target: { value: 'N0RD' } })
    expect(screen.getByTestId('config-bar')).not.toHaveTextContent('Applied.')
  })

  it('sets the station default for callsign lookup links on the Station page (#304)', async () => {
    render(<Settings page="station" />)
    expect(await screen.findByRole('heading', { name: 'Callsign lookup links' })).toBeInTheDocument()
    const site = screen.getByLabelText('Default lookup site')
    expect(site).toHaveDisplayValue('QRZ.com')
    // Behind its (i) with Help text: Brief (#569).
    fireEvent.click(screen.getByRole('button', { name: 'About Default lookup site' }))
    expect(screen.getByText(/visitors who aren't signed in.*A browser's own choice wins/)).toBeInTheDocument()
    expect(within(site).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'QRZ.com',
      'HamQTH',
      'RadioID.net',
      'Off (no links)',
    ])
    fireEvent.change(site, { target: { value: 'off' } })
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('1 change · nothing restarts')
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }))
    expect(await within(sheet).findByRole('status')).toHaveTextContent('Applied.')
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatch(/\[web\][^[]*lookup = "off"/)
  })

  it('waits for the call to end when asked, and can apply now instead', async () => {
    now = busyMoment()
    render(<Settings page="networks" />)
    const name = await screen.findByLabelText('Name')
    fireEvent.change(name, { target: { value: 'BM2' } })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    expect(within(sheet).getByText('A call is on air on DMR. Applying now cuts it off.')).toBeInTheDocument()
    expect(within(sheet).getByText('BM2: Name')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply when the call ends' }))
    expect(within(sheet).getByRole('status')).toHaveTextContent('Waiting for the call on DMR to end. Nothing is changed until then.')
    // Stop waiting: nothing applied.
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop waiting' }))
    expect(within(sheet).getByRole('button', { name: 'Apply when the call ends' })).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply when the call ends' }))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply now instead' }))
    expect(await within(sheet).findByText(/^Applied\. Restarted DMRGateway\.$/)).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.url)).toEqual([
      '/api/v1/config?when=idle',
      '/api/v1/config?when=idle',
      '/api/v1/config?when=now',
    ])
  })

  it('can cut the call off when asked, and says when the hotspot does not answer', async () => {
    now = busyMoment()
    render(<Settings page="modes" />)
    const cc = await screen.findByLabelText('Colour code')
    // Enter in a field submits nothing by itself.
    fireEvent.submit(cc.closest('form')!)
    fireEvent.change(cc, { target: { value: '3' } })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    serve((method) => (method === 'PUT' ? (Promise.reject(new TypeError('Failed to fetch')) as never) : undefined))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply now (interrupts the call)' }))
    expect(await within(sheet).findByText(/did not answer\. Check it is powered/)).toBeInTheDocument()
    serve()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply now (interrupts the call)' }))
    expect(await within(sheet).findByText(/^Applied\./)).toBeInTheDocument()
  })

  it('shows the mistakes a preview finds that the check did not', async () => {
    render(<Settings page="station" />)
    const loc = await screen.findByLabelText('Location')
    serve((_m, url) =>
      url.pathname.endsWith('/preview')
        ? new Response(JSON.stringify({ valid: false, errors: [{ path: 'station.location', message: 'too long', kind: 'invalid_value' }], more: 0 }), { status: 422 })
        : undefined,
    )
    fireEvent.change(loc, { target: { value: 'Somewhere' } })
    fireEvent.blur(loc)
    await settle()
    expect(screen.getByText('too long.')).toBeInTheDocument()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('1 mistake')
  })

  it('applies when idle once the call ends, or says it is still going', async () => {
    now = busyMoment()
    render(<Settings page="modes" />)
    const cc = await screen.findByLabelText('Colour code')
    fireEvent.change(cc, { target: { value: '2' } })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    serve((method) =>
      method === 'PUT' ? new Response(JSON.stringify({ applied: false, busy: ['DMR'], error: 'x' }), { status: 409 }) : undefined,
    )
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply when the call ends' }))
    expect(await within(sheet).findByText(/still going after 10 minutes/)).toBeInTheDocument()
    serve()
    now = idleMoment()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply when the call ends' }))
    expect(await within(sheet).findByText(/^Applied\./)).toBeInTheDocument()
  })

  it('keeps a saved password hidden and replaces it only when asked', async () => {
    render(<Settings page="networks" />)
    expect(await screen.findByText('Saved (hidden)')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('demo-password')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    const pw = screen.getByLabelText('Password')
    expect(pw).toHaveAttribute('type', 'password')
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(pw).toHaveAttribute('type', 'text')
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.change(pw, { target: { value: 'new-secret' } })
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('1 change')
    fireEvent.change(pw, { target: { value: '' } })
    await settle()
    expect(screen.queryByTestId('config-bar')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Keep the saved one' }))
    expect(screen.getByText('Saved (hidden)')).toBeInTheDocument()
  })

  it('says what a changed field was, undoes it, and resets to the default', async () => {
    render(<Settings page="modes" />)
    const cc = await screen.findByLabelText('Colour code')
    const saved = (cc as HTMLInputElement).value
    expect(screen.queryByText(/^Changed, was/)).not.toBeInTheDocument()
    fireEvent.change(cc, { target: { value: '7' } })
    expect(screen.getByText(`Changed, was ${saved}`)).toBeInTheDocument()
    expect(cc).toHaveAccessibleDescription(new RegExp(`Changed, was ${saved}`))
    expect(screen.getByText('Default: 1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo Colour code' }))
    expect(cc).toHaveValue(saved)
    expect(screen.queryByText(/^Changed, was/)).not.toBeInTheDocument()
    fireEvent.change(cc, { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default Colour code' }))
    expect(cc).toHaveValue('1')
    expect(screen.queryByText('Default: 1')).not.toBeInTheDocument()
    // A switch says what it was, but has no default to reset to.
    fireEvent.click(screen.getByRole('switch', { name: 'YSF on' }))
    expect(screen.getAllByText(/^Changed, was (On|Off)$/).length).toBeGreaterThan(0)
  })

  it('calibrates the radio under the frequencies, for the kind of radio it is (#438)', async () => {
    render(<Settings page="radio" />)
    const rx = await screen.findByLabelText('Receive offset (RX)')
    const section = screen.getByRole('region', { name: 'Calibration' })
    // After the frequencies, with the words on what to do behind How to
    // calibrate (#570), not under each field.
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(headings.indexOf('Calibration')).toBe(headings.indexOf('Frequencies') + 1)
    expect(within(section).getByText(/aren't the duplex offset above/)).toBeInTheDocument()
    expect(rx).toHaveValue('0')
    expect(rx).toHaveAccessibleDescription('Hz')
    // A phone's number pad has no minus key.
    expect(rx).toHaveAttribute('inputmode', 'text')
    const tx = within(section).getByLabelText('Transmit offset (TX)')
    expect(tx).toHaveAccessibleDescription('Hz')
    expect(within(section).queryByLabelText('Frequency correction')).not.toBeInTheDocument()
    // Out of range in the browser, before the hotspot is asked.
    fireEvent.change(tx, { target: { value: '12000' } })
    fireEvent.blur(tx)
    expect(screen.getByText('Enter a number from -10000 to 10000.')).toBeInTheDocument()
    fireEvent.change(tx, { target: { value: '0' } })
    fireEvent.change(rx, { target: { value: '-150' } })
    await settle()
    expect(editor.get().draft).toMatchObject({ modem: { rx_offset_hz: -150, tx_offset_hz: 0 } })
    expect(screen.getByTestId('config-bar')).toHaveTextContent('1 change · DMR and YSF go off the air')
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    expect(within(sheet).getByText('Receive offset (RX)')).toBeInTheDocument()
    expect(within(sheet).getByText('0 → -150')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }))
    expect(await within(sheet).findByRole('status')).toHaveTextContent('Applied. Restarted MMDVM-Host.')
    expect(calls.find((c) => c.method === 'PUT')!.body).toContain('rx_offset_hz = -150')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }))
    // The SX1255 has one correction for both frequencies; no modem, nothing
    // to calibrate.
    const modem = screen.getByLabelText('Modem type')
    fireEvent.change(modem, { target: { value: 'sx1255' } })
    expect(screen.queryByLabelText('Receive offset (RX)')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Frequency correction')).toHaveAccessibleDescription('Hz')
    fireEvent.change(modem, { target: { value: 'null' } })
    expect(screen.queryByRole('heading', { name: 'Calibration' })).not.toBeInTheDocument()
    // Back to the saved radio: its offsets come back with it.
    fireEvent.change(modem, { target: { value: 'serial' } })
    expect(screen.getByLabelText('Receive offset (RX)')).toHaveValue('-150')
  })

  it('keeps the number pad for numbers that are never negative', async () => {
    render(<Settings page="modes" />)
    expect(await screen.findByLabelText('Colour code')).toHaveAttribute('inputmode', 'numeric')
  })

  it('undoes a modem type change with the saved port', async () => {
    render(<Settings page="radio" />)
    const modem = await screen.findByLabelText('Modem type')
    fireEvent.change(modem, { target: { value: 'null' } })
    expect(screen.getByText('Changed, was MMDVM modem (GPIO hat or USB)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo Modem type' }))
    expect(screen.getByLabelText('Port')).toHaveValue('/dev/ttyAMA0')
    expect(editor.get().draft).toEqual(editor.get().saved)
  })

  it('says whether a password is set', async () => {
    render(<Settings page="networks" />)
    await screen.findByRole('heading', { name: 'BM' })
    fireEvent.click(screen.getByRole('button', { name: 'Add a DMR network' }))
    const pw = screen.getAllByLabelText('Password')[0]!
    expect(pw).toHaveAccessibleDescription(/^Not set/)
    fireEvent.change(pw, { target: { value: 'x' } })
    expect(pw).toHaveAccessibleDescription(/^New, saved when you apply/)
    // A new entry has nothing saved to go back to.
    fireEvent.change(screen.getAllByLabelText('Port')[1]!, { target: { value: '62032' } })
    expect(screen.queryByText(/^Changed, was/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    expect(screen.getAllByLabelText('Password')[0]).toHaveAccessibleDescription(/^Type the new one/)
  })

  it('adds and removes networks, with their own mistakes', async () => {
    render(<Settings page="networks" />)
    await screen.findByRole('heading', { name: 'BM' })
    fireEvent.click(screen.getByRole('button', { name: 'Add a DMR network' }))
    expect(screen.getByRole('heading', { name: 'Entry 2' })).toBeInTheDocument()
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('2 mistakes to fix before applying')
    // New fields show their mistakes once left.
    const names = screen.getAllByLabelText('Name')
    fireEvent.blur(names[1]!)
    expect(screen.getByText(/Give the network a short name/)).toBeInTheDocument()
    // A new network has no password yet: a plain password field.
    expect(screen.getAllByLabelText('Password')).toHaveLength(1)
    fireEvent.change(screen.getAllByLabelText('Password')[0]!, { target: { value: 'x' } })
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Slot 2' })[1]!)
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Slot 1' })[1]!)
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Slot 2' })[1]!)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Entry 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove BM' }))
    expect(screen.getByText('None yet.')).toBeInTheDocument()
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent(/1 change|changes/)
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.getByRole('heading', { name: 'BM' })).toBeInTheDocument()
  })

  it('reads numbers as typed, frequencies in MHz, and says what is wrong', async () => {
    render(<Settings page="radio" />)
    const rx = await screen.findByLabelText('Receive frequency (RX)')
    expect(rx).toHaveAccessibleDescription(/MHz/)
    fireEvent.change(rx, { target: { value: '438.' } })
    expect(rx).toHaveValue('438.')
    fireEvent.change(rx, { target: { value: '438.9a' } })
    fireEvent.blur(rx)
    expect(screen.getByText('Enter a number, e.g. 438.8.')).toBeInTheDocument()
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('1 mistake')
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(rx).toHaveValue('438.800')
    fireEvent.change(rx, { target: { value: '438.9' } })
    await settle()
    expect(editor.get().draft).toMatchObject({ rf: { rx_frequency_hz: 438_900_000 } })
    // Choices in words, the variant switch, and an optional choice cleared.
    const modem = screen.getByLabelText('Modem type')
    fireEvent.change(modem, { target: { value: 'null' } })
    expect(screen.queryByLabelText('Port')).not.toBeInTheDocument()
    fireEvent.change(modem, { target: { value: 'serial' } })
    expect(screen.getByLabelText('Port')).toHaveValue('/dev/ttyAMA0')
    const region = screen.getByLabelText('ITU region')
    expect(within(region).getByRole('option', { name: 'Region 2: the Americas' })).toBeInTheDocument()
    fireEvent.change(region, { target: { value: '' } })
    expect(editor.get().draft).not.toHaveProperty('rf.region')
    // Duplex off: no offset choice.
    expect(screen.getByRole('group', { name: 'Offset' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('switch', { name: 'Duplex' }))
    expect(screen.queryByRole('group', { name: 'Offset' })).not.toBeInTheDocument()
  })

  it('points to mistakes on other pages', async () => {
    render(<Settings page="station" />)
    fireEvent.change(await screen.findByLabelText('DMR ID'), { target: { value: '0' } })
    await settle()
    // The page itself shows it; another page links to it.
    const { unmount } = render(<Settings page="modes" />)
    const list = screen.getByRole('region', { name: 'Mistakes on other pages' })
    expect(within(list).getByText(/DMR ID: must be from 1 to 16777215/)).toBeInTheDocument()
    expect(within(list).getByRole('link', { name: 'Open Station' })).toHaveAttribute('href', '/settings/station')
    unmount()
  })

  it('shows a mode\'s sections only while the mode is on in the draft, keeping their values (#355)', async () => {
    const { unmount } = render(<Settings page="networks" />)
    expect(await screen.findByLabelText('Startup reflector')).toHaveValue('DEMO-REFLECTOR')
    expect(screen.queryByText(/settings appear when/)).not.toBeInTheDocument()
    unmount()

    // Turned off in Modes: the section goes, a line says where it went.
    const modes = render(<Settings page="modes" />)
    fireEvent.click(await screen.findByRole('switch', { name: 'YSF on' }))
    modes.unmount()
    render(<Settings page="networks" />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Network logins' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Startup reflector')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'YSF reflector' })).not.toBeInTheDocument()
    const hint = screen.getByText(/YSF settings appear when YSF is on in Modes\./)
    expect(within(hint).getByRole('link', { name: 'Open Modes' })).toHaveAttribute('href', '/settings/modes')
    // DMR is still on: its networks stay.
    expect(screen.getByRole('heading', { name: 'DMR networks' })).toBeInTheDocument()
    // The value is kept: the draft changes only the switch.
    expect(editor.get().draft).toMatchObject({ ysf: { enabled: false, startup: 'DEMO-REFLECTOR' } })
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('1 change')
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    expect(within(sheet).queryByText(/DEMO-REFLECTOR/)).not.toBeInTheDocument()
    fireEvent.keyDown(sheet, { key: 'Escape' })
  })

  it('brings a mode\'s section back with its old value, and drops an empty page from the list (#355)', async () => {
    const modes = render(<Settings page="modes" />)
    fireEvent.click(await screen.findByRole('switch', { name: 'YSF on' }))
    fireEvent.click(screen.getByRole('switch', { name: 'DMR on' }))
    // Neither mode on: Network logins leaves the list, Modes stays.
    let nav = screen.getByRole('navigation', { name: 'Settings pages' })
    expect(within(nav).queryByRole('link', { name: /Network logins/ })).not.toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: /Modes/ })).toBeInTheDocument()
    modes.unmount()
    // Opened anyway (a bookmark): it says why it is empty, and lists itself.
    const net = render(<Settings page="networks" />)
    expect(await screen.findByText(/DMR settings appear when DMR is on in Modes\./)).toBeInTheDocument()
    expect(screen.getByText(/YSF settings appear when YSF is on in Modes\./)).toBeInTheDocument()
    nav = screen.getByRole('navigation', { name: 'Settings pages' })
    expect(within(nav).getByRole('link', { name: /Network logins/ })).toHaveAttribute('aria-current', 'page')
    net.unmount()

    const again = render(<Settings page="modes" />)
    fireEvent.click(await screen.findByRole('switch', { name: 'YSF on' }))
    nav = screen.getByRole('navigation', { name: 'Settings pages' })
    expect(within(nav).getByRole('link', { name: /Network logins/ })).toBeInTheDocument()
    again.unmount()
    render(<Settings page="networks" />)
    expect(await screen.findByLabelText('Startup reflector')).toHaveValue('DEMO-REFLECTOR')
    expect(screen.queryByRole('heading', { name: 'DMR networks' })).not.toBeInTheDocument()
  })

  it('names the mode when the hotspot refuses a setting of a mode that is off (#355)', async () => {
    serve((method, url) =>
      method === 'POST' && url.pathname === '/api/v1/config/validate'
        ? new Response(JSON.stringify({ valid: false, errors: [{ path: 'ysf.startup', kind: 'invalid_value', message: 'must not be empty' }], more: 0 }), {
            status: 422,
            headers: { 'Content-Type': 'application/json' },
          })
        : undefined,
    )
    const modes = render(<Settings page="modes" />)
    fireEvent.click(await screen.findByRole('switch', { name: 'YSF on' }))
    await settle()
    // On every page, Modes included: not under "other pages", and not hidden.
    const off = screen.getByRole('region', { name: 'Mistakes in modes that are off' })
    expect(off).toHaveTextContent('YSF is off, but Startup reflector has a mistake the hotspot still refuses: must not be empty')
    expect(within(off).getByRole('link', { name: 'Open Modes' })).toHaveAttribute('href', '/settings/modes')
    expect(screen.queryByRole('region', { name: 'Mistakes on other pages' })).not.toBeInTheDocument()
    modes.unmount()
    render(<Settings page="networks" />)
    expect(await screen.findByRole('region', { name: 'Mistakes in modes that are off' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Startup reflector')).not.toBeInTheDocument()
  })

  it('says when the settings cannot be read, and tries again', async () => {
    serve((method, url) => (url.pathname === '/api/v1/config' && method === 'GET' ? new Response('', { status: 409 }) : undefined))
    render(<Settings page="station" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/has mistakes/)
    serve()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByLabelText('Callsign')).toHaveValue('N0CALL')
  })

  it('starts from nothing on a hotspot without a config', async () => {
    serve((method, url) => (url.pathname === '/api/v1/config' && method === 'GET' ? new Response('', { status: 404 }) : undefined))
    render(<Settings page="station" />)
    expect(await screen.findByText(/This hotspot has no settings yet/)).toBeInTheDocument()
    expect(screen.getByLabelText('Callsign')).toHaveValue('')
  })

  it('reports a preview that fails, and a refused apply', async () => {
    render(<Settings page="hostfiles" />)
    fireEvent.click(await screen.findByRole('button', { name: 'DMR IDs' }))
    const on = screen.getByRole('switch', { name: 'Download the DMR ID database' })
    serve((_m, url) => (url.pathname.endsWith('/preview') ? new Response('', { status: 500 }) : undefined))
    fireEvent.click(on)
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent(/Open System → Logs to see why/)
    serve((m) => (m === 'PUT' ? new Response(JSON.stringify({ applied: false, errors: [{ path: 'hostfiles.dmr_ids.url', message: 'bad', kind: 'invalid_value' }] }), { status: 422 }) : undefined))
    const url = screen.getByLabelText('Download the DMR IDs from')
    fireEvent.change(url, { target: { value: 'https://x.example/ids.csv' } })
    fireEvent.blur(url)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' }))
    expect(await screen.findByText(/found mistakes, so nothing was changed/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('bad.')).toBeInTheDocument())
  })

  it('gives the page the review bar\'s real height, so a field with focus scrolls clear of it (#349)', async () => {
    const observed: { cb: () => void; el?: Element; off: boolean }[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        entry: (typeof observed)[number]
        constructor(cb: () => void) {
          this.entry = { cb, off: false }
          observed.push(this.entry)
        }
        observe(el: Element) {
          this.entry.el = el
        }
        disconnect() {
          this.entry.off = true
        }
      },
    )
    let height = 120
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { height: this.dataset.testid === 'config-bar' ? height : 0 } as DOMRect
    })
    const { container } = render(<Settings page="station" />)
    const page = container.querySelector<HTMLElement>('.cfg')!
    const callsign = await screen.findByLabelText('Callsign')
    expect(page.style.getPropertyValue('--cfg-bar-h')).toBe('')

    fireEvent.change(callsign, { target: { value: 'N0RC' } })
    await settle()
    const bar = screen.getByTestId('config-bar')
    expect(page.style.getPropertyValue('--cfg-bar-h')).toBe('120px')
    const watch = observed.find((o) => o.el === bar)!
    // Larger text, a narrower screen: the buttons stack and the bar grows.
    height = 207.4
    act(() => watch.cb())
    expect(page.style.getPropertyValue('--cfg-bar-h')).toBe('208px')
    expect(bar).not.toHaveAttribute('data-unstuck')
    // Very large text on a short screen: the bar would cover the field, so it
    // stops sticking and takes no room; a taller window brings it back.
    height = 400
    act(() => watch.cb())
    expect(bar).toHaveAttribute('data-unstuck')
    expect(page.style.getPropertyValue('--cfg-bar-h')).toBe('0px')
    vi.stubGlobal('innerHeight', 1200)
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(bar).not.toHaveAttribute('data-unstuck')
    expect(page.style.getPropertyValue('--cfg-bar-h')).toBe('400px')

    // The bar stays for *Undo* after a discard (#337), and goes with it.
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('discarded')
    act(() => forgetDiscarded())
    expect(screen.queryByTestId('config-bar')).not.toBeInTheDocument()
    expect(page.style.getPropertyValue('--cfg-bar-h')).toBe('')
    expect(watch.off).toBe(true)
  })

  it('keeps the fallback room without ResizeObserver (#349)', async () => {
    vi.stubGlobal('ResizeObserver', undefined)
    const { container } = render(<Settings page="station" />)
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0RC' } })
    await settle()
    expect(screen.getByTestId('config-bar')).toBeInTheDocument()
    // jsdom lays nothing out: the measured height is 0, set once.
    expect(container.querySelector<HTMLElement>('.cfg')!.style.getPropertyValue('--cfg-bar-h')).toBe('0px')
  })
})

describe('every settings page in the shell (#429)', () => {
  it('lists only the built pages in a release build, and has no page for the others (#575)', async () => {
    window.history.replaceState(null, '', '/settings')
    render(<App />)
    const nav = await screen.findByRole('navigation', { name: 'Settings pages' })
    const titles = within(nav)
      .getAllByRole('link')
      .map((a) => a.querySelector('strong')!.textContent)
    expect(titles).toEqual(['Station', 'Radio', 'Modes', 'Network logins', 'MQTT', 'Host files', 'Screen', 'Security', 'GPS', 'Account'])
    expect(document.body.textContent).not.toMatch(/not built yet|Prototype/i)
    cleanup()
    for (const page of ['profiles', 'advanced']) {
      window.history.replaceState(null, '', `/settings/${page}`)
      render(<App />)
      expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument()
      cleanup()
    }
  })

  it('moves focus to the tile heading, and keeps the draft bar off pages that do not edit it', async () => {
    serve((_method, url) =>
      url.pathname === '/api/v1/auth/settings' ? new Response(JSON.stringify({ anonymous_view: true }), { status: 200 }) : undefined,
    )
    window.history.replaceState(null, '', '/settings/station')
    render(<App />)
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'K0NEW' } })
    await settle()
    expect(screen.getByRole('button', { name: 'Review and apply' })).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Settings pages' })
    fireEvent.click(within(nav).getByRole('link', { name: /^Security/ }))
    const heading = await screen.findByRole('heading', { level: 1, name: 'Security' })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(heading.closest('section')).toHaveClass('cfg-content')
    expect(await screen.findByTestId('anonymous-view')).toBeChecked()
    expect(screen.queryByRole('button', { name: 'Review and apply' })).toBeNull()
    // Back on a config page, the draft and its bar are still there.
    fireEvent.click(within(nav).getByRole('link', { name: /^Station/ }))
    expect(await screen.findByLabelText('Callsign')).toHaveValue('K0NEW')
    expect(screen.getByRole('button', { name: 'Review and apply' })).toBeInTheDocument()
  })

  it('says an empty source\'s default, with nothing to reset (#571, criterion 7)', async () => {
    render(<Settings page="hostfiles" />)
    fireEvent.click(await screen.findByRole('button', { name: 'DMR IDs' }))
    const url = screen.getByLabelText('Download the DMR IDs from')
    const box = url.closest<HTMLElement>('.cfg-field')!
    // The demo sets no source: the box is empty and says what that means.
    expect(url).toHaveValue('')
    expect(url).toHaveAccessibleDescription('Default: https://radioid.net/static/user.csv')
    expect(within(box).queryByRole('button', { name: /Reset to default/ })).toBeNull()
    fireEvent.change(url, { target: { value: 'https://mirror.example/user.csv' } })
    fireEvent.click(within(box).getByRole('button', { name: /Reset to default/ }))
    expect(url).toHaveValue('https://radioid.net/static/user.csv')
    expect(box).not.toHaveTextContent('Default:')
    fireEvent.change(url, { target: { value: '' } })
    expect(url).toHaveAccessibleDescription(/Default: https:\/\/radioid\.net\/static\/user\.csv/)
  })

  it('asks for the YSF reflector list with the config on Network logins, and lets a failure go (#571)', async () => {
    resetReflectors()
    // Nothing answers but the list, which fails: no form is ever drawn, so
    // only the page itself can have asked for it.
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const path = new URL(input, 'http://localhost').pathname
        asked.push(path)
        return path === REFLECTORS_PATH ? new Response('', { status: 500 }) : new Promise<Response>(() => {})
      }),
    )
    render(<Settings page="networks" />)
    await waitFor(() => expect(asked).toContain(REFLECTORS_PATH))
    expect(screen.queryByLabelText('Server')).toBeNull()
    // Not on another page.
    cleanup()
    asked.length = 0
    resetReflectors()
    render(<Settings page="mqtt" />)
    await act(async () => {})
    expect(asked).not.toContain(REFLECTORS_PATH)
    resetReflectors()
  })

  it('says the MQTT topic prefix\'s default in words, and resets to it (#571, criterion 6)', async () => {
    render(<Settings page="mqtt" />)
    fireEvent.change(await screen.findByLabelText('Message bus'), { target: { value: 'external' } })
    const prefix = screen.getByLabelText('Topic prefix')
    expect(prefix).toHaveAccessibleDescription('Default: no prefix')
    fireEvent.change(prefix, { target: { value: 'ferrospot/N0CALL' } })
    const box = prefix.closest<HTMLElement>('.cfg-field')!
    fireEvent.click(within(box).getByRole('button', { name: /Reset to default/ }))
    expect(prefix).toHaveValue('')
    expect((editor.get().draft.mqtt as Doc).topic_prefix).toBeUndefined()
  })

  it('credits DVRef on Host files, with its terms and the generator behind the (i) (#571)', async () => {
    window.history.replaceState(null, '', '/settings/hostfiles')
    render(<App />)
    const credit = await screen.findByTestId('hostfiles-credit')
    expect(within(credit).getByRole('heading', { name: 'Where the reflector lists come from' })).toBeInTheDocument()
    // Decision 87: the credit itself always in view, word for word.
    expect(credit.textContent?.replace(/ \(opens in a new tab\)/g, '')).toContain(
      'Reflector data provided by DVRef (CC BY 4.0), modified by FerroSpot.',
    )
    expect(within(credit).getAllByRole('link')).toHaveLength(2)
    fireEvent.click(within(credit).getByRole('button', { name: 'About Where the reflector lists come from' }))
    const links = within(credit).getAllByRole('link')
    // The tip's links come right after the (i), beside the heading.
    expect(links.map((a) => [a.textContent?.replace(/ \(opens in a new tab\)$/, ''), a.getAttribute('href')])).toEqual([
      ['acceptable use policy', 'https://dvref.com/aup/'],
      ['dvHostFileGeneration', 'https://github.com/gx1400/dvHostFileGeneration'],
      ['DVRef', 'https://dvref.com/'],
      ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'],
    ])
    for (const a of links) {
      expect(a).toHaveAttribute('target', '_blank')
      expect(a).toHaveAttribute('rel', 'noopener noreferrer')
      expect(a.getAttribute('aria-label')).toBeNull()
    }
    expect(credit).toHaveTextContent('To run your own host-file source, self-host it with that generator.')
  })

  it('says the credit\'s terms and the generator under it with Help text: Detailed', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    try {
      render(<Settings page="hostfiles" />)
      const credit = await screen.findByTestId('hostfiles-credit')
      expect(within(credit).queryByRole('button')).toBeNull()
      expect([...credit.querySelectorAll('p')].map((p) => p.textContent?.replace(/ \(opens in a new tab\)/g, ''))).toEqual([
        'Reflector data provided by DVRef (CC BY 4.0), modified by FerroSpot.',
        "FerroSpot uses DVRef's API under its acceptable use policy.",
        'The lists are built with dvHostFileGeneration. To run your own host-file source, self-host it with that generator.',
      ])
    } finally {
      displayPref.set({ ...DISPLAY_DEFAULTS })
    }
  })
})

describe('Host files → Talkgroup names (#615)', () => {
  const HELP = 'Shows talkgroups by name. From BrandMeister weekly, if DMR uses BrandMeister or a layout-3 Nextion.'
  const TIP =
    "Shown next to the talkgroup number where the number is BrandMeister's own; " +
    'other networks keep the number alone. When off, the file already on the hotspot is still used.'
  afterEach(() => displayPref.set({ ...DISPLAY_DEFAULTS }))

  async function hostfiles() {
    render(<Settings page="hostfiles" />)
    // The list's row, opened (#740).
    fireEvent.click(await screen.findByRole('button', { name: 'Talkgroup names' }))
    const section = screen.getByRole('group', { name: 'Talkgroup names' })
    return { section, toggle: within(section).getByRole('switch', { name: 'Download talkgroup names' }) }
  }

  it('says the help line and puts the tip behind an (i) on the switch label, before the switch and URL', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'brief' })
    const { section, toggle } = await hostfiles()
    expect(within(section).getByText(HELP)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('Nextion screen on layout 3')
    const about = within(section).getByRole('button', { name: 'About Download talkgroup names' })
    // A native button: Enter and Space activate it as a click (e2e/settings-help.e2e.ts presses them).
    expect(about.tagName).toBe('BUTTON')
    expect(about).toHaveAttribute('type', 'button')
    expect(about.closest('.cfg-label-row')).toHaveTextContent('Download talkgroup names')
    expect(within(section).queryByText(TIP)).toBeNull()
    // Keyboard order: the (i), the switch, then the URL field; nothing jumps the order.
    const url = within(section).getByRole('textbox', { name: 'Download the talkgroup names from' })
    expect(about.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(toggle.compareDocumentPosition(url) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    for (const el of [about, toggle, url]) expect(el.tabIndex).toBe(0)
    // A click opens it, Esc closes it and the focus stays on the (i).
    about.focus()
    fireEvent.click(about)
    expect(within(section).getByText(TIP)).toBeInTheDocument()
    expect(about).toHaveAttribute('aria-expanded', 'true')
    fireEvent.keyDown(about, { key: 'Escape' })
    expect(within(section).queryByText(TIP)).toBeNull()
    expect(about).toHaveFocus()
  })

  it('keeps both texts whether the switch is on or off', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'brief' })
    const { section, toggle } = await hostfiles()
    const first = (toggle as HTMLInputElement).checked
    for (const on of [!first, first]) {
      fireEvent.click(toggle)
      expect(toggle).toHaveProperty('checked', on)
      expect(within(section).getByText(HELP)).toBeInTheDocument()
      const about = within(section).getByRole('button', { name: 'About Download talkgroup names' })
      fireEvent.click(about)
      expect(within(section).getByText(TIP)).toBeInTheDocument()
      fireEvent.click(about)
      expect(within(section).queryByText(TIP)).toBeNull()
    }
  })

  it('shows the tip under the help line, with no (i), with Help text: Detailed', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    const { section, toggle } = await hostfiles()
    expect(within(section).queryByRole('button', { name: /^About / })).toBeNull()
    const help = within(section).getByText(HELP)
    const tip = within(section).getByText(TIP)
    expect(help.compareDocumentPosition(tip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(toggle).toHaveAccessibleDescription(expect.stringContaining(TIP))
  })
})

describe('Host files → one row per list (#740)', () => {
  const NAMES = [
    'DMR IDs',
    'Talkgroup names',
    'YSF reflectors',
    'FCS rooms',
    'D-Star DExtra',
    'D-Star DCS',
    'D-Star DPlus',
    'D-Star XLX',
    'M17 reflectors',
    'P25 reflectors',
    'NXDN reflectors',
  ]
  const rows = () => within(screen.getByTestId('hostfiles-rows'))
  const row = (id: string) => screen.getByTestId(`hostfiles-row-${id}`)

  /** The System report's host-file lines, as the hotspot sends them. */
  function report(): Response {
    const s = Math.floor(Date.now() / 1000)
    return new Response(
      JSON.stringify({
        services: [],
        resources: { uptime_secs: 60, budgets: { rss_bytes: 1, container_bytes: 1, idle_cpu_percent: 5 } },
        hostfiles: [
          { file: 'dmr_ids', source: 'download', url: 'https://radioid.net/static/user.csv', checked: s - 3 * 3600, entries: 312407, last_ok: true },
          { file: 'ysf_hosts', source: 'image', fetched: s - 4 * 86_400, entries: 1412 },
          { file: 'fcs_rooms', source: 'image' },
        ],
      }),
    )
  }
  const withReport = () => serve((_m, url) => (url.pathname === '/api/v1/system' ? report() : undefined))

  it('lists every host file in order as a closed row, the credit last', async () => {
    render(<Settings page="hostfiles" />)
    await screen.findByTestId('hostfiles-rows')
    const heads = rows().getAllByRole('heading', { level: 2 })
    expect(heads.map((h) => h.textContent)).toEqual(NAMES)
    // Closed: no field of any list is on the page, and nothing is expanded.
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    for (const b of rows().getAllByRole('button')) expect(b).toHaveAttribute('aria-expanded', 'false')
    const credit = screen.getByTestId('hostfiles-credit')
    expect(heads.at(-1)!.compareDocumentPosition(credit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('gives a row with settings one button in its heading, and a row without any no control at all', async () => {
    render(<Settings page="hostfiles" />)
    await screen.findByTestId('hostfiles-rows')
    expect(rows().getAllByRole('button').map((b) => b.textContent)).toEqual(['DMR IDs', 'Talkgroup names', 'M17 reflectors'])
    const button = rows().getByRole('button', { name: 'DMR IDs' })
    expect(button.parentElement?.tagName).toBe('H2')
    expect(button.parentElement?.children).toHaveLength(1)
    const body = document.getElementById(button.getAttribute('aria-controls')!)!
    expect(body).not.toBeVisible()
    // No box, no disabled control and no "coming soon" on a list with nothing to set yet.
    const nxdn = row('nxdn')
    expect(within(nxdn).queryByRole('button')).toBeNull()
    expect(nxdn.querySelector('input, textarea, select, [disabled], [aria-disabled]')).toBeNull()
    expect(nxdn).toHaveTextContent(/^NXDN reflectors$/)
  })

  describe('your own entries, in the M17 row (#740 part B2)', () => {
    const NAME = 'Your own entries M17 reflectors'
    const said = () => row('m17').querySelector('.hf-own > [role="status"]')!
    const own = () => (editor.get().draft.hostfiles as { own?: { m17?: string[] } } | undefined)?.own?.m17
    const refuseLines = (list: object[]) =>
      serve((m, url) =>
        m === 'POST' && url.pathname.endsWith('/validate')
          ? new Response(JSON.stringify({ errors: list.map((list_line) => ({ path: 'hostfiles.own.m17', message: 'line 1: bad', kind: 'invalid_value', list_line })) }), { status: 422 })
          : undefined,
      )
    async function openRow() {
      render(<Settings page="hostfiles" />)
      const button = await screen.findByRole('button', { name: 'M17 reflectors' })
      fireEvent.click(button)
      return { button, box: screen.getByRole<HTMLTextAreaElement>('textbox', { name: NAME }) }
    }

    it('is one plain text box with its help line and (i), empty without a word about it', async () => {
      const { box } = await openRow()
      expect(box.tagName).toBe('TEXTAREA')
      expect(box).toHaveValue('')
      expect(box).toHaveAttribute('rows', '3')
      expect(box).toHaveAttribute('wrap', 'off')
      expect(box).toHaveAttribute('spellcheck', 'false')
      expect(box).toHaveAttribute('autocapitalize', 'off')
      expect(box).toHaveAttribute('dir', 'ltr')
      expect(box).not.toHaveAttribute('placeholder')
      expect(box).not.toHaveAttribute('aria-invalid')
      const group = within(screen.getByRole('group', { name: 'M17 reflectors' }))
      expect(group.getByText('Your own entries').tagName).toBe('LABEL')
      expect(box).toHaveAccessibleDescription('One per line: name, address, port. E.g. M17-ABC m17.example.org 17000')
      expect(group.getByText('M17-ABC m17.example.org 17000').tagName).toBe('CODE')
      fireEvent.click(group.getByRole('button', { name: 'About Your own entries' }))
      expect(group.getByText(/^Added to the downloaded list\..*A line starting with # is a note\.$/)).toBeVisible()
      expect(group.queryByRole('list')).toBeNull()
      expect(said()).toBeEmptyDOMElement()
    })

    it('puts the tip under the box with Help text: Detailed', async () => {
      displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
      const { box } = await openRow()
      expect(screen.queryByRole('button', { name: 'About Your own entries' })).toBeNull()
      expect(box).toHaveAccessibleDescription(/E\.g\. M17-ABC m17\.example\.org 17000 Added to the downloaded list\./)
    })

    it('keeps the lines in the draft, counts them on the header and grows with them', async () => {
      const { button, box } = await openRow()
      const scrolled = vi.fn()
      Element.prototype.scrollIntoView = scrolled
      box.focus()
      fireEvent.change(box, { target: { value: 'M17-ABC m17.example.org 17000\n# mine\nM17-DEF 192.0.2.7 17000\n\n' } })
      expect(own()).toEqual(['M17-ABC m17.example.org 17000', '# mine', 'M17-DEF 192.0.2.7 17000'])
      // Grown while typed in, it is kept clear of the bars.
      expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' })
      // What was typed stays as typed, its empty lines too.
      expect(box).toHaveValue('M17-ABC m17.example.org 17000\n# mine\nM17-DEF 192.0.2.7 17000\n\n')
      expect(box).toHaveAttribute('rows', '5')
      expect(button).toHaveAccessibleName('M17 reflectors, 2 of your own, 1 unsaved change')
      await settle()
      expect(said()).toHaveTextContent('No problems')
      fireEvent.change(box, { target: { value: Array.from({ length: 14 }, (_, i) => `# ${i}`).join('\n') } })
      expect(box).toHaveAttribute('rows', '12')
      // Emptied, it is the saved config's empty list again: no change.
      fireEvent.change(box, { target: { value: '\n' } })
      expect(own() ?? []).toEqual([])
      expect(button).toHaveAccessibleName('M17 reflectors')
      // Nothing left over from the edit: no [hostfiles.own], no bar, no question on leaving.
      expect(isDirty(editor.get())).toBe(false)
      await settle()
      expect(screen.queryByTestId('config-bar')).not.toBeInTheDocument()
      // Discarded, the box shows the saved lines again.
      fireEvent.change(box, { target: { value: 'M17-ABC m17.example.org 17000' } })
      act(() => discard())
      expect(box).toHaveValue('')
      await settle()
    })

    it('says nothing new when the check itself fails', async () => {
      serve((m, url) => (m === 'POST' && url.pathname.endsWith('/validate') ? new Response('', { status: 500 }) : undefined))
      const { box } = await openRow()
      fireEvent.change(box, { target: { value: 'M17-ABC m17.example.org 17000' } })
      await settle()
      expect(editor.get().previewError).toBeDefined()
      expect(said()).not.toHaveTextContent('No problems')
    })

    it('lists the hotspot\'s findings by line, each a button that selects its line', async () => {
      refuseLines([
        { kind: 'shape', line: 2 },
        { kind: 'port', line: 3, value: '70000' },
        { kind: 'repeat', line: 4, value: 'M17-ABC', other_line: 1 },
      ])
      const { button, box } = await openRow()
      fireEvent.change(box, { target: { value: 'M17-ABC a.example 17000\nM17-DEF\nM17-GHI b.example 70000\nM17-ABC c.example 17000' } })
      // Not while the hotspot is still looking at the keystroke.
      expect(said()).toBeEmptyDOMElement()
      await settle()
      const list = within(screen.getByRole('group', { name: 'M17 reflectors' })).getByRole('list')
      expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual([
        'Line 2: expected name, address, port.',
        'Line 3: the port must be a number from 1 to 65535.',
        'Line 4: M17-ABC is already on line 1.',
      ])
      expect(list.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(3)
      expect(box).toHaveAttribute('aria-invalid', 'true')
      expect(box.getAttribute('aria-describedby')!.split(' ')).toContain(list.id)
      expect(said()).toHaveTextContent('3 lines need fixing')
      // The header says it too, open or closed, with the warning icon.
      expect(button).toHaveAccessibleName('M17 reflectors, 3 lines need fixing, 4 of your own, 1 unsaved change')
      expect(button.querySelector('.hf-flag svg[aria-hidden="true"]')).not.toBeNull()
      expect(screen.getByRole('button', { name: 'Review and apply' })).toBeDisabled()
      fireEvent.click(within(list).getByRole('button', { name: /^Line 3/ }))
      expect(box).toHaveFocus()
      expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe('M17-GHI b.example 70000')
      fireEvent.click(button)
      expect(button).toHaveAccessibleName('M17 reflectors, 3 lines need fixing, 4 of your own, 1 unsaved change')
    })

    describe('the browser\'s own check (#740 part B2b)', () => {
      const buttons = () => within(screen.getByRole('group', { name: 'M17 reflectors' })).queryAllByRole('button', { name: /^(Line|Too many)/ })
      const texts = () => buttons().map((b) => b.textContent)
      const pause = () => act(() => new Promise((r) => setTimeout(r, TYPING_PAUSE_MS + 20)))

      it('finds the mistakes at once, before the hotspot has answered, and holds the review back', async () => {
        const { button, box } = await openRow()
        // The caret is on the empty fourth line.
        fireEvent.change(box, { target: { value: 'M17-ABC a.example 17000\nM17-DEF\nM17-GHI b.example 70000\n' } })
        expect(editor.get().checking).toBe(true)
        expect(texts()).toEqual(['Line 2: expected name, address, port.', 'Line 3: the port must be a number from 1 to 65535.'])
        expect(box).toHaveAttribute('aria-invalid', 'true')
        expect(button).toHaveAccessibleName('M17 reflectors, 2 lines need fixing, 3 of your own, 1 unsaved change')
        expect(editor.get().local['hostfiles.own.m17']).toBe('2 lines need fixing')
        expect(screen.getByRole('button', { name: 'Review and apply' })).toBeDisabled()
        // The review bar counts the same lines as the header.
        expect(screen.getByTestId('config-bar')).toHaveTextContent('2 mistakes to fix before applying')
        // Heard once the hotspot has answered, not per keystroke.
        expect(said()).toBeEmptyDOMElement()
        await settle()
        // The hotspot's answer takes over: the same lines, and the hold is its own.
        expect(texts()).toEqual(['Line 2: expected name, address, port.', 'Line 3: the port must be a number from 1 to 65535.'])
        expect(editor.get().local).toEqual({})
        expect(said()).toHaveTextContent('2 lines need fixing')
        // Fixed, the mistakes go at once.
        fireEvent.change(box, { target: { value: 'M17-ABC a.example 17000\n\n\n' } })
        expect(texts()).toEqual([])
        expect(box).not.toHaveAttribute('aria-invalid')
        await settle()
        expect(screen.getByRole('button', { name: 'Review and apply' })).toBeEnabled()
      })

      it('leaves the line being typed in alone until a pause, or until the box is left', async () => {
        // The hotspot can't be asked: what shows is the browser's.
        serve((m, url) => (m === 'POST' && url.pathname.endsWith('/validate') ? new Response('', { status: 500 }) : undefined))
        const { box } = await openRow()
        fireEvent.change(box, { target: { value: 'M17-ABC a.example 17000\nM17-DEF b.ex' } })
        expect(texts()).toEqual([])
        await pause()
        expect(texts()).toEqual(['Line 2: expected name, address, port.'])
        expect(editor.get().previewError).toBeDefined()
        // The count is said, though the hotspot's check failed; never that all is fine.
        expect(said()).toHaveTextContent('1 line needs fixing')
        fireEvent.change(box, { target: { value: 'M17-ABC a.example 17000\nM17-DEF b.example 0' } })
        expect(texts()).toEqual([])
        fireEvent.blur(box)
        expect(texts()).toEqual(['Line 2: the port must be a number from 1 to 65535.'])
        fireEvent.change(box, { target: { value: 'M17-ABC a.example 17000\nM17-DEF b.example 17000' } })
        await pause()
        expect(texts()).toEqual([])
        // Fixed, nothing is said: not the old count, and never that all is fine.
        expect(said()).toBeEmptyDOMElement()
        // Left with its mistake, the page lets go of its hold on the review.
        fireEvent.change(box, { target: { value: 'M17-DEF\n' } })
        expect(editor.get().local['hostfiles.own.m17']).toBe('1 line needs fixing')
        cleanup()
        expect(editor.get().local).toEqual({})
        await settle()
      })

      it('keeps the review bar\'s count steady while the hotspot checks an edit that changes no mistake', async () => {
        refuseLines([
          { kind: 'shape', line: 2 },
          { kind: 'shape', line: 3 },
        ])
        const { box } = await openRow()
        const bar = () => screen.getByTestId('config-bar')
        fireEvent.change(box, { target: { value: 'M17-ABC a.example 17000\nM17-DEF\nM17-GHI' } })
        await settle()
        expect(bar()).toHaveTextContent('2 mistakes to fix before applying')
        // One more keystroke on the good first line.
        fireEvent.change(box, { target: { value: 'M17-ABC a.example 17001\nM17-DEF\nM17-GHI', selectionStart: 23, selectionEnd: 23 } })
        expect(editor.get().checking).toBe(true)
        expect(bar()).toHaveTextContent('2 mistakes to fix before applying')
        await settle()
        expect(bar()).toHaveTextContent('2 mistakes to fix before applying')
      })

      it('never points an error at a line that has moved while the hotspot is still checking', async () => {
        // A hotspot that keeps saying line 2, whatever it is sent.
        refuseLines([{ kind: 'shape', line: 2 }])
        const { box } = await openRow()
        fireEvent.change(box, { target: { value: 'M17-ABC a.example 17000\nM17-DEF' } })
        await settle()
        expect(texts()).toEqual(['Line 2: expected name, address, port.'])
        // A note goes in above: the mistake is on line 3 now.
        fireEvent.change(box, { target: { value: '# mine\nM17-ABC a.example 17000\nM17-DEF', selectionStart: 6, selectionEnd: 6 } })
        expect(editor.get().checking).toBe(true)
        expect(texts()).toEqual(['Line 3: expected name, address, port.'])
        fireEvent.click(buttons()[0]!)
        expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe('M17-DEF')
        // Where the two differ, the hotspot's answer is the one that stands.
        await settle()
        expect(texts()).toEqual(['Line 2: expected name, address, port.'])
      })

      it('counts every bad line and names the whole list when it is too long', async () => {
        const { button, box } = await openRow()
        fireEvent.change(box, { target: { value: `${'bad\n'.repeat(12)}` } })
        expect(buttons()).toHaveLength(5)
        expect(button).toHaveAccessibleName(/^M17 reflectors, 12 lines need fixing/)
        await settle()
        // The demo hotspot agrees: 10 by line and 2 more.
        expect(button).toHaveAccessibleName(/^M17 reflectors, 12 lines need fixing/)
        fireEvent.change(box, { target: { value: `${'# note\n'.repeat(201)}` } })
        expect(within(screen.getByRole('group', { name: 'M17 reflectors' })).getByRole('list')).toHaveTextContent('Too many entries: this list takes at most 200.')
        await settle()
      })
    })

    it('names 5 lines and counts the rest, and opens a closed row on a mistake', async () => {
      refuseLines([...[1, 2, 3, 4, 5, 6].map((line) => ({ kind: 'shape', line })), { kind: 'more', count: 2 }, { kind: 'too_many', count: 200 }])
      const { button, box } = await openRow()
      fireEvent.change(box, { target: { value: 'x' } })
      fireEvent.click(button)
      expect(button).toHaveAttribute('aria-expanded', 'false')
      await settle()
      expect(button).toHaveAttribute('aria-expanded', 'true')
      const items = within(within(screen.getByRole('group', { name: 'M17 reflectors' })).getByRole('list')).getAllByRole('listitem')
      expect(items).toHaveLength(6)
      expect(items[5]).toHaveTextContent(/^and 4 more lines$/)
      expect(button).toHaveAccessibleName(/^M17 reflectors, 9 lines need fixing/)
    })

    // Review changes (#740 part B3, UI criteria 14 and 15).
    describe('in Review changes', () => {
      const SAVED = ['M17-OLD 192.0.2.1 17000', 'M17-ABC m17.example.org 17000']
      const withOwn = (config = DEMO_CONFIG) => setDemoConfig(`${config}\n[hostfiles.own]\nm17 = ${JSON.stringify(SAVED)}\n`)
      /** The box edited and the review sheet open. */
      async function review(text: string) {
        render(<Settings page="hostfiles" />)
        fireEvent.click(await screen.findByRole('button', { name: 'M17 reflectors, 2 of your own' }))
        fireEvent.change(screen.getByRole('textbox', { name: NAME }), { target: { value: text } })
        await settle()
        fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
        return screen.getByRole('dialog', { name: 'Review changes' })
      }
      const lines = (sheet: HTMLElement) => [...sheet.querySelectorAll('.cfg-own-lines li')].map((li) => li.textContent)

      it('shows the box under Host files as the lines added and removed, and has no Save of its own', async () => {
        withOwn()
        const sheet = await review('M17-ABC m17.example.org 17000\n# the club\nM17-NEW 192.0.2.9 17000')
        const group = within(sheet).getByRole('heading', { level: 4, name: /^Host files/ }).closest('section')!
        expect(within(group).getByText('M17 reflectors: Your own entries')).toBeInTheDocument()
        expect(lines(group)).toEqual(['Added: # the club', 'Added: M17-NEW 192.0.2.9 17000', 'Removed: M17-OLD 192.0.2.1 17000'])
        // Each line as typed, left to right and never translated; no list cut short with an arrow.
        const code = within(group).getByText('M17-NEW 192.0.2.9 17000')
        expect(code.tagName).toBe('CODE')
        expect(code).toHaveAttribute('translate', 'no')
        expect(code).toHaveAttribute('dir', 'ltr')
        expect(group).not.toHaveTextContent('→')
        // The demo hotspot has M17 off: no list is written for m17-gateway, so nothing restarts.
        expect(within(sheet).getByText('Nothing restarts; the change takes effect at once.')).toBeInTheDocument()
        // The row has no Save or Apply of its own: the draft is applied from the bar, like any field.
        expect(within(screen.getByRole('group', { name: 'M17 reflectors', hidden: true })).queryByRole('button', { name: /save|apply/i, hidden: true })).toBeNull()
        fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }))
        expect(await within(sheet).findByRole('status')).toHaveTextContent('Applied. Nothing needed a restart.')
        expect(calls.find((c) => c.method === 'PUT')!.body).toContain('"M17-NEW 192.0.2.9 17000"')
      })

      it('says M17 goes off the air while m17-gateway restarts, where the hotspot runs M17', async () => {
        withOwn(`${DEMO_CONFIG.replace('kind = "serial"', 'kind = "sx1255"')}\n[m17]\nenabled = true\n`)
        const sheet = await review(`${SAVED.join('\n')}\nM17-NEW 192.0.2.9 17000`)
        expect(screen.getByTestId('config-bar')).toHaveTextContent('1 change · M17 goes off the air')
        expect(lines(sheet)).toEqual(['Added: M17-NEW 192.0.2.9 17000'])
        expect(within(sheet).getByText('M17 goes off the air for a few seconds while m17-gateway restarts.')).toBeInTheDocument()
        fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }))
        expect(await within(sheet).findByRole('status')).toHaveTextContent('Applied. Restarted m17-gateway.')
      })

      it('lists 10 lines and counts the rest, and says so when only the order changed', async () => {
        withOwn()
        const many = Array.from({ length: 12 }, (_, i) => `M17-N${String(i).padStart(2, '0')} 192.0.2.${i + 1} 17000`)
        const sheet = await review([...SAVED, ...many].join('\n'))
        expect(lines(sheet)).toEqual([...many.slice(0, 10).map((l) => `Added: ${l}`), 'and 2 more lines'])
        fireEvent.keyDown(document, { key: 'Escape' })
        fireEvent.change(screen.getByRole('textbox', { name: NAME }), { target: { value: [...SAVED].reverse().join('\n') } })
        await settle()
        fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
        const again = screen.getByRole('dialog', { name: 'Review changes' })
        expect(lines(again)).toEqual([])
        expect(within(again).getByText('The same lines, in another order or with other spacing.')).toBeInTheDocument()
      })
    })
  })

  it('opens and closes a row from its header, keeping the fields and their words', async () => {
    render(<Settings page="hostfiles" />)
    const button = await screen.findByRole('button', { name: 'DMR IDs' })
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    const body = screen.getByRole('group', { name: 'DMR IDs' })
    expect(body.id).toBe(button.getAttribute('aria-controls'))
    // The download switch first, then where it downloads from, labels unchanged.
    const on = within(body).getByRole('switch', { name: 'Download the DMR ID database' })
    const url = within(body).getByRole('textbox', { name: 'Download the DMR IDs from' })
    expect(on.compareDocumentPosition(url) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The other rows stay closed.
    expect(screen.getByRole('button', { name: 'Talkgroup names' })).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('switch')).toBeNull()
  })

  it('says what the hotspot has of each list as plain text, each part only when known', async () => {
    withReport()
    render(<Settings page="hostfiles" />)
    await waitFor(() => expect(row('dmr-ids')).toHaveTextContent('312,407 entries · checked 3 h ago'))
    // A list that came with FerroSpot is dated, not checked.
    expect(row('ysf')).toHaveTextContent('1,412 entries · dated 4 d ago')
    // Nothing known: the name alone, with no separator left over.
    expect(row('fcs')).toHaveTextContent(/^FCS rooms$/)
    expect(row('talkgroups')).toHaveTextContent(/^Talkgroup names$/)
    // Quiet text, not a chip: the same muted line the settings use.
    const meta = row('dmr-ids').querySelector('.hf-meta')!
    expect(meta.className).toBe('detail hf-meta')
    expect(row('dmr-ids').querySelector('.chip, .badge')).toBeNull()
    // The header's name reads "DMR IDs, 312,407 entries · checked 3 h ago".
    expect(within(row('dmr-ids')).getByRole('button')).toHaveAccessibleName('DMR IDs, 312,407 entries · checked 3 h ago')
  })

  it('marks a row with unapplied changes on its header, closed or open', async () => {
    render(<Settings page="hostfiles" />)
    const button = await screen.findByRole('button', { name: 'DMR IDs' })
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('switch', { name: 'Download the DMR ID database' }))
    expect(button).toHaveAccessibleName('DMR IDs, 1 unsaved change')
    expect(button.querySelector('.cfg-unsaved')).toHaveTextContent('1 unsaved change')
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveAccessibleName('DMR IDs, 1 unsaved change')
    expect(screen.getByRole('button', { name: 'Talkgroup names' }).querySelector('.cfg-unsaved')).toBeNull()
    await settle()
  })

  it('opens the row a link names and focuses its header, once per link', async () => {
    window.history.replaceState(null, '', '/settings/hostfiles#talkgroups')
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    render(<Settings page="hostfiles" />)
    const button = await screen.findByRole('button', { name: 'Talkgroup names' })
    expect(button).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => expect(button).toHaveFocus())
    expect(scrolled).toHaveBeenCalledWith({ block: 'start' })
    expect(screen.getByRole('button', { name: 'DMR IDs' })).toHaveAttribute('aria-expanded', 'false')
    // Closed by hand, it stays closed: the link doesn't open it again.
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    // A row with nothing to open takes the focus on its heading.
    act(() => {
      window.location.hash = '#nxdn'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    await waitFor(() => expect(within(row('nxdn')).getByRole('heading')).toHaveFocus())
    // A fragment that names no row does nothing.
    act(() => {
      window.location.hash = '#nope'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    // A link that newly names the row opens it again.
    act(() => {
      window.location.hash = '#talkgroups'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(button).toHaveAttribute('aria-expanded', 'true')
  })

  describe('a mistake in a row opened or closed by hand', () => {
    const refuseUrl = () =>
      serve((m, url) =>
        m === 'POST' && url.pathname.endsWith('/validate')
          ? new Response(JSON.stringify({ errors: [{ path: 'hostfiles.talkgroups.url', message: 'must be an https URL', kind: 'invalid_value' }] }), { status: 422 })
          : undefined,
      )
    async function typeUrl() {
      render(<Settings page="hostfiles" />)
      const button = await screen.findByRole('button', { name: 'Talkgroup names' })
      fireEvent.click(button)
      const url = screen.getByRole('textbox', { name: 'Download the talkgroup names from' })
      fireEvent.change(url, { target: { value: 'http://x' } })
      fireEvent.blur(url)
      return button
    }

    it('is named on the header of a row closed after the hotspot found it', async () => {
      refuseUrl()
      const button = await typeUrl()
      await settle()
      expect(button).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByText('must be an https URL.')).toBeVisible()
      // Open, the field itself says it. Closed, the header does: an icon
      // and words, in the button's name.
      expect(button).toHaveAccessibleName('Talkgroup names, 1 unsaved change')
      fireEvent.click(button)
      expect(button).toHaveAttribute('aria-expanded', 'false')
      expect(button).toHaveAccessibleName('Talkgroup names, 1 unsaved change, 1 mistake')
      const flag = button.querySelector('.hf-flag')!
      expect(flag).toHaveTextContent(/^1 mistake$/)
      expect(flag.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
      // The other rows carry no marker.
      expect(screen.getByRole('button', { name: 'DMR IDs' }).querySelector('.hf-flag')).toBeNull()
    })

    it('opens the row again when the hotspot finds it after a close by hand', async () => {
      refuseUrl()
      const button = await typeUrl()
      fireEvent.click(button)
      expect(button).toHaveAttribute('aria-expanded', 'false')
      expect(button.querySelector('.hf-flag')).toBeNull()
      await settle()
      expect(button).toHaveAttribute('aria-expanded', 'true')
      // The field was left before the row closed, so its mistake shows.
      expect(within(screen.getByRole('group', { name: 'Talkgroup names' })).getByText('must be an https URL.')).toBeVisible()
      expect(button.querySelector('.hf-flag')).toBeNull()
    })

    it('names a mistake the browser found itself, as the review bar counts it (words.ts)', async () => {
      render(<Settings page="hostfiles" />)
      const button = await screen.findByRole('button', { name: 'DMR IDs' })
      // No field of a row can be typed into such a mistake yet (an empty
      // address means the default), so it is set as a field sets it.
      act(() => setLocalError(['hostfiles', 'dmr_ids', 'url'], 'Enter a value.'))
      expect(button).toHaveAttribute('aria-expanded', 'true')
      fireEvent.click(button)
      expect(button).toHaveAttribute('aria-expanded', 'false')
      expect(button).toHaveAccessibleName('DMR IDs, 1 mistake')
      act(() => setLocalError(['hostfiles', 'dmr_ids', 'url'], undefined))
      expect(button).toHaveAccessibleName('DMR IDs')
    })

    it('keeps the row open once the mistake is fixed, and drops the marker', async () => {
      refuseUrl()
      const button = await typeUrl()
      await settle()
      serve(() => undefined)
      const url = screen.getByRole('textbox', { name: 'Download the talkgroup names from' })
      fireEvent.change(url, { target: { value: 'https://x.example/tg.json' } })
      fireEvent.blur(url)
      await settle()
      // It doesn't shut under the person who fixed it.
      expect(button).toHaveAttribute('aria-expanded', 'true')
      expect(screen.queryByText('must be an https URL.')).toBeNull()
      fireEvent.click(button)
      expect(button).toHaveAccessibleName('Talkgroup names, 1 unsaved change')
      expect(button.querySelector('.hf-flag')).toBeNull()
      // Closed, its fields are out of the way of every reader.
      expect(screen.queryByRole('textbox')).toBeNull()
      expect(document.getElementById(button.getAttribute('aria-controls')!)).not.toBeVisible()
    })
  })

  it('opens a closed row when the hotspot finds a mistake in it, so it is never hidden', async () => {
    serve((m, url) =>
      m === 'POST' && url.pathname.endsWith('/validate')
        ? new Response(JSON.stringify({ errors: [{ path: 'hostfiles.talkgroups.url', message: 'must be an https URL', kind: 'invalid_value' }] }), { status: 422 })
        : undefined,
    )
    render(<Settings page="hostfiles" />)
    fireEvent.click(await screen.findByRole('button', { name: 'DMR IDs' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Download the DMR ID database' }))
    await settle()
    const talkgroups = screen.getByRole('button', { name: 'Talkgroup names' })
    expect(talkgroups).toHaveAttribute('aria-expanded', 'true')
    expect(within(screen.getByRole('group', { name: 'Talkgroup names' })).getByText('must be an https URL.')).toBeInTheDocument()
  })
})

describe('the apply flow keeps its word (#337 part 1)', () => {
  const puts = () => calls.filter((c) => c.method === 'PUT')
  const bar = () => screen.getByTestId('config-bar')

  /** Network logins with one change, waiting for the DMR call to end. */
  async function waiting() {
    now = busyMoment()
    render(<Settings page="networks" />)
    const name = await screen.findByLabelText('Name')
    fireEvent.change(name, { target: { value: 'BM2' } })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply when the call ends' }))
    expect(within(sheet).getByText('You can close this. The wait continues in the bar.')).toBeInTheDocument()
    return { name, sheet }
  }

  it('goes on waiting when the sheet is closed, by Escape, the backdrop or the close button', async () => {
    const { sheet } = await waiting()
    const closers = [
      () => fireEvent.keyDown(document, { key: 'Escape' }),
      () => fireEvent.click(screen.getByTestId('sheet-backdrop')),
      () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' })),
    ]
    expect(sheet).toBeInTheDocument()
    closers[0]!()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(editor.get().apply.state).toBe('waiting')
    // The bar says so, in its status line, with the two ways out; neither is the primary button.
    expect(within(bar()).getByRole('status')).toHaveTextContent('Waiting for the call on DMR to end. Nothing is changed until then.')
    const buttons = within(bar()).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['Stop waiting', 'Apply now instead'])
    for (const b of buttons) expect(b).not.toHaveClass('primary')
    // Focus is on the bar's line, never on a button the operator didn't choose.
    expect(within(bar()).getByRole('status')).toHaveFocus()
    // Only Stop waiting stops it: then the bar is the draft's again, and nothing was applied.
    fireEvent.click(buttons[0]!)
    expect(editor.get().apply.state).toBe('idle')
    expect(bar()).toHaveTextContent(/^\d changes? · DMR goes off the air/)
    // The other two ways of closing.
    for (const closeIt of closers.slice(1)) {
      fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply when the call ends' }))
      closeIt()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(editor.get().apply.state).toBe('waiting')
      fireEvent.click(within(bar()).getByRole('button', { name: 'Stop waiting' }))
    }
    expect(puts().every((c) => c.url.endsWith('when=idle'))).toBe(true)
    expect(await screen.findByLabelText('Name')).toHaveValue('BM2')
  })

  it('gives the result in the bar when the wait ends with the sheet closed; an edit made meanwhile is a new change', async () => {
    const { name } = await waiting()
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.change(name, { target: { value: 'BM3' } })
    await settle()
    expect(within(bar()).getByRole('status')).toHaveTextContent('Waiting for the call on DMR to end.')
    now = idleMoment()
    expect(await within(bar()).findByText('Applied. Restarted DMRGateway.', undefined, { timeout: 3000 })).toBeInTheDocument()
    // What was reviewed is what was applied.
    expect(puts()).toHaveLength(1)
    expect(puts()[0]!.body).toContain('name = "BM2"')
    expect(puts()[0]!.body).not.toContain('BM3')
    await settle()
    expect(within(bar()).getByRole('status')).toHaveTextContent(/^Applied\. Restarted DMRGateway\.\d changes? · DMR goes off the air$/)
    expect(within(bar()).getByRole('button', { name: 'Review and apply' })).toBeEnabled()
    expect(name).toHaveValue('BM3')
  })

  it('applies now instead from the bar: what the wait was sent, not a later edit', async () => {
    const { name } = await waiting()
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.change(name, { target: { value: 'BM3' } })
    await settle()
    fireEvent.click(within(bar()).getByRole('button', { name: 'Apply now instead' }))
    expect(await within(bar()).findByText('Applied. Restarted DMRGateway.')).toBeInTheDocument()
    expect(puts().map((c) => c.url)).toEqual(['/api/v1/config?when=idle', '/api/v1/config?when=now'])
    expect(puts()[1]!.body).toContain('name = "BM2"')
    expect(puts()[1]!.body).not.toContain('BM3')
  })

  it('says in the bar when the call is still going, or the hotspot found mistakes', async () => {
    const { sheet } = await waiting()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop waiting' }))
    for (const [answer, words] of [
      [new Response(JSON.stringify({ applied: false, busy: ['DMR'], error: 'x' }), { status: 409 }), /The call on DMR is still going after 10 minutes/],
      [new Response(JSON.stringify({ valid: false, errors: [{ path: 'dmr.networks[0].name', message: 'taken', kind: 'invalid_value' }], more: 0 }), { status: 422 }), /The hotspot found mistakes, so nothing was changed/],
    ] as const) {
      let end!: (r: Response) => void
      serve((method) => (method === 'PUT' ? (new Promise<Response>((r) => (end = r)) as never) : undefined))
      fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply when the call ends' }))
      fireEvent.keyDown(document, { key: 'Escape' })
      await act(async () => end(answer))
      expect(await within(bar()).findByText(words)).toHaveAttribute('data-state', expect.stringMatching(/busy|error/))
      // Nothing was applied: the draft and its buttons are still there.
      expect(within(bar()).getByRole('button', { name: 'Discard changes' })).toBeInTheDocument()
      serve()
      fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'BM2' } })
      await settle()
    }
  })

  it('groups the sheet by page, each with an Edit link that goes to the page heading', async () => {
    const view = render(<Settings page="modes" />)
    fireEvent.change(await screen.findByLabelText('Colour code'), { target: { value: '3' } })
    view.rerender(<Settings page="station" />)
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0RC' } })
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Peoria, IL' } })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    const groups = within(sheet).getAllByRole('heading', { level: 4 })
    expect(groups.map((h) => h.firstChild?.textContent)).toEqual(['Station', 'Modes'])
    expect(within(groups[0]!.parentElement!).getAllByRole('listitem')).toHaveLength(2)
    expect(within(groups[1]!.parentElement!).getByText('Colour code')).toBeInTheDocument()
    const edit = within(sheet).getByRole('link', { name: 'Edit Modes' })
    expect(edit).toHaveTextContent(/^Edit$/)
    expect(edit).toHaveAttribute('href', '/settings/modes')
    fireEvent.click(edit)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/settings/modes')
    expect(document.getElementById('page-title')).toHaveFocus()
    // The draft is untouched.
    expect(bar()).toHaveTextContent('3 changes · DMR and YSF go off the air')
  })

  it('discards in one click and offers Undo, until the next edit or leaving Settings', async () => {
    const view = render(<Settings page="station" />)
    const callsign = await screen.findByLabelText('Callsign')
    fireEvent.change(callsign, { target: { value: 'N0RC' } })
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Peoria, IL' } })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(callsign).toHaveValue('N0CALL')
    expect(within(bar()).getByRole('status')).toHaveTextContent(/^2 changes discarded\.$/)
    const undo = within(bar()).getByRole('button')
    expect(undo).toHaveTextContent('Undo')
    expect(undo).toHaveFocus()
    // Undo brings the whole draft back, and focus returns to where it came from.
    fireEvent.click(undo)
    expect(callsign).toHaveValue('N0RC')
    expect(screen.getByLabelText('Location')).toHaveValue('Peoria, IL')
    expect(screen.getByRole('button', { name: 'Discard changes' })).toHaveFocus()
    await settle()
    expect(bar()).toHaveTextContent('2 changes · DMR and YSF go off the air')
    // The next edit ends the offer.
    fireEvent.change(callsign, { target: { value: 'N0RD' } })
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(bar()).toHaveTextContent('2 changes discarded.')
    fireEvent.change(callsign, { target: { value: 'N0RE' } })
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
    await settle()
    expect(bar()).toHaveTextContent('1 change ·')
    // Leaving Settings ends it too: it has no timer.
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(bar()).toHaveTextContent('1 change discarded.')
    view.rerender(<Settings page="modes" />)
    expect(bar()).toHaveTextContent('1 change discarded.')
    view.unmount()
    expect(editor.get().discarded).toBeUndefined()
  })

  it('counts the discarded changes itself while the hotspot is still checking', async () => {
    render(<Settings page="station" />)
    const callsign = await screen.findByLabelText('Callsign')
    // Before the first check has answered: no preview at all.
    fireEvent.change(callsign, { target: { value: 'N0RC' } })
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Peoria, IL' } })
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(within(bar()).getByRole('status')).toHaveTextContent(/^2 changes discarded\.$/)
    fireEvent.click(within(bar()).getByRole('button', { name: 'Undo' }))
    await settle()
    expect(bar()).toHaveTextContent('2 changes ·')
    // A third change while the next check runs: the hotspot's last answer (2) is out of date.
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Shack' } })
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(within(bar()).getByRole('status')).toHaveTextContent(/^3 changes discarded\.$/)
  })

  it('counts the discarded changes itself when the draft has a mistake', async () => {
    render(<Settings page="station" />)
    const callsign = await screen.findByLabelText('Callsign')
    fireEvent.change(callsign, { target: { value: 'n0rc' } })
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: 'Peoria, IL' } })
    await settle()
    expect(bar()).toHaveTextContent('1 mistake to fix before applying')
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(callsign).toHaveValue('N0CALL')
    expect(within(bar()).getByRole('status')).toHaveTextContent(/^2 changes discarded\.$/)
    fireEvent.click(within(bar()).getByRole('button', { name: 'Undo' }))
    expect(callsign).toHaveValue('n0rc')
  })

  it('shows only the count in the bar on a phone', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    render(<Settings page="station" />)
    fireEvent.change(await screen.findByLabelText('Callsign'), { target: { value: 'N0RC' } })
    await settle()
    expect(within(bar()).getByRole('status')).toHaveTextContent(/^1 change$/)
  })
})
