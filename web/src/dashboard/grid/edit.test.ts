import { describe, expect, it } from 'vitest'
import { editCard, MAX_CARD_ROWS } from './edit.ts'
import type { Item } from './geometry.ts'
import { defaultGrid, GRID_SPECS, MAX_ROWS } from './store.ts'

const at = (items: readonly Item[], id: string) => items.find((i) => i.id === id)
const wide = defaultGrid(GRID_SPECS, 'desktop')
const edit = (id: string, op: Parameters<typeof editCard>[2], from = wide, absent: string[] = []) =>
  editCard(from, id, op, absent, GRID_SPECS)

describe('an edit of the grid without dragging (#426)', () => {
  it('moves a card under the next one below, and up past the one above', () => {
    const down = edit('now', { dy: 1 })
    expect(down.changed).toBe(true)
    expect(down.item).toEqual({ id: 'now', x: 6, y: 18, w: 6, h: 13 })
    expect(at(down.layout.items, 'radio')?.y).toBe(0)
    const up = edit('now', { dy: -1 }, down.layout)
    expect(up.layout.items).toEqual(wide.items)
    expect(up.layout.hidden).toBe(wide.hidden)
    // Radio went under it again.
    expect(up.pushed).toBe(1)
  })

  it('moves a card one column over, the cards in its way down', () => {
    const right = edit('networks', { dx: 1 })
    expect(right.item).toEqual({ id: 'networks', x: 1, y: 17, w: 3, h: 8 })
    expect(at(right.layout.items, 'modes')?.y).toBe(25)
    // Modes, and Services and Satellites under it.
    expect(right.pushed).toBe(3)
  })

  it('changes nothing at an edge, and says which limit', () => {
    for (const [id, op] of [
      ['activity', { dy: -1 }],
      ['now', { dy: -1 }],
      ['satellites', { dy: 1 }],
      ['health', { dy: 1 }],
      ['activity', { dx: -1 }],
      ['now', { dx: 1 }],
      ['now', { dw: 1 }],
    ] as const) {
      const stopped = edit(id, op)
      expect(stopped).toMatchObject({ changed: false, pushed: 0, limit: 'edge' })
      expect(stopped.layout).toBe(wide)
    }
  })

  it('resizes by a cell, within the limits of the card', () => {
    const taller = edit('networks', { dh: 1 })
    expect(taller.item.h).toBe(9)
    expect(at(taller.layout.items, 'services')?.y).toBe(26)
    expect(taller.pushed).toBe(2)
    const narrow = edit('now', { dw: -1 })
    expect(narrow.item).toMatchObject({ x: 6, w: 5 })
    // Networks is as narrow as it goes; a card at its smallest height too.
    expect(edit('networks', { dw: -1 })).toMatchObject({ changed: false, limit: 'min' })
    const least = edit('modes', { rows: 1 })
    expect(least.item.h).toBe(GRID_SPECS.modes!.minH)
    expect(edit('modes', { dh: -1 }, least.layout)).toMatchObject({ changed: false, limit: 'min' })
  })

  it('never makes a card taller than a stored layout can hold', () => {
    const most = edit('radio', { rows: 900 })
    expect(most.item.h).toBe(MAX_CARD_ROWS)
    expect(edit('radio', { dh: 1 }, most.layout)).toMatchObject({ changed: false, limit: 'max' })
    expect(Object.keys(GRID_SPECS).length * MAX_CARD_ROWS).toBeLessThanOrEqual(MAX_ROWS)
  })

  it('fits a card to a height in rows, the cards under it following', () => {
    const fit = edit('activity', { rows: 12 })
    expect(fit.item.h).toBe(12)
    expect(at(fit.layout.items, 'networks')?.y).toBe(12)
    // The same height again changes nothing.
    expect(edit('activity', { rows: 12 }, fit.layout).changed).toBe(false)
  })

  it('steps among the cards that are drawn: a card whose mode is off keeps its cell', () => {
    // Satellites is under Services, but off: Services is the last one drawn.
    expect(edit('services', { dy: 1 }, wide, ['satellites']).changed).toBe(false)
    const sat = at(wide.items, 'satellites')
    const up = edit('services', { dy: -1 }, wide, ['satellites'])
    expect(up.item.y).toBe(17)
    expect(at(up.layout.items, 'networks')?.y).toBe(30)
    expect(at(up.layout.items, 'satellites')).toEqual(sat)
  })
})
