// The settings pages against the demo's config API (demo/config.ts), which
// answers as the server does: load, edit, check, review, apply.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import { resetAuth } from '../auth/session.ts'
import { navigate } from '../location.ts'
import { demoConfigResponse, resetDemoConfig } from '../demo/config.ts'
import { PERIOD_S, snapshotAt } from '../demo/scenario.ts'
import Settings from './Settings.tsx'
import { CHECK_DELAY_MS, editor, resetEditor } from './store.ts'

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
    expect(await screen.findByLabelText('Transmit frequency')).toHaveValue('433.8')
    expect(within(nav).getByRole('link', { name: /Radio/ })).toHaveAttribute('aria-current', 'page')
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
    expect(screen.getByTestId('config-bar')).toHaveTextContent(/^1 change · DMR and YSF off the air for a few seconds/)
    // The list says which page has the change.
    expect(screen.getByRole('link', { name: /^Station.*1 unsaved change$/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    expect(within(sheet).getByRole('heading', { name: 'Station Edit Station' })).toBeInTheDocument()
    expect(within(sheet).getByText('Callsign')).toBeInTheDocument()
    expect(within(sheet).getByText('N0CALL → N0RC')).toBeInTheDocument()
    expect(within(sheet).getByText('MMDVM-Host, DMRGateway, and YSFGateway will restart, so DMR and YSF go off the air for a few seconds.')).toBeInTheDocument()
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

  it('keeps waiting with the sheet closed, and stops from the bar', async () => {
    now = busyMoment()
    render(<Settings page="networks" />)
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'BM2' } })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply when the call ends' }))
    expect(within(sheet).getByText(/You can close this/)).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const bar = screen.getByTestId('config-bar')
    expect(within(bar).getByRole('status')).toHaveTextContent('Waiting for the call on DMR to end. Nothing is changed until then.')
    expect(within(bar).queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument()
    fireEvent.click(within(bar).getByRole('button', { name: 'Stop waiting' }))
    expect(within(bar).getByRole('button', { name: 'Review and apply' })).toBeInTheDocument()
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1)
    // Waiting again, then Apply now from the bar.
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply when the call ends' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Apply now instead' }))
    expect(await within(bar).findByText(/^Applied\. Restarted DMRGateway\.$/)).toBeInTheDocument()
  })

  it('finds a setting and opens its page at the field', async () => {
    window.history.replaceState(null, '', '/settings')
    render(<App />)
    const box = await screen.findByRole('searchbox', { name: 'Find a setting' })
    fireEvent.change(box, { target: { value: 'colour' } })
    expect(box).toHaveAccessibleDescription('1 setting found')
    // The results take the page list's place.
    expect(screen.queryByRole('link', { name: /^Station/ })).not.toBeInTheDocument()
    const search = screen.getByRole('search')
    fireEvent.click(within(search).getByRole('link', { name: /^Colour code/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Modes' })).toBeInTheDocument()
    const cc = await screen.findByLabelText('Colour code')
    await waitFor(() => expect(cc).toHaveFocus())
    // A list's field is found in its first entry.
    act(() => navigate('/settings/networks?find=dmr.networks.password'))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change' })).toHaveFocus())
    // Nothing found says so, with words to try.
    const again = screen.getByRole('searchbox', { name: 'Find a setting' })
    fireEvent.change(again, { target: { value: 'zzzz' } })
    expect(screen.getByText('No setting matches “zzzz”. Try another word, e.g. callsign, port or password.')).toBeInTheDocument()
    // A field the page doesn't show right now: the page opens, nothing breaks.
    act(() => navigate('/settings/station?find=station.cw_id.interval_min'))
    expect(await screen.findByLabelText('Callsign')).toBeInTheDocument()
  })

  it('asks before a link leaves Settings with unsaved changes', async () => {
    window.history.replaceState(null, '', '/settings/station')
    render(<App />)
    const callsign = await screen.findByLabelText('Callsign')
    const nav = screen.getByRole('navigation', { name: 'Settings pages' })
    fireEvent.change(callsign, { target: { value: 'N0RC' } })
    await settle()
    // Between the editor's pages the draft goes along: no question.
    fireEvent.click(within(nav).getByRole('link', { name: /^Modes/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Modes' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // Out of the editor: asked, and Stay and review opens the review.
    const security = within(nav).getByRole('link', { name: /^Security/ })
    fireEvent.click(security)
    let ask = screen.getByRole('dialog', { name: 'Unsaved changes' })
    expect(ask).toHaveTextContent('You have 1 change on Station that is not applied yet.')
    expect(window.location.pathname).toBe('/settings/modes')
    fireEvent.click(within(ask).getByRole('button', { name: 'Stay and review' }))
    expect(screen.getByRole('dialog', { name: 'Review changes' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    // Leave, keep the changes: they are there again on return.
    fireEvent.click(security)
    ask = screen.getByRole('dialog', { name: 'Unsaved changes' })
    fireEvent.click(within(ask).getByRole('button', { name: 'Leave, keep the changes' }))
    expect(window.location.pathname).toBe('/settings/security')
    act(() => navigate('/settings/station'))
    expect(await screen.findByLabelText('Callsign')).toHaveValue('N0RC')
    // Discard and leave.
    act(() => navigate('/settings/security'))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Unsaved changes' })).getByRole('button', { name: 'Discard and leave' }))
    expect(window.location.pathname).toBe('/settings/security')
    expect(editor.get().draft).toEqual(editor.get().saved)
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

  it('undoes a modem type change with the saved port', async () => {
    render(<Settings page="radio" />)
    const modem = await screen.findByLabelText('Modem type')
    fireEvent.change(modem, { target: { value: 'null' } })
    expect(screen.getByText('Changed, was On a serial port or USB')).toBeInTheDocument()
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
    const rx = await screen.findByLabelText('Receive frequency')
    expect(rx).toHaveAccessibleDescription(/MHz/)
    fireEvent.change(rx, { target: { value: '438.' } })
    expect(rx).toHaveValue('438.')
    fireEvent.change(rx, { target: { value: '438.9a' } })
    fireEvent.blur(rx)
    expect(screen.getByText('Enter a number, e.g. 438.8.')).toBeInTheDocument()
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('1 mistake')
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(rx).toHaveValue('438.8')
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
    expect(screen.getByLabelText('Receive frequency on duplex')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('switch', { name: 'Duplex' }))
    expect(screen.queryByLabelText('Receive frequency on duplex')).not.toBeInTheDocument()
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
    expect(screen.getByTestId('config-bar')).toHaveTextContent(/error 500/)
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
})
