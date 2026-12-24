// Settings → Radio → Frequencies (#172) against the demo's config API: the
// saved values exactly as they are, no change without an edit, the duplex
// switch, the standard offset, the band check and its override.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../../auth/session.ts'
import { DISPLAY_DEFAULTS, displayPref } from '../../prefs/display.ts'
import { DEMO_CONFIG, demoConfigResponse, resetDemoConfig, setDemoConfig } from '../../demo/config.ts'
import { PERIOD_S, snapshotAt } from '../../demo/scenario.ts'
import Settings from '../Settings.tsx'
import { getIn } from '../model.ts'
import { CHECK_DELAY_MS, editor, isDirty, resetEditor } from '../store.ts'
import { resetBandPlan } from './bandPlan.ts'

class InertEventSource {
  addEventListener() {}
  close() {}
}

let calls: { method: string; url: string; body?: string }[]
let planFails = false

function idle(): number {
  for (let s = 0; s < PERIOD_S; s++) if (!snapshotAt(s * 1000).last_heard.some((c) => c.state === 'start')) return s * 1000
  throw new Error('no idle moment')
}

/** The demo config with its `[rf]` and duplex replaced. */
const config = (rf: string, duplex: boolean) =>
  DEMO_CONFIG.replace(/duplex = true/, `duplex = ${duplex}`).replace(/\[rf\][^[]*/, `[rf]\n${rf}\n\n`)

beforeEach(() => {
  calls = []
  planFails = false
  resetDemoConfig()
  resetEditor()
  resetBandPlan()
  vi.stubGlobal('EventSource', InertEventSource)
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
  const at = idle()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : undefined
      calls.push({ method, url: url.pathname, body })
      if (planFails && url.pathname === '/api/v1/config/band-plan') return new Response('', { status: 500 })
      const r = await demoConfigResponse(method, url, body, () => at, init?.signal ?? undefined)
      return r ?? new Response('{}', { status: 404 })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, CHECK_DELAY_MS + 20))
  })
}

async function open(region: string | null = '2') {
  render(<Settings page="radio" />)
  await screen.findByRole('heading', { name: 'Frequencies' })
  await screen.findByText(region ? new RegExp(`^Both frequencies must be in an amateur band of ITU Region ${region}`) : 'Band check off.')
}

const rf = (key: string) => getIn(editor.get().draft, ['rf', key])
const tx = () => screen.getByRole('textbox', { name: /^Transmit frequency \(TX\)|^Frequency/ })
const rxBox = () => screen.getByRole('textbox', { name: 'Receive frequency (RX)' })
const type = (el: HTMLElement, text: string) => {
  fireEvent.change(el, { target: { value: text } })
  fireEvent.blur(el)
}

describe('FrequencySection', () => {
  it('shows a duplex config exactly as saved and changes nothing on its own', async () => {
    await open()
    expect(screen.getByRole('switch', { name: 'Duplex' })).toBeChecked()
    expect(tx()).toHaveValue('433.800')
    expect(rxBox()).toHaveValue('438.800')
    expect(screen.getByRole('radio', { name: 'Custom' })).toBeChecked()
    expect(screen.getByRole('combobox', { name: 'ITU region' })).toHaveValue('itu2')
    expect(screen.getByText('Your radio: receive on 433.800 MHz and transmit on 438.800 MHz (offset +5 MHz).')).toBeInTheDocument()
    // The standard choice says what it would do.
    expect(screen.getByText('+5 MHz on 70 cm: the hotspot listens on 438.800 MHz.')).toBeInTheDocument()
    await settle()
    expect(isDirty(editor.get())).toBe(false)
    expect(screen.queryByTestId('config-bar')).not.toBeInTheDocument()
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([])
    expect(calls.filter((c) => c.url === '/api/v1/config/band-plan')).toHaveLength(1)
  })

  it('shows a simplex config with one frequency', async () => {
    setDemoConfig(config('rx_frequency_hz = 438750000\ntx_frequency_hz = 438750000\nregion = "itu2"', false))
    await open()
    expect(screen.getByRole('switch', { name: 'Duplex' })).not.toBeChecked()
    expect(screen.getByRole('textbox', { name: 'Frequency' })).toHaveValue('438.750')
    expect(screen.queryByRole('textbox', { name: 'Receive frequency (RX)' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Offset' })).not.toBeInTheDocument()
    expect(screen.getByText('Your radio: receive and transmit on 438.750 MHz, no offset.')).toBeInTheDocument()
    // Simplex: typing the frequency sets both.
    type(screen.getByRole('textbox', { name: 'Frequency' }), '438.8125')
    expect([rf('tx_frequency_hz'), rf('rx_frequency_hz')]).toEqual([438_812_500, 438_812_500])
    await settle()
    expect(screen.getByTestId('config-bar')).toHaveTextContent('2 changes · DMR and YSF go off the air')
  })

  it('switches between duplex and simplex, bringing the saved pair back', async () => {
    await open()
    fireEvent.click(screen.getByRole('switch', { name: 'Duplex' }))
    expect(getIn(editor.get().draft, ['station', 'duplex'])).toBe(false)
    expect(rf('rx_frequency_hz')).toBe(433_800_000)
    expect(screen.getByRole('textbox', { name: 'Frequency' })).toHaveValue('433.800')
    expect(screen.getByText('Changed, was duplex')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('switch', { name: 'Duplex' }))
    expect(rf('rx_frequency_hz')).toBe(438_800_000)
    expect(isDirty(editor.get())).toBe(false)
  })

  it('fills the receive frequency from the standard offset and follows the transmit one', async () => {
    await open()
    fireEvent.click(screen.getByRole('radio', { name: 'Standard for this band' }))
    expect(rf('offset')).toBe('standard')
    expect(rxBox()).toHaveAttribute('readonly')
    expect(rxBox()).toHaveValue('438.800')
    type(tx(), '442.1')
    expect(rf('rx_frequency_hz')).toBe(447_100_000)
    expect(rxBox()).toHaveValue('447.100')
    // Simplex and back: a new transmit frequency gets its standard pair again.
    fireEvent.click(screen.getByRole('switch', { name: 'Duplex' }))
    expect(rf('rx_frequency_hz')).toBe(442_100_000)
    fireEvent.click(screen.getByRole('switch', { name: 'Duplex' }))
    expect(rf('rx_frequency_hz')).toBe(447_100_000)
    // Near the top of 70 cm the pair flips below.
    type(tx(), '448')
    expect(rf('rx_frequency_hz')).toBe(443_000_000)
    // Region 1 has no single offset at 448 MHz... it isn't even 70 cm there.
    fireEvent.change(screen.getByRole('combobox', { name: 'ITU region' }), { target: { value: 'itu1' } })
    expect(rf('region')).toBe('itu1')
    expect(screen.getByText('448.000 MHz is outside the amateur bands of ITU Region 1, so it has no standard offset.')).toBeInTheDocument()
    // Back to custom: the receive frequency stays, and is typed again.
    fireEvent.click(screen.getByRole('radio', { name: 'Custom' }))
    expect(rf('offset')).toBeUndefined()
    expect(rxBox()).not.toHaveAttribute('readonly')
    expect(rxBox()).toHaveValue('443.000')
  })

  it('offers no standard offset where the band plan has none', async () => {
    setDemoConfig(config('rx_frequency_hz = 438800000\ntx_frequency_hz = 433800000\nregion = "itu3"', true))
    await open('3')
    expect(screen.getByRole('radio', { name: 'Standard for this band' })).toBeDisabled()
    expect(screen.getByText('The 70 cm band plan of ITU Region 3 has no single standard offset at 433.800 MHz. Choose Custom and type the receive frequency.')).toBeInTheDocument()
  })

  it('says when the standard offset would leave the band', async () => {
    setDemoConfig(config('rx_frequency_hz = 915000000\ntx_frequency_hz = 915000000\nregion = "itu2"', true))
    await open()
    expect(screen.getByRole('radio', { name: 'Standard for this band' })).toBeDisabled()
    expect(screen.getByText('The 25 MHz offset takes the receive frequency out of 33 cm (902.000–928.000 MHz) either way. Choose Custom and type the receive frequency.')).toBeInTheDocument()
  })

  it('needs a region for the standard offset and the band check', async () => {
    setDemoConfig(config('rx_frequency_hz = 438800000\ntx_frequency_hz = 433800000', true))
    render(<Settings page="radio" />)
    await screen.findByText('Off: no region is set, so FerroSpot can\'t check the frequencies. Choose your region above.')
    expect(screen.getByRole('combobox', { name: 'ITU region' })).toHaveValue('')
    expect(screen.getByRole('option', { name: 'Not set (no band check)' })).toBeInTheDocument()
    await screen.findByText('Choose your region below first: the standard offset depends on it.')
    expect(screen.getByRole('radio', { name: 'Standard for this band' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Transmit outside the band plan…' })).not.toBeInTheDocument()
  })

  it('refuses frequencies outside the bands, naming the band edges', async () => {
    await open()
    type(tx(), '470')
    const err = screen.getByText(/^470\.000 MHz is outside the amateur bands of ITU Region 2: 2 m \(144\.000–148\.000 MHz\)/)
    expect(err.textContent).toContain('70 cm (420.000–450.000 MHz)')
    expect(tx()).toHaveAttribute('aria-invalid', 'true')
    expect(tx()).toHaveAccessibleDescription(/outside the amateur bands/)
    // The receive frequency in another band than transmit.
    type(tx(), '146.52')
    expect(screen.getByText('438.800 MHz isn\'t in the same band as the transmit frequency, 2 m (144.000–148.000 MHz). Put both in one band.')).toBeInTheDocument()
    // The hotspot refuses it too, so nothing can be applied.
    await settle()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review and apply' })).toBeDisabled())
  })

  it('turns the band check off only after the licensee confirms, and back on in one click', async () => {
    await open()
    type(tx(), '470')
    fireEvent.click(screen.getByRole('button', { name: 'Transmit outside the band plan…' }))
    const dialog = screen.getByRole('dialog', { name: 'Transmit outside the band plan?' })
    expect(within(dialog).getByText(/You, the licensee, are responsible/)).toBeInTheDocument()
    const off = within(dialog).getByRole('button', { name: 'Turn the band check off' })
    expect(off).toBeDisabled()
    // Cancel leaves everything as it was.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(rf('band_check')).toBeUndefined()

    fireEvent.click(screen.getByRole('button', { name: 'Transmit outside the band plan…' }))
    const again = screen.getByRole('dialog', { name: 'Transmit outside the band plan?' })
    fireEvent.click(within(again).getByRole('checkbox', { name: /I hold a licence that allows these frequencies/ }))
    fireEvent.click(within(again).getByRole('button', { name: 'Turn the band check off' }))
    expect(rf('band_check')).toBe('override')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('Band check off.')).toBeInTheDocument()
    expect(screen.queryByText(/is outside the amateur bands of ITU Region 2:/)).not.toBeInTheDocument()
    await settle()
    expect(screen.getByRole('button', { name: 'Review and apply' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Turn the band check back on' }))
    expect(rf('band_check')).toBeUndefined()
    expect(screen.getByText(/^470\.000 MHz is outside the amateur bands of ITU Region 2:/)).toBeInTheDocument()
  })

  it('keeps a saved override visible and shows the saved mistakes at once', async () => {
    setDemoConfig(config('rx_frequency_hz = 470000000\ntx_frequency_hz = 470000000\nregion = "itu2"\nband_check = "override"', false))
    await open(null)
    fireEvent.click(screen.getByRole('button', { name: 'Turn the band check back on' }))
    expect(rf('band_check')).toBe('enforce')
    // Unchanged frequency, already wrong: its error shows without leaving it.
    expect(screen.getByText(/^470\.000 MHz is outside the amateur bands/)).toBeInTheDocument()
  })

  it('says when a typed frequency is not a number, and keeps the field typed', async () => {
    await open()
    type(tx(), '43x')
    expect(tx()).toHaveValue('43x')
    expect(screen.getByText('Enter a number, e.g. 438.8.')).toBeInTheDocument()
    expect(rf('tx_frequency_hz')).toBe(433_800_000)
    type(tx(), '433.8')
    expect(tx()).toHaveValue('433.8')
    expect(screen.queryByText('Enter a number, e.g. 438.8.')).not.toBeInTheDocument()
  })

  it('still works when the band plan does not load, and tries again', async () => {
    planFails = true
    render(<Settings page="radio" />)
    await screen.findByText(/^The band plan didn't load/)
    expect(tx()).toHaveValue('433.800')
    // Without the plan the line still names the region; the bands' (i)
    // comes with the plan.
    expect(screen.getByText('Both frequencies must be in an amateur band of ITU Region 2.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'About Band check' })).not.toBeInTheDocument()
    planFails = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('button', { name: 'About Band check' })
    expect(screen.queryByText(/^The band plan didn't load/)).not.toBeInTheDocument()
  })
})

describe('Radio help on demand (#570)', () => {
  afterEach(() => displayPref.set({ ...DISPLAY_DEFAULTS }))

  it('names the region in the band-check line, with its bands behind the (i)', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'brief' })
    await open()
    expect(screen.getByText('Both frequencies must be in an amateur band of ITU Region 2.')).toBeInTheDocument()
    expect(screen.queryByText(/^The amateur bands of/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'About Band check' }))
    expect(screen.getByText(/^The amateur bands of ITU Region 2: .*70 cm \(420\.000–450\.000 MHz\)/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'About Band check' }))

    fireEvent.change(screen.getByRole('combobox', { name: 'ITU region' }), { target: { value: 'itu1' } })
    expect(screen.getByText('Both frequencies must be in an amateur band of ITU Region 1.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'About Band check' }))
    expect(screen.getByText(/^The amateur bands of ITU Region 1: .*70 cm \(430\.000–440\.000 MHz\)/)).toBeInTheDocument()
  })

  it('puts the region text behind its (i), and under the field with Help text: Detailed', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'brief' })
    await open()
    const region = screen.getByRole('combobox', { name: 'ITU region' })
    expect(region).not.toHaveAccessibleDescription(/Where the hotspot is/)
    fireEvent.click(screen.getByRole('button', { name: 'About ITU region' }))
    expect(screen.getByText(/^Where the hotspot is\./)).toBeInTheDocument()
    cleanup()
    resetEditor()

    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    await open()
    expect(screen.queryByRole('button', { name: 'About ITU region' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'About Band check' })).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'ITU region' })).toHaveAccessibleDescription(/^Where the hotspot is\./)
    expect(screen.getByText(/^The amateur bands of ITU Region 2: /)).toBeInTheDocument()
  })

  it('says the duplex switch in one short line either way', async () => {
    await open()
    expect(screen.getByRole('switch', { name: 'Duplex' })).toHaveAccessibleDescription('Separate receive and transmit frequencies. Needs a duplex board.')
    fireEvent.click(screen.getByRole('switch', { name: 'Duplex' }))
    expect(screen.getByRole('switch', { name: 'Duplex' })).toHaveAccessibleDescription(/^One frequency for receive and transmit\./)
  })

  it('keeps the calibration procedure once, behind How to calibrate, following Help text', async () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'brief' })
    await open()
    const how = screen.getByText('How to calibrate').closest('details')!
    expect(how).not.toHaveAttribute('open')
    expect(screen.getByText("Corrects the radio's crystal. Most hotspots need 0.")).toBeInTheDocument()
    expect(screen.getAllByText(/try -100 first/)).toHaveLength(1)
    expect(screen.getByLabelText('Receive offset (RX)')).toHaveAccessibleDescription('Hz')
    cleanup()
    resetEditor()

    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    await open()
    expect(screen.getByText('How to calibrate').closest('details')).toHaveAttribute('open')
    expect(screen.getAllByText(/try -100 first/)).toHaveLength(1)
  })
})
