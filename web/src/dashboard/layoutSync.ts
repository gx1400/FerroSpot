// Dashboard layouts on the hotspot (#296 part A, docs/ux.md "Dashboard"):
// a signed-in account's layout follows it from browser to browser; anonymous
// viewers keep theirs in this browser, starting from the station default.
//
// localStorage stays what the dashboard draws from (layout.ts, collapse.ts),
// so the first paint never waits for the network. This module keeps those
// keys and the hotspot in step:
//
// - Signed in: `GET /api/v1/me/layout` once per page load; a layout that
//   differs from this browser's replaces it, and the cards move. Every
//   change is sent back (`PUT`, debounced). Offline or on an error, this
//   browser's layout stays, and an unsent change is sent at the next load.
// - Migration: the first time an account signs in with nothing on the
//   hotspot, this browser's layout becomes the account's, so nothing is lost.
// - Viewers, and accounts with nothing on the hotspot and nothing to
//   migrate, follow the station default (`GET /api/v1/layout/default`, the
//   built-in layout while none is set) on every load until they edit: a
//   layout taken from the default is marked seeded (owner `DEFAULT_OWNER`)
//   and replaced by the current default at each load; an edit clears the
//   mark. A seeded layout is never migrated, and an account doesn't write
//   its file until the user edits.
// - Card ids this build doesn't know (a card only some stations have, or one
//   a later version adds) are kept, in their places, when the layout goes
//   back to the hotspot; the dashboard leaves them out only when it draws.
// - Version 2 (#426) keeps both desktop grids as cells: the wide one and the
//   narrow one's own, once edited there. A version 1 layout (the desktop
//   order only) is laid out like the browser's own v1 migration
//   (`grid/store.ts` `migrateV1`) and goes back as version 2 at the next
//   change. The upgrade: when this browser's own grid reads in that order
//   with the same cards hidden, its cells and narrow layout (set here
//   before the hotspot kept cells) stay, and go up as version 2 at once.
// - Enforced (`[dashboard] disable_user_layouts`, #426 part B6c, read from
//   `GET /api/v1/layout/policy` at each start): everyone follows the station
//   default and nothing goes to `/me/layout`. An admin's edits go to the
//   default instead (`PUT /api/v1/layout/default`, debounced the same way).
//   This browser's own layout is kept aside (`STASH_KEY`) and put back once
//   the default isn't enforced any more.
import { useEffect } from 'react'
import { getJson } from '../api.ts'
import { withBase } from '../base.ts'
import { CSRF_HEADER, csrfToken, sessionEnded, useAuth } from '../auth/session.ts'
import { createStore, useStore } from '../store.ts'
import { CARDS_KEY, cardPref } from './collapse.ts'
import { COLUMNS } from './grid/breakpoints.ts'
import { migrateV1 } from './grid/store.ts'
import { CARD_IDS, DESKTOP_SPECS, layoutKey, NARROW_KEY } from './layout.ts'
import type { DefaultOutcome } from './layoutDefault.ts'

export const ME_LAYOUT_URL = '/api/v1/me/layout'
export const DEFAULT_LAYOUT_URL = '/api/v1/layout/default'
export const POLICY_URL = '/api/v1/layout/policy'
/** This browser's own layout while the default is enforced: `{doc, owner,
 * unsent}`, put back when it isn't (B6-31). */
export const STASH_KEY = 'ferrospot.dashboard.layout.own'
/** Whose layout this browser holds: an account's user name, or
 * `DEFAULT_OWNER` while it is the station default, seeded and not edited
 * since (it then follows the default). None: this browser's own. */
export const OWNER_KEY = 'ferrospot.dashboard.layout.owner'
export const DEFAULT_OWNER = '@default'
/** Set while a change hasn't reached the hotspot yet. */
export const UNSENT_KEY = 'ferrospot.dashboard.layout.unsent'
/** A change waits this long for the next before it is sent. */
export const SAVE_DELAY_MS = 1000

/** The server's limits (`layout.rs`). */
const ID = /^[a-z0-9-]{1,32}$/
const MAX_IDS = 64
const MAX_PAGES = 32
const MAX_CELL = 500

/** A card's cell on a desktop grid. */
export interface CellDoc {
  id: string
  x: number
  y: number
  w: number
  h: number
}
export interface GridDoc {
  items: CellDoc[]
  hidden: string[]
}
export interface PagedDoc {
  pages: string[][]
  hidden: string[]
  /** Card heights (#811): `compact` or `tall`; Normal is left out. */
  sizes?: Record<string, string>
}
export interface FoldedDoc {
  collapsed?: string[]
  open_on_problems?: string[]
}
/** A layout as the hotspot keeps it; `null` is the built-in default. */
export interface LayoutDoc {
  version: 2
  desktop: GridDoc | null
  /** The narrow desktop grid's own layout (#426); `null`: the wide one scaled. */
  desktop_narrow: GridDoc | null
  tablet: PagedDoc | null
  phone: PagedDoc | null
  folded: FoldedDoc | null
}

export const EMPTY: LayoutDoc = {
  version: 2,
  desktop: null,
  desktop_narrow: null,
  tablet: null,
  phone: null,
  folded: null,
}

const record = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

/** Ids that look like card ids, each once (also across `seen`), at most
 * `MAX_IDS` in all. Unknown ids are kept. `undefined` for a non-list. */
function ids(v: unknown, seen = new Set<string>()): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out: string[] = []
  for (const id of v) {
    if (typeof id !== 'string' || !ID.test(id) || seen.has(id) || seen.size >= MAX_IDS) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

const isCell = (v: unknown, min: number) => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= MAX_CELL

/** Top to bottom, then from the inline start: one order for every copy of
 * a grid, so two copies compare equal whatever order they were written in. */
const byReading = (a: CellDoc, b: CellDoc) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** Cells that look like the server's, each id once (unknown ids kept), in
 * reading order. `undefined` for a non-list. */
function cells(v: unknown): CellDoc[] | undefined {
  if (!Array.isArray(v)) return undefined
  const seen = new Set<string>()
  const out: CellDoc[] = []
  for (const c of v) {
    const { id, x, y, w, h } = record(c) ?? {}
    if (typeof id !== 'string' || !ID.test(id) || seen.has(id) || seen.size >= MAX_IDS) continue
    if (!isCell(x, 0) || !isCell(y, 0) || !isCell(w, 1) || !isCell(h, 1)) continue
    seen.add(id)
    out.push({ id, x, y, w, h } as CellDoc)
  }
  return out.sort(byReading)
}

const known = (id: string) => (CARD_IDS as readonly string[]).includes(id)

/** A desktop grid: its cells, or a version 1 `order` laid out with the
 * browser's own migration (only for the wide grid, `legacy`; unknown ids
 * have no size, so they are left out there). */
function grid(v: unknown, legacy = false): GridDoc | null {
  const o = record(v)
  const hidden = ids(o?.hidden)
  if (!hidden) return null
  const items = cells(o?.items)
  if (items) return { items, hidden }
  const order = legacy ? ids(o?.order) : undefined
  if (!order) return null
  const g = migrateV1(order.filter(known), hidden.filter(known), DESKTOP_SPECS, COLUMNS.desktop)
  return { items: cells(g.items)!, hidden: g.hidden }
}

/** Card sizes that look like ones (an id, `compact` or `tall`), at most
 * `MAX_IDS`, by id in order, so that two layouts compare by content.
 * Unknown ids are kept. `undefined` for none. */
function sizes(v: unknown): Record<string, string> | undefined {
  const entries = Object.entries(record(v) ?? {})
    .filter(([id, size]) => ID.test(id) && (size === 'compact' || size === 'tall'))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .slice(0, MAX_IDS)
  return entries.length > 0 ? (Object.fromEntries(entries) as Record<string, string>) : undefined
}

function paged(v: unknown): PagedDoc | null {
  const o = record(v)
  const hidden = ids(o?.hidden)
  if (!Array.isArray(o?.pages) || !hidden) return null
  const seen = new Set<string>()
  const s = sizes(o.sizes)
  return { pages: o.pages.slice(0, MAX_PAGES).map((p) => ids(p, seen) ?? []), hidden, ...(s && { sizes: s }) }
}

function folded(collapsed: unknown, openOnProblems: unknown): FoldedDoc | null {
  const c = ids(collapsed)
  const o = ids(openOnProblems)
  if (!c && !o) return null
  return { ...(c && { collapsed: c }), ...(o && { open_on_problems: o }) }
}

/** A layout from the hotspot, checked like the server checks one, as
 * version 2; `null` for none, or for anything that isn't a version 1 or 2
 * layout. */
export function decodeDoc(v: unknown): LayoutDoc | null {
  const o = record(v)
  if (o?.version !== 1 && o?.version !== 2) return null
  const v1 = o.version === 1
  const f = record(o.folded)
  return {
    version: 2,
    desktop: grid(o.desktop, v1),
    desktop_narrow: v1 ? null : grid(o.desktop_narrow),
    tablet: paged(o.tablet),
    phone: paged(o.phone),
    folded: folded(f?.collapsed, f?.open_on_problems),
  }
}

/** The desktop `order` and `hidden` of a version 1 layout from the hotspot;
 * `undefined` for any other. */
function v1Desktop(v: unknown): { order: string[]; hidden: string[] } | undefined {
  const o = record(v)
  if (o?.version !== 1) return undefined
  const d = record(o.desktop)
  const order = ids(d?.order)
  const hidden = ids(d?.hidden)
  return order && hidden ? { order, hidden } : undefined
}

/** The upgrade to version 2 (#426, NFR-12): the hotspot has only the
 * desktop order (`v1`), and this browser's own grid reads in that order
 * with the same cards hidden (this build's cards). Then its cells, and the
 * narrow grid's own layout, are the ones the user set here, and they stay. */
function upgradeKeepsCells(v1: { order: string[]; hidden: string[] } | undefined, local: LayoutDoc): boolean {
  const d = local.desktop
  if (!v1 || !d) return false
  const hidden = v1.hidden.filter(known)
  const mineHidden = d.hidden.filter(known)
  if (hidden.length !== mineHidden.length || mineHidden.some((id) => !hidden.includes(id))) return false
  const order = v1.order.filter((id) => known(id) && !hidden.includes(id))
  const mine = d.items.map((c) => c.id).filter(known)
  return order.length === mine.length && order.every((id, i) => id === mine[i])
}

type Storage_ = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function read(storage: Storage_, key: string): string | null {
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

function readJson(storage: Storage_, key: string): unknown {
  try {
    return JSON.parse(read(storage, key) ?? 'null')
  } catch {
    return null
  }
}

function write(storage: Storage_, key: string, value: string | null) {
  try {
    if (value === null) storage.removeItem(key)
    else storage.setItem(key, value)
  } catch {
    // Not remembered: the layout still applies to this page.
  }
}

/** This browser's layout, from the keys the dashboard keeps. */
export function localDoc(storage: Storage_): LayoutDoc {
  const cards = record(readJson(storage, CARDS_KEY))
  return {
    version: 2,
    // An `order` here is a layout this browser kept from before #426.
    desktop: grid(readJson(storage, layoutKey('desktop')), true),
    desktop_narrow: grid(readJson(storage, NARROW_KEY)),
    tablet: paged(readJson(storage, layoutKey('tablet'))),
    phone: paged(readJson(storage, layoutKey('phone'))),
    folded: folded(cards?.collapsed, cards?.openOnProblems),
  }
}

export const isEmpty = (d: LayoutDoc) => !d.desktop && !d.desktop_narrow && !d.tablet && !d.phone && !d.folded

const same = (a: LayoutDoc, b: LayoutDoc) => JSON.stringify(a) === JSON.stringify(b)

/** Store `doc` in the dashboard's keys (unknown ids too: the dashboard
 * drops them when it reads), and tell the folds. */
export function writeLocal(storage: Storage_, doc: LayoutDoc): void {
  const json = (v: unknown) => (v === null ? null : JSON.stringify(v))
  const gridJson = (g: GridDoc | null) => g && JSON.stringify({ version: 2, items: g.items, hidden: g.hidden })
  write(storage, layoutKey('desktop'), gridJson(doc.desktop))
  write(storage, NARROW_KEY, gridJson(doc.desktop_narrow))
  write(storage, layoutKey('tablet'), json(doc.tablet))
  write(storage, layoutKey('phone'), json(doc.phone))
  const f = doc.folded
  write(storage, CARDS_KEY, f && JSON.stringify({ collapsed: f.collapsed, openOnProblems: f.open_on_problems }))
  // The fold pref listens for other tabs' changes; this is one of those.
  window.dispatchEvent(new StorageEvent('storage', { key: CARDS_KEY }))
}

/** `next` (from the dashboard, which knows only this build's cards) with
 * the unknown ids of `prev` put back, each after the id it followed. */
export function keepUnknown(prev: readonly string[] | undefined, next: readonly string[]): string[] {
  const out = [...next]
  prev?.forEach((id, i) => {
    if (known(id) || out.includes(id)) return
    out.splice(i === 0 ? 0 : out.indexOf(prev[i - 1]!) + 1, 0, id)
  })
  return out
}

/** `keepUnknown` for pages: after the id it followed on its page, else
 * before the one it preceded, else at the start of the page with its number
 * (or the end of the last page). */
export function keepUnknownPages(prev: readonly string[][] | undefined, next: readonly string[][]): string[][] {
  const out = next.map((p) => [...p])
  const pageOf = (id: string | undefined) => (id === undefined ? undefined : out.find((pg) => pg.includes(id)))
  prev?.forEach((page, p) =>
    page.forEach((id, i) => {
      if (known(id) || pageOf(id)) return
      const after = i === 0 ? undefined : page[i - 1]
      const before = page[i + 1]
      const withAfter = pageOf(after)
      const withBefore = pageOf(before)
      if (withAfter) withAfter.splice(withAfter.indexOf(after!) + 1, 0, id)
      else if (withBefore) withBefore.splice(withBefore.indexOf(before!), 0, id)
      else if (p < out.length) out[p]!.unshift(id)
      else if (out.length > 0) out.at(-1)!.push(id)
      else out.push([id])
    }),
  )
  return out
}

/** `next`'s sizes with those `prev` has for cards this build doesn't know. */
export function keepUnknownSizes(
  prev: Readonly<Record<string, string>> | undefined,
  next: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
  const unknown = Object.entries(prev ?? {}).filter(([id]) => !known(id))
  return sizes({ ...Object.fromEntries(unknown), ...next })
}

function keepPaged(prev: PagedDoc | null, next: PagedDoc | null): PagedDoc | null {
  if (!next) return null
  const s = keepUnknownSizes(prev?.sizes, next.sizes)
  return {
    pages: keepUnknownPages(prev?.pages, next.pages),
    hidden: keepUnknown(prev?.hidden, next.hidden),
    ...(s && { sizes: s }),
  }
}

/** A grid with the unknown cards of `prev` kept in their cells (the build
 * that knows them settles any overlap when it draws). */
const keepGrid = (prev: GridDoc | null, next: GridDoc | null): GridDoc | null =>
  next && {
    items: [
      ...next.items,
      ...(prev?.items ?? []).filter((c) => !known(c.id) && !next.items.some((n) => n.id === c.id)),
    ].sort(byReading),
    hidden: keepUnknown(prev?.hidden, next.hidden),
  }

/** This browser's layout `next`, with the unknown ids of `prev` (what the
 * hotspot has) kept. A device class reset to its default stays default. */
export function withUnknown(prev: LayoutDoc, next: LayoutDoc): LayoutDoc {
  const f = next.folded
  const pf = prev.folded
  return {
    version: 2,
    desktop: keepGrid(prev.desktop, next.desktop),
    desktop_narrow: keepGrid(prev.desktop_narrow, next.desktop_narrow),
    tablet: keepPaged(prev.tablet, next.tablet),
    phone: keepPaged(prev.phone, next.phone),
    folded: f && {
      ...(f.collapsed && { collapsed: keepUnknown(pf?.collapsed, f.collapsed) }),
      ...(f.open_on_problems && { open_on_problems: keepUnknown(pf?.open_on_problems, f.open_on_problems) }),
    },
  }
}

// --- The sync ---------------------------------------------------------------

/** Counts the layouts applied from the hotspot: the dashboard reads its
 * keys again when it changes. */
export const layoutRevision = createStore(0)

interface SyncState {
  /** `user:<name>` or `viewer`: what the sync last started for. */
  started: string
  /** Signed in as this account: changes go to the hotspot. */
  user: string | null
  /** What the hotspot has, as far as this page knows (with unknown ids). */
  last: LayoutDoc
  /** A change on this page since the sync started. */
  dirty: boolean
  /** Writing the hotspot's layout into storage: not a change to send. */
  applying: boolean
  /** The default is enforced (B6-31): nothing goes to `/me/layout`. */
  enforced: boolean
  /** Enforced, and an admin: changes go to the default (B6-36). */
  toDefault: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  stop: () => void
}

const fresh = (): SyncState => ({
  started: '',
  user: null,
  last: EMPTY,
  dirty: false,
  applying: false,
  enforced: false,
  toDefault: false,
  timer: undefined,
  stop: () => {},
})

/** `[dashboard] disable_user_layouts` as the hotspot last said (#426 part
 * B6c): everyone sees the station default; only an admin edits it.
 * `undefined` until `/layout/policy` first answers (#846), so the toolbar
 * shows neither *Edit layout* nor the owner's note before it knows which. */
export const layoutEnforced = createStore<boolean | undefined>(undefined)

/** Why an enforced admin's last edit didn't reach the default (B6-36);
 * `n` counts them, so the same words again are said again. */
export const defaultFault = createStore<{ outcome: Exclude<DefaultOutcome, 'done'>; n: number } | null>(null)

let sync = fresh()

const pageStorage = (): Storage_ => window.localStorage

function apply(storage: Storage_, doc: LayoutDoc) {
  sync.applying = true
  try {
    writeLocal(storage, doc)
  } finally {
    sync.applying = false
  }
  layoutRevision.set(layoutRevision.get() + 1)
}

/** `PUT` `doc` to `url`; `undefined` offline. */
async function put(url: string, doc: LayoutDoc, keepalive: boolean): Promise<Response | undefined> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const csrf = csrfToken()
  if (csrf) headers[CSRF_HEADER] = csrf
  try {
    return await fetch(withBase(url), { method: 'PUT', headers, body: JSON.stringify(doc), keepalive })
  } catch {
    return undefined
  }
}

/** The `403` that says the default became enforced (B6-34). */
async function disabled(res: Response): Promise<boolean> {
  try {
    return res.status === 403 && ((await res.json()) as { code?: unknown }).code === 'user_layouts_disabled'
  } catch {
    return false
  }
}

/** Send this browser's layout (with the hotspot's unknown ids) to the
 * account. Resolves to whether the hotspot has it now. */
async function send(storage: Storage_, user: string, keepalive = false): Promise<boolean> {
  const next = withUnknown(sync.last, localDoc(storage))
  const res = await put(ME_LAYOUT_URL, next, keepalive)
  if (!res) return false
  if (res.status === 401) sessionEnded()
  // Enforced since this page loaded: stop sending, say nothing; the next
  // load shows the default (B6-34). The change stays marked unsent.
  if (await disabled(res)) {
    if (sync.user === user) sync.user = null
    return false
  }
  if (!res.ok || sync.user !== user) return false
  sync.last = next
  write(storage, UNSENT_KEY, null)
  write(storage, OWNER_KEY, user)
  return true
}

/** An enforced admin's edit: the station default (B6-36). */
async function sendDefault(next: LayoutDoc, keepalive: boolean): Promise<void> {
  const res = await put(DEFAULT_LAYOUT_URL, next, keepalive)
  if (res?.ok) {
    sync.last = next
    defaultFault.set(null)
    return
  }
  if (res?.status === 401) sessionEnded()
  const outcome = res?.status === 401 ? 'signIn' : res?.status === 403 ? 'forbidden' : 'failed'
  defaultFault.set({ outcome, n: (defaultFault.get()?.n ?? 0) + 1 })
}

/** Send now what is waiting. */
export async function flushLayout(storage = pageStorage(), keepalive = false): Promise<void> {
  clearTimeout(sync.timer)
  sync.timer = undefined
  const user = sync.user
  const next = withUnknown(sync.last, localDoc(storage))
  if (same(next, sync.last)) return
  if (sync.toDefault) await sendDefault(next, keepalive)
  else if (user !== null) await send(storage, user, keepalive)
}

/** Counts the edits made on this page (`layoutChanged`): an *Undo import*
 * is offered until the next one (#426 part B6). */
export const layoutEdits = createStore(0)

/** The dashboard's layout or folds changed on this page. */
export function layoutChanged(storage = pageStorage()): void {
  if (sync.applying) return
  layoutEdits.set(layoutEdits.get() + 1)
  if (sync.enforced) {
    // Not saved (B6-33): the next load is the default's again. An admin's
    // edit is the default's (B6-36), so the layout still follows it.
    if (!sync.toDefault) return
    sync.dirty = true
    write(storage, OWNER_KEY, DEFAULT_OWNER)
    clearTimeout(sync.timer)
    sync.timer = setTimeout(() => void flushLayout(storage), SAVE_DELAY_MS)
    return
  }
  sync.dirty = true
  // An edit of its own: the layout stops following the station default. A
  // viewer's is this browser's; an account's goes to the hotspot.
  if (read(storage, OWNER_KEY) === DEFAULT_OWNER) write(storage, OWNER_KEY, sync.user)
  if (sync.user === null) return
  write(storage, UNSENT_KEY, '1')
  clearTimeout(sync.timer)
  sync.timer = setTimeout(() => void flushLayout(storage), SAVE_DELAY_MS)
}

/** The layout this page shows, as the account would get it (an unsent
 * change included, and the hotspot's unknown cards): what *Export layout*
 * writes (#426 part B6). */
export function currentLayout(storage = pageStorage()): LayoutDoc {
  return sync.user === null && !sync.toDefault ? localDoc(storage) : withUnknown(sync.last, localDoc(storage))
}

/** Put `doc` in place of this browser's layout as an edit of its own: the
 * dashboard draws it, it stops following the station default, and an
 * account sends it to the hotspot (an import, or its undo). */
export function replaceLayout(doc: LayoutDoc, storage = pageStorage()): void {
  apply(storage, doc)
  layoutChanged(storage)
}

/** Replace only the parts an import has; returns the whole layout from
 * before, for *Undo import*. */
export function importLayout(part: Partial<LayoutDoc>, storage = pageStorage()): LayoutDoc {
  const before = localDoc(storage)
  replaceLayout({ ...before, ...part, version: 2 }, storage)
  return before
}

/** Show the station default (the built-in layout while none is set),
 * marked seeded so that the next load takes the default again. Offline,
 * this browser's layout stays. */
async function followDefault(storage: Storage_, started: string): Promise<void> {
  let doc: LayoutDoc | null
  try {
    doc = await getJson(DEFAULT_LAYOUT_URL, decodeDoc)
  } catch {
    return
  }
  // An edit made meanwhile wins; so does another sign-in.
  if (sync.dirty || sync.started !== started) return
  const next = doc ?? EMPTY
  sync.last = next
  if (!same(next, localDoc(storage))) apply(storage, next)
  write(storage, OWNER_KEY, isEmpty(next) ? null : DEFAULT_OWNER)
}

async function loadForUser(storage: Storage_, user: string, started: string): Promise<void> {
  let server: LayoutDoc | null
  let v1 = undefined as ReturnType<typeof v1Desktop>
  try {
    server = await getJson(ME_LAYOUT_URL, (v) => {
      v1 = v1Desktop(v)
      return decodeDoc(v)
    })
  } catch {
    // Offline, or a hotspot without layouts: this browser's layout stays.
    return
  }
  if (sync.started !== started) return
  const owner = read(storage, OWNER_KEY)
  const mine = owner === null || owner === user
  if (server) {
    sync.last = server
    // A change made here before the answer came, or one an earlier page
    // couldn't send, wins; it goes out now.
    if (sync.dirty || (mine && read(storage, UNSENT_KEY) !== null)) {
      await flushLayout(storage)
      return
    }
    write(storage, OWNER_KEY, user)
    write(storage, UNSENT_KEY, null)
    const local = localDoc(storage)
    if (mine && upgradeKeepsCells(v1, local)) {
      // The upgrade: this browser's cells and narrow layout go up as
      // version 2; the rest comes from the hotspot as usual.
      const next = { ...server, desktop: local.desktop, desktop_narrow: local.desktop_narrow }
      if (!same(next, local)) apply(storage, next)
      await send(storage, user)
      return
    }
    if (!same(server, local)) apply(storage, server)
    return
  }
  // Nothing on the hotspot yet. Another account's layout isn't this one's.
  if (!mine && !sync.dirty) {
    if (owner !== DEFAULT_OWNER) apply(storage, EMPTY)
    write(storage, UNSENT_KEY, null)
  }
  if (sync.dirty || (mine && !isEmpty(localDoc(storage)))) {
    // Migration (#296): this browser's own layout (never one merely seeded
    // from the default) becomes the account's.
    await send(storage, user)
    return
  }
  // Nothing to migrate: follow the default, writing nothing until an edit.
  await followDefault(storage, started)
}

/** Whether the default is enforced; not, when the hotspot can't say. */
async function readPolicy(): Promise<boolean> {
  try {
    return await getJson(POLICY_URL, (v) => (v as { user_layouts_disabled?: unknown } | null)?.user_layouts_disabled === true)
  } catch {
    return false
  }
}

/** Keep this browser's own layout aside while the default is enforced; a
 * layout that only follows the default needs no keeping. */
function stash(storage: Storage_): void {
  const owner = read(storage, OWNER_KEY)
  const doc = localDoc(storage)
  if (read(storage, STASH_KEY) !== null || owner === DEFAULT_OWNER || isEmpty(doc)) return
  write(storage, STASH_KEY, JSON.stringify({ doc, owner, unsent: read(storage, UNSENT_KEY) !== null }))
}

/** Put the kept layout back, as it was (B6-31): then the usual load runs. */
function unstash(storage: Storage_): void {
  const kept = record(readJson(storage, STASH_KEY))
  if (!kept) return
  write(storage, STASH_KEY, null)
  const doc = decodeDoc(kept.doc)
  if (!doc) return
  apply(storage, doc)
  write(storage, OWNER_KEY, typeof kept.owner === 'string' ? kept.owner : null)
  write(storage, UNSENT_KEY, kept.unsent === true ? '1' : null)
}

/** After *Reset the default* while it is enforced: show the default now,
 * so the next edit doesn't send the old one back (B6-36). */
export async function reloadDefault(storage = pageStorage()): Promise<void> {
  if (!sync.enforced) return
  clearTimeout(sync.timer)
  sync.timer = undefined
  sync.dirty = false
  await followDefault(storage, sync.started)
}

/** Start keeping the layout in step for `who` (`user:<name>` or `viewer`);
 * once per page load for each. `admin`: an admin's session, which edits the
 * default while it is enforced. */
export async function startLayoutSync(who: string, storage = pageStorage(), admin = false): Promise<void> {
  if (sync.started === who) return
  sync.stop()
  clearTimeout(sync.timer)
  sync = { ...fresh(), started: who, last: localDoc(storage) }
  // Folding a card is a change too.
  const unsubscribe = cardPref.subscribe(() => layoutChanged(storage))
  // Leaving the page: send what waits, without holding the page up.
  const onHide = () => {
    if (sync.timer !== undefined) void flushLayout(storage, true)
  }
  window.addEventListener('pagehide', onHide)
  sync.stop = () => {
    unsubscribe()
    window.removeEventListener('pagehide', onHide)
  }
  const enforced = await readPolicy()
  if (sync.started !== who) return
  layoutEnforced.set(enforced)
  if (enforced) {
    sync.enforced = true
    sync.toDefault = admin && who !== 'viewer'
    stash(storage)
    await followDefault(storage, who)
    return
  }
  unstash(storage)
  sync.last = localDoc(storage)
  if (who === 'viewer') {
    // A viewer's own layout stays (no owner). None, the default's, or an
    // account's left behind by a sign-out follows the default, so a shared
    // browser doesn't keep showing the last account's layout. One with a
    // change the hotspot never got stays, until that account sends it.
    const owner = read(storage, OWNER_KEY)
    const leftBehind = owner !== null && owner !== DEFAULT_OWNER && read(storage, UNSENT_KEY) === null
    if (isEmpty(sync.last) || owner === DEFAULT_OWNER || leftBehind) await followDefault(storage, who)
    return
  }
  const user = who.slice('user:'.length)
  sync.user = user
  await loadForUser(storage, user, who)
}

/** Keep the layout in step while the dashboard shows; the revision changes
 * whenever a layout from the hotspot replaced this browser's. */
export function useLayoutSync(): number {
  const auth = useAuth()
  const who = auth.status === 'signed-in' ? `user:${auth.user.username}` : auth.status === 'viewer' ? 'viewer' : ''
  const admin = auth.status === 'signed-in' && auth.user.role === 'admin'
  useEffect(() => {
    if (who) void startLayoutSync(who, undefined, admin)
  }, [who, admin])
  return useStore(layoutRevision, (n) => n)
}

/** Tests only: start over. */
export function resetLayoutSync(): void {
  sync.stop()
  clearTimeout(sync.timer)
  sync = fresh()
  layoutRevision.set(0)
  layoutEdits.set(0)
  layoutEnforced.set(undefined)
  defaultFault.set(null)
}
