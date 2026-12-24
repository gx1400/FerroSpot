// Layouts on the hotspot (#296 part A): the checks, keeping unknown cards,
// and the sync for accounts and viewers (load, migration, offline, the
// station default).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authState, resetAuth } from '../auth/session.ts'
import { CARDS_KEY, cardPref } from './collapse.ts'
import { layoutKey } from './layout.ts'
import {
  DEFAULT_LAYOUT_URL,
  DEFAULT_OWNER,
  EMPTY,
  ME_LAYOUT_URL,
  OWNER_KEY,
  SAVE_DELAY_MS,
  UNSENT_KEY,
  decodeDoc,
  flushLayout,
  isEmpty,
  keepUnknown,
  keepUnknownPages,
  layoutChanged,
  layoutRevision,
  localDoc,
  resetLayoutSync,
  startLayoutSync,
  withUnknown,
  writeLocal,
  type LayoutDoc,
} from './layoutSync.ts'

const DESKTOP = layoutKey('desktop')
const PHONE = layoutKey('phone')
const TABLET = layoutKey('tablet')

/** A layout from the hotspot with cards this build doesn't know. */
const SERVER: LayoutDoc = {
  version: 1,
  desktop: {
    order: ['activity', 'aprs', 'now', 'radio', 'modes', 'networks', 'services', 'health'],
    hidden: ['health', 'm17-messages'],
  },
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
let server: { me: unknown; def: unknown; down: boolean; putStatus: number; meStatus: number }

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  window.localStorage.clear()
  calls = []
  server = { me: null, def: null, down: false, putStatus: 204, meStatus: 200 }
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push({
        method,
        url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        headers: (init?.headers ?? {}) as Record<string, string>,
        keepalive: init?.keepalive,
      })
      if (server.down) return Promise.reject(new TypeError('Failed to fetch'))
      if (url === ME_LAYOUT_URL && method === 'PUT') {
        if (server.putStatus === 204) server.me = JSON.parse(init!.body as string)
        return Promise.resolve(new Response(null, { status: server.putStatus }))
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
    expect(decodeDoc({ version: 2 })).toBeNull()
    expect(decodeDoc({ version: 1 })).toEqual(EMPTY)
    expect(
      decodeDoc({
        version: 1,
        // Bad ids, repeats and missing lists are dropped.
        desktop: { order: ['now', 'Now', 'now', 7, 'a'.repeat(33), 'x'], hidden: [] },
        tablet: { pages: [['now'], 'radio', ['now', 'radio']], hidden: ['modes'] },
        phone: { pages: [['now']] },
        folded: { open_on_problems: ['health'], collapsed: 'all' },
      }),
    ).toEqual({
      version: 1,
      desktop: { order: ['now', 'x'], hidden: [] },
      tablet: { pages: [['now'], [], ['radio']], hidden: ['modes'] },
      phone: null,
      folded: { open_on_problems: ['health'] },
    })
    // Capped like the server's lists and pages.
    const many = Array.from({ length: 70 }, (_, i) => `c${i}`)
    expect(decodeDoc({ version: 1, desktop: { order: many, hidden: [] } })?.desktop?.order).toHaveLength(64)
    const pages = Array.from({ length: 40 }, () => [])
    expect(decodeDoc({ version: 1, phone: { pages, hidden: [] } })?.phone?.pages).toHaveLength(32)
  })

  it('reads and writes the dashboard keys, folds included', () => {
    expect(localDoc(store)).toEqual(EMPTY)
    expect(isEmpty(localDoc(store))).toBe(true)
    const listener = vi.fn()
    const unsubscribe = cardPref.subscribe(listener)
    writeLocal(store, SERVER)
    expect(JSON.parse(store.getItem(DESKTOP)!)).toEqual(SERVER.desktop)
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
      version: 1,
      desktop: { order: ['now', 'activity', 'radio', 'modes', 'networks', 'services', 'health'], hidden: [] },
      tablet: { pages: [['now']], hidden: [] },
      phone: { pages: [['radio'], ['now', 'activity']], hidden: [] },
      folded: { open_on_problems: [] },
    }
    expect(withUnknown(SERVER, local)).toEqual({
      version: 1,
      desktop: {
        order: ['now', 'activity', 'aprs', 'radio', 'modes', 'networks', 'services', 'health'],
        hidden: ['m17-messages'],
      },
      tablet: { pages: [['now']], hidden: [] },
      phone: { pages: [['aprs', 'radio'], ['now', 'activity']], hidden: [] },
      folded: { open_on_problems: [] },
    })
    expect(withUnknown(SERVER, { ...local, folded: { collapsed: [] } }).folded).toEqual({ collapsed: ['aprs'] })
    // Reset to the default: no unknown ids to keep.
    expect(withUnknown(SERVER, EMPTY)).toEqual(EMPTY)
  })
})

describe('signed in', () => {
  it('applies the account layout from the hotspot, unknown cards and all', async () => {
    server.me = SERVER
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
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

  it('sends changes, debounced, with the CSRF token and the unknown cards', async () => {
    vi.useFakeTimers()
    server.me = SERVER
    await startLayoutSync('user:admin')
    // The dashboard saves a moved card (known ids only), then says so.
    store.setItem(DESKTOP, JSON.stringify({ order: ['now', 'activity', 'radio', 'modes', 'networks', 'services', 'health'], hidden: [] }))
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
    expect((put.body as LayoutDoc).desktop).toEqual({
      order: ['now', 'activity', 'aprs', 'radio', 'modes', 'networks', 'services', 'health'],
      hidden: ['m17-messages'],
    })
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
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
    layoutChanged()
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(0)
    expect(puts()).toHaveLength(1)
    expect(puts()[0]!.keepalive).toBe(true)
  })

  it('migrates this browser’s layout to an account with none on the hotspot', async () => {
    store.setItem(DESKTOP, JSON.stringify({ order: ['health', 'now'], hidden: [] }))
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(1)
    expect(server.me).toEqual({ ...EMPTY, desktop: { order: ['health', 'now'], hidden: [] } })
    expect(store.getItem(OWNER_KEY)).toBe('admin')
    // Next time it comes from the hotspot.
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(1)
  })

  it('tries the migration again when it could not be sent', async () => {
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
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
    server.def = { version: 1, desktop: { order: ['activity'], hidden: [] } }
    await startLayoutSync('user:admin')
    expect(calls.map((c) => c.url)).toEqual([ME_LAYOUT_URL, DEFAULT_LAYOUT_URL])
    expect(JSON.parse(store.getItem(DESKTOP)!)).toEqual({ order: ['activity'], hidden: [] })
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
    server.def = { version: 1, desktop: { order: ['activity'], hidden: [] } }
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
    store.setItem(DESKTOP, JSON.stringify({ order: ['radio', 'now'], hidden: [] }))
    layoutChanged()
    expect(store.getItem(OWNER_KEY)).toBe('admin')
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS)
    expect(puts()).toHaveLength(1)
    expect((server.me as LayoutDoc).desktop?.order).toEqual(['aprs', 'radio', 'now'])
    // From now on it is the account's, whatever the default does.
    server.def = { version: 1, desktop: { order: ['health'], hidden: [] } }
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(localDoc(store)).toEqual(server.me)
  })

  it('never migrates a layout merely seeded from the default', async () => {
    store.setItem(OWNER_KEY, DEFAULT_OWNER)
    store.setItem(DESKTOP, JSON.stringify({ order: ['activity'], hidden: [] }))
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
    store.setItem(DESKTOP, JSON.stringify({ order: ['activity'], hidden: [] }))
    server.down = true
    await startLayoutSync('user:admin')
    layoutChanged()
    await flushLayout()
    expect(store.getItem(OWNER_KEY)).toBe('admin')
    server.down = false
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(puts().at(-1)?.body).toMatchObject({ desktop: { order: ['activity'] } })
    expect(server.me).not.toBeNull()
  })

  it('does not hand another account’s layout to this one', async () => {
    store.setItem(OWNER_KEY, 'other')
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
    store.setItem(UNSENT_KEY, '1')
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(0)
    expect(localDoc(store)).toEqual(EMPTY)
    expect(store.getItem(UNSENT_KEY)).toBeNull()
    expect(store.getItem(OWNER_KEY)).toBeNull()
    // A layout seeded from the default isn't anyone's either.
    store.setItem(OWNER_KEY, DEFAULT_OWNER)
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
    server.me = SERVER
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(localDoc(store)).toEqual(SERVER)
  })

  it('keeps this browser’s layout offline and sends the change at the next load', async () => {
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
    store.setItem(OWNER_KEY, 'admin')
    server.me = SERVER
    server.down = true
    await startLayoutSync('user:admin')
    expect(JSON.parse(store.getItem(DESKTOP)!)).toEqual({ order: ['health'], hidden: [] })
    // A change while offline stays here, marked unsent.
    layoutChanged()
    await flushLayout()
    expect(store.getItem(UNSENT_KEY)).toBe('1')
    // Back online: the unsent change wins over the hotspot's older layout.
    server.down = false
    resetLayoutSync()
    await startLayoutSync('user:admin')
    expect(puts().at(-1)?.body).toMatchObject({ desktop: { order: ['aprs', 'health'] } })
    expect(store.getItem(UNSENT_KEY)).toBeNull()
  })

  it('lets a change made before the answer win', async () => {
    server.me = SERVER
    const started = startLayoutSync('user:admin')
    store.setItem(DESKTOP, JSON.stringify({ order: ['radio'], hidden: [] }))
    layoutChanged()
    await started
    expect(puts()).toHaveLength(1)
    expect((puts()[0]!.body as LayoutDoc).desktop?.order).toEqual(['aprs', 'radio'])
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
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
    server.putStatus = 401
    await startLayoutSync('user:admin')
    expect(puts()).toHaveLength(1)
    expect(authState().status).toBe('signed-out')
  })

  it('a failed PUT is retried with the next change', async () => {
    server.down = true
    await startLayoutSync('user:admin')
    server.down = false
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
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
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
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
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
    layoutChanged()
    await flushLayout()
    expect(puts()).toHaveLength(0)
  })

  it('follow the station default on every load until they edit', async () => {
    server.def = SERVER
    await startLayoutSync('viewer')
    // The default changes after seeding: the next load picks it up.
    const kiosk: LayoutDoc = { ...EMPTY, desktop: { order: ['activity', 'now'], hidden: ['health'] } }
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
    const mine = { order: ['health', 'now'], hidden: [] }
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
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
    layoutChanged()
    expect(store.getItem(OWNER_KEY)).toBeNull()
    // A later default no longer applies.
    server.def = { ...EMPTY, desktop: { order: ['activity'], hidden: [] } }
    resetLayoutSync()
    await startLayoutSync('viewer')
    expect(calls.filter((c) => c.url === DEFAULT_LAYOUT_URL)).toHaveLength(1)
    expect(JSON.parse(store.getItem(DESKTOP)!)).toEqual({ order: ['health'], hidden: [] })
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
    store.setItem(DESKTOP, JSON.stringify({ order: ['health'], hidden: [] }))
    layoutChanged()
    await started
    expect(JSON.parse(store.getItem(DESKTOP)!)).toEqual({ order: ['health'], hidden: [] })
    // Signed in while the viewer's default was on its way: only the
    // account's layout is applied.
    store.clear()
    server.me = { ...EMPTY, desktop: { order: ['radio'], hidden: [] } }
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
