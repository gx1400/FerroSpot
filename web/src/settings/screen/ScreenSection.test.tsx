// Settings → Screen (#348) against the demo's config API: the fields each
// screen type shows, in order and in words, the host note, *Connected to*,
// and the review naming MMDVM-Display (UI criteria 1–15).
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../../auth/session.ts'
import { DEMO_CONFIG, demoConfigResponse, resetDemoConfig, setDemoConfig } from '../../demo/config.ts'
import Settings from '../Settings.tsx'
import { CHECK_DELAY_MS, resetEditor } from '../store.ts'
import { HOST_PREP_I2C } from './ScreenSection.tsx'

class InertEventSource {
  addEventListener() {}
  close() {}
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, CHECK_DELAY_MS + 20))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

/** The labels of the fields on the page, top to bottom. */
const labels = () =>
  [
    ...document.querySelectorAll('.cfg-section .cfg-field > label, .cfg-section .cfg-field > .cfg-label-row > label, .cfg-section .cfg-field > .cfg-label'),
  ].map((l) => l.textContent)

const withDisplay = (table: string) => setDemoConfig(`${DEMO_CONFIG}\n[display]\n${table}\n`)

beforeEach(() => {
  resetDemoConfig()
  resetEditor()
  vi.stubGlobal('EventSource', InertEventSource)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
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
})

describe('Settings → Screen', () => {
  it('still says a backlight over 100 % is out of range, without the range line (#570)', async () => {
    withDisplay('type = "nextion"')
    render(<Settings page="screen" />)
    const idle = await screen.findByLabelText('Backlight while idle')
    expect(idle).not.toHaveAccessibleDescription(/0 to 100/)
    fireEvent.change(idle, { target: { value: '150' } })
    fireEvent.blur(idle)
    await settle()
    expect(idle).toHaveAttribute('aria-invalid', 'true')
    expect(idle).toHaveAccessibleDescription(/0 to 100 \(%\)/)
  })

  it('puts the layout and logo text behind their (i)', async () => {
    withDisplay('type = "oled"')
    render(<Settings page="screen" />)
    await screen.findByLabelText('Logo while idle')
    expect(screen.queryByText(/burn-in/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'About Logo while idle' }))
    expect(screen.getByText('With scrolling on, this spares the OLED from burn-in.')).toBeInTheDocument()
  })

  it('starts with the screen type in words, and says when there is none', async () => {
    render(<Settings page="screen" />)
    const type = await screen.findByLabelText('Screen type')
    expect(screen.getByRole('heading', { level: 1, name: 'Screen' })).toBeInTheDocument()
    // The page's tile, then its one section, both *Screen*.
    expect(screen.getAllByRole('region', { name: 'Screen' }).at(-1)).toContainElement(type)
    expect(within(type).getAllByRole('option').map((o) => o.textContent)).toEqual(['No screen', 'Small OLED (128×64, I2C)', 'Nextion touch screen'])
    expect(type).toHaveDisplayValue('No screen')
    expect(screen.getByText('No screen is set up. MMDVM-Display stays off.')).toBeInTheDocument()
    expect(labels()).toEqual(['Screen type'])
    expect(screen.queryByText(/^Default:/)).not.toBeInTheDocument()
  })

  it('shows an OLED its own fields in order, the models in words and the host note', async () => {
    render(<Settings page="screen" />)
    const type = await screen.findByLabelText('Screen type')
    type.focus()
    fireEvent.change(type, { target: { value: 'oled' } })
    expect(type).toHaveFocus()
    expect(labels()).toEqual(['Screen type', 'OLED model', 'Brightness', 'Dark text on white', 'Upside down', 'Scroll the mode banner', 'Logo while idle'])
    expect(screen.queryByText(/No screen is set up/)).not.toBeInTheDocument()
    const model = screen.getByLabelText('OLED model')
    expect(within(model).getAllByRole('option').map((o) => o.textContent)).toEqual(['0.96″ SSD1306', '1.3″ SH1106'])
    expect(within(model).getAllByRole('option')[0]).toHaveAttribute('translate', 'no')
    expect(model).toHaveDisplayValue('0.96″ SSD1306')
    expect(screen.getByLabelText('Brightness')).toHaveAccessibleDescription("0 keeps the screen's own.")
    expect(screen.getByRole('switch', { name: 'Logo while idle' })).toBeChecked()
    // The note sits right under the model, an icon and words.
    const note = screen.getByTestId('screen-i2c-note')
    expect(model.closest('.cfg-field')!.nextElementSibling).toBe(note)
    expect(note).toHaveTextContent('An OLED needs the I2C bus on and /dev/i2c-1 passed into the container. See host preparation, step 10')
    expect(note.querySelector('svg')).not.toBeNull()
    expect(within(note).getByText('/dev/i2c-1')).toHaveAttribute('translate', 'no')
    const link = within(note).getByRole('link')
    expect(link).toHaveAccessibleName(/^host preparation, step 10 ?\(opens in a new tab\)$/)
    expect(link).toHaveAttribute('href', HOST_PREP_I2C)
    expect(link).toHaveAttribute('target', '_blank')
    // A new model restarts the screen service.
    fireEvent.change(model, { target: { value: '6' } })
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('restarts MMDVM-Display')
  })

  it('reviews a new OLED model in words, with MMDVM-Display restarting', async () => {
    withDisplay('type = "oled"')
    render(<Settings page="screen" />)
    const model = await screen.findByLabelText('OLED model')
    fireEvent.change(model, { target: { value: '6' } })
    expect(screen.getByText('Changed, was 0.96″ SSD1306')).toBeInTheDocument()
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
    const sheet = screen.getByRole('dialog', { name: 'Review changes' })
    expect(within(sheet).getByText('OLED model')).toBeInTheDocument()
    expect(within(sheet).getByText('Set to 1.3″ SH1106')).toBeInTheDocument()
    expect(within(sheet).getByText(/^MMDVM-Display restart/)).toBeInTheDocument()
  })

  it('shows Not set for a model number the page has no words for', async () => {
    withDisplay('type = "oled"\noled_type = 4')
    render(<Settings page="screen" />)
    expect(await screen.findByLabelText('OLED model')).toHaveDisplayValue('Not set')
  })

  it('shows a Nextion its fields, where it is connected, and its own backlight', async () => {
    withDisplay('type = "oled"\nbrightness = 120')
    render(<Settings page="screen" />)
    fireEvent.change(await screen.findByLabelText('Screen type'), { target: { value: 'nextion' } })
    expect(labels()).toEqual([
      'Screen type',
      'Connected to',
      'Screen layout',
      'Backlight during a call',
      'Backlight while idle',
      'Sleep when idle',
      'Show the clock while idle',
      'Clock in UTC',
      'Temperature in °F',
    ])
    // The OLED's contrast 120 isn't a backlight of 120 %.
    expect(screen.getByLabelText('Backlight during a call')).toHaveValue('50')
    // The unit says it; no "0 to 100." line (#570).
    expect(screen.getByLabelText('Backlight during a call')).toHaveAccessibleDescription(/^%/)
    expect(screen.getByLabelText('Backlight during a call')).not.toHaveAccessibleDescription(/0 to 100/)
    const group = screen.getByRole('radiogroup', { name: 'Connected to' })
    const header = within(group).getByRole('radio', { name: "The modem's Nextion header (MMDVM_HS hats)" })
    expect(header).toBeChecked()
    expect(within(group).getByText('MMDVM_HS')).toHaveAttribute('translate', 'no')
    const layout = screen.getByLabelText('Screen layout')
    expect(within(layout).getAllByRole('option').map((o) => o.textContent)).toEqual(['G4KLX', 'ON7LDS', 'ON7LDS DIY (WPSD screens)'])
    expect(layout).toHaveDisplayValue('ON7LDS DIY (WPSD screens)')
    // Its words are behind the (i) (#570).
    expect(layout).not.toHaveAccessibleDescription(/ON7LDS DIY/)
    fireEvent.click(screen.getByRole('button', { name: 'About Screen layout' }))
    expect(screen.getByText(/need ON7LDS DIY for the IP address/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'About Screen layout' }))

    // Its own serial port: the device and its speed.
    fireEvent.click(within(group).getByRole('radio', { name: 'Its own serial port' }))
    expect(labels().slice(1, 4)).toEqual(['Connected to', 'Serial device', 'Speed'])
    const device = screen.getByLabelText('Serial device')
    expect(device).toHaveValue('')
    expect(device).toHaveAttribute('translate', 'no')
    expect(screen.getByLabelText('Speed')).toHaveValue('9600')
    // Emptied, it stays on its own port rather than falling back to the header.
    fireEvent.change(device, { target: { value: '/dev/ttyUSB0' } })
    // `modem` is said in words, and the header isn't a default to reset to here.
    expect(screen.getByText("Changed, was The modem's Nextion header")).toBeInTheDocument()
    expect(screen.queryByText(/^Default: /)).not.toBeInTheDocument()
    fireEvent.change(device, { target: { value: '' } })
    expect(screen.getByLabelText('Serial device')).toBeInTheDocument()
    fireEvent.click(header)
    expect(screen.queryByLabelText('Serial device')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Speed')).not.toBeInTheDocument()

    // Only layout 3 sleeps.
    fireEvent.change(layout, { target: { value: '0' } })
    expect(screen.queryByLabelText('Sleep when idle')).not.toBeInTheDocument()

    // Back to the saved OLED: its own contrast comes back.
    fireEvent.change(screen.getByLabelText('Screen type'), { target: { value: 'oled' } })
    expect(screen.getByLabelText('Brightness')).toHaveValue('120')
  })

  it('goes back to a saved own port, and to the header from it', async () => {
    withDisplay('type = "nextion"\nport = "/dev/ttyUSB1"\nspeed = 115200')
    render(<Settings page="screen" />)
    const group = await screen.findByRole('radiogroup', { name: 'Connected to' })
    expect(within(group).getByRole('radio', { name: 'Its own serial port' })).toBeChecked()
    expect(screen.getByLabelText('Serial device')).toHaveValue('/dev/ttyUSB1')
    fireEvent.click(within(group).getByRole('radio', { name: /header/ }))
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('1 change')
    fireEvent.click(within(group).getByRole('radio', { name: 'Its own serial port' }))
    expect(screen.getByLabelText('Serial device')).toHaveValue('/dev/ttyUSB1')
  })
})
