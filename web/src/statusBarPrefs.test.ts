// Per-browser status bar pill preferences (#186).
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  foldedCount,
  loadHidden,
  resetPillCache,
  resetPills,
  saveHidden,
  setPillShown,
  STATUS_BAR_KEY,
  useHiddenPills,
} from './statusBarPrefs.ts'

const memory = () => {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  }
}

describe('stored preferences', () => {
  it('reads only known pills and survives garbage', () => {
    const s = memory()
    expect(loadHidden(s).size).toBe(0)
    s.setItem(STATUS_BAR_KEY, '["freq","nope",3,"dmr"]')
    expect([...loadHidden(s)]).toEqual(['freq', 'dmr'])
    s.setItem(STATUS_BAR_KEY, '{"freq":true}')
    expect(loadHidden(s).size).toBe(0)
    s.setItem(STATUS_BAR_KEY, 'not json')
    expect(loadHidden(s).size).toBe(0)
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
    }
    expect(loadHidden(broken).size).toBe(0)
  })

  it('saves in bar order and removes the key when all are shown', () => {
    const s = memory()
    saveHidden(s, new Set(['ysf', 'host']))
    expect(s.getItem(STATUS_BAR_KEY)).toBe('["host","ysf"]')
    saveHidden(s, new Set())
    expect(s.getItem(STATUS_BAR_KEY)).toBeNull()
    const full = {
      setItem: () => {
        throw new Error('quota')
      },
      removeItem: () => {},
    }
    expect(() => saveHidden(full, new Set(['host']))).not.toThrow()
  })

  it('folds what the bar cannot show into +N per device class', () => {
    const all = ['freq', 'modem', 'dmr', 'ysf'] as const
    expect(foldedCount(all, 'phone')).toBe(4)
    expect(foldedCount(all, 'tablet')).toBe(3)
    expect(foldedCount(all, 'desktop')).toBe(0)
  })
})

describe('useHiddenPills', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetPillCache()
  })
  afterEach(() => {
    window.localStorage.clear()
    resetPillCache()
  })

  it('applies a change at once, remembers it, and follows other tabs', () => {
    const { result, unmount } = renderHook(() => useHiddenPills())
    expect(result.current.size).toBe(0)
    act(() => setPillShown('freq', false))
    expect(result.current.has('freq')).toBe(true)
    expect(window.localStorage.getItem(STATUS_BAR_KEY)).toBe('["freq"]')
    act(() => setPillShown('freq', true))
    expect(result.current.size).toBe(0)

    // Another tab hid the DMR pill.
    window.localStorage.setItem(STATUS_BAR_KEY, '["dmr"]')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'other' }))
    })
    expect(result.current.size).toBe(0)
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: STATUS_BAR_KEY }))
    })
    expect(result.current.has('dmr')).toBe(true)

    act(() => resetPills())
    expect(result.current.size).toBe(0)
    expect(window.localStorage.getItem(STATUS_BAR_KEY)).toBeNull()
    unmount()
  })

  it('still applies choices when the browser refuses storage', () => {
    const denied = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    try {
      const { result } = renderHook(() => useHiddenPills())
      expect(result.current.size).toBe(0)
      act(() => setPillShown('host', false))
      expect(result.current.has('host')).toBe(true)
      act(() => resetPills())
      expect(result.current.size).toBe(0)
    } finally {
      denied.mockRestore()
    }
  })
})
