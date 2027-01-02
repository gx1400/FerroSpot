// The module choice (#844 part B, UI criteria lines 5–11 and 14–17): how a
// reflector's modules are offered at 0, 1, 8 and 9 modules, encrypted ones
// left out, names, *Other module* on URF entries only, and the warning.
import { fireEvent, render, screen } from '@testing-library/react'
import { createRef, useState } from 'react'
import { describe, expect, it } from 'vitest'
import ModuleChoice, { type ModuleChoiceHandle } from './ModuleChoice.tsx'
import { moduleProblem, offerFor, preselect, shortName, type ModuleEntry } from './modules.ts'

const LETTERS = 'ABCDEFGHIJ'
const entry = (count: number, over: Partial<ModuleEntry> = {}): ModuleEntry => ({
  modules: [...LETTERS.slice(0, count)].map((letter, i) => ({ letter, name: i === 0 ? 'Main' : '' })),
  encrypted: [],
  type: 'm17',
  ...over,
})

/** The choice with its value kept, as a panel keeps it. */
function Choice({ start = '', ...props }: { start?: string; entry: ModuleEntry | undefined; own?: boolean; error?: string; disabled?: boolean; reflector?: string }) {
  const [value, setValue] = useState(start)
  return (
    <>
      <ModuleChoice id="m" reflector={props.reflector ?? 'M17-SEC'} value={value} onChange={setValue} {...props} />
      <output data-testid="value">{value}</output>
    </>
  )
}
const value = () => screen.getByTestId('value').textContent
const field = () => screen.getByLabelText('Module (A–Z)')

describe('the rules', () => {
  it('offers the field, segments, a select, or nothing usable', () => {
    expect(offerFor(undefined)).toBe('field')
    expect(offerFor(entry(0))).toBe('field')
    expect(offerFor(entry(3), true)).toBe('field')
    expect(offerFor(entry(0, { encrypted: ['E'] }))).toBe('encrypted')
    expect(offerFor(entry(1))).toBe('segments')
    expect(offerFor(entry(8))).toBe('segments')
    expect(offerFor(entry(9))).toBe('select')
    // Encrypted ones don't count towards the eight.
    expect(offerFor(entry(8, { encrypted: ['X', 'Y'] }))).toBe('segments')
  })

  it('says what stops a link, and lets any letter through on a URF', () => {
    expect(moduleProblem(entry(0, { encrypted: ['E'] }), false, 'E')).toBe('encrypted')
    expect(moduleProblem(entry(2), false, '')).toBe('choose')
    expect(moduleProblem(entry(2), false, 'Q')).toBe('notListed')
    expect(moduleProblem(entry(2), false, 'B')).toBeUndefined()
    expect(moduleProblem(entry(2, { type: 'urf' }), false, 'Q')).toBeUndefined()
    expect(moduleProblem(entry(2, { type: 'urf' }), false, '')).toBe('choose')
    // In the one-letter field (Other module), nothing typed is the field's mistake.
    expect(moduleProblem(entry(2, { type: 'urf' }), false, '', true)).toBe('badModule')
    expect(moduleProblem(entry(2, { type: 'urf' }), false, 'Q', true)).toBeUndefined()
    // One the list has as encrypted says so, rather than "not listed".
    expect(moduleProblem(entry(2, { encrypted: ['E'] }), false, 'E')).toBe('encryptedModule')
    expect(moduleProblem(entry(2, { encrypted: ['E'] }), false, 'F')).toBe('notListed')
    expect(moduleProblem(entry(0), false, '')).toBe('badModule')
    expect(moduleProblem(entry(2), true, 'Q')).toBeUndefined()
    expect(moduleProblem(undefined, false, '7')).toBe('badModule')
  })

  it('preselects typed, then remembered (skipping one no longer listed), then the only one, else none', () => {
    const two = entry(3)
    expect(preselect(two, false, 'Z', ['B'])).toBe('Z')
    expect(preselect(two, false, undefined, [undefined, 'C', 'B'])).toBe('C')
    expect(preselect(two, false, undefined, ['Q', 'B'])).toBe('B')
    expect(preselect(two, false, undefined, ['Q'])).toBe('')
    expect(preselect(entry(1), false, undefined, ['Q'])).toBe('A')
    expect(preselect(entry(1), true, undefined, [])).toBe('')
    // The field takes any remembered letter: nothing to check it against.
    expect(preselect(entry(0), false, undefined, ['Q'])).toBe('Q')
    expect(preselect(entry(0, { encrypted: ['E'] }), false, undefined, ['E'])).toBe('')
  })

  it('cuts a name over 24 characters with an ellipsis', () => {
    expect(shortName('Tri-State')).toBe('Tri-State')
    expect(shortName('x'.repeat(24))).toBe('x'.repeat(24))
    expect(shortName('Very long module name over 24')).toBe('Very long module name ov…')
  })
})

describe('the choice', () => {
  it('shows the one-letter field, upper case, when nothing is listed, with no warning while empty', () => {
    render(<Choice entry={entry(0)} />)
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(screen.queryByRole('group')).toBeNull()
    expect(field()).toHaveAttribute('maxlength', '1')
    expect(screen.queryByTestId('link-warning-m17-module')).toBeNull()
    fireEvent.change(field(), { target: { value: 'k' } })
    expect(value()).toBe('K')
    // Downloaded, and K isn't listed: the warning, icon and words, tied to the field.
    const warn = screen.getByTestId('link-warning-m17-module')
    expect(warn).toHaveTextContent("M17-SEC doesn't list module K. If it doesn't have one, the link fails and M17 stays unlinked.")
    expect(warn.querySelector('svg')).not.toBeNull()
    expect(field()).toHaveAccessibleDescription(warn.textContent!)
    expect(screen.queryByRole('button', { name: 'Other module' })).toBeNull()
  })

  it('gives your own entries, or one the list lacks, the field with no warning', () => {
    for (const props of [{ entry: entry(2), own: true }, { entry: undefined }]) {
      const { unmount } = render(<Choice start="Q" {...props} />)
      expect(field()).toHaveValue('Q')
      expect(screen.queryByTestId('link-warning-m17-module')).toBeNull()
      unmount()
    }
  })

  it('checks a single module already, as a one-option group', () => {
    render(<Choice entry={entry(1)} start="A" />)
    const group = screen.getByRole('group', { name: 'Module of M17-SEC' })
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(1)
    expect(radios[0]).toBeChecked()
    expect(radios[0]).toHaveAccessibleName('A, Main')
    expect(group).toContainElement(radios[0]!)
  })

  it('shows up to 8 as native radios, wrapping segments, letter in mono and name quiet', () => {
    render(<Choice entry={entry(8, { encrypted: ['X'] })} />)
    const radios = screen.getAllByRole('radio')
    expect(radios.map((r) => (r as HTMLInputElement).value).join('')).toBe('ABCDEFGH')
    expect(radios.every((r) => r.getAttribute('name') === 'm-radios')).toBe(true)
    expect(radios.some((r) => (r as HTMLInputElement).checked)).toBe(false)
    expect(screen.queryByRole('radio', { name: 'X' })).toBeNull()
    // A letter alone when the list names none; never an invented name.
    expect(screen.getByRole('radio', { name: 'B' })).toBeInTheDocument()
    const a = screen.getByRole('radio', { name: 'A, Main' }).closest('label')!
    expect(a.querySelector('.module-segment-letter')).toHaveClass('mono')
    expect(a.querySelector('bdi.module-segment-name')).toHaveAttribute('translate', 'no')
    fireEvent.click(screen.getByRole('radio', { name: 'C' }))
    expect(value()).toBe('C')
    expect(screen.getByRole('radio', { name: 'C' })).toBeChecked()
    // Not colour alone: the checked one carries a check mark.
    expect(screen.getByRole('radio', { name: 'C' }).closest('label')!.querySelector('svg')).not.toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('cuts a long name on screen and keeps it whole in the accessible name', () => {
    const long = 'The Very Long Regional Net Name'
    render(<Choice entry={{ modules: [{ letter: 'K', name: long }], encrypted: [], type: 'm17' }} />)
    const radio = screen.getByRole('radio', { name: `K, ${long}` })
    expect(radio.closest('label')).toHaveTextContent(`K${shortName(long)}`)
  })

  it('makes 9 or more a native select, Choose a module first, letter · name options', () => {
    render(<Choice entry={entry(9)} />)
    const select = screen.getByRole('combobox', { name: 'Module of M17-SEC' })
    // An option can't mix faces, so the select isn't mono (line 5's mono is the letter's).
    expect(select).not.toHaveClass('mono')
    const options = [...select.querySelectorAll('option')]
    expect(options[0]).toHaveTextContent('Choose a module')
    expect(options[0]).toHaveValue('')
    expect(options[1]).toHaveTextContent('A · Main')
    expect(options[1]).toHaveAttribute('aria-label', 'A, Main')
    expect(options[2]).toHaveTextContent(/^B$/)
    expect(options).toHaveLength(10)
    fireEvent.change(select, { target: { value: 'D' } })
    expect(value()).toBe('D')
    // Chosen: the placeholder goes.
    expect(select.querySelector('option[value=""]')).toBeNull()
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByText('Other module…')).toBeNull()
  })

  it('says a reflector with only encrypted modules offers none the hotspot can use', () => {
    render(<Choice entry={entry(0, { encrypted: ['A', 'B'] })} reflector="M17-ENC" />)
    expect(screen.getByText(/lists only encrypted modules/)).toHaveTextContent("M17-ENC lists only encrypted modules, which the hotspot can't use.")
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('ties an error to the group, and disables everything when asked', () => {
    const { rerender } = render(<Choice entry={entry(2)} error="Choose a module." />)
    expect(screen.getByRole('group', { name: 'Module of M17-SEC' })).toHaveAccessibleDescription('Choose a module.')
    rerender(<Choice entry={entry(2)} disabled />)
    for (const r of screen.getAllByRole('radio')) expect(r).toBeDisabled()
  })
})

describe('a list that changes under the user (review of #967)', () => {
  it('keeps focus in the choice when what it offers changes, and only then', () => {
    const view = (e: ModuleEntry | undefined) => (
      <>
        <button type="button">Elsewhere</button>
        <Choice entry={e} start="A" />
      </>
    )
    const { rerender } = render(view(undefined))
    field().focus()
    // The list loads: the field it was in gives way to the choice.
    rerender(view(entry(1)))
    expect(screen.getByRole('radio', { name: 'A, Main' })).toHaveFocus()
    // Focus elsewhere isn't moved.
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
    elsewhere.focus()
    rerender(view(entry(2)))
    expect(elsewhere).toHaveFocus()
  })

  it('says whether the one-letter field is shown', () => {
    const handle = createRef<ModuleChoiceHandle>()
    const { rerender } = render(<ModuleChoice ref={handle} id="m" reflector="M17-SEC" entry={entry(2)} value="" onChange={() => undefined} />)
    expect(handle.current?.typing()).toBe(false)
    rerender(<ModuleChoice ref={handle} id="m" reflector="M17-SEC" entry={entry(0)} value="" onChange={() => undefined} />)
    expect(handle.current?.typing()).toBe(true)
  })
})

describe('Other module and the URF label (lines 15–17)', () => {
  const urf = (count = 2) => entry(count, { type: 'urf' })

  it('offers Other module on a URF only, which swaps to the field with focus, and Esc brings the choice back', () => {
    const { unmount } = render(<Choice entry={entry(2)} />)
    expect(screen.queryByRole('button', { name: 'Other module' })).toBeNull()
    unmount()
    render(<Choice entry={urf()} reflector="URF018" />)
    // The (i) after the legend, which stays the group's name.
    expect(screen.getByRole('group', { name: 'Module of URF018' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'About URF, multi-mode' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Other module' }))
    expect(field()).toHaveFocus()
    expect(screen.queryByRole('radio')).toBeNull()
    // Escape with something typed keeps the field.
    fireEvent.change(field(), { target: { value: 'q' } })
    expect(screen.getByTestId('link-warning-m17-module')).toHaveTextContent("URF018 doesn't list module Q.")
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(field()).toBeInTheDocument()
    fireEvent.change(field(), { target: { value: '' } })
    expect(screen.queryByTestId('link-warning-m17-module')).toBeNull()
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(screen.queryByLabelText('Module (A–Z)')).toBeNull()
    expect(screen.getAllByRole('radio')[0]).toHaveFocus()
  })

  it('opens Other module empty, though a listed one was checked, so Esc goes straight back', () => {
    render(<Choice entry={urf()} reflector="URF018" start="A" />)
    expect(screen.getByRole('radio', { name: 'A, Main' })).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Other module' }))
    expect(field()).toHaveValue('')
    expect(value()).toBe('')
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(screen.queryByLabelText('Module (A–Z)')).toBeNull()
    expect(screen.getAllByRole('radio')[0]).toHaveFocus()
  })

  it('brings the choice back when a listed module is typed in the field', () => {
    render(<Choice entry={urf()} reflector="URF018" />)
    fireEvent.click(screen.getByRole('button', { name: 'Other module' }))
    fireEvent.change(field(), { target: { value: 'b' } })
    expect(screen.getByRole('radio', { name: 'B' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'B' })).toHaveFocus()
  })

  it('opens on the field when the module typed with the name is not listed', () => {
    render(<Choice entry={urf()} reflector="URF018" start="Q" />)
    expect(field()).toHaveValue('Q')
    expect(screen.getByTestId('link-warning-m17-module')).toBeInTheDocument()
  })

  it("puts Other module… last in a URF's select", () => {
    render(<Choice entry={urf(9)} reflector="URF018" />)
    const select = screen.getByRole('combobox', { name: 'Module of URF018' })
    expect(select.querySelector('option:last-child')).toHaveTextContent('Other module…')
    fireEvent.change(select, { target: { value: '-other' } })
    expect(field()).toHaveFocus()
    expect(value()).toBe('')
  })

  it('starts a new reflector with its choice, not the field', () => {
    const { rerender } = render(<ModuleChoice id="m" reflector="URF018" entry={urf()} value="Q" onChange={() => undefined} />)
    expect(field()).toBeInTheDocument()
    rerender(<ModuleChoice id="m" reflector="URF019" entry={urf()} value="" onChange={() => undefined} />)
    expect(screen.getAllByRole('radio')).toHaveLength(2)
  })
})
