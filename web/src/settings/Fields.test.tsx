// The generic drop-down for a number picked by name (`control: 'choice'`)
// and a variant switch that keeps a setting per variant (`perVariant`),
// for Settings → Screen (#348), drawn from the real schema.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import schemaJson from '../fixtures/config-schema.json'
import { DISPLAY_DEFAULTS, displayPref } from '../prefs/display.ts'
import { Field, SectionFrame } from './Fields.tsx'
import { PLACEHOLDER } from './model.ts'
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

// #508: what every write-only secret does. The words of other fields stand
// in for a page's own *Show* ("Modem type") and *Remove* ("Removed").
describe('a write-only secret', () => {
  afterEach(() => displayPref.set({ ...DISPLAY_DEFAULTS }))

  const PASSWORD: FieldSpec = { path: 'mqtt.password', label: 'settings.mqtt.password' }
  const REMOVABLE: FieldSpec = {
    ...PASSWORD,
    tip: 'settings.station.dmrIdTip',
    mono: true,
    secret: { show: 'settings.radio.modem', remove: 'settings.review.secretRemoved' },
  }
  /** An obviously made-up secret. */
  const TYPED = 'fake-secret-for-tests-only'
  const stored = (): Doc => ({ mqtt: { mode: 'external', host: 'broker', password: PLACEHOLDER } })
  const draft = (d: Doc) => act(() => editor.set({ ...editor.get(), draft: d }))

  it('keeps what is typed in the box only, never in the markup', () => {
    show(PASSWORD, { mqtt: { mode: 'external', host: 'broker' } })
    const box = screen.getByLabelText('Password')
    expect(box).toHaveAccessibleDescription(/^Not set/)
    fireEvent.change(box, { target: { value: TYPED } })
    expect(editor.get().draft).toEqual({ mqtt: { mode: 'external', host: 'broker', password: TYPED } })
    expect(box).toHaveAccessibleDescription(/^New, saved when you apply/)
    expect(box).toHaveValue(TYPED)
    expect(box).not.toHaveAttribute('value')
    expect(document.body.innerHTML).not.toContain(TYPED)
    // Shown as text, it is still only in the box.
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(box).toHaveAttribute('type', 'text')
    expect(box).not.toHaveAttribute('value')
    expect(document.body.innerHTML).not.toContain(TYPED)
    // The box follows the draft: a discard empties it, an undo fills it.
    draft({ mqtt: { mode: 'external', host: 'broker' } })
    expect(box).toHaveValue('')
    draft({ mqtt: { mode: 'external', host: 'broker', password: TYPED } })
    expect(box).toHaveValue(TYPED)
    expect(document.body.innerHTML).not.toContain(TYPED)
  })

  it('offers no Remove unless its page names one; a secret left out is then an empty box', () => {
    show(PASSWORD, stored())
    expect(screen.getByText('Saved (hidden)')).toBeInTheDocument()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Change'])
    expect(screen.getByRole('button', { name: 'Change' })).toHaveAccessibleDescription('Password')
    draft({ mqtt: { mode: 'external', host: 'broker' } })
    expect(screen.queryByText('Removed when you apply')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription(/^Not set/)
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('removes with Remove, says so, and moves focus to the button that replaces the one pressed', () => {
    show(REMOVABLE, stored())
    const field = document.querySelector<HTMLElement>('[data-path="mqtt.password"]')!
    const names = () => within(field).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)
    // The (i), then Change, then the quieter Remove; both read with the field's name.
    expect(names()).toEqual(['About Password', 'Change', 'Removed'])
    expect(screen.getByRole('button', { name: 'Change' })).toHaveAccessibleDescription('Password')
    const remove = screen.getByRole('button', { name: 'Removed' })
    expect(remove).toHaveAccessibleDescription('Password')
    expect(remove).toHaveClass('ghost')
    fireEvent.click(remove)
    expect(editor.get().draft).toEqual({ mqtt: { mode: 'external', host: 'broker' } })
    expect(within(field).getByText('Removed when you apply')).toBeInTheDocument()
    expect(names()).toEqual(['About Password', 'Keep the saved one'])
    expect(screen.getByRole('button', { name: 'Keep the saved one' })).toHaveFocus()
    // Keep: the placeholder is back, and so is Change, with focus.
    fireEvent.click(screen.getByRole('button', { name: 'Keep the saved one' }))
    expect(editor.get().draft).toEqual(stored())
    expect(within(field).getByText('Saved (hidden)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Change' })).toHaveFocus()
  })

  it('changes in a box with the page’s own words, and Keep goes back to Change', () => {
    show(REMOVABLE, stored())
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    const box = screen.getByLabelText('Password')
    expect(box).toHaveFocus()
    expect(box).toHaveAccessibleDescription(/^Type the new one/)
    expect(box).toHaveClass('mono')
    expect(box).toHaveAttribute('translate', 'no')
    expect(screen.getByRole('button', { name: 'About Password' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Modem type' })).toHaveAttribute('aria-pressed', 'false')
    fireEvent.change(box, { target: { value: TYPED } })
    expect(editor.get().draft).toEqual({ mqtt: { mode: 'external', host: 'broker', password: TYPED } })
    // Emptied again, the saved one stays.
    fireEvent.change(box, { target: { value: '' } })
    expect(editor.get().draft).toEqual(stored())
    fireEvent.change(box, { target: { value: TYPED } })
    fireEvent.click(screen.getByRole('button', { name: 'Keep the saved one' }))
    expect(editor.get().draft).toEqual(stored())
    expect(screen.getByRole('button', { name: 'Change' })).toHaveFocus()
    expect(document.body.innerHTML).not.toContain(TYPED)
  })

  it('ends a change when an apply lands: the saved one, hidden', () => {
    show(REMOVABLE, stored())
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: TYPED } })
    // What the store does once the hotspot has taken it.
    act(() => editor.set({ ...editor.get(), saved: stored(), draft: stored() }))
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument()
    expect(screen.getByText('Saved (hidden)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Change' })).toBeInTheDocument()
  })

  it('shows its tip under the field with Help text: Detailed', () => {
    displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' })
    show(REMOVABLE, stored())
    expect(screen.queryByRole('button', { name: /^About / })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Change' })).toHaveAccessibleDescription(`Password ${TIP_TEXT}`)
  })
})
