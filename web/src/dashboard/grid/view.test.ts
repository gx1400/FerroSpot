import { describe, expect, it } from 'vitest'
import { COLUMNS } from './breakpoints.ts'
import { compactUp, type Item, widthRuleViolations } from './geometry.ts'
import { DEFAULT_ITEMS, defaultGrid, GRID_SPECS, hideCard, parseGrid } from './store.ts'
import { editCard } from './edit.ts'
import { cellStyle, drawnItems, FOLDED_LIMITS, serializeStored, storedGrid } from './view.ts'

const at = (items: readonly Item[], id: string) => items.find((i) => i.id === id)
const ids = (items: readonly Item[]) => items.map((i) => i.id)
const wide = defaultGrid(GRID_SPECS, 'desktop')

describe('what the desktop grid draws (#426)', () => {
  it('draws the station default when nothing is stored, or what is stored cannot be read', () => {
    expect(storedGrid(null, GRID_SPECS).items).toEqual(compactUp(DEFAULT_ITEMS))
    expect(storedGrid('not json', GRID_SPECS)).toEqual(wide)
    expect(storedGrid('{"version":3}', GRID_SPECS)).toEqual(wide)
  })

  it('lays an older { order, hidden } out in that order, without a step (NFR-12)', () => {
    const old = storedGrid(JSON.stringify({ order: ['health', 'now'], hidden: ['services'] }), GRID_SPECS)
    expect(old.hidden).toEqual(['services'])
    expect(ids(old.items).slice(0, 4)).toEqual(['health', 'now', 'activity', 'radio'])
    expect(at(old.items, 'health')).toEqual({ id: 'health', x: 0, y: 0, w: 6, h: 9 })
  })

  it('stores every cell, with the reading order the hotspot keeps beside it', () => {
    const moved = editCard(wide, 'radio', { dy: -1 }, [], GRID_SPECS).layout
    const stored = JSON.parse(serializeStored(hideCard(moved, 'modes')))
    expect(stored.version).toBe(2)
    expect(stored.hidden).toEqual(['modes'])
    expect(stored.items[1]).toEqual({ id: 'radio', x: 6, y: 0, w: 6, h: 18 })
    expect(stored.order.slice(0, 2)).toEqual(['activity', 'radio'])
    expect(stored.order.at(-1)).toBe('modes')
    // Read back as the same layout, cells and all.
    const back = storedGrid(serializeStored(moved), GRID_SPECS)
    expect(back).toEqual(parseGrid(serializeStored(moved), GRID_SPECS, COLUMNS.desktop, wide))
    expect(back.items).toEqual(moved.items)
  })

  it('draws the wide layout as it is, and the narrow one scaled to 8 columns', () => {
    expect(drawnItems(wide, 'desktop', GRID_SPECS, {})).toEqual(wide.items)
    const narrow = drawnItems(wide, 'desktopNarrow', GRID_SPECS, {})
    expect(at(narrow, 'activity')).toEqual({ id: 'activity', x: 0, y: 0, w: 4, h: 19 })
    expect(at(narrow, 'modes')).toEqual({ id: 'modes', x: 2, y: 19, w: 2, h: 9 })
    // A folded card is its header there too.
    const folded = drawnItems(wide, 'desktopNarrow', GRID_SPECS, { folded: { activity: 2 } })
    expect(at(folded, 'activity')!.h).toBe(2)
    expect(at(folded, 'networks')).toEqual({ id: 'networks', x: 0, y: 2, w: 2, h: 9 })
    expect(widthRuleViolations(narrow)).toEqual([])
    expect(Math.max(...narrow.map((i) => i.x + i.w))).toBe(COLUMNS.desktopNarrow)
  })

  it('leaves out a card whose mode is off and folds a card to its header, in its own columns', () => {
    const drawn = drawnItems(wide, 'desktop', GRID_SPECS, {
      absent: ['satellites'],
      folded: { activity: FOLDED_LIMITS.minH, networks: 3 },
    })
    expect(at(drawn, 'satellites')).toBeUndefined()
    expect(at(drawn, 'activity')?.h).toBe(2)
    // A header that wraps takes the rows it needs; the pair's other card stays.
    expect(at(drawn, 'networks')).toEqual({ id: 'networks', x: 0, y: 2, w: 3, h: 3 })
    expect(at(drawn, 'modes')).toEqual({ id: 'modes', x: 3, y: 2, w: 3, h: 8 })
    expect(at(drawn, 'services')?.y).toBe(10)
    expect(at(drawn, 'radio')?.y).toBe(13)
    // A header taller than the card never makes a folded card grow.
    expect(at(drawnItems(wide, 'desktop', GRID_SPECS, { folded: { modes: 20 } }), 'modes')?.h).toBe(8)
  })

  it('places a card by its cell, columns and rows from 1', () => {
    expect(cellStyle({ id: 'radio', x: 6, y: 12, w: 6, h: 18 })).toEqual({ gridColumn: '7 / span 6', gridRow: '13 / span 18' })
  })
})
