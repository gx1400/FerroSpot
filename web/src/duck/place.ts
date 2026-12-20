// Where the duck may stand (docs/ux.md "Easter eggs"): only on empty space
// in the main area. A spot counts as empty when every sampled point of the
// duck's box hits only `<main>` and plain layout boxes inside it: no text,
// control, image, card (anything with a background, border or shadow) and
// nothing outside `<main>` on top (the status bar, the sidebar, a sheet).

/** The duck's box, in CSS pixels. */
export const DUCK_SIZE = 40
/** Kept clear around the box, so it never touches a card's edge. */
export const MARGIN = 8

export interface Spot {
  x: number
  y: number
}

export type HitTest = (x: number, y: number) => readonly Element[]
export type StyleOf = (el: Element) => Pick<CSSStyleDeclaration, 'backgroundColor' | 'backgroundImage' | 'borderWidth' | 'boxShadow'>

/** Elements that are content whatever they look like (text elements are
 * caught by their own text). */
const CONTENT = new Set(
  'A BUTTON INPUT SELECT TEXTAREA LABEL SUMMARY DETAILS IMG SVG CANVAS VIDEO IFRAME LI TABLE PRE NAV ASIDE HEADER FOOTER DIALOG'.split(' '),
)

// `tabpanel`: the phone dashboard's swipe pages (`.pager-page`) are tab
// panels that fill the page below their cards, so without it the duck
// never found room on a phone.
const LAYOUT_ROLES = new Set(['', 'none', 'presentation', 'region', 'main', 'tabpanel'])

/** Fully transparent: `transparent` or any `rgba(…, 0)`. */
const clear = (colour: string) => colour === '' || colour === 'transparent' || /,\s*0(\.0*)?\s*\)$/.test(colour)

const ownText = (el: Element) =>
  [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '')

/** A box that only lays things out and draws nothing of its own. */
export function layoutOnly(el: Element, style: StyleOf): boolean {
  if (CONTENT.has(el.tagName.toUpperCase())) return false
  if (!LAYOUT_ROLES.has(el.getAttribute('role') ?? '')) return false
  if (el.hasAttribute('tabindex') || el.hasAttribute('contenteditable') || ownText(el)) return false
  const s = style(el)
  return (
    clear(s.backgroundColor) &&
    (s.backgroundImage || 'none') === 'none' &&
    // `0px`, or one width per side: any digit but 0 is a border.
    !/[1-9]/.test(s.borderWidth) &&
    (s.boxShadow || 'none') === 'none'
  )
}

/** The stack at one point (topmost first) is empty main-area space. Elements
 * inside `ignore` (the duck itself) don't count. */
export function freeStack(stack: readonly Element[], main: Element, style: StyleOf, ignore?: Element | null) {
  for (const el of stack) {
    if (el === main) return true
    if (ignore?.contains(el)) continue
    if (!main.contains(el) || !layoutOnly(el, style)) return false
  }
  return false
}

/** Points this far apart cover the box, so even a short label between two
 * of them is hit. */
export const STEP = 8

/** Offsets from the box's corner that cover it and its margin, edges included. */
export function samples(size = DUCK_SIZE): number[] {
  const out: number[] = []
  for (let d = -MARGIN; d < size + MARGIN - 1; d += STEP) out.push(d)
  out.push(size + MARGIN - 1)
  return out
}

/** Every sampled point of the box at `spot`, with its margin, is empty. */
export function boxFree(spot: Spot, main: Element, hit: HitTest, style: StyleOf, ignore?: Element | null): boolean {
  const steps = samples()
  return steps.every((dx) => steps.every((dy) => freeStack(hit(spot.x + dx, spot.y + dy), main, style, ignore)))
}

export interface FindOptions {
  random: () => number
  hit: HitTest
  style: StyleOf
  viewport: { width: number; height: number }
  tries?: number
}

/** A random empty spot for the duck in `main`'s visible part, or null after
 * `tries` misses (the duck skips this visit). */
export function findSpot(main: Element, { random, hit, style, viewport, tries = 12 }: FindOptions): Spot | null {
  const r = main.getBoundingClientRect()
  const left = Math.max(r.left, 0) + MARGIN
  const top = Math.max(r.top, 0) + MARGIN
  const width = Math.min(r.right, viewport.width) - MARGIN - DUCK_SIZE - left
  const height = Math.min(r.bottom, viewport.height) - MARGIN - DUCK_SIZE - top
  if (width < 0 || height < 0) return null
  for (let i = 0; i < tries; i++) {
    const spot = { x: Math.round(left + random() * width), y: Math.round(top + random() * height) }
    if (boxFree(spot, main, hit, style)) return spot
  }
  return null
}
