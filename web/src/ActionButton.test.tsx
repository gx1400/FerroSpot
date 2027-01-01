// The button whose action takes a while (#872): it keeps the keyboard focus
// while busy, does nothing then, and hands the focus on when it goes.
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import ActionButton from './ActionButton.tsx'

it('keeps the focus while busy, and neither acts nor sends its form', () => {
  const onClick = vi.fn()
  const onSubmit = vi.fn((e: { preventDefault(): void }) => e.preventDefault())
  const ui = (busy: boolean) => (
    <form onSubmit={onSubmit}>
      <ActionButton type="submit" busy={busy} onClick={onClick}>
        Go
      </ActionButton>
    </form>
  )
  const { rerender } = render(ui(false))
  const button = screen.getByRole('button', { name: 'Go' })
  expect(button).not.toHaveAttribute('aria-disabled')
  button.focus()
  fireEvent.click(button)
  expect(onClick).toHaveBeenCalledTimes(1)
  expect(onSubmit).toHaveBeenCalledTimes(1)
  rerender(ui(true))
  expect(button).toHaveAttribute('aria-disabled', 'true')
  expect(button).toBeEnabled()
  expect(button).toHaveFocus()
  fireEvent.click(button)
  expect(onClick).toHaveBeenCalledTimes(1)
  expect(onSubmit).toHaveBeenCalledTimes(1)
})

it.each([true, false])('hands the focus on when it goes, only if it had it (%s)', (had) => {
  const ui = (shown: boolean) => (
    <>
      <input aria-label="Next" />
      {shown && (
        <ActionButton busy={false} onGone={() => screen.getByLabelText('Next').focus()}>
          Go
        </ActionButton>
      )}
    </>
  )
  const { rerender } = render(ui(true))
  if (had) screen.getByRole('button', { name: 'Go' }).focus()
  rerender(ui(false))
  expect(document.activeElement).toBe(had ? screen.getByLabelText('Next') : document.body)
})
