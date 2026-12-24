// The Satellites card's old display setting becomes its place in the layout
// (#296 part B), once.
import { afterEach, describe, expect, it } from 'vitest'
import { DISPLAY_KEY } from '../prefs/display.ts'
import { CARD_DEFAULTS, CARDS_KEY, createCardPref } from './collapse.ts'
import { layoutKey } from './layout.ts'
import { DEFAULT_OWNER, OWNER_KEY } from './layoutSync.ts'
import { migrateSatellitesPref } from './migrate.ts'

const store = window.localStorage
const DESKTOP = layoutKey('desktop')
const display = (v: unknown) => store.setItem(DISPLAY_KEY, JSON.stringify(v))

afterEach(() => store.clear())

describe('migrateSatellitesPref', () => {
  it('hides the card in the desktop layout for Hidden, keeping the other display settings', () => {
    display({ clock: '12h', satellites: 'hidden' })
    store.setItem(DESKTOP, JSON.stringify({ order: ['health', 'now'], hidden: ['radio'] }))
    migrateSatellitesPref(store)
    expect(JSON.parse(store.getItem(DESKTOP)!).hidden).toEqual(['radio', 'satellites'])
    // The phone and tablet pages hide it too.
    for (const device of ['phone', 'tablet'] as const) {
      const paged = JSON.parse(store.getItem(layoutKey(device))!)
      expect(paged.hidden, device).toEqual(['satellites'])
      expect(paged.pages.flat(), device).not.toContain('satellites')
    }
    expect(JSON.parse(store.getItem(DISPLAY_KEY)!)).toEqual({ clock: '12h' })
    // Once: a second run changes nothing.
    const after = store.getItem(DESKTOP)
    migrateSatellitesPref(store)
    expect(store.getItem(DESKTOP)).toBe(after)
  })

  it('folds the card for Folded, and drops the key when nothing else was set', () => {
    const cards = createCardPref()
    display({ satellites: 'folded' })
    migrateSatellitesPref(store, cards)
    expect(cards.get().collapsed).toEqual([...CARD_DEFAULTS.collapsed, 'satellites'])
    expect(JSON.parse(store.getItem(CARDS_KEY)!).collapsed).toContain('satellites')
    expect(store.getItem(DISPLAY_KEY)).toBeNull()
    expect(store.getItem(DESKTOP)).toBeNull()
    expect(store.getItem(layoutKey('phone'))).toBeNull()
  })

  it('leaves the layout alone for Open, an already hidden card, and anything else', () => {
    display({ satellites: 'shown' })
    migrateSatellitesPref(store)
    expect(store.getItem(DESKTOP)).toBeNull()
    expect(store.getItem(DISPLAY_KEY)).toBeNull()

    store.setItem(DESKTOP, JSON.stringify({ order: ['now'], hidden: ['satellites'] }))
    store.setItem(layoutKey('phone'), JSON.stringify({ pages: [['now']], hidden: ['satellites'] }))
    const phone = store.getItem(layoutKey('phone'))
    display({ satellites: 'hidden' })
    migrateSatellitesPref(store)
    expect(JSON.parse(store.getItem(DESKTOP)!).hidden).toEqual(['satellites'])
    // Already hidden on the phone: left as it was.
    expect(store.getItem(layoutKey('phone'))).toBe(phone)

    for (const raw of ['{', '[1]', 'null', JSON.stringify({ clock: '12h' })]) {
      store.setItem(DISPLAY_KEY, raw)
      migrateSatellitesPref(store)
      expect(store.getItem(DISPLAY_KEY), raw).toBe(raw)
    }
    store.removeItem(DISPLAY_KEY)
    expect(() => migrateSatellitesPref(store)).not.toThrow()
  })

  it("makes a layout taken from the station default this browser's own, so the default doesn't undo it", () => {
    store.setItem(OWNER_KEY, DEFAULT_OWNER)
    display({ satellites: 'hidden' })
    migrateSatellitesPref(store)
    expect(store.getItem(OWNER_KEY)).toBeNull()
    store.setItem(OWNER_KEY, DEFAULT_OWNER)
    display({ satellites: 'folded' })
    migrateSatellitesPref(store, createCardPref())
    expect(store.getItem(OWNER_KEY)).toBeNull()
    // Nothing changed (Open), or an account's layout: the mark stays.
    store.setItem(OWNER_KEY, DEFAULT_OWNER)
    display({ satellites: 'shown' })
    migrateSatellitesPref(store)
    expect(store.getItem(OWNER_KEY)).toBe(DEFAULT_OWNER)
    store.setItem(OWNER_KEY, 'admin')
    display({ satellites: 'folded' })
    migrateSatellitesPref(store, createCardPref())
    expect(store.getItem(OWNER_KEY)).toBe('admin')
  })

  it('gives up quietly when storage fails', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {},
      removeItem: () => {},
    }
    expect(() => migrateSatellitesPref(broken)).not.toThrow()
    const readOnly = {
      getItem: (k: string) => (k === DISPLAY_KEY ? JSON.stringify({ satellites: 'shown' }) : null),
      setItem: () => {},
      removeItem: () => {
        throw new Error('denied')
      },
    }
    expect(() => migrateSatellitesPref(readOnly)).not.toThrow()
  })
})
