import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CARD_DEFAULTS,
  CARDS_KEY,
  createCardPref,
  parseCardPrefs,
  serializeCardPrefs,
  setAllCollapsed,
  toggled,
  useCardCollapse,
} from './collapse.ts'
import { CARD_IDS } from './layout.ts'

afterEach(() => window.localStorage.clear())

describe('card prefs (#260)', () => {
  it('reads a stored value, keeping known cards once and defaults for anything else', () => {
    expect(parseCardPrefs(null)).toEqual(CARD_DEFAULTS)
    expect(parseCardPrefs('not json')).toEqual(CARD_DEFAULTS)
    expect(parseCardPrefs('[1]')).toEqual(CARD_DEFAULTS)
    expect(parseCardPrefs('{"collapsed":["services","bogus","now","services"]}')).toEqual({
      collapsed: ['now', 'services'],
      openOnProblems: ['services', 'health'],
    })
    expect(parseCardPrefs('{"collapsed":"now","openOnProblems":[]}')).toEqual({
      collapsed: ['health'],
      openOnProblems: [],
    })
  })

  it('stores only what differs from the defaults', () => {
    expect(serializeCardPrefs({ collapsed: ['health'], openOnProblems: ['services', 'health'] })).toBeNull()
    expect(serializeCardPrefs({ collapsed: ['services', 'now'], openOnProblems: ['health', 'services'] })).toBe(
      '{"collapsed":["now","services"]}',
    )
    expect(serializeCardPrefs({ collapsed: ['health'], openOnProblems: [] })).toBe('{"openOnProblems":[]}')
  })

  it('adds or removes a card, in card order', () => {
    expect(toggled(['health'], 'now', true)).toEqual(['now', 'health'])
    expect(toggled(['now', 'health'], 'now', false)).toEqual(['health'])
  })

  it('collapses and expands every card', () => {
    const pref = createCardPref()
    setAllCollapsed(true, pref)
    expect(pref.get().collapsed).toHaveLength(CARD_IDS.length)
    expect(window.localStorage.getItem(CARDS_KEY)).toContain('"activity"')
    setAllCollapsed(false, pref)
    expect(pref.get().collapsed).toEqual([])
  })
})

describe('useCardCollapse', () => {
  it('toggles and remembers a card', () => {
    const pref = createCardPref()
    const { result } = renderHook(() => useCardCollapse('services', false, pref))
    expect(result.current.collapsed).toBe(false)
    act(() => result.current.toggle())
    expect(result.current.collapsed).toBe(true)
    expect(JSON.parse(window.localStorage.getItem(CARDS_KEY) ?? '{}')).toEqual({ collapsed: ['services', 'health'] })
    act(() => result.current.toggle())
    expect(result.current.collapsed).toBe(false)
  })

  it('opens a folded card on a problem, keeps a fold for that problem, and folds again once it clears', () => {
    const pref = createCardPref()
    const { result, rerender } = renderHook(({ problem }) => useCardCollapse('health', problem, pref), {
      initialProps: { problem: false },
    })
    expect(result.current.collapsed).toBe(true)
    rerender({ problem: true })
    expect(result.current.collapsed).toBe(false)
    // Folded by hand during the problem: not stored, and kept while it lasts.
    act(() => result.current.toggle())
    expect(result.current.collapsed).toBe(true)
    expect(window.localStorage.getItem(CARDS_KEY)).toBeNull()
    rerender({ problem: true })
    expect(result.current.collapsed).toBe(true)
    act(() => result.current.toggle())
    expect(result.current.collapsed).toBe(false)
    rerender({ problem: false })
    expect(result.current.collapsed).toBe(true)
  })

  it('leaves a card folded on a problem when it does not open on problems', () => {
    const pref = createCardPref()
    pref.set({ collapsed: ['modes'], openOnProblems: [] })
    const { result } = renderHook(() => useCardCollapse('modes', true, pref))
    expect(result.current.collapsed).toBe(true)
  })

  it('follows Expand all and Collapse all while open on a problem', () => {
    const pref = createCardPref()
    const { result } = renderHook(() => useCardCollapse('services', true, pref))
    expect(result.current.collapsed).toBe(false)
    act(() => setAllCollapsed(true, pref))
    expect(result.current.collapsed).toBe(true)
    act(() => setAllCollapsed(false, pref))
    expect(result.current.collapsed).toBe(false)
  })
})
