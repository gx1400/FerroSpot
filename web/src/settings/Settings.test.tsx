// The settings pages against the demo's config API (demo/config.ts), which
// answers as the server does: load, edit, check, review, apply.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import { demoConfigResponse, resetDemoConfig } from '../demo/config.ts'
import { PERIOD_S, snapshotAt } from '../demo/scenario.ts'
import { filterItems, STATIC_ITEMS } from '../palette.ts'
import { DISPLAY_DEFAULTS, displayPref } from '../prefs/display.ts'
import Settings from './Settings.tsx'
import { CHECK_DELAY_MS, editor, forgetDiscarded, resetEditor } from './store.ts'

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
    const on = await screen.findByRole('switch', { name: 'Download the DMR ID database' })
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
    expect(titles).toEqual(['Station', 'Radio', 'Modes', 'Network logins', 'MQTT', 'Host files', 'Screen', 'Security', 'GPS'])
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

  it('credits DVRef on Host files and links the generator', async () => {
    window.history.replaceState(null, '', '/settings/hostfiles')
    render(<App />)
    const credit = await screen.findByTestId('hostfiles-credit')
    expect(within(credit).getByRole('heading', { name: 'Where the reflector lists come from' })).toBeInTheDocument()
    expect(credit.textContent?.replace(/ \(opens in a new tab\)/g, '')).toContain(
      'Reflector data provided by DVRef (CC BY 4.0), modified by FerroSpot.',
    )
    const links = within(credit).getAllByRole('link')
    expect(links.map((a) => [a.textContent?.replace(/ \(opens in a new tab\)$/, ''), a.getAttribute('href')])).toEqual([
      ['DVRef', 'https://dvref.com/'],
      ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'],
      ['acceptable use policy', 'https://dvref.com/aup/'],
      ['dvHostFileGeneration', 'https://github.com/gx1400/dvHostFileGeneration'],
    ])
    for (const a of links) {
      expect(a).toHaveAttribute('target', '_blank')
      expect(a).toHaveAttribute('rel', 'noopener noreferrer')
      expect(a.getAttribute('aria-label')).toBeNull()
    }
    expect(credit).toHaveTextContent('To run your own host-file source, self-host it with that generator.')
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
    const section = await screen.findByRole('region', { name: 'Talkgroup names' })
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
