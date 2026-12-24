// The visible-space call field and its Copy button (#637 lines 1–6).
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CallField from './CallField.tsx'

const execCommand = document.execCommand
const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

afterEach(() => {
  vi.unstubAllGlobals()
  document.execCommand = execCommand
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
  else delete (navigator as { clipboard?: unknown }).clipboard
})

describe('CallField', () => {
  it('draws 8 cells with dots over real spaces and reads the spelled line', () => {
    render(
      <dl>
        <dt>RPT1 (repeater)</dt>
        <dd data-testid="dd">
          <CallField value="NZ0P   B" />
        </dd>
      </dl>,
    )
    const cells = screen.getByTestId('call-field')
    // A hand copy gets real spaces; the dots are CSS on the space cells.
    expect(cells.textContent).toBe('NZ0P   B')
    expect(cells.querySelectorAll('.call-space')).toHaveLength(3)
    expect(cells).toHaveAttribute('aria-hidden', 'true')
    expect(cells).toHaveAttribute('translate', 'no')
    expect(cells).toHaveAttribute('dir', 'ltr')
    expect(screen.getByTestId('dd')).toHaveTextContent('NZ0P + 3 spaces + B')
    // No Copy unless asked for.
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('spells a 7-character call as call + letter when the 8th is the letter (#637 line 3)', () => {
    render(
      <dl>
        <dt>RPT1 (repeater)</dt>
        <dd data-testid="rpt1">
          <CallField value="KD0ABCDB" copy="RPT1" letter />
        </dd>
        <dt>Your radio sent</dt>
        <dd data-testid="sent">
          <CallField value="NZ0P  B " />
        </dd>
      </dl>,
    )
    expect(screen.getByTestId('rpt1')).toHaveTextContent(/^KD0ABCDBCopy RPT1KD0ABCD \+ B$/)
    expect(screen.getByTestId('rpt1').querySelector('.call-spelled')).toHaveTextContent(/^KD0ABCD \+ B$/)
    // A value as received keeps its plain runs.
    expect(screen.getByTestId('sent').querySelector('.call-spelled')).toHaveTextContent(
      /^NZ0P \+ 2 spaces \+ B \+ 1 space$/,
    )
  })

  it('copies the 8 characters with real spaces, and says when the browser refuses', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('isSecureContext', true)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<CallField value="NZ0P   G" copy="RPT2" />)
    const copy = screen.getByRole('button', { name: 'Copy RPT2' })
    copy.focus()
    fireEvent.click(copy)
    expect(await screen.findByText('Copied.')).toHaveAttribute('role', 'status')
    expect(writeText).toHaveBeenCalledWith('NZ0P   G')
    expect(document.activeElement).toBe(copy)
    writeText.mockRejectedValueOnce(new Error('denied'))
    document.execCommand = vi.fn(() => false)
    fireEvent.click(copy)
    expect(await screen.findByText("The browser didn't allow copying. Type it in by hand.")).toBeInTheDocument()
  })
})
