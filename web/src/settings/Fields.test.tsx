// The generic drop-down for a number picked by name (`control: 'choice'`)
// and a variant switch that keeps a setting per variant (`perVariant`),
// for Settings → Screen (#348), drawn from the real schema.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import schemaJson from '../fixtures/config-schema.json'
import { DISPLAY_DEFAULTS, displayPref } from '../prefs/display.ts'
import { Field, SectionFrame } from './Fields.tsx'
import type { FieldSpec } from './pages.ts'
import type { Schema } from './schema.ts'
import { editor, resetEditor } from './store.ts'
import type { Doc } from './toml.ts'

const schema = schemaJson as unknown as Schema

// Words of an existing page stand in for the Screen page's own (#348).
const MODEL: FieldSpec = {
  path: 'display.oled_type',
  label: 'settings.radio.modem',
  control: 'choice',
  options: { 3: 'settings.radio.itu1', 6: 'settings.radio.itu2' },
}
const TYPE: FieldSpec = { path: 'display.type', label: 'settings.radio.region', perVariant: ['brightness'] }

function Live({ spec }: { spec: FieldSpec }) {
  const e = useSyncExternalStore(editor.subscribe, editor.get)
  return <Field spec={spec} path={spec.path.split('.')} editor={e} errors={new Map()} />
}

function show(spec: FieldSpec, saved: Doc) {
  vi.useFakeTimers()
  editor.set({ ...editor.get(), load: 'ready', schema, saved, draft: saved })
  render(<Live spec={spec} />)
}

afterEach(() => {
  resetEditor()
  vi.useRealTimers()
})

describe('a number picked by name', () => {
  it('shows the words, stores the number and says what it was in words', () => {
    show(MODEL, { display: { type: 'oled', oled_type: 3 } })
    const select = screen.getByRole('combobox')
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Region 1: Europe, Africa, the Middle East, northern Asia', 'Region 2: the Americas'])
    expect(select).toHaveValue('3')
    fireEvent.change(select, { target: { value: '6' } })
    expect(editor.get().draft).toEqual({ display: { type: 'oled', oled_type: 6 } })
    expect(screen.getByText('Changed, was Region 1: Europe, Africa, the Middle East, northern Asia')).toBeInTheDocument()
    expect(screen.getByText('Default: Region 1: Europe, Africa, the Middle East, northern Asia')).toBeInTheDocument()
  })

  it('shows Not set for a number without words, and the default when left out', () => {
    show(MODEL, { display: { type: 'oled', oled_type: 4 } })
    const select = screen.getByRole('combobox')
    expect(select).toHaveDisplayValue('Not set')
    fireEvent.change(select, { target: { value: '' } })
    expect(editor.get().draft).toEqual({ display: { type: 'oled' } })
    expect(select).toHaveValue('3')
  })
})

// #569: help on demand. Words of other fields stand in.
const TIPPED: FieldSpec = {
  path: 'ysf.inactivity_timeout_min',
  label: 'settings.modes.inactivity',
  help: 'settings.modes.suffixHelp',
  tip: 'settings.station.dmrIdTip',
}
const HELP_TEXT = 'RPT or ND, as your reflector expects.'
const TIP_TEXT = "Your 7-digit ID from RadioID.net (6 digits for a repeater). Each network in Network logins adds this hotspot's suffix to it."

describe('a field with a tip', () => {
  afterEach(() => displayPref.set({ ...DISPLAY_DEFAULTS }))

  it('shows the (i) on the label line with Help text: Brief, the text only when opened', () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'brief' })
    show(TIPPED, { ysf: { inactivity_timeout_min: 3 } })
    const button = screen.getByRole('button', { name: 'About Unlink after' })
    expect(button.closest('.cfg-label-row')).toContainElement(screen.getByText('Unlink after', { selector: 'label' }))
    expect(screen.queryByText(TIP_TEXT)).not.toBeInTheDocument()
    expect(screen.getByText(HELP_TEXT)).toBeInTheDocument()
    fireEvent.click(button)
    expect(screen.getByText(TIP_TEXT)).toBeInTheDocument()
    // Tab order: the (i), the field, then Undo / Reset (UI criterion 15).
    const input = screen.getByRole('textbox', { name: 'Unlink after' })
    const reset = screen.getByRole('button', { name: /Reset to default/ })
    expect(button.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(input.compareDocumentPosition(reset) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows the text under the field and no (i) with Help text: Detailed', () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    show(TIPPED, { ysf: { inactivity_timeout_min: 3 } })
    expect(screen.queryByRole('button', { name: /^About / })).not.toBeInTheDocument()
    const input = screen.getByRole('textbox', { name: 'Unlink after' })
    expect(input).toHaveAccessibleDescription(expect.stringContaining(TIP_TEXT))
    expect(input).toHaveAccessibleDescription(expect.stringContaining(HELP_TEXT))
  })

  it('puts a switch\'s (i) beside its label', () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'brief' })
    show({ path: 'ysf.revert', label: 'settings.modes.revert', tip: 'settings.station.dmrIdTip' }, {})
    expect(screen.getByRole('button', { name: 'About Link the startup reflector again after that' })).toBeInTheDocument()
    expect(screen.getByRole('switch')).toBeInTheDocument()
  })
})

describe('a section with a tip', () => {
  afterEach(() => displayPref.set({ ...DISPLAY_DEFAULTS }))
  const frame = () => (
    <SectionFrame title="settings.modes.ysfTitle" tip="settings.station.dmrIdTip">
      <p>fields</p>
    </SectionFrame>
  )
  const TEXT = TIP_TEXT

  it('has the (i) beside its heading with Brief', () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'brief' })
    render(frame())
    expect(screen.getByRole('region', { name: 'System Fusion (YSF)' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'About System Fusion (YSF)' }))
    expect(screen.getByText(TEXT)).toBeInTheDocument()
  })

  it('shows the text under the heading with Detailed', () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    render(frame())
    expect(screen.queryByRole('button', { name: /^About / })).not.toBeInTheDocument()
    expect(screen.getByText(TEXT)).toBeInTheDocument()
  })
})

describe('a section without a title (#570)', () => {
  afterEach(() => displayPref.set({ ...DISPLAY_DEFAULTS }))

  it('still says its intro and its disclosure, before the fields', () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'brief' })
    render(
      <SectionFrame intro="gps.settings.intro" details={{ summary: 'settings.radio.calibrationHow', paragraphs: ['settings.radio.calibrationExact'] }}>
        <p>fields</p>
      </SectionFrame>,
    )
    const intro = screen.getByText("Position and time from a gpsd server. The hotspot's clock is checked, never set.")
    const how = screen.getByText('How to calibrate').closest('details')!
    expect(how).not.toHaveAttribute('open')
    expect(intro.compareDocumentPosition(how) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(how.compareDocumentPosition(screen.getByText('fields')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('region')).not.toBeInTheDocument()
  })
})

describe('a variant switch', () => {
  it('keeps a per-variant setting only for its own variant, and starts a missing table on its default', () => {
    show(TYPE, {})
    const select = screen.getByRole('combobox')
    expect(select).toHaveValue('none')
    expect(screen.queryByText(/^Default:/)).not.toBeInTheDocument()
    fireEvent.change(select, { target: { value: 'oled' } })
    editor.set({ ...editor.get(), draft: { display: { ...(editor.get().draft.display as Doc), brightness: 200 } } })
    fireEvent.change(select, { target: { value: 'nextion' } })
    expect(editor.get().draft.display).toMatchObject({ type: 'nextion', brightness: 50 })
  })
})
