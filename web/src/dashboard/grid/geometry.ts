// Dashboard grid geometry (#426): cards placed by stored `{ x, y, w, h }` in
// grid cells, Grafana-style. `x` counts columns from the inline start (the
// right in RTL), `y` counts rows from the top; both from 0. Cards only ever
// move down when pushed and up when space frees (vertical gravity), never
// sideways. Pure functions, no DOM; every result is a new array in reading
// order (top to bottom, then from the inline start).

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Item extends Rect {
  id: string
}

/** Size limits of a card, in cells. */
export interface Limits {
  minW: number
  minH: number
  maxW?: number
  maxH?: number
}

/** Which limit stopped a move or resize. */
export type Limit = 'min' | 'max' | 'edge'

export interface Change {
  items: Item[]
  /** Other cards that ended lower than before. */
  pushed: number
  limit?: Limit
}

export const collides = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** The first free row under every card. */
export const bottom = (items: readonly Rect[]): number => Math.max(0, ...items.map((i) => i.y + i.h))

const byReading = (a: Rect, b: Rect) => a.y - b.y || a.x - b.x

/** Reading order: top to bottom, then from the inline start. Also the pager's
 * order on phone and tablet (`y`, then `x`). */
export const readingOrder = <T extends Rect>(items: readonly T[]): T[] => [...items].sort(byReading)

const hit = (r: Rect, placed: readonly Rect[]) => placed.filter((p) => collides(r, p))

/** Whether two rectangles share a column. */
const shares = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w

/** Moves `r` down until it clears `placed`. */
export function below(r: Item, placed: readonly Rect[]): Item {
  let y = r.y
  for (let hits = hit({ ...r, y }, placed); hits.length > 0; hits = hit({ ...r, y }, placed)) {
    y = Math.max(...hits.map((p) => p.y + p.h))
  }
  return { ...r, y }
}

/** Vertical gravity: each card, in reading order, floats up until it meets
 * a card above it in one of its columns. Nothing moves sideways. */
export function compactUp(items: readonly Item[]): Item[] {
  const placed: Item[] = []
  for (const it of readingOrder(items)) {
    // Clear of the placed cards, then up to the lowest bottom above it in
    // its columns, in one jump (a stored row may be huge).
    const low = below(it, placed).y
    const tops = placed.filter((p) => shares(p, it) && p.y + p.h <= low).map((p) => p.y + p.h)
    placed.push({ ...it, y: Math.max(0, ...tops) })
  }
  return readingOrder(placed)
}

/** Puts `target` exactly where it is and moves the cards in its way down
 * (cascading), not compacted. A card the target was moved down onto goes
 * above it instead when there is room there (so a card can be dragged past
 * the one under it, as in react-grid-layout). */
export function pushDown(items: readonly Item[], target: Item, from?: Rect): Item[] {
  const rest = readingOrder(items.filter((i) => i.id !== target.id))
  const placed: Item[] = [target]
  rest.forEach((it, n) => {
    if (from && target.y > from.y && collides(it, target)) {
      const up = { ...it, y: target.y - it.h }
      const others = [...placed, ...rest.slice(n + 1)]
      if (up.y >= 0 && hit(up, others).length === 0) {
        placed.push(up)
        return
      }
    }
    placed.push(below(it, placed))
  })
  return readingOrder(placed)
}

/** Places `target`, pushes the cards in its way down and compacts. */
export function settle(items: readonly Item[], target: Item): Change {
  const from = items.find((i) => i.id === target.id)
  const out = compactUp(pushDown(items, target, from))
  const pushed = out.filter((o) => {
    const was = items.find((i) => i.id === o.id)
    return o.id !== target.id && was !== undefined && o.y > was.y
  }).length
  return { items: out, pushed }
}

/** A size inside the limits and the grid, and the limit that stopped it. */
export function clampSize(r: Rect, limits: Limits, cols: number): { w: number; h: number; limit?: Limit } {
  const maxW = Math.min(limits.maxW ?? cols, cols - r.x)
  const maxH = limits.maxH ?? Infinity
  let limit: Limit | undefined
  if (r.w < limits.minW || r.h < limits.minH) limit = 'min'
  else if (r.w > (limits.maxW ?? Infinity) || r.h > maxH) limit = 'max'
  else if (r.w > maxW) limit = 'edge'
  const w = Math.max(limits.minW, Math.min(r.w, maxW))
  return { w, h: Math.max(limits.minH, Math.min(r.h, maxH)), ...(limit && { limit }) }
}

const find = (items: readonly Item[], id: string): Item => {
  const it = items.find((i) => i.id === id)
  if (!it) throw new Error(`no card ${id}`)
  return it
}

/** Moves a card to a cell (clamped to the grid), pushing others down. */
export function moveTo(items: readonly Item[], id: string, x: number, y: number, cols: number): Change {
  const it = find(items, id)
  const cx = Math.max(0, Math.min(x, cols - it.w))
  const cy = Math.max(0, y)
  const change = settle(items, { ...it, x: cx, y: cy })
  return cx === x ? change : { ...change, limit: 'edge' }
}

/** Resizes a card (snapped to cells, clamped to its limits), pushing others down. */
export function resizeTo(
  items: readonly Item[],
  id: string,
  w: number,
  h: number,
  limits: Limits,
  cols: number,
): Change {
  const it = find(items, id)
  const size = clampSize({ ...it, w, h }, limits, cols)
  const change = settle(items, { ...it, w: size.w, h: size.h })
  return size.limit ? { ...change, limit: size.limit } : change
}

/** One keyboard step: move by a cell (`dx`/`dy`) or resize by one (`dw`/`dh`).
 * With gravity a card often can't sit one row lower, so Down goes straight
 * under the next card below it in its columns (the tallest, if several start
 * on that row), and Up one row, which pushes the card above under it. Both
 * stop at the edge when nothing is left to pass. */
export function step(
  items: readonly Item[],
  id: string,
  d: { dx?: number; dy?: number; dw?: number; dh?: number },
  limits: Limits,
  cols: number,
): Change {
  const it = find(items, id)
  const still: Change = { items: readingOrder(items), pushed: 0, limit: 'edge' }
  if (d.dw || d.dh) return resizeTo(items, id, it.w + (d.dw ?? 0), it.h + (d.dh ?? 0), limits, cols)
  if (d.dx) {
    const x = it.x + d.dx
    return x < 0 || x + it.w > cols ? still : moveTo(items, id, x, it.y, cols)
  }
  const dy = Math.sign(d.dy ?? 0)
  if (dy === 0) return still
  if (dy > 0) {
    const under = items.filter((b) => b.id !== id && shares(b, it) && b.y >= it.y + it.h)
    if (under.length === 0) return still
    const next = Math.min(...under.map((b) => b.y))
    const y = Math.max(...under.filter((b) => b.y === next).map((b) => b.y + b.h))
    return moveTo(items, id, it.x, y, cols)
  }
  // Up: one row higher always changes the layout (the card above is pushed
  // under it, and the result is compacted), so no scan is needed.
  return it.y === 0 ? still : moveTo(items, id, it.x, it.y - 1, cols)
}

/** The first free spot for a `w`×`h` card, scanning rows from the top and
 * each row from the inline start. Only row 0 and the bottoms of cards can be
 * the first free row, so only those are tried; the last one always fits. */
export function firstFit(items: readonly Rect[], w: number, h: number, cols: number): Rect {
  const cw = Math.min(w, cols)
  const rows = [...new Set([0, ...items.map((i) => i.y + i.h)])].sort((a, b) => a - b)
  for (const y of rows.slice(0, -1)) {
    for (let x = 0; x + cw <= cols; x += 1) {
      const r = { x, y, w: cw, h }
      if (hit(r, items).length === 0) return r
    }
  }
  return { x: 0, y: bottom(items), w: cw, h }
}

/** Puts a card back at its own rectangle (a card whose mode came back on),
 * pushing the others down. */
export const restore = (items: readonly Item[], item: Item): Item[] =>
  settle([...items.filter((i) => i.id !== item.id), item], item).items

/** The maintainer's width rule (#426): cards stacked in the same columns have
 * the same width, and cards side by side under (or over) a wider card fill
 * its width exactly. Every group of cards meeting along a horizontal edge
 * must cover the same single span above and below that edge. Returns the
 * groups that don't, as card ids; empty when the layout keeps the rule. */
export function widthRuleViolations(items: readonly Item[]): { above: string[]; below: string[] }[] {
  // Nodes: each card's bottom edge (n) and top edge (n + len); joined when
  // one card's bottom touches another's top in a shared column.
  const len = items.length
  const parent = Array.from({ length: 2 * len }, (_, n) => n)
  const root = (n: number): number => (parent[n] === n ? n : (parent[n] = root(parent[n]!)))
  const linked = new Set<number>()
  items.forEach((a, i) =>
    items.forEach((b, j) => {
      if (a.y + a.h === b.y && a.x < b.x + b.w && b.x < a.x + a.w) {
        parent[root(i)] = root(j + len)
        linked.add(i).add(j + len)
      }
    }),
  )
  const groups = new Map<number, { above: Item[]; below: Item[] }>()
  for (const n of linked) {
    const g = groups.get(root(n)) ?? { above: [], below: [] }
    if (n < len) g.above.push(items[n]!)
    else g.below.push(items[n - len]!)
    groups.set(root(n), g)
  }
  const span = (rs: readonly Rect[]) => {
    const sorted = [...rs].sort((a, b) => a.x - b.x)
    let end = sorted[0]!.x
    for (const r of sorted) {
      if (r.x > end) return null // a gap: not one span
      end = Math.max(end, r.x + r.w)
    }
    return `${sorted[0]!.x}-${end}`
  }
  return [...groups.values()]
    .filter((g) => span(g.above) === null || span(g.above) !== span(g.below))
    .map((g) => ({ above: g.above.map((i) => i.id).sort(), below: g.below.map((i) => i.id).sort() }))
}
