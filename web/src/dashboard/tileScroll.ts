// Tiles scroll within the tile; the page stays one screen tall (decision 90,
// #459). On the phone and tablet pager every card is bounded: its packed
// height plus what is left free at the foot of its column, at most the page.
// Content that grows past that (the Satellite list, Health's rows, a card
// opened from its fold) scrolls in the tile's body under its fixed header, so
// no card moves to another page while it is looked at, and the page, the
// pager and the document never scroll vertically. The maths is pure; the DOM
// part reads every slot first and then writes, once per measure (NFR-1).
import { t } from '../i18n/index.ts'

/** The least a card is bounded to (px) while it has that much to show: a
 * card opened in a full column still shows a few lines of its body. */
export const TILE_FLOOR = 128

/** Each item's height bound on its page (px, whole). `packed` is the height
 * the pages were packed by, `natural` the height the card would take now.
 * A page's items are split into columns as `packPages` filled them; in each
 * column a card may take the room the cards below it leave free, top first,
 * the cards below keeping their packed height (or less, if they shrank). A
 * card left under `floor` that has more to show takes room from the tallest
 * other cards in its column, down to `floor` each. A card alone in a column
 * taller than the page is bounded to the page. */
export function tileBounds<T>(
  pages: readonly (readonly T[])[],
  packed: (item: T) => number,
  natural: (item: T) => number,
  room: number,
  gap: number,
  floor = TILE_FLOOR,
): Map<T, number> {
  const out = new Map<T, number>()
  for (const page of pages) {
    for (const column of columnsOf(page, packed, room, gap)) {
      const free = room - gap * (column.length - 1)
      const keep = column.map((item) => Math.min(packed(item), natural(item)))
      const bounds: number[] = []
      let used = 0
      column.forEach((item, i) => {
        const below = keep.slice(i + 1).reduce((a, b) => a + b, 0)
        const bound = Math.floor(Math.min(Math.max(keep[i]!, Math.min(natural(item), free - used - below)), room))
        bounds.push(bound)
        used += bound
      })
      column.forEach((item, i) => {
        let short = Math.min(Math.floor(natural(item)), floor) - bounds[i]!
        while (short > 0) {
          let from = -1
          bounds.forEach((b, k) => {
            if (k !== i && b > floor && (from < 0 || b > bounds[from]!)) from = k
          })
          if (from < 0) break
          const take = Math.min(short, bounds[from]! - floor)
          bounds[from]! -= take
          bounds[i]! += take
          short -= take
        }
      })
      column.forEach((item, i) => out.set(item, bounds[i]!))
    }
  }
  return out
}

/** A page's columns, filled top to bottom by packed height (as `packPages`). */
function columnsOf<T>(page: readonly T[], height: (item: T) => number, room: number, gap: number): T[][] {
  const columns: T[][] = []
  let used = 0
  for (const item of page) {
    const h = height(item)
    const column = columns.at(-1)
    if (column && used + gap + h <= room) {
      column.push(item)
      used += gap + h
    } else {
      columns.push([item])
      used = h
    }
  }
  return columns
}

/** The scrolling body of a slot's tile (Tile.tsx), if it has one. */
const bodyOf = (slot: HTMLElement) => slot.querySelector<HTMLElement>('.tile-body-inner')

/** A slot as measured: `natural`, the height it would take unbounded (its
 * height plus what its tile's body hides; a folded tile is its header row),
 * and `chrome`, its height outside the body (the header, the padding). */
export interface SlotSize {
  natural: number
  chrome: number
}

export function measureSlot(slot: HTMLElement): SlotSize {
  const body = bodyOf(slot)
  const h = slot.offsetHeight
  if (!body || slot.querySelector('.tile[data-collapsed]')) return { natural: h, chrome: h }
  return { natural: h + Math.max(0, body.scrollHeight - body.clientHeight), chrome: h - body.clientHeight }
}

/** Whether the body has more below what shows (the fade at its foot). */
export function updateMore(body: HTMLElement): void {
  const more = body.scrollTop + body.clientHeight < body.scrollHeight - 1
  if (body.hasAttribute('data-more') !== more) body.toggleAttribute('data-more', more)
}

/** Bound each slot (`max-height`) and, where its tile's body overflows, make
 * the body a named, focusable scroll region (WCAG 2.1.1, axe
 * scrollable-region-focusable) and tell it the room it shows
 * (`--tile-room`, which bounds a table's own scroller so its column headings
 * can stick); otherwise take those away. `sizes` holds what was read
 * before, so this only writes. */
export function applyTileBounds(
  slots: Iterable<HTMLElement>,
  bounds: ReadonlyMap<string, number>,
  sizes: ReadonlyMap<string, SlotSize>,
): void {
  for (const slot of slots) {
    const id = slot.dataset.card ?? ''
    const bound = bounds.get(id)
    const px = bound === undefined ? '' : `${bound}px`
    if (slot.style.maxHeight !== px) slot.style.maxHeight = px
    const body = bodyOf(slot)
    if (!body) continue
    const size = sizes.get(id)
    const over = bound !== undefined && size !== undefined && size.natural > bound + 0.5
    if (over) {
      const room = `${bound - size.chrome}px`
      if (body.style.getPropertyValue('--tile-room') !== room) body.style.setProperty('--tile-room', room)
    }
    if (over === body.hasAttribute('data-overflow')) {
      if (over) updateMore(body)
      continue
    }
    if (over) {
      const title = slot.querySelector('.tile-header h2')?.textContent ?? ''
      body.setAttribute('data-overflow', '')
      body.setAttribute('role', 'region')
      body.setAttribute('aria-label', t('dashboard.tileScroll', { title }))
      body.tabIndex = 0
      updateMore(body)
    } else clearBody(body)
  }
}

function clearBody(body: HTMLElement) {
  for (const a of ['data-overflow', 'data-more', 'role', 'aria-label', 'tabindex']) body.removeAttribute(a)
  body.style.removeProperty('--tile-room')
}

/** Undo `applyTileBounds` (editing the layout, leaving the pager). */
export function clearTileBounds(slots: Iterable<HTMLElement>): void {
  for (const slot of slots) {
    slot.style.maxHeight = ''
    const body = bodyOf(slot)
    if (body?.hasAttribute('data-overflow')) clearBody(body)
  }
}

/** A scroll in the pager (caught on its way down, as scroll doesn't bubble):
 * keeps a tile body's fade in step with how far it is scrolled. */
export function onTileScroll(e: Event): void {
  const el = e.target
  if (el instanceof HTMLElement && el.hasAttribute('data-overflow')) updateMore(el)
}
