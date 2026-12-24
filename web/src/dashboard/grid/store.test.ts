import { describe, expect, it } from 'vitest'
import { COLUMNS, specIn } from './breakpoints.ts'
import { compactUp, type Item, widthRuleViolations } from './geometry.ts'
import {
  DEFAULT_ITEMS,
  defaultGrid,
  GRID_SPECS,
  type GridLayout,
  hideCard,
  MAX_ROWS,
  migrateV1,
  parseGrid,
  serializeGrid,
  showCard,
  type Specs,
  viewItems,
} from './store.ts'

const card = (id: string, x: number, y: number, w: number, h: number): Item => ({ id, x, y, w, h })
const at = (items: readonly Item[], id: string) => items.find((i) => i.id === id)
const wide = defaultGrid(GRID_SPECS, 'desktop')
const fallback: GridLayout = { version: 2, items: [], hidden: [] }
const parse = (v: unknown, specs: Specs = GRID_SPECS) => parseGrid(JSON.stringify(v), specs, 12, fallback)

describe('grid layout store (#426)', () => {
  it('has a default for every card, within its limits, compact and overlap-free', () => {
    expect(DEFAULT_ITEMS.map((i) => i.id).sort()).toEqual(Object.keys(GRID_SPECS).sort())
    for (const i of DEFAULT_ITEMS) {
      const s = GRID_SPECS[i.id]!
      expect([i.w, i.h]).toEqual([s.w, s.h])
      expect(i.w).toBeGreaterThanOrEqual(s.minW)
    }
    expect(wide.items).toEqual(compactUp(DEFAULT_ITEMS))
  })

  it('keeps the width rule by default, wide and narrow', () => {
    const narrow = defaultGrid(GRID_SPECS, 'desktopNarrow')
    expect(widthRuleViolations(wide.items)).toEqual([])
    expect(widthRuleViolations(narrow.items)).toEqual([])
    for (const i of narrow.items) {
      expect(i.x + i.w).toBeLessThanOrEqual(COLUMNS.desktopNarrow)
      expect(i.w).toBeGreaterThanOrEqual(specIn(GRID_SPECS[i.id]!, 8).minW)
    }
    expect(at(narrow.items, 'networks')).toEqual(card('networks', 0, 16, 2, 8))
  })

  it('places cards that have no default slot in the first free spot', () => {
    const specs = { now: GRID_SPECS.now!, extra: { w: 6, h: 2, minW: 1, minH: 1 } }
    expect(defaultGrid(specs, 'desktop').items).toEqual([card('extra', 0, 0, 6, 2), card('now', 6, 0, 6, 6)])
  })

  it('round-trips a layout through storage', () => {
    const l = hideCard(wide, 'services')
    expect(parseGrid(serializeGrid(l), GRID_SPECS, 12, fallback)).toEqual(l)
    const extra = serializeGrid({ ...l, items: [{ ...l.items[0]!, extra: 1 } as Item] })
    expect(JSON.parse(extra).items[0]).not.toHaveProperty('extra')
  })

  it('falls back on anything unreadable', () => {
    for (const raw of [null, 'not json', '7', 'null', '{"version":3,"items":[]}', '{"version":2}']) {
      expect(parseGrid(raw, GRID_SPECS, 12, fallback)).toBe(fallback)
    }
  })

  it('drops unknown, duplicate and malformed items, clamps sizes and appends new cards', () => {
    const specs = {
      a: { w: 4, h: 2, minW: 3, minH: 2, maxW: 6 },
      b: { w: 6, h: 3, minW: 1, minH: 1, maxH: 4 },
      c: { w: 12, h: 1, minW: 1, minH: 1 },
    }
    const out = parse(
      {
        version: 2,
        items: [
          { id: 'a', x: 11, y: 5, w: 9, h: 1 },
          { id: 'a', x: 0, y: 0, w: 4, h: 2 },
          { id: 'zz', x: 0, y: 0, w: 1, h: 1 },
          { id: 'b', x: 0, y: 0, w: 1.5, h: 1 },
          { id: 'b', x: 0, y: -1, w: 2, h: 1 },
          { id: 'b', x: 0, y: 0, w: 0, h: 1 },
          { id: 'b', x: 0, y: 0, w: 2, h: 0 },
          { id: 'b', x: '0', y: 0, w: 2, h: 1 },
          { x: 0 },
          null,
          'b',
          { id: 'b', x: 0, y: 0, w: 2, h: 9 },
        ],
        hidden: ['zz', 7, 'c', 'c'],
      },
      specs,
    )
    expect(out).toEqual({ version: 2, items: [card('b', 0, 0, 2, 4), card('a', 6, 0, 6, 2)], hidden: ['c'] })
    // A hidden card that also has a slot counts as shown.
    expect(parse({ version: 2, items: [{ id: 'a', x: 0, y: 0, w: 4, h: 2 }], hidden: ['a'] }, specs).hidden).toEqual([])
  })

  it('pushes overlapping stored cards apart and compacts', () => {
    const specs = { a: GRID_SPECS.now!, b: GRID_SPECS.now! }
    const items = [card('a', 0, 3, 6, 6), card('b', 2, 4, 6, 6)]
    const out = parse({ version: 2, items, hidden: [] }, specs)
    expect(out.items).toEqual([card('a', 0, 0, 6, 6), card('b', 2, 6, 6, 6)])
  })

  // Stored data the grid can't draw (#550 round 1): ids named like
  // Object.prototype members, and cells past MAX_ROWS or past safe integers.
  // Each gives exactly the eight cards, every cell a safe integer, none hidden.
  it.each([
    ['constructor as an item id', '{"version":2,"items":[{"id":"constructor","x":0,"y":0,"w":1,"h":1}],"hidden":[]}'],
    ['__proto__ as an item id', '{"version":2,"items":[{"id":"__proto__","x":0,"y":0,"w":1,"h":1}],"hidden":[]}'],
    ['toString in hidden', '{"version":2,"items":[],"hidden":["toString"]}'],
    ['valueOf in a v1 order', '{"order":["valueOf","now"],"hidden":[]}'],
    ['hasOwnProperty in v1 hidden', '{"order":["now"],"hidden":["hasOwnProperty"]}'],
    ['h 1e12', '{"version":2,"items":[{"id":"now","x":0,"y":0,"w":6,"h":1e12}],"hidden":[]}'],
    [
      'y and h 1e300',
      '{"version":2,"items":[{"id":"now","x":0,"y":1e300,"w":6,"h":1e300},{"id":"radio","x":0,"y":1e300,"w":6,"h":1e300}],"hidden":[]}',
    ],
    ['x and w 1e300', '{"version":2,"items":[{"id":"now","x":1e300,"y":0,"w":1e300,"h":6}],"hidden":[]}'],
  ])('keeps only real cards with drawable cells: %s', (_, raw) => {
    const out = parseGrid(raw, GRID_SPECS, 12, fallback)
    expect(out.items.map((i) => i.id).sort()).toEqual(Object.keys(GRID_SPECS).sort())
    for (const i of out.items) {
      for (const v of [i.x, i.y, i.w, i.h]) expect(Number.isSafeInteger(v)).toBe(true)
      expect(i.y + i.h).toBeLessThanOrEqual(MAX_ROWS * out.items.length)
    }
    expect(out.hidden).toEqual([])
  })

  it('keeps a card at the row limit and re-adds one past it at its default size', () => {
    const ok = parse({ version: 2, items: [card('now', 0, 0, 6, MAX_ROWS)], hidden: [] })
    expect(at(ok.items, 'now')).toEqual(card('now', 0, 0, 6, MAX_ROWS))
    const past = parse({ version: 2, items: [card('now', 0, 0, 4, MAX_ROWS + 1)], hidden: [] })
    const s = GRID_SPECS.now!
    expect([at(past.items, 'now')!.w, at(past.items, 'now')!.h]).toEqual([s.w, s.h])
  })

  it('migrates a v1 layout without a step, keeping hidden cards hidden', () => {
    const v1 = { order: ['now', 'activity', 'gone', 'now'], hidden: ['radio'] }
    const out = parseGrid(JSON.stringify(v1), GRID_SPECS, 12, fallback)
    expect(out).toEqual(migrateV1(['now', 'activity'], ['radio'], GRID_SPECS, 12))
    expect(out.hidden).toEqual(['radio'])
    expect(at(out.items, 'radio')).toBeUndefined()
    expect(out.items.slice(0, 2)).toEqual([card('now', 0, 0, 6, 6), card('activity', 6, 0, 6, 16)])
    expect(out.items).toHaveLength(Object.keys(GRID_SPECS).length - 1)
    expect(compactUp(out.items)).toEqual(out.items)
    expect(parseGrid('{"order":[]}', GRID_SPECS, 12, fallback).hidden).toEqual([])
  })

  it('hides a card (others compact up) and shows it again in the first free spot', () => {
    const hidden = hideCard(wide, 'activity')
    expect(hidden.hidden).toEqual(['activity'])
    expect(at(hidden.items, 'networks')?.y).toBe(0)
    expect(hideCard(hidden, 'activity').hidden).toEqual(['activity'])
    const shown = showCard(hidden, 'activity', GRID_SPECS, 12)
    expect(shown.hidden).toEqual([])
    expect(at(shown.items, 'activity')).toEqual(card('activity', 0, 18, 6, 16))
  })

  it('draws folded cards at their header and leaves out cards whose mode is off', () => {
    const folded = viewItems(wide.items, { folded: ['activity'], foldedRows: 2 })
    expect(at(folded, 'activity')?.h).toBe(2)
    expect(at(folded, 'networks')?.y).toBe(2) // under it, moved up
    expect(at(folded, 'radio')?.y).toBe(6) // other columns stay
    // Unfolding draws the stored layout again.
    expect(viewItems(wide.items, {})).toEqual(wide.items)
    const off = viewItems(wide.items, { absent: ['satellites'] })
    expect(at(off, 'satellites')).toBeUndefined()
    expect(at(off, 'services')?.y).toBe(24)
    expect(viewItems(wide.items, { folded: ['now'] }).find((i) => i.id === 'now')?.h).toBe(2)
    // A header taller than the card never makes a folded card grow.
    expect(at(viewItems(wide.items, { folded: ['now'], foldedRows: 9 }), 'now')?.h).toBe(6)
  })
})
