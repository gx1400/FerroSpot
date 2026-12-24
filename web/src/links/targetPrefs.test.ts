// The browse view's starting points (#424): favourites and recent targets
// per mode in localStorage, checked on read like every other pref.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addRecent,
  MAX_FAVOURITES,
  MAX_RECENT,
  parseKeys,
  resetTargetPrefs,
  targetPref,
  toggled,
  useTargetMarks,
  withRecent,
} from './targetPrefs.ts'

beforeEach(() => {
  localStorage.clear()
  resetTargetPrefs()
})
afterEach(() => localStorage.clear())

describe('parseKeys', () => {
  it('keeps distinct short strings without control characters, up to the cap', () => {
    expect(parseKeys('["A","B","A",3,"","x\\u0007y","' + 'z'.repeat(65) + '","C"]', 10)).toEqual(['A', 'B', 'C'])
    expect(parseKeys('["A","B","C"]', 2)).toEqual(['A', 'B'])
  })

  it('reads anything else as empty', () => {
    expect(parseKeys(null, 5)).toEqual([])
    expect(parseKeys('not json', 5)).toEqual([])
    expect(parseKeys('{"a":1}', 5)).toEqual([])
  })
})

describe('list helpers', () => {
  it('puts the newest recent first, once, within the cap', () => {
    expect(withRecent(['A', 'B', 'C'], 'B')).toEqual(['B', 'A', 'C'])
    expect(withRecent(['A', 'B'], 'C', 2)).toEqual(['C', 'A'])
  })

  it('adds or removes a favourite, keeping at most the cap', () => {
    expect(toggled(['A'], 'B')).toEqual(['A', 'B'])
    expect(toggled(['A', 'B'], 'A')).toEqual(['B'])
    const full = Array.from({ length: MAX_FAVOURITES }, (_, i) => `K${i}`)
    const next = toggled(full, 'NEW')
    expect(next).toHaveLength(MAX_FAVOURITES)
    // The oldest favourite makes room for the new one.
    expect(next[0]).toBe('K1')
    expect(next.at(-1)).toBe('NEW')
  })
})

describe('prefs', () => {
  it('stores each mode under its own key and empties to no key', () => {
    const fav = targetPref('ysf', 'favourites')
    expect(targetPref('ysf', 'favourites')).toBe(fav)
    fav.set(['US-KCWIDE'])
    expect(localStorage.getItem('ferrospot.links.ysf.favourites')).toBe('["US-KCWIDE"]')
    fav.set([])
    expect(localStorage.getItem('ferrospot.links.ysf.favourites')).toBeNull()
    expect(targetPref('m17', 'recent').key).toBe('ferrospot.links.m17.recent')
  })

  it('remembers what was linked, newest first, ignoring bad keys and repeats', () => {
    addRecent('ysf', 'A')
    addRecent('ysf', 'B')
    addRecent('ysf', 'B')
    addRecent('ysf', '')
    addRecent('ysf', 'bad\u0001key')
    addRecent('ysf', 'x'.repeat(65))
    expect(targetPref('ysf', 'recent').get()).toEqual(['B', 'A'])
    for (let i = 0; i < MAX_RECENT + 3; i++) addRecent('ysf', `R${i}`)
    expect(targetPref('ysf', 'recent').get()).toHaveLength(MAX_RECENT)
  })

  it('gives a component the marks and a star toggle that re-renders it', () => {
    localStorage.setItem('ferrospot.links.ysf.recent', '["FCS00290"]')
    const { result } = renderHook(() => useTargetMarks('ysf'))
    expect(result.current).toMatchObject({ favourites: [], recent: ['FCS00290'] })
    act(() => result.current.toggleFavourite('DE-GERMANY'))
    expect(result.current.favourites).toEqual(['DE-GERMANY'])
    act(() => result.current.toggleFavourite('DE-GERMANY'))
    expect(result.current.favourites).toEqual([])
  })
})
