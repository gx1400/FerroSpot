// From pixels and keys to grid cells (#426). The caller measures; these only
// do the arithmetic. Pixel offsets are taken from the grid's inline start, so
// RTL needs no special case beyond `inlineOffset`.
import type { Limits } from './geometry.ts'

export interface Metrics {
  /** The grid's content width in px. */
  width: number
  cols: number
  /** Row height and gap in px (the CSS tokens). */
  rowHeight: number
  gap: number
}

/** Distance from one column's (row's) start to the next. */
export const pitch = (m: Metrics) => ({
  x: (m.width - m.gap * (m.cols - 1)) / m.cols + m.gap,
  y: m.rowHeight + m.gap,
})

/** A pointer's offset from the grid's inline start (the right edge in RTL). */
export const inlineOffset = (clientX: number, rect: { left: number; right: number }, rtl: boolean) =>
  rtl ? rect.right - clientX : clientX - rect.left

/** The cell a card's start corner snaps to, from its px offset. */
export function snapCell(dx: number, dy: number, m: Metrics): { x: number; y: number } {
  const p = pitch(m)
  return { x: Math.max(0, Math.round(dx / p.x)), y: Math.max(0, Math.round(dy / p.y)) }
}

/** The size in cells a px size snaps to (the gaps inside a card count). */
export function snapSize(widthPx: number, heightPx: number, m: Metrics): { w: number; h: number } {
  const p = pitch(m)
  return {
    w: Math.max(1, Math.round((widthPx + m.gap) / p.x)),
    h: Math.max(1, Math.round((heightPx + m.gap) / p.y)),
  }
}

/** Fit to content: the rows a measured content height needs, rounded up and
 * kept within the card's height limits. */
export function fitRows(contentPx: number, m: Pick<Metrics, 'rowHeight' | 'gap'>, limits: Limits): number {
  const rows = Math.ceil((contentPx + m.gap) / (m.rowHeight + m.gap))
  return Math.max(limits.minH, Math.min(rows, limits.maxH ?? Infinity))
}

export interface Delta {
  dx?: number
  dy?: number
  dw?: number
  dh?: number
}

/** What an arrow key does on a card's handle: on the move handle arrows move
 * and Shift+arrows resize, on the resize handle arrows resize. Left and Right
 * are visual, so in RTL (where `x` counts from the right) they flip.
 * `null` for any other key. */
export function keyDelta(key: string, shift: boolean, handle: 'move' | 'resize', rtl: boolean): Delta | null {
  const h = { ArrowLeft: -1, ArrowRight: 1 }[key]
  const v = { ArrowUp: -1, ArrowDown: 1 }[key]
  if (h === undefined && v === undefined) return null
  const resize = handle === 'resize' || shift
  if (h !== undefined) {
    const n = rtl ? -h : h
    return resize ? { dw: n } : { dx: n }
  }
  return resize ? { dh: v } : { dy: v }
}
