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
    expect(screen.getByTestId('theme-toggle')).toHaveAccessibleName('Appearance: Dark')

    fireEvent.click(within(sheet()).getByRole('radio', { name: '12-hour' }))
    expect(document.documentElement.dataset.clock).toBe('12h')
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'UTC' }))
    expect(within(sheet()).getByRole('radio', { name: "This device's" })).not.toBeChecked()
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'Both' }))
    fireEvent.change(within(sheet()).getByLabelText('Short key-ups (kerchunks)'), { target: { value: '3' } })
    fireEvent.change(within(sheet()).getByLabelText('Calls on the Activity card'), { target: { value: '12' } })
    fireEvent.change(within(sheet()).getByLabelText('History window'), { target: { value: '7d' } })
    // #569: one switch for all help, Settings' (i) included.
    expect(within(sheet()).getByText('Detailed shows all help text. Brief keeps it behind (i) and How this works.')).toBeInTheDocument()
    // Lookups follow the station default (#304) until this browser picks;
    // which one is behind the (i) (#572).
    const lookup = () => within(sheet()).getByLabelText('Callsign lookup links')
    const lookupTip = () => within(sheet()).getByRole('button', { name: 'About Callsign lookup links' })
    expect(lookup()).toHaveDisplayValue('Station default (QRZ.com)')
    expect(lookup()).toHaveAccessibleDescription('Nothing is sent to the site until you open a link.')
    fireEvent.click(lookupTip())
    expect(within(sheet()).getByText(/beside the callsign.*follows the station default/)).toBeInTheDocument()
    fireEvent.change(lookup(), { target: { value: 'off' } })
    expect(lookup()).toHaveDisplayValue('Off')
    expect(within(sheet()).getByText(/beside the callsign.*uses its own choice/)).toBeInTheDocument()
    fireEvent.click(lookupTip())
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

  // Help on demand (#572, UI criteria 1-3): five static lines, seven (i)s.
  const STATIC = [
    'Kept in this browser only.',
    'Detailed shows all help text. Brief keeps it behind (i) and How this works.',
    'Nothing is sent to the site until you open a link.',
    'Problems always show.',
    'Screen readers say the caller when a call starts.',
  ]
  // Each (i) by its label, in the sheet's order.
  const TIP = {
    Language: /^Automatic follows your browser's languages/,
    'Short key-ups (kerchunks)': /^Hidden from the dashboard's Activity card/,
    'Callsign lookup links': /^A link to the caller's page.*follows the station default/,
    'Show the duck': /^Now and then a rubber-duck antenna/,
    'Open on problems': /^A folded card opens by itself/,
    'Announce new calls': /At most once every 10 seconds/,
  }
  const TIPS = Object.entries(TIP)
  const lines = () => [...sheet().querySelectorAll('p.detail')].map((p) => p.textContent)
  const tips = () => within(sheet()).queryAllByRole('button', { name: /^About / })

  it('keeps five lines and puts the rest behind (i) with Help text Brief', () => {
    render(<App />)
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Display settings' }))
    expect(lines()).toEqual(STATIC)
    expect(tips().map((b) => b.getAttribute('aria-label'))).toEqual(TIPS.map(([label]) => `About ${label}`))
    // A group or field keeps its own name, without its (i)'s.
    expect(within(sheet()).getByRole('group', { name: 'Language' })).toBeInTheDocument()
    expect(within(sheet()).getByRole('group', { name: 'Open on problems' })).toBeInTheDocument()
    expect(within(sheet()).getByRole('checkbox', { name: 'Show the duck' })).toBeInTheDocument()
    expect(within(sheet()).getByLabelText('Short key-ups (kerchunks)')).not.toHaveAccessibleDescription()
    expect(within(sheet()).getByRole('checkbox', { name: 'Announce new calls' })).toHaveAccessibleDescription(STATIC.at(-1))
    for (const [label, text] of TIPS) {
      const button = within(sheet()).getByRole('button', { name: `About ${label}` })
      fireEvent.click(button)
      expect(button).toHaveAttribute('aria-expanded', 'true')
      expect(within(sheet()).getByText(text)).toBeInTheDocument()
    }
    // Esc closes the tip, not the sheet around it.
    fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' })
    expect(within(sheet()).queryByText(TIP['Announce new calls'])).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows the same notes inline, describing their controls, with Help text Detailed', () => {
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' }))
    render(<App />)
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Display settings' }))
    expect(tips()).toEqual([])
    expect(lines()).toHaveLength(STATIC.length + TIPS.length)
    for (const [, text] of TIPS) expect(within(sheet()).getByText(text)).toBeInTheDocument()
    expect(within(sheet()).getByRole('group', { name: 'Language' })).toHaveAccessibleDescription(TIP.Language)
    expect(within(sheet()).getByLabelText('Short key-ups (kerchunks)')).toHaveAccessibleDescription(TIP['Short key-ups (kerchunks)'])
    expect(within(sheet()).getByLabelText('Callsign lookup links')).toHaveAccessibleDescription(
      /^Nothing is sent to the site until you open a link\. A link to the caller's page/,
    )
    expect(within(sheet()).getByRole('checkbox', { name: 'Show the duck' })).toHaveAccessibleDescription(TIP['Show the duck'])
    expect(within(sheet()).getByRole('group', { name: 'Open on problems' })).toHaveAccessibleDescription(TIP['Open on problems'])
    // The Satellites card's group is gone: Edit layout hides and folds it (#296 part B).
    expect(within(sheet()).queryByRole('group', { name: 'Satellites card' })).toBeNull()
    expect(within(sheet()).getByRole('checkbox', { name: 'Announce new calls' })).toHaveAccessibleDescription(
      /^Screen readers say the caller when a call starts\. They also say/,
    )
  })

  it('words every choice from the catalogue (#572)', () => {
    render(<App />)
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Display settings' }))
    const options = (label: string) => [...(within(sheet()).getByLabelText(label) as HTMLSelectElement).options].map((o) => o.text)
    expect(options('Short key-ups (kerchunks)')).toEqual(['Show them', 'Under 1 s', 'Under 1.5 s', 'Under 2 s', 'Under 3 s'])
    expect(options('Calls on the Activity card')).toEqual(['Automatic (8, 6 on phones)', '5', '8', '12', '20'])
    expect(options('History window')).toEqual(['Last hour', 'Last 24 hours', 'Last 7 days', 'Everything kept'])
    expect(options('Callsign lookup links')).toEqual(['Station default (QRZ.com)', 'QRZ.com', 'HamQTH', 'RadioID.net', 'Off'])
    const group = (name: string) => within(within(sheet()).getByRole('group', { name }))
    const names = (name: string, role: 'radio' | 'checkbox') => group(name).getAllByRole(role).map((r) => r.parentElement!.textContent)
    expect(names('Appearance', 'radio')).toEqual(['Auto', 'Light', 'Dark'])
    expect(names('Clock', 'radio')).toEqual(['24-hour', '12-hour'])
    expect(names('Units', 'radio')).toEqual(['Metric (km)', 'US (mi)', 'Both'])
    expect(names('Open on problems', 'checkbox')).toEqual(['Radio', 'Modes', 'Networks', 'Services', 'System health'])
    expect(names('Status bar', 'checkbox')).toEqual([
      'Live connection',
      'Hotspot name',
      'Frequency',
      'Modem',
      'D-Star (reflector)',
      'DMR (network, colour code, talkgroups)',
      'YSF (room)',
      'M17 (reflector)',
    ])
    expect(group('Dashboard cards').getByRole('button', { name: 'Expand all' })).toBeInTheDocument()
    expect(within(sheet()).getByRole('button', { name: 'Reset to defaults' })).toBeInTheDocument()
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
