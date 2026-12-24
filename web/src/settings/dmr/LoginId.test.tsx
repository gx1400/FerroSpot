// Settings → Network logins, a DMR network's login (#622, fs-ux's UI
// criteria 4-24), against the demo's config API: the suffix select, the
// login it gives, a login of its own and the states without a usable ID.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../../auth/session.ts'
import { DEMO_CONFIG, demoConfigResponse, resetDemoConfig, setDemoConfig } from '../../demo/config.ts'
import { DISPLAY_DEFAULTS, displayPref } from '../../prefs/display.ts'
import Settings from '../Settings.tsx'
import { discard, editor, resetEditor, setLocalError, setValue } from '../store.ts'
import { isTable, type Doc } from '../toml.ts'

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
  displayPref.set({ ...DISPLAY_DEFAULTS })
  window.history.replaceState(null, '', '/')
})

const SUFFIX = 'Hotspot suffix (ESSID)'
const network = (): Doc => {
  const dmr = editor.get().draft.dmr
  const n = isTable(dmr) && Array.isArray(dmr.networks) ? dmr.networks[0] : undefined
  return isTable(n) ? n : {}
}
const box = () => document.querySelector<HTMLElement>('[data-path="dmr.networks[0].essid"]')!
const choose = (value: string) => act(() => void fireEvent.change(screen.getByLabelText(SUFFIX), { target: { value } }))
const withId = (line: string) => setDemoConfig(DEMO_CONFIG.replace('id = 123456701', line))

describe('a network on the station ID', () => {
  it('opens a stored id of the station ID + 01 as suffix 01, and shows the login', async () => {
    render(<Settings page="networks" />)
    const select = await screen.findByLabelText(SUFFIX)
    expect(select).toHaveDisplayValue('01')
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['None', ...Array.from({ length: 99 }, (_, i) => String(i + 1).padStart(2, '0')), 'Other login ID…'])
    const result = box().querySelector('output')!
    expect(result).toHaveTextContent(/^Logs in as 123456701$/)
    expect(result).toHaveAttribute('aria-live', 'polite')
    expect(result.querySelector('[translate="no"]')).toHaveTextContent('123456701')
    expect(select).toHaveAccessibleDescription('Logs in as 123456701')
    // No static help: the background is behind the (i).
    expect(box().querySelector('.cfg-help')).toBeNull()
    expect(screen.getByRole('button', { name: `About ${SUFFIX}` })).toBeInTheDocument()
    expect(screen.queryByText(/00 to 99/)).toBeNull()
    const link = screen.getByRole('link', { name: 'Edit DMR ID in Station settings' })
    expect(link).toHaveTextContent('Edit DMR ID')
    expect(link).toHaveAttribute('href', '/settings/station?focus=station.dmr_id')
    // Opening it changes nothing.
    expect(network().id).toBe(123456701)
    expect(network().essid).toBeUndefined()
  })

  it('replaces id with essid only when the suffix changes, and follows the draft', async () => {
    render(<Settings page="networks" />)
    await screen.findByLabelText(SUFFIX)
    choose('03')
    expect(network().essid).toBe(3)
    expect(network().id).toBeUndefined()
    expect(box().querySelector('output')).toHaveTextContent('Logs in as 123456703')
    act(() => setValue(['station', 'dmr_id'], 7654321))
    expect(box().querySelector('output')).toHaveTextContent('Logs in as 765432103')
    choose('none')
    expect(box().querySelector('output')).toHaveTextContent('Logs in as 7654321')
    expect(network().essid).toBeUndefined()
    // Back to the saved suffix: the stored id comes back as it was.
    act(() => setValue(['station', 'dmr_id'], 1234567))
    choose('01')
    expect(network().id).toBe(123456701)
    expect(network().essid).toBeUndefined()
  })

  it('shows the tip under the select with Help text: Detailed', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    render(<Settings page="networks" />)
    const select = await screen.findByLabelText(SUFFIX)
    expect(screen.queryByRole('button', { name: `About ${SUFFIX}` })).toBeNull()
    expect(select).toHaveAccessibleDescription(/^Two digits added to your DMR ID.*Logs in as 123456701$/)
  })

  it("names the field and the server's reason when apply is refused", async () => {
    const message = 'must be from 1 to 99'
    const demo = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/v1/config/validate')) {
        const errors = [{ path: 'dmr.networks[0].essid', kind: 'out_of_range', message }]
        return new Response(JSON.stringify({ valid: false, errors, warnings: [], more: 0 }), { status: 422, headers: { 'Content-Type': 'application/json' } })
      }
      return demo(input, init)
    })
    render(<Settings page="networks" />)
    await screen.findByLabelText(SUFFIX)
    choose('05')
    await waitFor(() => expect(box().querySelector('.cfg-error')).toHaveTextContent(message))
    expect(screen.getByLabelText(SUFFIX)).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText(SUFFIX)).toHaveAccessibleDescription(new RegExp(message))
  })
})

describe('a login of its own', () => {
  it('opens a stored login on another DMR ID as Other login ID, unchanged, with one warning', async () => {
    withId('id = 765432101')
    render(<Settings page="networks" />)
    const select = await screen.findByLabelText(SUFFIX)
    expect(select).toHaveDisplayValue('Other login ID…')
    const field = screen.getByLabelText('Login ID')
    expect(field).toHaveValue('765432101')
    expect(field).toHaveAttribute('inputmode', 'numeric')
    expect(box().querySelector('output')).toBeNull()
    const warn = box().querySelectorAll('.cfg-warn')
    expect(warn).toHaveLength(1)
    expect(warn[0]).toHaveTextContent("This login doesn't start with your DMR ID 1234567. Pick a suffix to use your DMR ID.")
    expect(field).toHaveAccessibleDescription(/doesn't start with your DMR ID 1234567/)
    expect(screen.getByRole('button', { name: 'About Login ID' })).toBeInTheDocument()
    // The way back is the select; Other login ID again restores the stored value.
    choose('03')
    expect(screen.queryByLabelText('Login ID')).toBeNull()
    expect(box().querySelector('output')).toHaveTextContent('Logs in as 123456703')
    choose('custom')
    expect(screen.getByLabelText('Login ID')).toHaveValue('765432101')
    expect(network()).toMatchObject({ id: 765432101 })
    expect(network().essid).toBeUndefined()
  })

  it('warns about suffix 00 on BrandMeister', async () => {
    withId('id = 123456700')
    render(<Settings page="networks" />)
    await screen.findByLabelText(SUFFIX)
    expect(box().querySelector('.cfg-warn')).toHaveTextContent('BrandMeister refuses suffix 00. Pick a suffix from 01 to 99.')
  })

  it('starts from the login shown, and checks what is typed', async () => {
    render(<Settings page="networks" />)
    await screen.findByLabelText(SUFFIX)
    choose('custom')
    const field = screen.getByLabelText('Login ID')
    expect(field).toHaveValue('123456701')
    fireEvent.change(field, { target: { value: '12a' } })
    fireEvent.blur(field)
    expect(box().querySelector('.cfg-error')).toHaveTextContent('Enter a whole number')
    expect(field).toHaveValue('12a')
    fireEvent.change(field, { target: { value: '' } })
    // Emptied, the field stays until another choice.
    expect(screen.getByLabelText('Login ID')).toHaveValue('')
    expect(network().id).toBeUndefined()
    fireEvent.change(field, { target: { value: '310000001' } })
    expect(network().id).toBe(310000001)
    expect(box().querySelector('.cfg-error')).toBeNull()
  })
})

describe('the draft decides what shows', () => {
  it('goes back to the saved suffix on Discard after Other login ID', async () => {
    withId('essid = 3')
    render(<Settings page="networks" />)
    const select = await screen.findByLabelText(SUFFIX)
    expect(select).toHaveDisplayValue('03')
    choose('custom')
    expect(screen.getByLabelText('Login ID')).toHaveValue('123456703')
    act(() => discard())
    expect(select).toHaveDisplayValue('03')
    expect(box().querySelector('output')).toHaveTextContent(/^Logs in as 123456703$/)
    expect(screen.queryByLabelText('Login ID')).toBeNull()
    // Nothing writes an id beside the essid afterwards.
    act(() => setValue(['station', 'callsign'], 'N0CALL'))
    expect(screen.queryByLabelText('Login ID')).toBeNull()
    expect(network()).toMatchObject({ essid: 3 })
    expect(network().id).toBeUndefined()
  })

  it('goes back to suffix 01 on Discard for a stored id of the station ID + 01', async () => {
    render(<Settings page="networks" />)
    const select = await screen.findByLabelText(SUFFIX)
    choose('custom')
    expect(select).toHaveDisplayValue('Other login ID…')
    act(() => discard())
    expect(select).toHaveDisplayValue('01')
    expect(screen.queryByLabelText('Login ID')).toBeNull()
    act(() => setValue(['station', 'callsign'], 'N0CALL'))
    expect(select).toHaveDisplayValue('01')
  })

  it('shows the field with the mistake typed before the page was left', async () => {
    render(<Settings page="networks" />)
    await screen.findByLabelText(SUFFIX)
    act(() => setLocalError(['dmr', 'networks', 0, 'id'], 'Enter a whole number.'))
    expect(screen.getByLabelText(SUFFIX)).toHaveDisplayValue('Other login ID…')
    const field = screen.getByLabelText('Login ID')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(box().querySelector('.cfg-error')).toHaveTextContent('Enter a whole number.')
    // A suffix chosen instead clears it.
    choose('01')
    expect(screen.queryByLabelText('Login ID')).toBeNull()
    expect(editor.get().local).toEqual({})
  })

  it('opens the same way when the mistake was there before the page', async () => {
    render(<Settings page="station" />)
    await screen.findByLabelText('DMR ID')
    act(() => setLocalError(['dmr', 'networks', 0, 'id'], 'Enter a whole number.'))
    cleanup()
    render(<Settings page="networks" />)
    expect(await screen.findByLabelText(SUFFIX)).toHaveDisplayValue('Other login ID…')
    expect(box().querySelector('.cfg-error')).toHaveTextContent('Enter a whole number.')
  })

  it('lists a hand-edited suffix outside 01–99 so the select shows it', async () => {
    withId('essid = 150')
    render(<Settings page="networks" />)
    const select = await screen.findByLabelText(SUFFIX)
    expect(select).toHaveDisplayValue('150')
    const options = within(select).getAllByRole('option').map((o) => o.textContent)
    expect(options).toHaveLength(102)
    expect(options.slice(-2)).toEqual(['150', 'Other login ID…'])
  })
})

describe('without a DMR ID a network builds on', () => {
  it('offers no suffix on a 6-digit repeater ID, and says why', async () => {
    setDemoConfig(DEMO_CONFIG.replace('dmr_id = 1234567\n', 'dmr_id = 123456\n').replace('id = 123456701\n', ''))
    render(<Settings page="networks" />)
    const select = await screen.findByLabelText(SUFFIX)
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['None', 'Other login ID…'])
    expect(box().querySelector('output')).toHaveTextContent('Logs in as 123456')
    expect(screen.getByText('A 6-digit repeater ID takes no suffix.')).toBeVisible()
    expect(select).toHaveAccessibleDescription('Logs in as 123456 A 6-digit repeater ID takes no suffix.')
  })

  it('opens an 8-digit login on a 6-digit ID as Other login ID, unchanged', async () => {
    setDemoConfig(DEMO_CONFIG.replace('dmr_id = 1234567\n', 'dmr_id = 123456\n').replace('id = 123456701', 'id = 12345601'))
    render(<Settings page="networks" />)
    expect(await screen.findByLabelText(SUFFIX)).toHaveDisplayValue('Other login ID…')
    expect(screen.getByLabelText('Login ID')).toHaveValue('12345601')
    expect(box().querySelector('.cfg-warn')).toBeNull()
  })

  it('disables the select with no DMR ID, and links to set one', async () => {
    setDemoConfig(DEMO_CONFIG.replace('dmr_id = 1234567\n', '').replace('id = 123456701\n', ''))
    render(<Settings page="networks" />)
    const select = await screen.findByLabelText(SUFFIX)
    expect(select).toBeDisabled()
    expect(select).toHaveDisplayValue('None')
    expect(box().querySelector('output')).toHaveTextContent(/^No DMR ID yet\.$/)
    expect(box().querySelector('.cfg-warn')).toBeNull()
    const link = screen.getByRole('link', { name: 'Set DMR ID in Station settings' })
    expect(link).toHaveTextContent('Set DMR ID')
  })

  it('treats a DMR ID emptied on Station as none, the draft kept', async () => {
    setDemoConfig(DEMO_CONFIG.replace('id = 123456701\n', ''))
    render(<Settings page="networks" />)
    await screen.findByLabelText(SUFFIX)
    act(() => setLocalError(['station', 'dmr_id'], 'Enter a value.'))
    expect(screen.getByLabelText(SUFFIX)).toBeDisabled()
    expect(box().querySelector('output')).toHaveTextContent('No DMR ID yet.')
  })
})

describe('Edit DMR ID', () => {
  it('opens Station with focus on the DMR ID, once per link', async () => {
    window.history.replaceState(null, '', '/settings/station?focus=station.dmr_id')
    render(<Settings page="station" />)
    const field = await screen.findByLabelText('DMR ID')
    await waitFor(() => expect(field).toHaveFocus())
    // No static help line; the background is behind the (i).
    expect(screen.queryByText(/e\.g\. 3100000/)).toBeNull()
    expect(screen.getByRole('button', { name: 'About DMR ID' })).toBeInTheDocument()
  })
})
