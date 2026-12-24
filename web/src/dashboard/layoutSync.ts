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
import { useEffect } from 'react'
import { getJson } from '../api.ts'
import { withBase } from '../base.ts'
import { CSRF_HEADER, csrfToken, sessionEnded, useAuth } from '../auth/session.ts'
import { createStore, useStore } from '../store.ts'
import { CARDS_KEY, cardPref } from './collapse.ts'
import { CARD_IDS, layoutKey } from './layout.ts'

export const ME_LAYOUT_URL = '/api/v1/me/layout'
export const DEFAULT_LAYOUT_URL = '/api/v1/layout/default'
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

export interface GridDoc {
  order: string[]
  hidden: string[]
}
export interface PagedDoc {
  pages: string[][]
  hidden: string[]
}
export interface FoldedDoc {
  collapsed?: string[]
  open_on_problems?: string[]
}
/** A layout as the hotspot keeps it; `null` is the built-in default. */
export interface LayoutDoc {
  version: 1
  desktop: GridDoc | null
  tablet: PagedDoc | null
  phone: PagedDoc | null
  folded: FoldedDoc | null
}

export const EMPTY: LayoutDoc = { version: 1, desktop: null, tablet: null, phone: null, folded: null }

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

function grid(v: unknown): GridDoc | null {
  const o = record(v)
  const order = ids(o?.order)
  const hidden = ids(o?.hidden)
  return order && hidden ? { order, hidden } : null
}

function paged(v: unknown): PagedDoc | null {
  const o = record(v)
  const hidden = ids(o?.hidden)
  if (!Array.isArray(o?.pages) || !hidden) return null
  const seen = new Set<string>()
  return { pages: o.pages.slice(0, MAX_PAGES).map((p) => ids(p, seen) ?? []), hidden }
}

function folded(collapsed: unknown, openOnProblems: unknown): FoldedDoc | null {
  const c = ids(collapsed)
  const o = ids(openOnProblems)
  if (!c && !o) return null
  return { ...(c && { collapsed: c }), ...(o && { open_on_problems: o }) }
}

/** A layout from the hotspot, checked like the server checks one; `null`
 * for none, or for anything that isn't a version 1 layout. */
export function decodeDoc(v: unknown): LayoutDoc | null {
  const o = record(v)
  if (o?.version !== 1) return null
  const f = record(o.folded)
  return {
    version: 1,
    desktop: grid(o.desktop),
    tablet: paged(o.tablet),
    phone: paged(o.phone),
    folded: folded(f?.collapsed, f?.open_on_problems),
  }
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
    version: 1,
    desktop: grid(readJson(storage, layoutKey('desktop'))),
    tablet: paged(readJson(storage, layoutKey('tablet'))),
    phone: paged(readJson(storage, layoutKey('phone'))),
    folded: folded(cards?.collapsed, cards?.openOnProblems),
  }
}

export const isEmpty = (d: LayoutDoc) => !d.desktop && !d.tablet && !d.phone && !d.folded

const same = (a: LayoutDoc, b: LayoutDoc) => JSON.stringify(a) === JSON.stringify(b)

/** Store `doc` in the dashboard's keys (unknown ids too: the dashboard
 * drops them when it reads), and tell the folds. */
export function writeLocal(storage: Storage_, doc: LayoutDoc): void {
  const json = (v: unknown) => (v === null ? null : JSON.stringify(v))
  write(storage, layoutKey('desktop'), json(doc.desktop))
  write(storage, layoutKey('tablet'), json(doc.tablet))
  write(storage, layoutKey('phone'), json(doc.phone))
  const f = doc.folded
  write(storage, CARDS_KEY, f && JSON.stringify({ collapsed: f.collapsed, openOnProblems: f.open_on_problems }))
  // The fold pref listens for other tabs' changes; this is one of those.
  window.dispatchEvent(new StorageEvent('storage', { key: CARDS_KEY }))
}

const known = (id: string) => (CARD_IDS as readonly string[]).includes(id)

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

const keepPaged = (prev: PagedDoc | null, next: PagedDoc | null): PagedDoc | null =>
  next && { pages: keepUnknownPages(prev?.pages, next.pages), hidden: keepUnknown(prev?.hidden, next.hidden) }

/** This browser's layout `next`, with the unknown ids of `prev` (what the
 * hotspot has) kept. A device class reset to its default stays default. */
export function withUnknown(prev: LayoutDoc, next: LayoutDoc): LayoutDoc {
  const f = next.folded
  const pf = prev.folded
  return {
    version: 1,
    desktop: next.desktop && {
      order: keepUnknown(prev.desktop?.order, next.desktop.order),
      hidden: keepUnknown(prev.desktop?.hidden, next.desktop.hidden),
    },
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
  timer: ReturnType<typeof setTimeout> | undefined
  stop: () => void
}

const fresh = (): SyncState => ({
  started: '',
  user: null,
  last: EMPTY,
  dirty: false,
  applying: false,
  timer: undefined,
  stop: () => {},
})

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

/** Send this browser's layout (with the hotspot's unknown ids) to the
 * account. Resolves to whether the hotspot has it now. */
async function send(storage: Storage_, user: string, keepalive = false): Promise<boolean> {
  const next = withUnknown(sync.last, localDoc(storage))
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const csrf = csrfToken()
  if (csrf) headers[CSRF_HEADER] = csrf
  let res: Response
  try {
    res = await fetch(withBase(ME_LAYOUT_URL), { method: 'PUT', headers, body: JSON.stringify(next), keepalive })
  } catch {
    return false
  }
  if (res.status === 401) sessionEnded()
  if (!res.ok || sync.user !== user) return false
  sync.last = next
  write(storage, UNSENT_KEY, null)
  write(storage, OWNER_KEY, user)
  return true
}

/** Send now what is waiting. */
export async function flushLayout(storage = pageStorage(), keepalive = false): Promise<void> {
  clearTimeout(sync.timer)
  sync.timer = undefined
  const user = sync.user
  if (user !== null && !same(withUnknown(sync.last, localDoc(storage)), sync.last)) {
    await send(storage, user, keepalive)
  }
}

/** The dashboard's layout or folds changed on this page. */
export function layoutChanged(storage = pageStorage()): void {
  if (sync.applying) return
  sync.dirty = true
  // An edit of its own: the layout stops following the station default. A
  // viewer's is this browser's; an account's goes to the hotspot.
  if (read(storage, OWNER_KEY) === DEFAULT_OWNER) write(storage, OWNER_KEY, sync.user)
  if (sync.user === null) return
  write(storage, UNSENT_KEY, '1')
  clearTimeout(sync.timer)
  sync.timer = setTimeout(() => void flushLayout(storage), SAVE_DELAY_MS)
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
  try {
    server = await getJson(ME_LAYOUT_URL, decodeDoc)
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
    if (!same(server, localDoc(storage))) apply(storage, server)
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

/** Start keeping the layout in step for `who` (`user:<name>` or `viewer`);
 * once per page load for each. */
export async function startLayoutSync(who: string, storage = pageStorage()): Promise<void> {
  if (sync.started === who) return
  sync.stop()
  clearTimeout(sync.timer)
  sync = { ...fresh(), started: who, last: localDoc(storage) }
  // Folding a card is a change too.
  const unsubscribe = cardPref.subscribe(() => layoutChanged(storage))
  if (who === 'viewer') {
    sync.stop = unsubscribe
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
  // Leaving the page: send what waits, without holding the page up.
  const onHide = () => {
    if (sync.timer !== undefined) void flushLayout(storage, true)
  }
  window.addEventListener('pagehide', onHide)
  sync.stop = () => {
    unsubscribe()
    window.removeEventListener('pagehide', onHide)
  }
  await loadForUser(storage, user, who)
}

/** Keep the layout in step while the dashboard shows; the revision changes
 * whenever a layout from the hotspot replaced this browser's. */
export function useLayoutSync(): number {
  const auth = useAuth()
  const who = auth.status === 'signed-in' ? `user:${auth.user.username}` : auth.status === 'viewer' ? 'viewer' : ''
  useEffect(() => {
    if (who) void startLayoutSync(who)
  }, [who])
  return useStore(layoutRevision, (n) => n)
}

/** Tests only: start over. */
export function resetLayoutSync(): void {
  sync.stop()
  clearTimeout(sync.timer)
  sync = fresh()
  layoutRevision.set(0)
}
