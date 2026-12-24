// Grid layout v2 (#426): `{ version: 2, items: [{ id, x, y, w, h }], hidden }`
// per breakpoint, with the default layout, the v1 `{ order, hidden }`
// migration (NFR-12: no manual step), hide/show and the view transform for
// folded cards and cards whose mode is off. Card ids are plain strings here;
// the dashboard passes its registry in.
import { type Breakpoint, COLUMNS, type GridSpec, scaleLayout, specIn } from './breakpoints.ts'
import { below, compactUp, firstFit, type Item, readingOrder } from './geometry.ts'

export interface GridLayout {
  version: 2
  /** Shown cards, and cards whose mode is off (they keep their slot). */
  items: Item[]
  /** Cards the user hid; they have no slot. */
  hidden: string[]
}

/** Default sizes and limits, in the wide grid's cells. Rows are the grid's
 * row token (about 24 px). */
export const GRID_SPECS: Readonly<Record<string, GridSpec>> = {
  now: { w: 6, h: 6, minW: 3, minH: 4 },
  activity: { w: 6, h: 16, minW: 4, minH: 8 },
  radio: { w: 6, h: 10, minW: 3, minH: 5 },
  modes: { w: 6, h: 8, minW: 3, minH: 4 },
  networks: { w: 3, h: 8, minW: 3, minH: 4 },
  services: { w: 6, h: 10, minW: 3, minH: 4 },
  health: { w: 3, h: 8, minW: 3, minH: 5 },
  satellites: { w: 6, h: 10, minW: 3, minH: 6 },
}

/** The station default (wide grid), following the maintainer's width rule:
 * Networks and System health side by side under Activity fill its width,
 * Satellites under them takes it again. */
export const DEFAULT_ITEMS: readonly Item[] = [
  { id: 'activity', x: 0, y: 0, w: 6, h: 16 },
  { id: 'now', x: 6, y: 0, w: 6, h: 6 },
  { id: 'radio', x: 6, y: 6, w: 6, h: 10 },
  { id: 'networks', x: 0, y: 16, w: 3, h: 8 },
  { id: 'health', x: 3, y: 16, w: 3, h: 8 },
  { id: 'modes', x: 6, y: 16, w: 6, h: 8 },
  { id: 'satellites', x: 0, y: 24, w: 6, h: 10 },
  { id: 'services', x: 6, y: 24, w: 6, h: 10 },
]

/** The cards a layout is built from, in the registry's default order, with
 * their wide-grid specs. */
export type Specs = Readonly<Record<string, GridSpec>>

const limitsIn = (specs: Specs, cols: number) => (id: string) => specIn(specs[id]!, cols)

/** The default layout of a breakpoint for these cards. Cards without a
 * default slot go to the first free spot. */
export function defaultGrid(specs: Specs, bp: Breakpoint): GridLayout {
  const known = DEFAULT_ITEMS.filter((i) => Object.hasOwn(specs, i.id))
  const wide = fill(known, Object.keys(specs), specs, COLUMNS.desktop)
  const items = bp === 'desktop' ? wide : scaleLayout(wide, COLUMNS.desktop, COLUMNS[bp], limitsIn(specs, COLUMNS[bp]))
  return { version: 2, items, hidden: [] }
}

/** Adds every id not yet in `items` at its default size, first free spot. */
function fill(items: readonly Item[], ids: readonly string[], specs: Specs, cols: number): Item[] {
  const out = [...items]
  for (const id of ids) {
    if (out.some((i) => i.id === id)) continue
    const s = specIn(specs[id]!, cols)
    out.push({ id, ...firstFit(out, s.w, s.h, cols) })
  }
  return readingOrder(out)
}

/** The largest `x`, `y`, `w` or `h` a stored item may have (rows are about
 * 24 px, so 500 rows is about 12,000 px, far past any card). A stored item
 * with a cell over it, or one that isn't a safe integer, is dropped like a
 * malformed one, and `fill` adds the card back at its default size in the
 * first free spot. With every cell bounded, `below` and `compactUp` only add
 * small integers, so every cell `parseGrid` returns is a safe integer. */
export const MAX_ROWS = 500

const isCell = (v: unknown, min: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= MAX_ROWS

/** A stored layout, checked. A v1 `{ order, hidden }` migrates; anything
 * unreadable gives `fallback`. Unknown ids (an id is known only as an own key
 * of `specs`, so `constructor` or `__proto__` isn't one), duplicates and
 * cells past `MAX_ROWS` are dropped, sizes clamped to the card's limits and
 * the grid, overlaps pushed down, and cards added since it was saved, or
 * dropped, go to the first free spot. */
export function parseGrid(raw: string | null, specs: Specs, cols: number, fallback: GridLayout): GridLayout {
  let data: unknown
  try {
    data = raw === null ? null : JSON.parse(raw)
  } catch {
    return fallback
  }
  if (typeof data !== 'object' || data === null) return fallback
  const d = data as Record<string, unknown>
  const isKnown = (id: unknown): id is string => typeof id === 'string' && Object.hasOwn(specs, id)
  const known = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter(isKnown))] : [])
  if (d.version === undefined && Array.isArray(d.order)) return migrateV1(known(d.order), known(d.hidden), specs, cols)
  if (d.version !== 2 || !Array.isArray(d.items)) return fallback
  const placed: Item[] = []
  for (const v of d.items as unknown[]) {
    if (typeof v !== 'object' || v === null) continue
    const { id, x, y, w, h } = v as Record<string, unknown>
    if (!isKnown(id) || placed.some((p) => p.id === id)) continue
    if (!isCell(x, 0) || !isCell(y, 0) || !isCell(w, 1) || !isCell(h, 1)) continue
    const s = specIn(specs[id]!, cols)
    const cw = Math.max(s.minW, Math.min(w, s.maxW ?? cols, cols))
    const ch = Math.max(s.minH, Math.min(h, s.maxH ?? Infinity))
    placed.push(below({ id, x: Math.min(x, cols - cw), y, w: cw, h: ch }, placed))
  }
  const hidden = known(d.hidden).filter((id) => !placed.some((p) => p.id === id))
  const ids = Object.keys(specs).filter((id) => !hidden.includes(id))
  return { version: 2, items: fill(compactUp(placed), ids, specs, cols), hidden }
}

/** v1 → v2: the visible cards in their old order at their default sizes,
 * each in the first free spot. Hidden cards stay hidden. */
export function migrateV1(order: readonly string[], hidden: readonly string[], specs: Specs, cols: number): GridLayout {
  const ids = [...order, ...Object.keys(specs).filter((id) => !order.includes(id))]
  return { version: 2, items: fill([], ids.filter((id) => !hidden.includes(id)), specs, cols), hidden: [...hidden] }
}

export const serializeGrid = (l: GridLayout): string =>
  JSON.stringify({
    version: 2,
    items: readingOrder(l.items).map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
    hidden: l.hidden,
  })

/** Hides a card: it loses its slot and the cards under it compact up. */
export const hideCard = (l: GridLayout, id: string): GridLayout => ({
  version: 2,
  items: compactUp(l.items.filter((i) => i.id !== id)),
  hidden: l.hidden.includes(id) ? l.hidden : [...l.hidden, id],
})

/** Shows a hidden card at its default size in the first free spot. */
export function showCard(l: GridLayout, id: string, specs: Specs, cols: number): GridLayout {
  return { version: 2, items: fill(l.items, [id], specs, cols), hidden: l.hidden.filter((h) => h !== id) }
}

/** What the grid draws: cards whose mode is off left out (their slot stays
 * in the stored layout), folded cards at `foldedRows`, and the cards under
 * them compacted up in their own columns. Unfolding is just drawing the
 * stored layout again, so the old height comes back. */
export interface ViewOptions {
  absent?: readonly string[]
  folded?: readonly string[]
  foldedRows?: number
}

export function viewItems(items: readonly Item[], { absent = [], folded = [], foldedRows = 2 }: ViewOptions): Item[] {
  return compactUp(
    items
      .filter((i) => !absent.includes(i.id))
      .map((i) => (folded.includes(i.id) ? { ...i, h: Math.min(i.h, foldedRows) } : i)),
  )
}
