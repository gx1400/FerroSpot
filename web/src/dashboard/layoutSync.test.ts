// Layouts on the hotspot (#296 part A): the checks, keeping unknown cards,
// and the sync for accounts and viewers (load, migration, offline, the
// station default).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authState, resetAuth } from '../auth/session.ts'
import { CARDS_KEY, cardPref } from './collapse.ts'
import { layoutKey, NARROW_KEY } from './layout.ts'
import {
  DEFAULT_LAYOUT_URL,
  DEFAULT_OWNER,
  EMPTY,
  ME_LAYOUT_URL,
  OWNER_KEY,
  POLICY_URL,
  SAVE_DELAY_MS,
  STASH_KEY,
  UNSENT_KEY,
  defaultFault,
  layoutEnforced,
  reloadDefault,
  decodeDoc,
  currentLayout,
  flushLayout,
  importLayout,
  isEmpty,
  keepUnknown,
  keepUnknownPages,
  keepUnknownSizes,
  layoutChanged,
  layoutEdits,
  layoutRevision,
  localDoc,
  replaceLayout,
  resetLayoutSync,
  startLayoutSync,
  withUnknown,
  writeLocal,
  type CellDoc,
  type GridDoc,
  type LayoutDoc,
} from './layoutSync.ts'

const DESKTOP = layoutKey('desktop')
const PHONE = layoutKey('phone')
const TABLET = layoutKey('tablet')

/** `ids` stacked in one column, one row each. */
const cellsOf = (...ids: string[]): CellDoc[] => ids.map((id, y) => ({ id, x: 0, y, w: 1, h: 1 }))
const grid = (ids: string[], hidden: string[] = []): GridDoc => ({ items: cellsOf(...ids), hidden })
/** The same grid as the dashboard stores it. */
const stored = (ids: string[], hidden: string[] = []) => JSON.stringify({ version: 2, ...grid(ids, hidden) })
const idsOf = (g: GridDoc | null | undefined) => g?.items.map((c) => c.id)

/** A layout from the hotspot with cards this build doesn't know. */
const SERVER: LayoutDoc = {
  version: 2,
  desktop: grid(['activity', 'aprs', 'now', 'radio', 'modes', 'networks', 'services'], ['health', 'm17-messages']),
  desktop_narrow: grid(['now', 'aprs']),
  tablet: null,
  phone: { pages: [['now', 'activity'], ['aprs', 'radio']], hidden: [] },
  folded: { collapsed: ['health', 'aprs'] },
}

interface Call {
  method: string
  url: string
  body?: unknown
  headers: Record<string, string>
  keepalive?: boolean
}

let calls: Call[] = []
/** The fake hotspot: its stored layouts and how it answers. */
let server: {
  me: unknown
  def: unknown
  down: boolean
  putStatus: number
  meStatus: number
  /** `[dashboard] disable_user_layouts` (#426 part B6c); its reads aren't
   * counted in `calls`. */
  enforced: boolean
  /** How `PUT /me/layout` refuses while enforced. */
  meRefusal?: unknown
  defStatus: number
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  window.localStorage.clear()
  calls = []
  server = { me: null, def: null, down: false, putStatus: 204, meStatus: 200, enforced: false, defStatus: 204 }
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url === POLICY_URL) return Promise.resolve(json({ user_layouts_disabled: server.enforced }))
      calls.push({
        method,
        url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        headers: (init?.headers ?? {}) as Record<string, string>,
        keepalive: init?.keepalive,
      })
      if (server.down) return Promise.reject(new TypeError('Failed to fetch'))
      if (url === ME_LAYOUT_URL && method === 'PUT') {
        if (server.enforced) return Promise.resolve(json(server.meRefusal ?? { error: 'set by its owner', code: 'user_layouts_disabled' }, 403))
        if (server.putStatus === 204) server.me = JSON.parse(init!.body as string)
        return Promise.resolve(new Response(null, { status: server.putStatus }))
      }
      if (url === DEFAULT_LAYOUT_URL && method === 'PUT') {
        if (server.defStatus === 204) server.def = JSON.parse(init!.body as string)
        return Promise.resolve(new Response(null, { status: server.defStatus }))
      }
      if (url === ME_LAYOUT_URL) return Promise.resolve(json(server.me, server.meStatus))
      if (url === DEFAULT_LAYOUT_URL) return Promise.resolve(json(server.def))
      return Promise.resolve(json({ error: 'nope' }, 404))
    }),
  )
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
})

afterEach(() => {
  resetLayoutSync()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetAuth()
})

const puts = () => calls.filter((c) => c.method === 'PUT')
const store = window.localStorage

describe('the layout document', () => {
  it('decodes a layout as the server checks it, keeping unknown ids', () => {
    expect(decodeDoc(SERVER)).toEqual(SERVER)
    expect(decodeDoc(null)).toBeNull()
    expect(decodeDoc([])).toBeNull()
    expect(decodeDoc({ version: 3 })).toBeNull()
    expect(decodeDoc({ version: 2 })).toEqual(EMPTY)
    expect(decodeDoc({ version: 1 })).toEqual(EMPTY)
    const cell = (id: unknown, x: unknown, y: unknown, w: unknown = 1, h: unknown = 1) => ({ id, x, y, w, h })
    expect(
      decodeDoc({
        version: 2,
        // Bad ids, bad cells, repeats and missing lists are dropped; cells
        // come in reading order.
        desktop: {
          items: [
            cell('x', 3, 1, 2, 500),
            cell('now', 0, 1),
            cell('Now', 0, 0),
            cell('now', 1, 0),
            cell(7, 0, 0),
            cell('a', -1, 0),
            cell('b', 0, 501),
            cell('c', 0, 0, 0),
            cell('d', 0, 0, 1, 1.5),
            'e',
            { id: 'f', x: 0, y: 0 },
          ],
          hidden: [],
        },
        desktop_narrow: { items: [cell('now', 0, 0)] },
        tablet: { pages: [['now'], 'radio', ['now', 'radio']], hidden: ['modes'] },
        phone: { pages: [['now']] },
        folded: { open_on_problems: ['health'], collapsed: 'all' },
      }),
    ).toEqual({
      version: 2,
      desktop: { items: [cell('now', 0, 1), cell('x', 3, 1, 2, 500)], hidden: [] },
      desktop_narrow: null,
      tablet: { pages: [['now'], [], ['radio']], hidden: ['modes'] },
      phone: null,
      folded: { open_on_problems: ['health'] },
    })
    // Capped like the server's lists and pages.
    const many = Array.from({ length: 70 }, (_, i) => `c${i}`)
    expect(decodeDoc({ version: 2, desktop: grid(many) })?.desktop?.items).toHaveLength(64)
    expect(decodeDoc({ version: 2, desktop: grid([], many) })?.desktop?.hidden).toHaveLength(64)
    const pages = Array.from({ length: 40 }, () => [])
    expect(decodeDoc({ version: 1, phone: { pages, hidden: [] } })?.phone?.pages).toHaveLength(32)
  })

  it('lays out a version 1 desktop order like the browser migrates its own (#426, NFR-12)', () => {
    const v1 = decodeDoc({
      version: 1,
      desktop: { order: ['health', 'aprs', 'now'], hidden: ['radio', 'aprs'] },
      // Not in version 1.
      desktop_narrow: grid(['now']),
    })!
    // Unknown cards have no size there, so they go; the rest follow.
    expect(idsOf(v1.desktop)?.slice(0, 3)).toEqual(['health', 'now', 'activity'])
    expect(idsOf(v1.desktop)).not.toContain('radio')
    expect(v1.desktop?.items[0]).toEqual({ id: 'health', x: 0, y: 0, w: 6, h: 9 })
    expect(v1.desktop?.hidden).toEqual(['radio'])
    expect(v1.desktop_narrow).toBeNull()
    // The same as this browser reads one it kept from before #426, so the
    // two compare equal and nothing is sent until the user edits.
    store.setItem(DESKTOP, JSON.stringify({ order: ['health', 'now'], hidden: ['radio'] }))
    expect(localDoc(store).desktop).toEqual(v1.desktop)
    // The narrow grid never had an order.
    store.setItem(NARROW_KEY, JSON.stringify({ order: ['now'], hidden: [] }))
    expect(localDoc(store).desktop_narrow).toBeNull()
  })

  it('reads and writes the dashboard keys, folds included', () => {
    expect(localDoc(store)).toEqual(EMPTY)
    expect(isEmpty(localDoc(store))).toBe(true)
    const listener = vi.fn()
    const unsubscribe = cardPref.subscribe(listener)
    writeLocal(store, SERVER)
    // Both grids as the dashboard stores them (grid/store.ts serializeGrid).
    expect(JSON.parse(store.getItem(DESKTOP)!)).toEqual({ version: 2, ...SERVER.desktop })
    expect(JSON.parse(store.getItem(NARROW_KEY)!)).toEqual({ version: 2, ...SERVER.desktop_narrow })
    expect(store.getItem(TABLET)).toBeNull()
    expect(JSON.parse(store.getItem(CARDS_KEY)!)).toEqual({ collapsed: ['health', 'aprs'] })
    expect(localDoc(store)).toEqual(SERVER)
    // The fold pref hears of it, and reads known cards only.
    expect(listener).toHaveBeenCalled()
    expect(cardPref.get().collapsed).toEqual(['health'])
    unsubscribe()
    writeLocal(store, EMPTY)
    expect(store.length).toBe(0)
    // Unreadable or unavailable storage reads as nothing.
    store.setItem(DESKTOP, '{')
    expect(localDoc(store).desktop).toBeNull()
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    }
    expect(localDoc(broken)).toEqual(EMPTY)
    expect(() => writeLocal(broken, SERVER)).not.toThrow()
  })

  it('takes the narrow grid\'s own layout from the hotspot too, and none when it has none (#426)', () => {
    store.setItem(NARROW_KEY, stored(['radio']))
    expect(localDoc(store).desktop_narrow).toEqual(grid(['radio']))
    expect(isEmpty(localDoc(store))).toBe(false)
    writeLocal(store, { ...SERVER, desktop_narrow: null })
    expect(store.getItem(NARROW_KEY)).toBeNull()
    // The dashboard writes cells in reading order; any order reads the same.
    store.setItem(DESKTOP, JSON.stringify({ version: 2, items: [...cellsOf('now', 'radio')].reverse(), hidden: [] }))
    expect(localDoc(store).desktop).toEqual(grid(['now', 'radio']))
  })

  it('keeps both grids as they are when another browser changed only the phone and the folds (#426)', () => {
    // What the grids write after an edit (grid/store.ts serializeGrid).
    const wide = JSON.stringify({ version: 2, ...SERVER.desktop })
    const narrow = JSON.stringify({ version: 2, ...SERVER.desktop_narrow })
    store.setItem(DESKTOP, wide)
    store.setItem(NARROW_KEY, narrow)
    writeLocal(store, { ...SERVER, phone: { pages: [['radio']], hidden: [] }, folded: { collapsed: ['now'] } })
    expect(store.getItem(DESKTOP)).toBe(wide)
    expect(store.getItem(NARROW_KEY)).toBe(narrow)
    expect(store.getItem(PHONE)).toBe('{"pages":[["radio"]],"hidden":[]}')
  })

  it('puts unknown ids back where they were', () => {
    expect(keepUnknown(undefined, ['now'])).toEqual(['now'])
    expect(keepUnknown(['sat', 'now', 'radio', 'm17', 'x2'], ['radio', 'now'])).toEqual(['sat', 'radio', 'm17', 'x2', 'now'])
    // Not twice.
    expect(keepUnknown(['now', 'sat'], ['now', 'sat'])).toEqual(['now', 'sat'])
    expect(keepUnknownPages(undefined, [['now']])).toEqual([['now']])
    expect(
      keepUnknownPages(
        [
          ['sat', 'now'],
          ['radio', 'm17'],
          ['x1', 'activity'],
          ['x9'],
        ],
        [['radio', 'now'], ['activity']],
      ),
    ).toEqual([['radio', 'm17', 'sat', 'now'], ['x1', 'activity', 'x9']])
    // A page of unknown cards only: at the start of its page.
    expect(keepUnknownPages([['u1', 'u2']], [['now']])).toEqual([['u1', 'u2', 'now']])
    expect(keepUnknownPages([['sat']], [])).toEqual([['sat']])
    expect(keepUnknownPages([['now', 'sat']], [['sat', 'now']])).toEqual([['sat', 'now']])
  })

  it('keeps the unknown ids of what the hotspot has in a changed layout', () => {
    const local: LayoutDoc = {
      version: 2,
      desktop: grid(['now', 'activity', 'radio', 'modes', 'networks', 'services', 'health']),
      desktop_narrow: { items: [{ id: 'now', x: 0, y: 3, w: 8, h: 2 }], hidden: [] },
      tablet: { pages: [['now']], hidden: [] },
      phone: { pages: [['radio'], ['now', 'activity']], hidden: [] },
      folded: { open_on_problems: [] },
    }
    const aprs = { id: 'aprs', x: 0, y: 1, w: 1, h: 1 }
    expect(withUnknown(SERVER, local)).toEqual({
      version: 2,
      // The unknown card keeps its cell, read in order with the others.
      desktop: {
        items: [...cellsOf('now', 'activity'), aprs, ...cellsOf('now', 'activity', 'radio', 'modes', 'networks', 'services', 'health').slice(2)],
        hidden: ['m17-messages'],
      },
      desktop_narrow: { items: [aprs, { id: 'now', x: 0, y: 3, w: 8, h: 2 }], hidden: [] },
      tablet: { pages: [['now']], hidden: [] },
      phone: { pages: [['aprs', 'radio'], ['now', 'activity']], hidden: [] },
      folded: { open_on_problems: [] },
    })
    expect(withUnknown(SERVER, { ...local, folded: { collapsed: [] } }).folded).toEqual({ collapsed: ['aprs'] })
    // Reset to the default: no unknown ids to keep.
    expect(withUnknown(SERVER, EMPTY)).toEqual(EMPTY)
  })

  it('decodes card sizes (#811) like the server, and keeps those of unknown cards', () => {
    const phone = (sizes: unknown) => decodeDoc({ version: 1, phone: { pages: [], hidden: [], sizes } })?.phone
    // Sorted by id, so layouts compare by content; bad ids and values go.
    expect(phone({ radio: 'tall', aprs: 'compact', Now: 'tall', modes: 'normal', now: 3 })).toEqual({
      pages: [],
      hidden: [],
      sizes: { aprs: 'compact', radio: 'tall' },
    })
    // None, or none left: no `sizes` at all.
    expect(phone({})).toEqual({ pages: [], hidden: [] })
    expect(phone(['now'])).toEqual({ pages: [], hidden: [] })
    const many = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`c${i}`, 'tall']))
    expect(Object.keys(phone(many)?.sizes ?? {})).toHaveLength(64)

    expect(keepUnknownSizes(undefined, undefined)).toBeUndefined()
    expect(keepUnknownSizes({ aprs: 'tall', now: 'compact' }, { radio: 'compact' })).toEqual({
      aprs: 'tall',
      radio: 'compact',
    })
    // The dashboard's own choice wins.
    expect(keepUnknownSizes({ aprs: 'tall' }, { aprs: 'compact' })).toEqual({ aprs: 'compact' })
    const sized: LayoutDoc = { ...SERVER, phone: { ...SERVER.phone!, sizes: { aprs: 'tall', now: 'compact' } } }
    expect(withUnknown(sized, { ...EMPTY, phone: { pages: [['now']], hidden: [] } }).phone).toEqual({
      pages: [['now', 'aprs']],
      hidden: [],
      sizes: { aprs: 'tall' },
    })
    // Reset: every card Normal again, unknown ones too.
    expect(withUnknown(sized, EMPTY).phone).toBeNull()
    // A stored layout round-trips through the dashboard's keys.
    writeLocal(store, sized)
    expect(localDoc(store)).toEqual(sized)
  })
})

describe('signed in', () => {
  it('applies the account layout from the hotspot, unknown cards and all', async () => {
    server.me = SERVER
    store.setItem(DESKTOP, stored(['health']))
    await startLayoutSync('user:admin')
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${ME_LAYOUT_URL}`])
    expect(localDoc(store)).toEqual(SERVER)
    expect(layoutRevision.get()).toBe(1)
    expect(store.getItem(OWNER_KEY)).toBe('admin')
    // The same layout again changes nothing, and sends nothing.
    await startLayoutSync('user:admin')
    expect(calls).toHaveLength(1)
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(layoutRevision.get()).toBe(0)
    await flushLayout()
    expect(puts()).toHaveLength(0)
  })

  describe('the upgrade from a version 1 layout on the hotspot (#426, NFR-12)', () => {
    // As B1–B4 stored it: sized cells, and the order the hotspot got beside them.
    const items: CellDoc[] = [
      { id: 'now', x: 0, y: 0, w: 6, h: 3 },
      { id: 'activity', x: 6, y: 0, w: 6, h: 4 },
      { id: 'radio', x: 0, y: 4, w: 4, h: 2 },
    ]
    const desktop = JSON.stringify({ version: 2, items, hidden: ['health'], order: ['now', 'activity', 'radio', 'health'] })
    const narrow = stored(['radio', 'now', 'activity'], ['health'])
    const v1 = (order: string[]) => ({ version: 1, desktop: { order, hidden: ['health'] }, tablet: null, phone: null, folded: null })

    beforeEach(() => {
      store.setItem(DESKTOP, desktop)
      store.setItem(NARROW_KEY, narrow)
      store.setItem(OWNER_KEY, 'admin')
    })

    it('keeps the cells and the narrow layout set here, and sends them as version 2', async () => {
      server.me = v1(['now', 'activity', 'radio', 'health'])
      await startLayoutSync('user:admin')
      expect(store.getItem(DESKTOP)).toBe(desktop)
      expect(store.getItem(NARROW_KEY)).toBe(narrow)
      expect(layoutRevision.get()).toBe(0)
      expect(puts()).toHaveLength(1)
      expect(puts()[0]!.body).toEqual({
        ...EMPTY,
        desktop: { items, hidden: ['health'] },
        desktop_narrow: grid(['radio', 'now', 'activity'], ['health']),
      })
      // From then on the hotspot has them, and nothing changes.
      resetLayoutSync()
      await startLayoutSync('user:admin')
      expect(puts()).toHaveLength(1)
      expect(store.getItem(DESKTOP)).toBe(desktop)
      expect(store.getItem(NARROW_KEY)).toBe(narrow)
    })

    it('takes the hotspot’s layout when it reads in another order', async () => {
      server.me = v1(['activity', 'now', 'radio', 'health'])
      await startLayoutSync('user:admin')
      expect(puts()).toHaveLength(0)
      expect(layoutRevision.get()).toBe(1)
      // Laid out from the order (the cards it doesn't name follow).
      expect(idsOf(localDoc(store).desktop)?.slice(0, 3)).toEqual(['activity', 'now', 'radio'])
      expect(store.getItem(DESKTOP)).not.toBe(desktop)
      expect(store.getItem(NARROW_KEY)).toBeNull()
    })
  })

  it('sends changes, debounced, with the CSRF token and the unknown cards', async () => {
    vi.useFakeTimers()
    server.me = SERVER
    await startLayoutSync('user:admin')
    // The dashboard saves a moved card (known ids only), then says so.
    store.setItem(DESKTOP, stored(['now', 'activity', 'radio', 'modes', 'networks', 'services', 'health']))
    layoutChanged()
    expect(store.getItem(UNSENT_KEY)).toBe('1')
    layoutChanged()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1)
    expect(puts()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(puts()).toHaveLength(1)
    const put = puts()[0]!
    expect(put.headers['X-CSRF-Token']).toBe('tok')
    expect(put.headers['Content-Type']).toBe('application/json')
    expect(put.body).toMatchObject({ version: 2 })
    expect(idsOf((put.body as LayoutDoc).desktop)).toEqual([
      'now',
      'activity',
      'aprs',
      'radio',
      'modes',
      'networks',
      'services',
      'health',
    ])
    expect((put.body as LayoutDoc).desktop?.hidden).toEqual(['m17-messages'])
    // The narrow grid's own layout goes along as the hotspot had it.
    expect((put.body as LayoutDoc).desktop_narrow).toEqual(SERVER.desktop_narrow)
    // The rest is kept as the hotspot had it.
    expect((put.body as LayoutDoc).phone).toEqual(SERVER.phone)
    expect(store.getItem(UNSENT_KEY)).toBeNull()
    // Folding a card is a change too.
    cardPref.set({ ...cardPref.get(), collapsed: [] })
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(puts()).toHaveLength(2)
    expect((puts()[1]!.body as LayoutDoc).folded).toEqual({ collapsed: ['aprs'] })
  })

  it('sends what waits when the page goes away', async () => {
    vi.useFakeTimers()
    await startLayoutSync('user:admin')
    window.dispatchEvent(new Event('pagehide'))
    expect(puts()).toHaveLength(0)
    store.setItem(DESKTOP, stored(['health']))
    layoutChanged()
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(0)
    expect(puts()).toHaveLength(1)
    expect(puts()[0]!.keepalive).toBe(true)
  })

  it('migrates this browser’s layout to an account with none on the hotspot', async () => {
    store.setItem(DESKTOP, stored(['health', 'now']))
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(1)
    expect(server.me).toEqual({ ...EMPTY, desktop: grid(['health', 'now']) })
    expect(store.getItem(OWNER_KEY)).toBe('admin')
    // Next time it comes from the hotspot.
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(1)
  })

  it('tries the migration again when it could not be sent', async () => {
    store.setItem(DESKTOP, stored(['health']))
    server.putStatus = 500
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(1)
    expect(store.getItem(OWNER_KEY)).toBeNull()
    server.putStatus = 204
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(server.me).not.toBeNull()
  })

  it('starts from the station default when neither has a layout', async () => {
    server.def = { ...EMPTY, desktop: grid(['activity']) }
    await startLayoutSync('user:admin')
    expect(calls.map((c) => c.url)).toEqual([ME_LAYOUT_URL, DEFAULT_LAYOUT_URL])
    expect(store.getItem(DESKTOP)).toBe(stored(['activity']))
    expect(puts()).toHaveLength(0)
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
    // No default either: the built-in one, nothing written.
    store.clear()
    server.def = null
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(localDoc(store)).toEqual(EMPTY)
  })

  it('follows the default without writing its own file until the user edits', async () => {
    vi.useFakeTimers()
    server.def = { ...EMPTY, desktop: grid(['activity']) }
    await startLayoutSync('user:admin')
    // The admin changes the default: the next load shows the new one.
    server.def = SERVER
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(localDoc(store)).toEqual(SERVER)
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
    // Nothing to send while it only shows the default.
    await flushLayout()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(puts()).toHaveLength(0)
    expect(server.me).toBeNull()
    // An edit makes it the account's, the default's unknown cards kept.
    store.setItem(DESKTOP, stored(['radio', 'now']))
    layoutChanged()
    expect(store.getItem(OWNER_KEY)).toBe('admin')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(puts()).toHaveLength(1)
    expect(idsOf((server.me as LayoutDoc).desktop)).toEqual(['radio', 'aprs', 'now'])
    // From now on it is the account's, whatever the default does.
    server.def = { ...EMPTY, desktop: grid(['health']) }
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(localDoc(store)).toEqual(server.me)
  })

  it('never migrates a layout merely seeded from the default', async () => {
    store.setItem(OWNER_KEY, DEFAULT_OWNER)
    store.setItem(DESKTOP, stored(['activity']))
    server.def = { version: 1, phone: { pages: [['now']], hidden: [] } }
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(0)
    expect(server.me).toBeNull()
    // The current default replaces it, still marked.
    expect(localDoc(store)).toEqual({ ...EMPTY, phone: { pages: [['now']], hidden: [] } })
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
  })

  it('migrates an edited layout that could not be sent before', async () => {
    store.setItem(OWNER_KEY, DEFAULT_OWNER)
    store.setItem(DESKTOP, stored(['activity']))
    server.down = true
    await startLayoutSync('user:admin')
    layoutChanged()
    await flushLayout()
    expect(store.getItem(OWNER_KEY)).toBe('admin')
    server.down = false
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(idsOf((puts().at(-1)!.body as LayoutDoc).desktop)).toEqual(['activity'])
    expect(server.me).not.toBeNull()
  })

  it('does not hand another account’s layout to this one', async () => {
    store.setItem(OWNER_KEY, 'other')
    store.setItem(DESKTOP, stored(['health']))
    store.setItem(UNSENT_KEY, '1')
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(0)
    expect(localDoc(store)).toEqual(EMPTY)
    expect(store.getItem(UNSENT_KEY)).toBeNull()
    expect(store.getItem(OWNER_KEY)).toBeNull()
    // A layout seeded from the default isn't anyone's either.
    store.setItem(OWNER_KEY, DEFAULT_OWNER)
    store.setItem(DESKTOP, stored(['health']))
    server.me = SERVER
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(localDoc(store)).toEqual(SERVER)
  })

  it('keeps this browser’s layout offline and sends the change at the next load', async () => {
    store.setItem(DESKTOP, stored(['health']))
    store.setItem(OWNER_KEY, 'admin')
    server.me = SERVER
    server.down = true
    await startLayoutSync('user:admin')
    expect(store.getItem(DESKTOP)).toBe(stored(['health']))
    // A change while offline stays here, marked unsent.
    layoutChanged()
    await flushLayout()
    expect(store.getItem(UNSENT_KEY)).toBe('1')
    // Back online: the unsent change wins over the hotspot's older layout.
    server.down = false
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(idsOf((puts().at(-1)!.body as LayoutDoc).desktop)).toEqual(['health', 'aprs'])
    expect(store.getItem(UNSENT_KEY)).toBeNull()
  })

  it('lets a change made before the answer win', async () => {
    server.me = SERVER
    const started = startLayoutSync('user:admin')
    store.setItem(DESKTOP, stored(['radio']))
    layoutChanged()
    await started
    expect(puts()).toHaveLength(1)
    expect(idsOf((puts()[0]!.body as LayoutDoc).desktop)).toEqual(['radio', 'aprs'])
    expect(layoutRevision.get()).toBe(0)
    // Nothing more to send.
    await flushLayout()
    expect(puts()).toHaveLength(1)
  })

  it('drops an answer for an account that is no longer signed in', async () => {
    server.me = SERVER
    const first = startLayoutSync('user:admin')
    void startLayoutSync('viewer')
    await first
    expect(localDoc(store)).toEqual(EMPTY)
  })

  it('ends the session on a 401', async () => {
    store.setItem(DESKTOP, stored(['health']))
    server.putStatus = 401
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(1)
    expect(authState().status).toBe('signed-out')
  })

  it('a failed PUT is retried with the next change', async () => {
    server.down = true
    await startLayoutSync('user:admin')
    server.down = false
    store.setItem(DESKTOP, stored(['health']))
    server.putStatus = 500
    layoutChanged()
    await flushLayout()
    expect(store.getItem(UNSENT_KEY)).toBe('1')
    // Or no answer at all.
    server.putStatus = 204
    server.down = true
    layoutChanged()
    await flushLayout()
    expect(store.getItem(UNSENT_KEY)).toBe('1')
    server.down = false
    layoutChanged()
    await flushLayout()
    expect(store.getItem(UNSENT_KEY)).toBeNull()
  })

  it('sends no CSRF header without a token', async () => {
    resetAuth({ status: 'checking' })
    store.setItem(DESKTOP, stored(['health']))
    await startLayoutSync('user:admin')
    expect(puts()[0]!.headers).toEqual({ 'Content-Type': 'application/json' })
  })
})

describe('viewers', () => {
  it('start from the station default, kept in this browser only', async () => {
    server.def = SERVER
    await startLayoutSync('viewer')
    expect(calls.map((c) => c.url)).toEqual([DEFAULT_LAYOUT_URL])
    expect(localDoc(store)).toEqual(SERVER)
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
    // Their changes stay here.
    store.setItem(DESKTOP, stored(['health']))
    layoutChanged()
    await flushLayout()
    expect(puts()).toHaveLength(0)
  })

  it('follow the station default on every load until they edit', async () => {
    server.def = SERVER
    await startLayoutSync('viewer')
    // The default changes after seeding: the next load picks it up.
    const kiosk: LayoutDoc = { ...EMPTY, desktop: grid(['activity', 'now'], ['health']) }
    server.def = kiosk
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(localDoc(store)).toEqual(kiosk)
    expect(layoutRevision.get()).toBe(1)
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
    // The same default again moves nothing.
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(layoutRevision.get()).toBe(0)
    // Cleared: back to the built-in layout, nothing to follow any more.
    server.def = null
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(localDoc(store)).toEqual(EMPTY)
    expect(store.getItem(OWNER_KEY)).toBeNull()
  })

  it('go back to the station default after an account signed out, unless it left a change unsent', async () => {
    server.def = SERVER
    // The last account's layout, left in this browser by a sign-out.
    const mine = { version: 2, ...grid(['health', 'now']) }
    store.setItem(DESKTOP, JSON.stringify(mine))
    store.setItem(OWNER_KEY, 'admin')
    store.setItem(UNSENT_KEY, '1')
    await startLayoutSync('viewer')
    // A change the hotspot never got stays, for that account to send.
    expect(calls).toHaveLength(0)
    expect(JSON.parse(store.getItem(DESKTOP)!)).toEqual(mine)
    store.removeItem(UNSENT_KEY)
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(localDoc(store)).toEqual(SERVER)
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
  })

  it('stop following the default once they edit', async () => {
    server.def = SERVER
    await startLayoutSync('viewer')
    store.setItem(DESKTOP, stored(['health']))
    layoutChanged()
    expect(store.getItem(OWNER_KEY)).toBeNull()
    // A later default no longer applies.
    server.def = { ...EMPTY, desktop: grid(['activity']) }
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(calls.filter((c) => c.url === DEFAULT_LAYOUT_URL)).toHaveLength(1)
    expect(store.getItem(DESKTOP)).toBe(stored(['health']))
    // Folding a card is an edit too.
    store.clear()
    server.def = SERVER
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
    cardPref.set({ ...cardPref.get(), collapsed: [] })
    expect(store.getItem(OWNER_KEY)).toBeNull()
    // Signing in later: their own layout becomes the account's.
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(1)
  })

  it('keep an edit made before the default arrived, and drop a default meant for an earlier start', async () => {
    server.def = SERVER
    const started = startLayoutSync('viewer')
    store.setItem(DESKTOP, stored(['health']))
    layoutChanged()
    await started
    expect(store.getItem(DESKTOP)).toBe(stored(['health']))
    // Signed in while the viewer's default was on its way: only the
    // account's layout is applied.
    store.clear()
    server.me = { ...EMPTY, desktop: grid(['radio']) }
    resetLayoutSync()
    const viewer = startLayoutSync('viewer')
    const user = startLayoutSync('user:admin')
    await Promise.all([viewer, user])
    expect(localDoc(store)).toEqual(server.me)
    expect(layoutRevision.get()).toBe(1)
  })

  it('keep a layout they already have, and the built-in one without a default', async () => {
    store.setItem(PHONE, JSON.stringify({ pages: [['now']], hidden: [] }))
    await startLayoutSync('viewer')
    expect(calls).toHaveLength(0)
    store.clear()
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(calls).toHaveLength(1)
    expect(localDoc(store)).toEqual(EMPTY)
    expect(store.getItem(OWNER_KEY)).toBeNull()
    // Unreachable: the built-in one too.
    server.down = true
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(localDoc(store)).toEqual(EMPTY)
  })
})

describe('export and import (#426 part B6)', () => {
  it('exports what this page shows, an unsent change and the hotspot’s unknown cards included', async () => {
    server.me = SERVER
    await startLayoutSync('user:admin')
    store.setItem(PHONE, JSON.stringify({ pages: [['now']], hidden: [] }))
    layoutChanged()
    const doc = currentLayout()
    expect(doc.phone?.pages).toEqual([['now', 'aprs']])
    expect(idsOf(doc.desktop)).toContain('aprs')
    // A viewer's is this browser's.
    resetLayoutSync()
    resetAuth({ status: 'viewer' })
    await startLayoutSync('viewer')
    expect(currentLayout()).toEqual(localDoc(store))
  })

  it('imports only the parts a file has, as an edit that goes to the account, and undoes it', async () => {
    vi.useFakeTimers()
    server.def = SERVER
    resetAuth({ status: 'viewer' })
    await startLayoutSync('viewer')
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
    const edits = layoutEdits.get()
    const tablet = { pages: [['radio']], hidden: [] }
    const before = importLayout({ phone: null, tablet })
    expect(before).toEqual(SERVER)
    expect(localDoc(store)).toEqual({ ...SERVER, phone: null, tablet })
    // Seeded no more; the dashboard draws it, and it counts as an edit.
    expect(store.getItem(OWNER_KEY)).toBeNull()
    expect(layoutRevision.get()).toBe(2)
    expect(layoutEdits.get()).toBe(edits + 1)
    replaceLayout(before)
    expect(localDoc(store)).toEqual(SERVER)
    // Signed in, an import reaches the hotspot like any edit.
    resetLayoutSync()
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    server.me = SERVER
    await startLayoutSync('user:admin')
    importLayout({ folded: null })
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(puts().at(-1)?.body).toEqual({ ...SERVER, folded: null })
  })
})

describe('an enforced default (#426 part B6c)', () => {
  const MINE: LayoutDoc = { ...EMPTY, desktop: grid(['health', 'now']) }
  const DEF: LayoutDoc = { ...EMPTY, desktop: grid(['radio', 'activity']), folded: { collapsed: ['radio'] } }

  it('shows everyone the default, writes nothing of theirs, and puts their own layout back when it ends', async () => {
    vi.useFakeTimers()
    server.def = DEF
    server.me = MINE
    writeLocal(store, MINE)
    store.setItem(OWNER_KEY, 'admin')
    server.enforced = true
    // Not known until the policy answers (#846).
    expect(layoutEnforced.get()).toBeUndefined()
    // A signed-in user who isn't an admin.
    await startLayoutSync('user:admin')
    expect(layoutEnforced.get()).toBe(true)
    expect(calls.map((c) => c.url)).toEqual([DEFAULT_LAYOUT_URL])
    expect(localDoc(store)).toEqual(DEF)
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
    // A fold works, but isn't saved (B6-33).
    cardPref.set({ ...cardPref.get(), collapsed: [] })
    layoutChanged()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    await flushLayout()
    expect(puts()).toHaveLength(0)
    // The next load is the default's again.
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(localDoc(store)).toEqual(DEF)
    // The key goes off: this browser's own layout is back, then the account's.
    server.enforced = false
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(layoutEnforced.get()).toBe(false)
    expect(store.getItem(STASH_KEY)).toBeNull()
    expect(localDoc(store)).toEqual(MINE)
    expect(store.getItem(OWNER_KEY)).toBe('admin')
    expect(puts()).toHaveLength(0)
  })

  it('keeps a viewer’s own layout, and its unsent mark, for when it ends', async () => {
    server.def = DEF
    writeLocal(store, MINE)
    store.setItem(UNSENT_KEY, '1')
    server.enforced = true
    await startLayoutSync('viewer')
    expect(localDoc(store)).toEqual(DEF)
    // Seeded from the default: nothing more to keep at the next load.
    const kept = store.getItem(STASH_KEY)
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(store.getItem(STASH_KEY)).toBe(kept)
    server.enforced = false
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(localDoc(store)).toEqual(MINE)
    expect(store.getItem(UNSENT_KEY)).toBe('1')
    expect(store.getItem(OWNER_KEY)).toBeNull()
    // A kept layout that can't be read is dropped.
    store.setItem(STASH_KEY, JSON.stringify({ doc: 'no' }))
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(store.getItem(STASH_KEY)).toBeNull()
    expect(localDoc(store)).toEqual(MINE)
  })

  it('sends an admin’s edits to the default, debounced, and says when one fails', async () => {
    vi.useFakeTimers()
    server.def = DEF
    server.enforced = true
    await startLayoutSync('user:admin', store, true)
    expect(localDoc(store)).toEqual(DEF)
    store.setItem(DESKTOP, stored(['activity', 'radio']))
    layoutChanged()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(puts().map((c) => c.url)).toEqual([DEFAULT_LAYOUT_URL])
    expect(idsOf((server.def as LayoutDoc).desktop)).toEqual(['activity', 'radio'])
    // Still following the default, so it isn't migrated when the key ends.
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
    expect(currentLayout()).toEqual(server.def)
    // Nothing new: nothing sent.
    await flushLayout()
    expect(puts()).toHaveLength(1)
    for (const [status, outcome, card] of [
      [500, 'failed', 'now'],
      [403, 'forbidden', 'modes'],
      [401, 'signIn', 'health'],
    ] as const) {
      server.defStatus = status
      store.setItem(DESKTOP, stored(['radio', card]))
      layoutChanged()
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
      expect(defaultFault.get()?.outcome).toBe(outcome)
    }
    expect(authState().status).toBe('signed-out')
    const n = defaultFault.get()!.n
    server.down = true
    layoutChanged()
    await flushLayout()
    expect(defaultFault.get()).toEqual({ outcome: 'failed', n: n + 1 })
    // Saved again: the line goes.
    server.down = false
    server.defStatus = 204
    await flushLayout()
    expect(defaultFault.get()).toBeNull()
  })

  it('shows the default again after it was reset, dropping a waiting edit', async () => {
    vi.useFakeTimers()
    server.def = DEF
    server.enforced = true
    await startLayoutSync('user:admin', store, true)
    store.setItem(DESKTOP, stored(['now']))
    layoutChanged()
    server.def = null
    await reloadDefault()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(puts()).toHaveLength(0)
    expect(localDoc(store)).toEqual(EMPTY)
    // Not enforced: nothing to reload.
    server.enforced = false
    resetLayoutSync()
    await startLayoutSync('viewer')
    writeLocal(store, MINE)
    await reloadDefault()
    expect(localDoc(store)).toEqual(MINE)
  })

  it('stops sending, quietly, when the key turns on mid-session', async () => {
    vi.useFakeTimers()
    server.me = MINE
    await startLayoutSync('user:admin')
    server.enforced = true
    store.setItem(DESKTOP, stored(['radio']))
    layoutChanged()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(puts()).toHaveLength(1)
    // The change stays unsent, and no more go out.
    expect(store.getItem(UNSENT_KEY)).toBe('1')
    layoutChanged()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(puts()).toHaveLength(1)
    // Another 403 is a plain failure: the sync goes on.
    server.enforced = false
    resetLayoutSync()
    await startLayoutSync('user:admin')
    server.putStatus = 403
    store.setItem(DESKTOP, stored(['now']))
    layoutChanged()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    server.putStatus = 204
    layoutChanged()
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(idsOf((server.me as LayoutDoc).desktop)).toEqual(['now'])
  })

  it('counts a hotspot that can’t say as not enforced', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('not found', { status: 404 }))),
    )
    await startLayoutSync('viewer')
    expect(layoutEnforced.get()).toBe(false)
  })
})
