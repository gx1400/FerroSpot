// One edit of the desktop grid without dragging (#426): a keyboard step on
// a handle, a − / + of *Position and size*, or *Fit to content*. Each goes
// through the same snap, limits, push-down and compact-up (`step`,
// `resizeTo`), on the cards as they are drawn: a card whose mode is off
// isn't in the way and keeps its own cells.
import { t } from '../../i18n/index.ts'
import { COLUMNS } from './breakpoints.ts'
import { type Change, compactUp, type Item, type Limit, type Limits, resizeTo, restore, step } from './geometry.ts'
import type { Delta } from './pointer.ts'
import type { GridLayout, Specs } from './store.ts'

/** The tallest a card without a `maxH` of its own can be made (about
 * 1,900 px; a card's body scrolls anyway). It keeps every stored cell far
 * under `MAX_ROWS`, past which a stored item is dropped when read. */
export const MAX_CARD_ROWS = 60

export interface Edit {
  /** The layout to store: the one given when nothing changed. */
  layout: GridLayout
  /** The card after the edit, among the cards that are drawn. */
  item: Item
  /** Whether the card's cell or size changed. */
  changed: boolean
  /** Other cards that ended lower than before. */
  pushed: number
  /** What stopped it, when nothing changed. */
  limit?: Limit
}

/** A step (`Delta`), or a height in rows (*Fit to content*). */
export type EditOp = Delta | { rows: number }

export function editCard(wide: GridLayout, id: string, op: EditOp, absent: readonly string[], specs: Specs): Edit {
  const drawn = compactUp(wide.items.filter((i) => !absent.includes(i.id)))
  const before = drawn.find((i) => i.id === id)!
  const limits: Limits = { ...specs[id]!, maxH: specs[id]!.maxH ?? MAX_CARD_ROWS }
  const change: Change =
    'rows' in op
      ? resizeTo(drawn, id, before.w, op.rows, limits, COLUMNS.desktop)
      : step(drawn, id, op, limits, COLUMNS.desktop)
  const item = change.items.find((i) => i.id === id)!
  const changed = (['x', 'y', 'w', 'h'] as const).some((k) => item[k] !== before[k])
  if (!changed) return { layout: wide, item, changed, pushed: 0, limit: change.limit ?? 'edge' }
  const off = wide.items.filter((i) => absent.includes(i.id))
  return { layout: { ...wide, items: off.reduce(restore, change.items) }, item, changed, pushed: change.pushed }
}

/** What the status line says after an edit: where the card is now and how
 * many cards it pushed down, or the limit that stopped it. Columns and rows
 * count from 1, from the inline start. */
export function editSaid(title: string, { item, changed, pushed, limit }: Edit): string {
  if (!changed) {
    return t(limit === 'min' ? 'dashboard.grid.minSize' : limit === 'max' ? 'dashboard.grid.maxSize' : 'dashboard.grid.edge', { title })
  }
  const position = t('dashboard.grid.position', { title, x: item.x + 1, y: item.y + 1, w: item.w, h: item.h })
  return pushed > 0 ? t('dashboard.grid.pushed', { position, count: pushed }) : position
}
