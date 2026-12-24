// Dashboard edit mode: where the keyboard focus goes after Hide X (#480) and
// Show X (#296 part B). The journeys through the real dashboard are in
// pages/Dashboard.test.tsx.
import { afterEach, describe, expect, it } from 'vitest'
import { focusAfterHide, focusAfterShow, focusFirst } from './editFocus.ts'

afterEach(() => {
  document.body.innerHTML = ''
})

/** A dashboard: the toolbar (Show chips, Done) and the cards' Hide buttons,
 * `inert` on the cards of a page that isn't shown. */
function draw(cards: { id: string; inert?: boolean }[], chips: string[], done = true) {
  const root = document.createElement('div')
  root.innerHTML = [
    ...chips.map((c) => `<button data-show="${c}">Show ${c}</button>`),
    done ? '<button data-done>Done</button>' : '',
    ...cards.map((c) => `<div data-card="${c.id}"${c.inert ? ' inert' : ''}><button data-hide="${c.id}">Hide ${c.id}</button></div>`),
  ].join('')
  document.body.append(root)
  return root
}

const button = (root: HTMLElement, selector: string) => root.querySelector<HTMLElement>(selector)

describe('focusAfterHide', () => {
  const order = ['now', 'activity', 'radio'] as const

  it('goes to the next card’s Hide button', () => {
    const root = draw([{ id: 'now' }, { id: 'radio' }], ['activity'])
    expect(focusAfterHide(root, 'activity', order)).toBe(button(root, '[data-hide="radio"]'))
    expect(document.activeElement).toBe(button(root, '[data-hide="radio"]'))
  })

  it('goes to the previous card’s when there is no next card, or it is on a page not shown', () => {
    let root = draw([{ id: 'now' }, { id: 'activity' }], ['radio'])
    expect(focusAfterHide(root, 'radio', order)).toBe(button(root, '[data-hide="activity"]'))
    document.body.innerHTML = ''
    root = draw([{ id: 'now' }, { id: 'radio', inert: true }], ['activity'])
    expect(focusAfterHide(root, 'activity', order)).toBe(button(root, '[data-hide="now"]'))
  })

  it('goes to the new Show chip with no card around it to go to', () => {
    const root = draw([{ id: 'radio', inert: true }], ['now', 'activity'])
    expect(focusAfterHide(root, 'activity', order)).toBe(button(root, '[data-show="activity"]'))
  })

  it('goes to Done when nothing else is there', () => {
    const root = draw([], ['now'])
    expect(focusAfterHide(root, 'activity', order)).toBe(button(root, '[data-done]'))
    expect(document.activeElement).toBe(button(root, '[data-done]'))
  })

  it('does nothing without a scope or anything to focus', () => {
    expect(focusAfterHide(null, 'activity', order)).toBeNull()
    const root = draw([], [], false)
    expect(focusAfterHide(root, 'activity', order)).toBeNull()
  })
})

describe('focusAfterShow', () => {
  it('goes to the next chip, else the one before it', () => {
    const root = draw([{ id: 'now' }], ['activity', 'radio'])
    expect(focusAfterShow(root, 'now', ['radio', 'activity'])).toBe(button(root, '[data-show="radio"]'))
    expect(focusAfterShow(root, 'now', ['activity'])).toBe(button(root, '[data-show="activity"]'))
  })

  it('goes to the shown card’s Hide button by its data attribute, whatever its label says', () => {
    const root = draw([{ id: 'radio' }], [])
    button(root, '[data-hide="radio"]')!.setAttribute('aria-label', 'Radio ausblenden')
    expect(focusAfterShow(root, 'radio', [])).toBe(button(root, '[data-hide="radio"]'))
  })

  it('goes to Done when the shown card is on a page not shown', () => {
    const root = draw([{ id: 'radio', inert: true }], [])
    expect(focusAfterShow(root, 'radio', [])).toBe(button(root, '[data-done]'))
    expect(focusAfterShow(null, 'radio', [])).toBeNull()
  })
})

describe('focusFirst', () => {
  it('skips what can’t take the focus', () => {
    const root = draw([{ id: 'now' }], [])
    const disabled = document.createElement('button')
    disabled.disabled = true
    root.append(disabled)
    expect(focusFirst([disabled, button(root, '[data-hide="now"]')])).toBe(button(root, '[data-hide="now"]'))
  })
})
