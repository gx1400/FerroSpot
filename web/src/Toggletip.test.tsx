// The (i) toggletip (#569, UI criteria 2 to 6): every way it opens and
// closes. Enter and Space are the native button's own activation (a click
// event); e2e/settings-help.e2e.ts presses them in a real browser.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Toggletip, { HOVER_MS } from './Toggletip.tsx'

/** A pointer that can hover (a mouse), or not (a touch screen). */
function hoverable(yes: boolean) {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: yes && q === '(hover: hover)', media: q }))
}

function two() {
  render(
    <>
      <Toggletip label="Roaming beacons" text="Short idle transmissions." />
      <Toggletip label="Unlink after" text="Minutes without traffic." />
      <button type="button">Elsewhere</button>
    </>,
  )
  const [a, b] = screen.getAllByRole('button', { name: /^About / })
  return { a: a!, b: b!, other: screen.getByRole('button', { name: 'Elsewhere' }) }
}

const tip = (text: string) => screen.queryByText(text)
const isOpen = (b: HTMLElement) => b.getAttribute('aria-expanded') === 'true'

beforeEach(() => hoverable(true))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('the (i) toggletip', () => {
  it('is a native button named after its label that controls the tip, right after it', () => {
    const { a } = two()
    expect(a).toHaveAccessibleName('About Roaming beacons')
    expect(a.tagName).toBe('BUTTON')
    expect(a).toHaveAttribute('type', 'button')
    expect(a).toHaveAttribute('aria-expanded', 'false')
    const live = document.getElementById(a.getAttribute('aria-controls')!)!
    expect(live).toHaveAttribute('role', 'status')
    expect(a.nextElementSibling).toBe(live)
    expect(live).toBeEmptyDOMElement()
  })

  it('opens on a click or tap, the text in the live region, and closes on a second one', () => {
    hoverable(false)
    const { a } = two()
    fireEvent.pointerEnter(a.parentElement!, { pointerType: 'touch' })
    fireEvent.click(a)
    expect(isOpen(a)).toBe(true)
    expect(document.getElementById(a.getAttribute('aria-controls')!)).toHaveTextContent('Short idle transmissions.')
    fireEvent.click(a)
    expect(isOpen(a)).toBe(false)
    expect(tip('Short idle transmissions.')).not.toBeInTheDocument()
  })

  it('does not open on focus alone', () => {
    const { a } = two()
    act(() => a.focus())
    fireEvent.focus(a)
    expect(isOpen(a)).toBe(false)
  })

  it('closes on Esc and keeps focus on the (i)', () => {
    const { a } = two()
    act(() => a.focus())
    fireEvent.click(a)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(isOpen(a)).toBe(false)
    expect(a).toHaveFocus()
    // Other keys leave it open.
    fireEvent.click(a)
    fireEvent.keyDown(document, { key: 'a' })
    expect(isOpen(a)).toBe(true)
  })

  it('closes a hover-opened tip on Esc without taking focus from another field', () => {
    vi.useFakeTimers()
    const { a, other } = two()
    act(() => other.focus())
    fireEvent.pointerEnter(a.parentElement!, { pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(HOVER_MS))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(isOpen(a)).toBe(false)
    expect(other).toHaveFocus()
  })

  it('scrolls the tip into view when pressed open, not when hovered open', () => {
    vi.useFakeTimers()
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    const { a, b } = two()
    fireEvent.pointerEnter(b.parentElement!, { pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(HOVER_MS))
    expect(isOpen(b)).toBe(true)
    expect(scroll).not.toHaveBeenCalled()
    fireEvent.click(a)
    expect(scroll).toHaveBeenCalledOnce()
    expect(scroll.mock.contexts[0]).toBe(tip('Short idle transmissions.'))
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
    delete (Element.prototype as Partial<Element>).scrollIntoView
  })

  it('closes on a click outside, not on one inside the tip', () => {
    const { a } = two()
    fireEvent.click(a)
    fireEvent.pointerDown(tip('Short idle transmissions.')!)
    expect(isOpen(a)).toBe(true)
    fireEvent.pointerDown(document.body)
    expect(isOpen(a)).toBe(false)
  })

  it('closes when focus leaves the (i) and the tip', () => {
    const { a, other } = two()
    fireEvent.click(a)
    fireEvent.focusOut(a, { relatedTarget: tip('Short idle transmissions.') })
    expect(isOpen(a)).toBe(true)
    fireEvent.focusOut(a, { relatedTarget: other })
    expect(isOpen(a)).toBe(false)
  })

  it('opens after the pointer rests 300 ms where it can hover, and stays while pointed at', () => {
    vi.useFakeTimers()
    const { a } = two()
    const wrap = a.parentElement!
    fireEvent.pointerEnter(wrap, { pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(HOVER_MS - 1))
    expect(isOpen(a)).toBe(false)
    act(() => vi.advanceTimersByTime(1))
    expect(isOpen(a)).toBe(true)
    // Moving onto the tip stays inside: still open.
    fireEvent.pointerEnter(wrap, { pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(5000))
    expect(isOpen(a)).toBe(true)
    // Pressed while hovered open, it stays when the pointer leaves.
    fireEvent.click(a)
    fireEvent.pointerLeave(wrap, { pointerType: 'mouse' })
    expect(isOpen(a)).toBe(true)
  })

  it('closes a hover-opened tip when the pointer leaves, and a short rest opens nothing', () => {
    vi.useFakeTimers()
    const { a } = two()
    const wrap = a.parentElement!
    fireEvent.pointerEnter(wrap, { pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(HOVER_MS))
    fireEvent.pointerLeave(wrap, { pointerType: 'mouse' })
    expect(isOpen(a)).toBe(false)
    fireEvent.pointerEnter(wrap, { pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(HOVER_MS - 100))
    fireEvent.pointerLeave(wrap, { pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(1000))
    expect(isOpen(a)).toBe(false)
  })

  it('never opens on hover where the pointer cannot hover, or for a touch', () => {
    vi.useFakeTimers()
    const { a, b } = two()
    fireEvent.pointerEnter(b.parentElement!, { pointerType: 'touch' })
    hoverable(false)
    fireEvent.pointerEnter(a.parentElement!, { pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(1000))
    expect(isOpen(a)).toBe(false)
    expect(isOpen(b)).toBe(false)
  })

  it('is open one at a time', () => {
    const { a, b } = two()
    fireEvent.click(a)
    fireEvent.click(b)
    expect(isOpen(a)).toBe(false)
    expect(isOpen(b)).toBe(true)
    expect(tip('Short idle transmissions.')).not.toBeInTheDocument()
    expect(tip('Minutes without traffic.')).toBeInTheDocument()
    // Pressing the open one again closes it; then A opens alone.
    fireEvent.click(b)
    expect(isOpen(b)).toBe(false)
    fireEvent.click(a)
    expect(isOpen(a)).toBe(true)
  })

  it('is open one at a time after a hover-opened tip is pinned', () => {
    vi.useFakeTimers()
    const { a, b } = two()
    fireEvent.pointerEnter(a.parentElement!, { pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(HOVER_MS))
    fireEvent.click(a)
    fireEvent.pointerLeave(a.parentElement!, { pointerType: 'mouse' })
    expect(isOpen(a)).toBe(true)
    fireEvent.pointerEnter(b.parentElement!, { pointerType: 'mouse' })
    act(() => vi.advanceTimersByTime(HOVER_MS))
    expect(isOpen(b)).toBe(true)
    expect(isOpen(a)).toBe(false)
  })
})
