// Dashboard layout (docs/ux.md, "Dashboard" and "Small screens: curate, then
// page"): which cards each device class shows and in which variant, the
// desktop grid's order, and the phone/tablet pages. Saved per device and per
// device class in localStorage. Pure helpers, unit-tested.
import type { DeviceClass } from '../deviceClass.ts'
import type { MessageKey } from '../i18n/index.ts'

/** Every card, in the default order. Optional cards (with `needs`) come
 * last: a layout saved before one existed gets it at the end. */
export const CARD_IDS = ['now', 'activity', 'radio', 'modes', 'networks', 'services', 'health', 'satellites'] as const

export type CardId = (typeof CARD_IDS)[number]

export interface Layout {
  order: CardId[]
  hidden: CardId[]
}

export type Variant = 'compact' | 'full'

/** What the hotspot offers that optional cards can depend on (#296). */
export interface Features {
  /** `[gps] sky_card`: the hotspot sends the satellites. */
  'gps.sky_card': boolean
}

/** When an optional card is available: a feature the hotspot offers. Later
 * cards add conditions here (a mode that is on, a radio kind). */
export type CardCondition = { feature: keyof Features }

export interface CardSpec {
  title: string
  /** Where the card appears and how; `null` leaves it out (it stays
   * reachable from its section page). */
  variants: { phone: Variant | null; tablet: Variant | null; desktop: Variant }
  /** Share of a phone page it takes (a page holds PAGE_CAPACITY). */
  phoneSize: number
  /** An optional card: shown only while `needs` holds. While it doesn't,
   * the card isn't drawn or offered and keeps its place in the layout, and
   * Add card says `hint`: what to turn on for it. */
  optional?: { needs: CardCondition; hint: MessageKey }
}

export const CARDS: Readonly<Record<CardId, CardSpec>> = {
  now: { title: 'Now', variants: { phone: 'compact', tablet: 'full', desktop: 'full' }, phoneSize: 2 },
  activity: {
    title: 'Activity',
    variants: { phone: 'compact', tablet: 'compact', desktop: 'full' },
    phoneSize: 2,
  },
  // The radio's facts fill a phone page; Modes and Networks share the next.
  radio: { title: 'Radio', variants: { phone: 'compact', tablet: 'compact', desktop: 'full' }, phoneSize: 2 },
  modes: { title: 'Modes', variants: { phone: 'compact', tablet: 'compact', desktop: 'full' }, phoneSize: 1 },
  networks: {
    title: 'Networks',
    variants: { phone: 'compact', tablet: 'compact', desktop: 'full' },
    phoneSize: 1,
  },
  services: { title: 'Services', variants: { phone: null, tablet: 'compact', desktop: 'full' }, phoneSize: 2 },
  health: { title: 'System health', variants: { phone: null, tablet: 'full', desktop: 'full' }, phoneSize: 2 },
  // The first optional card (#284).
  satellites: {
    title: 'Satellites',
    variants: { phone: 'full', tablet: 'full', desktop: 'full' },
    phoneSize: 2,
    optional: { needs: { feature: 'gps.sky_card' }, hint: 'dashboard.addCard.needsSkyCard' },
  },
}

/** Whether card `id` can be shown with the hotspot's `features`. */
export const isAvailable = (id: CardId, features: Features): boolean => {
  const optional = CARDS[id].optional
  return optional === undefined || features[optional.needs.feature]
}

/** The cards that can be shown with `features`, in the default order. */
export const availableCards = (features: Features): CardId[] => CARD_IDS.filter((id) => isAvailable(id, features))

/** The variant of a card on a device class, or `null` if it isn't shown there. */
export const variantOf = (id: CardId, device: DeviceClass): Variant | null => CARDS[id].variants[device]

/** Cards a device class shows, in the default order. */
export const cardsFor = (device: DeviceClass): CardId[] =>
  CARD_IDS.filter((id) => variantOf(id, device) !== null)

export const LAYOUT_KEY = 'ferrospot.dashboard.layout'

export const defaultLayout = (): Layout => ({ order: [...CARD_IDS], hidden: [] })

const isCard = (v: unknown): v is CardId => CARD_IDS.includes(v as CardId)

/** Known ids only, each once. */
function cards(v: unknown): CardId[] {
  return Array.isArray(v) ? [...new Set(v.filter(isCard))] : []
}

/** A stored layout, checked: unknown ids are dropped, duplicates removed,
 * and cards added since it was saved are appended. Anything unreadable gives
 * the default. */
export function parseLayout(raw: string | null): Layout {
  let data: unknown
  try {
    data = raw === null ? null : JSON.parse(raw)
  } catch {
    return defaultLayout()
  }
  if (typeof data !== 'object' || data === null) return defaultLayout()
  const { order, hidden } = data as Record<string, unknown>
  const known = cards(order)
  return {
    order: [...known, ...CARD_IDS.filter((id) => !known.includes(id))],
    hidden: cards(hidden),
  }
}

/** Storage key per device class: the phone pages and the desktop grid are kept apart. */
export const layoutKey = (device: DeviceClass) => `${LAYOUT_KEY}.${device}`

function read(storage: Pick<Storage, 'getItem'>, key: string): string | null {
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

/** Store `value`, or forget the key when it is `null`. Failures are ignored:
 * the layout still applies until the page reloads. */
function write(storage: Pick<Storage, 'setItem' | 'removeItem'>, key: string, value: string | null) {
  try {
    if (value === null) storage.removeItem(key)
    else storage.setItem(key, value)
  } catch {
    // Not remembered.
  }
}

export const loadLayout = (storage: Pick<Storage, 'getItem'>): Layout =>
  parseLayout(read(storage, layoutKey('desktop')))

/** Save the desktop grid; the default is stored as nothing. */
export function saveLayout(storage: Pick<Storage, 'setItem' | 'removeItem'>, layout: Layout): void {
  write(storage, layoutKey('desktop'), isDefault(layout) ? null : JSON.stringify(layout))
}

export const isDefault = (l: Layout) =>
  l.hidden.length === 0 && l.order.every((id, i) => id === CARD_IDS[i])

/** Move `id` to position `to` (clamped). */
export function moveTo(order: readonly CardId[], id: CardId, to: number): CardId[] {
  const rest = order.filter((c) => c !== id)
  const at = Math.max(0, Math.min(rest.length, to))
  return [...rest.slice(0, at), id, ...rest.slice(at)]
}

/** Move `id` by `delta` places among the visible cards (hidden and
 * unavailable ones keep their slots). */
export function moveBy(layout: Layout, id: CardId, delta: number, available: readonly CardId[] = CARD_IDS): CardId[] {
  const visible = layout.order.filter((c) => !layout.hidden.includes(c) && available.includes(c))
  const i = visible.indexOf(id)
  const target = visible[Math.max(0, Math.min(visible.length - 1, i + delta))]
  return target === undefined ? layout.order : moveTo(layout.order, id, layout.order.indexOf(target))
}

// --- Pages (phone and tablet) -------------------------------------------------

export type PagedDevice = Exclude<DeviceClass, 'desktop'>

export interface PagedLayout {
  pages: CardId[][]
  hidden: CardId[]
}

/** What fits on one page: phone pages hold cards by `phoneSize`, tablet pages two cards (two columns). */
export const PAGE_CAPACITY = 2

const sizeOn = (device: PagedDevice, id: CardId) => (device === 'phone' ? CARDS[id].phoneSize : 1)

/** Make every page fit, keeping the card order: a card that overflows its
 * page moves, with the cards after it, to the start of the next one (pushing
 * on as needed); empty pages are dropped. A card larger
 * than a page gets a page of its own. */
export function fitPages(pages: readonly (readonly CardId[])[], device: PagedDevice): CardId[][] {
  const out: CardId[][] = []
  let carry: CardId[] = []
  for (let k = 0; k < pages.length || carry.length > 0; k++) {
    const queue = [...carry, ...(pages[k] ?? [])]
    carry = []
    const fitted: CardId[] = []
    let used = 0
    for (const id of queue) {
      const size = sizeOn(device, id)
      // Order is kept: once a card overflows, everything after it moves on too.
      if (carry.length > 0 || (fitted.length > 0 && used + size > PAGE_CAPACITY)) carry.push(id)
      else {
        fitted.push(id)
        used += size
      }
    }
    if (fitted.length > 0) out.push(fitted)
  }
  return out
}

/** A card's height for packing the pages (decision 81). A card folded after
 * it was seen open keeps the room it had open (`open`, filled here), so
 * folding a card never moves it, or the cards after it, to another page
 * under the user's finger. A card that has been folded since it appeared
 * (Health's "All OK" line) packs at its folded height. `height` is the
 * card's own (tileScroll.ts `measureSlot`, which counts what a bounded
 * card's body hides). */
export function packHeight(slot: HTMLElement, open: Map<string, number>, height = slot.offsetHeight): number {
  const card = slot.dataset.card ?? ''
  if (!slot.querySelector('.tile[data-collapsed]')) {
    open.set(card, height)
    return height
  }
  return Math.max(height, open.get(card) ?? 0)
}

/** Pages by height (decision 81): the items in order fill a page's
 * `columns` columns one after the other, top to bottom, as many to a column
 * as fit in `room` px with `gap` px between them (how the pager's flex
 * columns wrap). An item taller than a column gets one of its own. Only the
 * last page has room left, so no column stays empty while items remain. */
export function packPages<T>(
  items: readonly T[],
  height: (item: T) => number,
  room: number,
  columns: number,
  gap: number,
): T[][] {
  const pages: T[][] = []
  let page: T[] = []
  let column = 0
  let inColumn = 0
  let used = 0
  for (const item of items) {
    const h = height(item)
    if (inColumn > 0 && used + gap + h > room) {
      column += 1
      inColumn = 0
      if (column === columns) {
        pages.push(page)
        page = []
        column = 0
      }
    }
    used = inColumn === 0 ? h : used + gap + h
    inColumn += 1
    page.push(item)
  }
  if (page.length > 0) pages.push(page)
  return pages
}

export const defaultPaged = (device: PagedDevice): PagedLayout => ({
  pages: fitPages([cardsFor(device)], device),
  hidden: [],
})

/** A stored paged layout, checked like parseLayout: unknown cards and cards
 * this device class doesn't show are dropped, each card appears once, cards
 * that are neither placed nor hidden go on the last page, then pages are fitted. */
export function parsePaged(raw: string | null, device: PagedDevice): PagedLayout {
  let data: unknown
  try {
    data = raw === null ? null : JSON.parse(raw)
  } catch {
    return defaultPaged(device)
  }
  if (typeof data !== 'object' || data === null) return defaultPaged(device)
  const { pages, hidden } = data as Record<string, unknown>
  const allowed = cardsFor(device)
  const ok = (id: CardId) => allowed.includes(id)
  const hide = cards(hidden).filter(ok)
  const seen = new Set<CardId>(hide)
  const placed = (Array.isArray(pages) ? pages : []).map((p) =>
    cards(p).filter((id) => ok(id) && !seen.has(id) && Boolean(seen.add(id))),
  )
  const missing = allowed.filter((id) => !seen.has(id))
  return { pages: fitPages([...placed, missing], device), hidden: hide }
}

export const loadPaged = (storage: Pick<Storage, 'getItem'>, device: PagedDevice): PagedLayout =>
  parsePaged(read(storage, layoutKey(device)), device)

export function savePaged(
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  device: PagedDevice,
  layout: PagedLayout,
): void {
  const isDef = JSON.stringify(layout) === JSON.stringify(defaultPaged(device))
  write(storage, layoutKey(device), isDef ? null : JSON.stringify(layout))
}

const locate = (pages: readonly CardId[][], id: CardId) => {
  const p = pages.findIndex((page) => page.includes(id))
  return [p, pages[p]?.indexOf(id) ?? -1] as const
}

/** Reorder `id` within its page. */
export function moveInPage(layout: PagedLayout, id: CardId, delta: number): PagedLayout {
  const [p, i] = locate(layout.pages, id)
  const page = layout.pages[p]
  if (page === undefined) return layout
  const to = Math.max(0, Math.min(page.length - 1, i + delta))
  const next = page.filter((c) => c !== id)
  next.splice(to, 0, id)
  return { ...layout, pages: layout.pages.map((pg, k) => (k === p ? next : pg)) }
}

/** Move `id` to the previous (-1) or next (+1) page: to the end of the page
 * before, or the start of the page after (a new page past the last); then refit. */
export function moveToPage(layout: PagedLayout, id: CardId, delta: -1 | 1, device: PagedDevice): PagedLayout {
  const [p] = locate(layout.pages, id)
  const own = layout.pages[p]
  if (own === undefined || (delta < 0 && p === 0)) return layout
  // The only card on its page, moving on: swap the two pages, so the card
  // lands on the next page instead of its old page simply disappearing.
  const after = layout.pages[p + 1]
  if (delta > 0 && own.length === 1 && after !== undefined) {
    const pages = [...layout.pages]
    pages[p] = after
    pages[p + 1] = own
    return { ...layout, pages: fitPages(pages, device) }
  }
  const pages = layout.pages.map((pg) => pg.filter((c) => c !== id))
  const target = p + delta
  const dest = pages[target]
  if (dest === undefined) pages.push([id])
  else if (delta < 0) dest.push(id)
  else dest.unshift(id)
  // A card pushed back onto a full page must not bounce forward again: make
  // room by sending that page's last other card on instead.
  if (delta < 0 && dest !== undefined) {
    const used = () => dest.reduce((n, c) => n + sizeOn(device, c), 0)
    while (used() > PAGE_CAPACITY && dest.length > 1) {
      const [out] = dest.splice(dest.length - 2, 1) as [CardId]
      pages[target + 1] = [out, ...(pages[target + 1] ?? [])]
    }
  }
  return { ...layout, pages: fitPages(pages, device) }
}

export function hidePaged(layout: PagedLayout, id: CardId, device: PagedDevice): PagedLayout {
  return {
    pages: fitPages(layout.pages.map((pg) => pg.filter((c) => c !== id)), device),
    hidden: [...layout.hidden, id],
  }
}

export function showPaged(layout: PagedLayout, id: CardId, device: PagedDevice): PagedLayout {
  return {
    pages: fitPages([...layout.pages, [id]], device),
    hidden: layout.hidden.filter((c) => c !== id),
  }
}

/** Which page was shown last on this device class. */
export const pageKey = (device: PagedDevice) => `ferrospot.dashboard.page.${device}`

export function loadPage(storage: Pick<Storage, 'getItem'>, device: PagedDevice, count: number): number {
  const n = Number.parseInt(read(storage, pageKey(device)) ?? '', 10)
  return Number.isInteger(n) && n >= 0 && n < count ? n : 0
}

export function savePage(storage: Pick<Storage, 'setItem' | 'removeItem'>, device: PagedDevice, page: number) {
  write(storage, pageKey(device), page === 0 ? null : String(page))
}

/** "Radio & Networks": a page is named after its cards. */
export const pageLabel = (page: readonly CardId[]) => page.map((id) => CARDS[id].title).join(' & ')
