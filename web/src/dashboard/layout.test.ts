import { describe, expect, it } from 'vitest'
import {
  availableCards,
  CARD_IDS,
  CARDS,
  cardsFor,
  defaultLayout,
  defaultPaged,
  fitPages,
  hidePaged,
  isDefault,
  layoutKey,
  loadLayout,
  loadPage,
  loadPaged,
  moveBy,
  moveInPage,
  moveTo,
  moveToPage,
  pageKey,
  packPages,
  pageLabel,
  parseLayout,
  parsePaged,
  saveLayout,
  savePage,
  savePaged,
  showPaged,
  isAvailable,
  variantOf,
  type CardId,
  type PagedLayout,
} from './layout.ts'

/** An in-memory Storage. */
function memory(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init))
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  }
}

const broken = {
  getItem: (): string | null => {
    throw new Error('denied')
  },
  setItem: () => {
    throw new Error('denied')
  },
  removeItem: () => {
    throw new Error('denied')
  },
}

describe('cards per device class', () => {
  it('curates: phones leave out Services and System health, desktop shows everything in full', () => {
    expect(cardsFor('phone')).toEqual(['now', 'activity', 'radio', 'modes', 'networks', 'satellites'])
    expect(cardsFor('tablet')).toEqual([...CARD_IDS])
    expect(cardsFor('desktop')).toEqual([...CARD_IDS])
    expect(CARD_IDS.every((id) => variantOf(id, 'desktop') === 'full')).toBe(true)
    expect(variantOf('activity', 'phone')).toBe('compact')
    expect(variantOf('services', 'phone')).toBeNull()
  })
})

describe('desktop layout persistence', () => {
  it('reads back what it saved, keyed per device class', () => {
    const s = memory()
    const layout = { order: moveTo(CARD_IDS, 'health', 0), hidden: ['radio' as const] }
    saveLayout(s, layout)
    expect(s.data.has(layoutKey('desktop'))).toBe(true)
    expect(loadLayout(s)).toEqual(layout)
  })

  it('stores the default as nothing (reset)', () => {
    const s = memory({ [layoutKey('desktop')]: '{"order":["health"]}' })
    saveLayout(s, defaultLayout())
    expect(s.data.size).toBe(0)
    expect(isDefault(defaultLayout())).toBe(true)
  })

  it('validates what it reads: unknown ids dropped, duplicates removed, new cards appended', () => {
    const l = parseLayout(JSON.stringify({ order: ['radio', 'bogus', 'radio', 7, 'now'], hidden: ['x', 'services', 'services'] }))
    expect(l.order).toEqual(['radio', 'now', 'activity', 'modes', 'networks', 'services', 'health', 'satellites'])
    expect(l.hidden).toEqual(['services'])
  })

  it('falls back to the default for anything unreadable', () => {
    for (const raw of [null, '', '{', 'null', '42', '"x"']) {
      expect(parseLayout(raw), String(raw)).toEqual(defaultLayout())
    }
    expect(parseLayout('{"order":"now"}')).toEqual(defaultLayout())
    expect(loadLayout(broken)).toEqual(defaultLayout())
    expect(() => saveLayout(broken, { order: ['now'], hidden: ['now'] })).not.toThrow()
  })

  it('moves cards: to a position (clamped) and by steps among visible cards', () => {
    expect(moveTo(['now', 'activity', 'radio'], 'radio', 0)).toEqual(['radio', 'now', 'activity'])
    expect(moveTo(['now', 'activity', 'radio'], 'now', 99)).toEqual(['activity', 'radio', 'now'])
    expect(moveTo(['now', 'activity', 'radio'], 'now', -3)).toEqual(['now', 'activity', 'radio'])
    const l = { order: [...CARD_IDS], hidden: ['activity' as const] }
    // Skips the hidden Activity card.
    expect(moveBy(l, 'now', 1)).toEqual(['activity', 'radio', 'now', 'modes', 'networks', 'services', 'health', 'satellites'])
    expect(moveBy(l, 'now', -1)).toEqual([...CARD_IDS])
    expect(moveBy(l, 'satellites', 1)).toEqual([...CARD_IDS])
    // An unavailable card is skipped too, and keeps its slot.
    const shown = availableCards({ 'gps.sky_card': false })
    expect(moveBy(l, 'health', 1, shown)).toEqual([...CARD_IDS])
    const sat = { order: ['now', 'satellites', 'radio'] as CardId[], hidden: [] }
    expect(moveBy(sat, 'radio', -1, shown)).toEqual(['radio', 'now', 'satellites'])
  })
})

describe('optional cards (#296 part B)', () => {
  it('are available only while the hotspot offers what they need', () => {
    expect(CARDS.satellites.optional).toEqual({ needs: { feature: 'gps.sky_card' }, hint: 'dashboard.addCard.needsSkyCard' })
    expect(isAvailable('satellites', { 'gps.sky_card': true })).toBe(true)
    expect(isAvailable('satellites', { 'gps.sky_card': false })).toBe(false)
    // The built-in cards need nothing.
    expect(isAvailable('now', { 'gps.sky_card': false })).toBe(true)
    expect(availableCards({ 'gps.sky_card': false })).toEqual(CARD_IDS.filter((id) => id !== 'satellites'))
    expect(availableCards({ 'gps.sky_card': true })).toEqual([...CARD_IDS])
  })

  it('come last for a layout saved before they existed, and the default stays stored as nothing', () => {
    const old = parseLayout(JSON.stringify({ order: ['health', 'now'], hidden: [] }))
    expect(old.order.at(-1)).toBe('satellites')
    expect(isDefault(defaultLayout())).toBe(true)
    expect(defaultLayout().order.at(-1)).toBe('satellites')
  })
})

describe('page fit (phone and tablet)', () => {
  it('fills phone pages by size: Now, Activity and Radio alone, Modes with Networks, then Satellites', () => {
    expect(defaultPaged('phone').pages).toEqual([['now'], ['activity'], ['radio'], ['modes', 'networks'], ['satellites']])
    expect(pageLabel(['modes', 'networks'])).toBe('Modes & Networks')
  })

  it('puts two cards on a tablet page (two columns)', () => {
    expect(defaultPaged('tablet').pages).toEqual([
      ['now', 'activity'],
      ['radio', 'modes'],
      ['networks', 'services'],
      ['health', 'satellites'],
    ])
  })

  it('pushes overflow to the next page, and drops empty pages', () => {
    expect(fitPages([['modes', 'now', 'networks'], [], ['activity']], 'phone')).toEqual([
      ['modes'],
      ['now'],
      ['networks'],
      ['activity'],
    ])
    expect(fitPages([['radio', 'networks', 'now', 'activity']], 'tablet')).toEqual([
      ['radio', 'networks'],
      ['now', 'activity'],
    ])
    expect(fitPages([], 'phone')).toEqual([])
  })

  it('never exceeds a page and keeps the order, for every arrangement', () => {
    const size = { now: 2, activity: 2, radio: 2, modes: 1, networks: 1, services: 2, health: 2, satellites: 2 } as const
    const perms = (xs: (keyof typeof size)[]): (keyof typeof size)[][] =>
      xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r]))
    for (const order of perms(cardsFor('phone'))) {
      const pages = fitPages([order], 'phone')
      expect(pages.flat()).toEqual(order)
      for (const page of pages) {
        expect(page.reduce((n, id) => n + size[id], 0)).toBeLessThanOrEqual(2)
      }
    }
  })
})

describe('paged layout persistence and editing', () => {
  it('keeps phone and tablet layouts apart from each other and from desktop', () => {
    const s = memory()
    const phone = hidePaged(defaultPaged('phone'), 'modes', 'phone')
    savePaged(s, 'phone', phone)
    expect(loadPaged(s, 'phone')).toEqual(phone)
    expect(loadPaged(s, 'tablet')).toEqual(defaultPaged('tablet'))
    expect(loadLayout(s)).toEqual(defaultLayout())
    savePaged(s, 'phone', defaultPaged('phone'))
    expect(s.data.has(layoutKey('phone'))).toBe(false)
  })

  it('validates stored pages: cards a phone does not show, unknown ids and duplicates go, missing cards come back', () => {
    const raw = JSON.stringify({
      pages: [['services', 'networks', 'bogus'], ['networks', 'now'], 'x'],
      hidden: ['health', 'activity'],
    })
    expect(parsePaged(raw, 'phone')).toEqual({
      pages: [['networks'], ['now'], ['radio'], ['modes'], ['satellites']],
      hidden: ['activity'],
    })
    for (const bad of [null, '{', 'null', '[]']) {
      const got = parsePaged(bad, 'phone')
      expect(got.pages.flat().sort()).toEqual(cardsFor('phone').sort())
    }
    expect(loadPaged(broken, 'tablet')).toEqual(defaultPaged('tablet'))
    expect(() => savePaged(broken, 'phone', defaultPaged('phone'))).not.toThrow()
  })

  it('reorders within a page', () => {
    const l: PagedLayout = { pages: [['modes', 'networks']], hidden: [] }
    expect(moveInPage(l, 'networks', -1).pages).toEqual([['networks', 'modes']])
    expect(moveInPage(l, 'modes', -1).pages).toEqual([['modes', 'networks']])
    expect(moveInPage(l, 'now', 1)).toBe(l)
  })

  it('moves cards between pages, refitting', () => {
    const l = defaultPaged('phone') // [now] [activity] [radio] [modes, networks] [satellites]
    // Back onto Radio's page: Radio, which no longer fits, moves on instead.
    expect(moveToPage(l, 'modes', -1, 'phone').pages).toEqual([['now'], ['activity'], ['modes'], ['radio'], ['networks'], ['satellites']])
    expect(moveToPage(l, 'now', 1, 'phone').pages).toEqual([['activity'], ['now'], ['radio'], ['modes', 'networks'], ['satellites']])
    expect(moveToPage(l, 'networks', 1, 'phone').pages).toEqual([['now'], ['activity'], ['radio'], ['modes'], ['networks'], ['satellites']])
    expect(moveToPage(l, 'now', -1, 'phone')).toBe(l)
    expect(moveToPage(l, 'services', 1, 'phone')).toBe(l)
    const t = defaultPaged('tablet')
    expect(moveToPage(t, 'now', 1, 'tablet').pages).toEqual([
      ['activity'],
      ['now', 'radio'],
      ['modes', 'networks'],
      ['services', 'health'],
      ['satellites'],
    ])
    expect(moveToPage(t, 'radio', -1, 'tablet').pages).toEqual([
      ['now', 'radio'],
      ['activity', 'modes'],
      ['networks', 'services'],
      ['health', 'satellites'],
    ])

  })

  it('hides and shows cards', () => {
    const hidden = hidePaged(defaultPaged('phone'), 'activity', 'phone')
    expect(hidden).toEqual({ pages: [['now'], ['radio'], ['modes', 'networks'], ['satellites']], hidden: ['activity'] })
    expect(showPaged(hidden, 'activity', 'phone')).toEqual({
      pages: [['now'], ['radio'], ['modes', 'networks'], ['satellites'], ['activity']],
      hidden: [],
    })
  })

  it('remembers the last page per device class, within range', () => {
    const s = memory()
    savePage(s, 'phone', 2)
    expect(s.data.get(pageKey('phone'))).toBe('2')
    expect(loadPage(s, 'phone', 3)).toBe(2)
    expect(loadPage(s, 'phone', 2)).toBe(0)
    expect(loadPage(s, 'tablet', 3)).toBe(0)
    savePage(s, 'phone', 0)
    expect(s.data.has(pageKey('phone'))).toBe(false)
    s.data.set(pageKey('phone'), 'x')
    expect(loadPage(s, 'phone', 3)).toBe(0)
    expect(loadPage(broken, 'phone', 3)).toBe(0)
  })
})

describe('packPages (decision 81)', () => {
  const h: Record<string, number> = { a: 300, b: 200, c: 250, d: 100, e: 600 }
  const height = (id: string) => h[id] ?? 0

  it('fills one column per page on a phone, in order, as many as fit', () => {
    expect(packPages(['a', 'b', 'c', 'd'], height, 520, 1, 10)).toEqual([['a', 'b'], ['c', 'd']])
  })

  it('fills two columns top to bottom on a tablet, then the next page', () => {
    expect(packPages(['a', 'b', 'c', 'd', 'a'], height, 520, 2, 10)).toEqual([['a', 'b', 'c', 'd'], ['a']])
  })

  it('keeps everything on one page when it fits', () => {
    expect(packPages(['a', 'b'], height, 510, 1, 10)).toEqual([['a', 'b']])
    expect(packPages([], height, 510, 1, 10)).toEqual([])
  })

  it('gives a card taller than a page a column of its own', () => {
    expect(packPages(['e', 'a', 'b'], height, 520, 1, 10)).toEqual([['e'], ['a', 'b']])
  })
})
