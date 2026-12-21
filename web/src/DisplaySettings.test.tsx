// The display settings sheet (#178): opened beside the theme toggle in the
// sidebar and the status sheet, every setting saved in this browser.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeEventSource } from './activity/test-feed.ts'
import App from './App.tsx'
import { setStationLookup } from './lookupSite.ts'
import { DISPLAY_DEFAULTS, DISPLAY_KEY, displayPref } from './prefs/display.ts'
import { THEME_KEY, themePref } from './theme.ts'

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  )
  window.localStorage.clear()
})

afterEach(() => {
  act(() => {
    displayPref.set(DISPLAY_DEFAULTS)
    themePref.set('system')
    setStationLookup(undefined)
  })
  vi.unstubAllGlobals()
  FakeEventSource.last = undefined
  delete document.documentElement.dataset.clock
  window.localStorage.clear()
})

const sheet = () => screen.getByRole('dialog', { name: 'Display settings' })

describe('display settings', () => {
  it('opens from the sidebar and saves each setting in this browser', () => {
    render(<App />)
    const button = within(screen.getByRole('complementary')).getByRole('button', { name: 'Display settings' })
    expect(button).toHaveAttribute('aria-haspopup', 'dialog')
    fireEvent.click(button)
    expect(within(sheet()).getByText(/Kept in this browser only/)).toBeInTheDocument()

    fireEvent.click(within(sheet()).getByRole('radio', { name: 'Dark' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark')
    // The sidebar toggle follows.
    expect(screen.getByTestId('theme-toggle')).toHaveTextContent('Theme: Dark')

    fireEvent.click(within(sheet()).getByRole('radio', { name: '12-hour' }))
    expect(document.documentElement.dataset.clock).toBe('12h')
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'UTC' }))
    expect(within(sheet()).getByRole('radio', { name: "This device's" })).not.toBeChecked()
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'Both' }))
    fireEvent.change(within(sheet()).getByLabelText('Short key-ups (kerchunks)'), { target: { value: '3' } })
    fireEvent.change(within(sheet()).getByLabelText('Calls on the Activity card'), { target: { value: '12' } })
    fireEvent.change(within(sheet()).getByLabelText('History window'), { target: { value: '7d' } })
    expect(within(sheet()).getByLabelText('History window')).toHaveAccessibleDescription(/How far back/)
    // Lookups follow the station default (#304) until this browser picks.
    const lookup = () => within(sheet()).getByLabelText('Callsign lookup links')
    expect(lookup()).toHaveDisplayValue('Station default (QRZ.com)')
    expect(lookup()).toHaveAccessibleDescription(/Nothing is sent.*follows the station default/)
    fireEvent.change(lookup(), { target: { value: 'off' } })
    expect(lookup()).toHaveDisplayValue('Off')
    expect(lookup()).toHaveAccessibleDescription(/uses its own choice/)
    expect(JSON.parse(window.localStorage.getItem(DISPLAY_KEY)!)).toEqual({
      clock: '12h',
      zone: 'utc',
      units: 'both',
      window: '7d',
      rows: 12,
      kerchunkS: 3,
      lookup: 'off',
    })

    fireEvent.click(within(sheet()).getByRole('button', { name: 'Reset to defaults' }))
    expect(window.localStorage.getItem(DISPLAY_KEY)).toBeNull()
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull()
    expect(within(sheet()).getByRole('radio', { name: '24-hour' })).toBeChecked()
    expect(within(sheet()).getByLabelText('Calls on the Activity card')).toHaveDisplayValue(/Automatic/)
    expect(lookup()).toHaveDisplayValue('Station default (QRZ.com)')
    expect(lookup()).toHaveAccessibleDescription(/follows the station default/)

    // The form never submits.
    const submit = new Event('submit', { bubbles: true, cancelable: true })
    sheet().querySelector('form')!.dispatchEvent(submit)
    expect(submit.defaultPrevented).toBe(true)

    fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('names where the station default goes, and that a pick here wins (#304)', () => {
    render(<App />)
    const station = (lookup: string) => ({ dmr_id: 3100000, modem: 'serial', lookup })
    const send = (lookup: string) => {
      const status = { connected: true, services: {}, last_heard: [], station: station(lookup) }
      FakeEventSource.last!.emit('snapshot', { status })
    }
    send('radioid')
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Display settings' }))
    const lookup = () => within(sheet()).getByLabelText('Callsign lookup links')
    expect(lookup()).toHaveDisplayValue('Station default (RadioID.net)')
    send('off')
    expect(lookup()).toHaveDisplayValue('Station default (no links)')
    // QRZ.com picked here is this browser's own, even though it is what the
    // station used to default to.
    fireEvent.change(lookup(), { target: { value: 'qrz' } })
    expect(lookup()).toHaveDisplayValue('QRZ.com')
    expect(JSON.parse(window.localStorage.getItem(DISPLAY_KEY)!)).toEqual({ lookup: 'qrz' })
    fireEvent.change(lookup(), { target: { value: 'station' } })
    expect(window.localStorage.getItem(DISPLAY_KEY)).toBeNull()
    expect(lookup()).toHaveDisplayValue('Station default (no links)')
  })

  it('opens from the status sheet in place of it, so the sheets never stack', () => {
    render(<App />)
    fireEvent.click(screen.getByTestId('health-pill'))
    const status = screen.getByTestId('status-sheet')
    fireEvent.click(within(status).getByRole('button', { name: 'Display settings' }))
    expect(screen.queryByTestId('status-sheet')).toBeNull()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(sheet()).toBeInTheDocument()
  })
})
