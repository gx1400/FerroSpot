// Dashboard edit mode (docs/ux.md, "Dashboard"): a button that goes away with
// what it did (*Hide X* takes its card with it) hands its keyboard focus on, so
// it never drops to the page (WCAG 2.4.3, decision 54).
import type { CardId } from './layout.ts'

/** Focuses the first of `targets` that is drawn, isn't on a phone page that
 * isn't shown (`inert`) and takes the focus. Returns it, else null. */
export function focusFirst(targets: readonly (HTMLElement | null | undefined)[]): HTMLElement | null {
  for (const el of targets) {
    if (!el || el.closest('[inert]')) continue
    el.focus()
    if (document.activeElement === el) return el
  }
  return null
}

/** Where the focus goes after *Hide X*: the *Hide* button of the card after X
 * in `order` (the order before hiding), else of the card before it, else X's
 * new *Show X* chip, else *Done*. `scope` holds the toolbar and the cards. */
export function focusAfterHide(scope: ParentNode | null | undefined, card: CardId, order: readonly CardId[]): HTMLElement | null {
  const i = order.indexOf(card)
  const at = (selector: string) => scope?.querySelector<HTMLElement>(selector)
  const near = [order[i + 1], order[i - 1]].filter((c) => c !== undefined)
  return focusFirst([...near.map((c) => at(`[data-hide="${c}"]`)), at(`[data-show="${card}"]`), at('[data-done]')])
}

/** Where the focus goes after *Show X* in Add card: the next chip, else the
 * one before it (`chips`, in that order), else X's *Hide* button (skipped on a
 * phone page that isn't shown), else *Done*. Selected by data attribute, not
 * by label, so a translated label still matches. */
export function focusAfterShow(scope: ParentNode | null | undefined, card: CardId, chips: readonly CardId[]): HTMLElement | null {
  const at = (selector: string) => scope?.querySelector<HTMLElement>(selector)
  return focusFirst([...chips.map((c) => at(`[data-show="${c}"]`)), at(`[data-hide="${card}"]`), at('[data-done]')])
}
