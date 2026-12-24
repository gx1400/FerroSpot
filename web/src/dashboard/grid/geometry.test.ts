import { describe, expect, it } from 'vitest'
import {
  bottom,
  clampSize,
  collides,
  compactUp,
  firstFit,
  type Item,
  moveTo,
  pushDown,
  readingOrder,
  resizeTo,
  restore,
  settle,
  step,
  widthRuleViolations,
} from './geometry.ts'

const card = (id: string, x: number, y: number, w: number, h: number): Item => ({ id, x, y, w, h })
const at = (items: readonly Item[], id: string) => items.find((i) => i.id === id)
const loose = { minW: 1, minH: 1 }

// A: 0-6 × 0-4, B: 0-6 × 4-8, C: 6-12 × 0-3
const stack = [card('a', 0, 0, 6, 4), card('b', 0, 4, 6, 4), card('c', 6, 0, 6, 3)]

describe('grid geometry (#426)', () => {
  it('tells overlapping cells from touching ones', () => {
    expect(collides(card('a', 0, 0, 2, 2), card('b', 1, 1, 2, 2))).toBe(true)
    expect(collides(card('a', 0, 0, 2, 2), card('b', 2, 0, 2, 2))).toBe(false)
    expect(collides(card('a', 0, 0, 2, 2), card('b', 0, 2, 2, 2))).toBe(false)
    expect(bottom([])).toBe(0)
    expect(bottom(stack)).toBe(8)
  })

  it('reads top to bottom, then from the inline start', () => {
    const out = readingOrder([card('b', 6, 0, 1, 1), card('c', 0, 1, 1, 1), card('a', 0, 0, 1, 1)])
    expect(out.map((i) => i.id)).toEqual(['a', 'b', 'c'])
  })

  it('compacts up into free rows in the same columns only, never sideways', () => {
    const out = compactUp([card('a', 0, 5, 6, 4), card('b', 0, 12, 6, 4), card('c', 6, 9, 3, 3)])
    expect(out).toEqual([card('a', 0, 0, 6, 4), card('c', 6, 0, 3, 3), card('b', 0, 4, 6, 4)])
    // A compacted layout stays as it is.
    expect(compactUp(stack)).toEqual(readingOrder(stack))
  })

  it('compacting overlapping cards moves the later one down', () => {
    const out = compactUp([card('a', 0, 0, 4, 4), card('b', 2, 2, 4, 4)])
    expect(out).toEqual([card('a', 0, 0, 4, 4), card('b', 2, 4, 4, 4)])
  })

  it('pushes the cards in the way down, cascading', () => {
    const out = pushDown(stack, card('c', 0, 0, 12, 2))
    expect(out).toEqual([card('c', 0, 0, 12, 2), card('a', 0, 2, 6, 4), card('b', 0, 6, 6, 4)])
  })

  it('lets a card dragged down pass the one under it when there is room above', () => {
    // A dragged from row 0 to row 4: B goes above it instead of under it.
    const out = pushDown(stack, card('a', 0, 4, 6, 4), stack[0])
    expect(at(out, 'b')).toEqual(card('b', 0, 0, 6, 4))
    // Not enough room above (dragged only to row 2): B is pushed down.
    expect(at(pushDown(stack, card('a', 0, 2, 6, 4), stack[0]), 'b')).toEqual(card('b', 0, 6, 6, 4))
  })

  it('settles a move and counts the cards it pushed down', () => {
    const out = settle(stack, card('c', 0, 0, 6, 3))
    expect(out.items).toEqual([card('c', 0, 0, 6, 3), card('a', 0, 3, 6, 4), card('b', 0, 7, 6, 4)])
    expect(out.pushed).toBe(2)
  })

  it('moves a card to a cell, clamped to the grid edge', () => {
    expect(at(moveTo(stack, 'c', 3, 9, 12).items, 'c')).toEqual(card('c', 3, 8, 6, 3))
    const edge = moveTo(stack, 'c', 9, 0, 12)
    expect(at(edge.items, 'c')).toEqual(card('c', 6, 0, 6, 3))
    expect(edge.limit).toBe('edge')
    expect(at(moveTo(stack, 'c', 6, -3, 12).items, 'c')?.y).toBe(0)
    expect(() => moveTo(stack, 'zz', 0, 0, 12)).toThrow('no card zz')
  })

  it('clamps a size to the card limits and the grid, naming the limit', () => {
    const lim = { minW: 3, minH: 2, maxW: 8, maxH: 6 }
    expect(clampSize(card('a', 0, 0, 4, 4), lim, 12)).toEqual({ w: 4, h: 4 })
    expect(clampSize(card('a', 0, 0, 2, 4), lim, 12)).toEqual({ w: 3, h: 4, limit: 'min' })
    expect(clampSize(card('a', 0, 0, 4, 1), lim, 12)).toEqual({ w: 4, h: 2, limit: 'min' })
    expect(clampSize(card('a', 0, 0, 9, 4), lim, 12)).toEqual({ w: 8, h: 4, limit: 'max' })
    expect(clampSize(card('a', 0, 0, 4, 7), lim, 12)).toEqual({ w: 4, h: 6, limit: 'max' })
    expect(clampSize(card('a', 6, 0, 7, 4), lim, 12)).toEqual({ w: 6, h: 4, limit: 'edge' })
    expect(clampSize(card('a', 0, 0, 13, 40), loose, 12)).toEqual({ w: 12, h: 40, limit: 'edge' })
  })

  it('resizes, pushing the cards under it down', () => {
    const out = resizeTo(stack, 'a', 6, 6, loose, 12)
    expect(at(out.items, 'b')).toEqual(card('b', 0, 6, 6, 4))
    expect(out.pushed).toBe(1)
    expect(out.limit).toBeUndefined()
    expect(resizeTo(stack, 'a', 2, 4, { minW: 3, minH: 1 }, 12).limit).toBe('min')
  })

  it('moves one cell per arrow key and stops at the edges', () => {
    const right = step(stack, 'a', { dx: 1 }, loose, 12)
    expect(at(right.items, 'a')).toEqual(card('a', 1, 0, 6, 4))
    expect(at(right.items, 'c')).toEqual(card('c', 6, 4, 6, 3)) // pushed down
    expect(right.pushed).toBe(1)
    expect(step(stack, 'a', { dx: -1 }, loose, 12)).toEqual({ items: readingOrder(stack), pushed: 0, limit: 'edge' })
    expect(step(stack, 'c', { dx: 1 }, loose, 12).limit).toBe('edge')
    expect(step(stack, 'a', { dy: -1 }, loose, 12).limit).toBe('edge')
    expect(step(stack, 'a', {}, loose, 12).limit).toBe('edge')
  })

  it('a vertical step moves past the next card despite gravity', () => {
    const down = step(stack, 'a', { dy: 1 }, loose, 12)
    expect(at(down.items, 'a')).toEqual(card('a', 0, 4, 6, 4))
    expect(at(down.items, 'b')).toEqual(card('b', 0, 0, 6, 4))
    const up = step(down.items, 'a', { dy: -1 }, loose, 12)
    expect(readingOrder(up.items)).toEqual(readingOrder(stack))
    // The lowest card in its columns can't go further down.
    expect(step(stack, 'b', { dy: 1 }, loose, 12).limit).toBe('edge')
  })

  // Down passes the card directly under the stepped one, not some other card
  // that the pass rule lets jump (review of #549, round 1).
  const shareCol = (a: Item, b: Item) => a.x < b.x + b.w && b.x < a.x + a.w
  const nextBelow = (items: readonly Item[], it: Item) =>
    readingOrder(items.filter((b) => b.id !== it.id && shareCol(b, it) && b.y >= it.y + it.h))[0]
  const downKeepsOrder = (items: readonly Item[], id: string) => {
    const it = at(items, id)!
    const next = nextBelow(items, it)
    const out = step(items, id, { dy: 1 }, loose, 12)
    if (!next) return out.limit === 'edge' && same(out.items, readingOrder(items))
    const a = at(out.items, id)!
    const b = at(out.items, next.id)!
    return out.limit === undefined && b.y + b.h <= a.y
  }
  const same = (a: readonly Item[], b: readonly Item[]) => JSON.stringify(a) === JSON.stringify(b)

  it('steps Down past the card directly under it', () => {
    const a = [card('c', 0, 0, 3, 2), card('a', 6, 0, 3, 3), card('b', 0, 3, 12, 1), card('d', 6, 4, 3, 1)]
    expect(downKeepsOrder(a, 'c')).toBe(true)
    const b = [card('a', 0, 0, 6, 4), card('b', 10, 0, 2, 3), card('c', 5, 4, 6, 6), card('d', 4, 10, 3, 5)]
    expect(downKeepsOrder(b, 'a')).toBe(true)
  })

  it('keeps the Down-step order on random layouts', () => {
    let seed = 549
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return (seed >>> 8) % n
    }
    for (let run = 0; run < 2000; run += 1) {
      const raw = Array.from({ length: 2 + rnd(6) }, (_, n) => {
        const w = 1 + rnd(12)
        return card(`k${n}`, rnd(13 - w), rnd(12), w, 1 + rnd(6))
      })
      const items = compactUp(raw)
      for (const it of items) {
        expect(downKeepsOrder(items, it.id), JSON.stringify({ items, id: it.id })).toBe(true)
        // Up from any row but the top always changes the layout.
        const up = step(items, it.id, { dy: -1 }, loose, 12)
        expect(same(up.items, items)).toBe(it.y === 0)
      }
    }
  })

  it('resizes one cell per Shift+arrow, reporting the limits', () => {
    expect(at(step(stack, 'a', { dh: 1 }, loose, 12).items, 'a')?.h).toBe(5)
    expect(step(stack, 'a', { dw: -1 }, { minW: 6, minH: 1 }, 12).limit).toBe('min')
    expect(step(stack, 'c', { dw: 1 }, loose, 12).limit).toBe('edge')
    expect(step(stack, 'a', { dh: 1 }, { minW: 1, minH: 1, maxH: 4 }, 12).limit).toBe('max')
  })

  it('finds the first free spot from the top, then from the inline start', () => {
    expect(firstFit(stack, 6, 4, 12)).toEqual({ x: 6, y: 3, w: 6, h: 4 })
    expect(firstFit(stack, 7, 2, 12)).toEqual({ x: 0, y: 8, w: 7, h: 2 })
    expect(firstFit([], 20, 2, 12)).toEqual({ x: 0, y: 0, w: 12, h: 2 })
  })

  it('handles a huge stored row or height at once', () => {
    expect(at(compactUp([card('a', 0, 0, 6, 4), card('b', 0, 1e12, 6, 4)]), 'b')?.y).toBe(4)
    expect(firstFit([card('a', 0, 0, 12, 1e12)], 6, 2, 12)).toEqual({ x: 0, y: 1e12, w: 6, h: 2 })
  })

  it('puts a returning card back in its slot, pushing others down', () => {
    const without = compactUp(stack.filter((i) => i.id !== 'a'))
    expect(at(without, 'b')?.y).toBe(0)
    expect(restore(without, stack[0]!)).toEqual(readingOrder(stack))
  })

  it('checks the width rule', () => {
    // Two cards under a wide one fill its width: fine.
    const ok = [card('wide', 0, 0, 6, 4), card('l', 0, 4, 3, 2), card('r', 3, 4, 3, 2), card('next', 0, 6, 6, 2)]
    expect(widthRuleViolations(ok)).toEqual([])
    expect(widthRuleViolations([])).toEqual([])
    // A narrow card under part of a wide one, with space beside it.
    expect(widthRuleViolations([card('wide', 0, 0, 6, 4), card('half', 0, 4, 3, 2)])).toEqual([
      { above: ['wide'], below: ['half'] },
    ])
    // A card under two stacks spanning only part of them.
    expect(widthRuleViolations([card('l', 0, 0, 6, 4), card('r', 6, 0, 6, 4), card('mid', 3, 4, 6, 2)])).toEqual([
      { above: ['l', 'r'], below: ['mid'] },
    ])
    // Two cards with a gap between them over one wide card.
    expect(widthRuleViolations([card('l', 0, 0, 3, 4), card('r', 4, 0, 3, 4), card('w', 0, 4, 7, 2)])).toEqual([
      { above: ['l', 'r'], below: ['w'] },
    ])
  })
})
