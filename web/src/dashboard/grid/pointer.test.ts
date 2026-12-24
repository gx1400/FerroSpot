import { describe, expect, it } from 'vitest'
import { fitRows, inlineOffset, keyDelta, pitch, snapCell, snapSize } from './pointer.ts'

describe('grid pointer and keys (#426)', () => {
  const m = { width: 1176, cols: 12, rowHeight: 24, gap: 12 }

  it('snaps px offsets and sizes to cells', () => {
    expect(pitch(m)).toEqual({ x: 99, y: 36 })
    expect(snapCell(0, 0, m)).toEqual({ x: 0, y: 0 })
    expect(snapCell(150, 53, m)).toEqual({ x: 2, y: 1 })
    expect(snapCell(-40, -40, m)).toEqual({ x: 0, y: 0 })
    // 6 columns are 6 × 87 + 5 gaps = 582 px.
    expect(snapSize(582, 24 * 4 + 12 * 3, m)).toEqual({ w: 6, h: 4 })
    expect(snapSize(5, 5, m)).toEqual({ w: 1, h: 1 })
  })

  it('measures from the inline start in both directions', () => {
    const rect = { left: 100, right: 1300 }
    expect(inlineOffset(250, rect, false)).toBe(150)
    expect(inlineOffset(250, rect, true)).toBe(1050)
  })

  it('fits rows to a content height within the limits', () => {
    expect(fitRows(130, m, { minW: 1, minH: 2 })).toBe(4)
    expect(fitRows(10, m, { minW: 1, minH: 2 })).toBe(2)
    expect(fitRows(1000, m, { minW: 1, minH: 2, maxH: 10 })).toBe(10)
  })

  it('maps arrow keys on each handle, with visual left and right in RTL', () => {
    expect(keyDelta('ArrowRight', false, 'move', false)).toEqual({ dx: 1 })
    expect(keyDelta('ArrowRight', false, 'move', true)).toEqual({ dx: -1 })
    expect(keyDelta('ArrowDown', false, 'move', false)).toEqual({ dy: 1 })
    expect(keyDelta('ArrowUp', true, 'move', false)).toEqual({ dh: -1 })
    expect(keyDelta('ArrowLeft', true, 'move', false)).toEqual({ dw: -1 })
    expect(keyDelta('ArrowLeft', false, 'resize', true)).toEqual({ dw: 1 })
    expect(keyDelta('ArrowDown', false, 'resize', false)).toEqual({ dh: 1 })
    expect(keyDelta('Enter', false, 'move', false)).toBeNull()
  })
})
