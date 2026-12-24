// Grid breakpoints (#426): the wide desktop grid has 12 columns (halves,
// thirds, quarters, sixths); the narrow desktop (900 px to about 1200 px)
// has 8 (halves and quarters), so the default layout's 6- and 3-wide cards
// scale to whole 4 and 2 columns. Each breakpoint has its own saved layout;
// until the narrow one is edited it is derived from the wide one.
import { below, compactUp, type Item, type Limits, readingOrder } from './geometry.ts'

export type Breakpoint = 'desktop' | 'desktopNarrow'

export const COLUMNS: Readonly<Record<Breakpoint, number>> = { desktop: 12, desktopNarrow: 8 }

/** Below this width (and at or above the desktop grid's own threshold) the
 * narrow layout is used. */
export const NARROW_BELOW = 1200

export const gridBreakpoint = (width: number): Breakpoint => (width < NARROW_BELOW ? 'desktopNarrow' : 'desktop')

/** A card's default size and limits, in the wide grid's cells. */
export interface GridSpec extends Limits {
  w: number
  h: number
}

/** A spec in another column count: widths scale (minimum rounded up, maximum
 * down, never below the minimum), heights stay. */
export function specIn(spec: GridSpec, cols: number, from = COLUMNS.desktop): GridSpec {
  const r = cols / from
  const minW = Math.min(cols, Math.ceil(spec.minW * r))
  const w = Math.min(cols, Math.max(minW, Math.round(spec.w * r)))
  const maxW = spec.maxW === undefined ? undefined : Math.max(minW, Math.floor(spec.maxW * r))
  return { ...spec, w, minW, ...(maxW !== undefined && { maxW }) }
}

/** A layout in another column count. Both edges of every card scale (so
 * cards that shared an edge still do), then each card is widened to its
 * `minW`, overlaps are pushed down in reading order and the result compacts
 * up. */
export function scaleLayout(
  items: readonly Item[],
  from: number,
  to: number,
  limits: (id: string) => Limits,
): Item[] {
  const r = to / from
  const placed: Item[] = []
  for (const it of readingOrder(items)) {
    let x = Math.round(it.x * r)
    const minW = Math.min(to, limits(it.id).minW)
    const w = Math.max(minW, Math.round((it.x + it.w) * r) - x)
    x = Math.min(x, to - w)
    placed.push(below({ ...it, x, w }, placed))
  }
  return compactUp(placed)
}
