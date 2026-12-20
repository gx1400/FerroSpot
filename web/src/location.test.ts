import { afterEach, describe, expect, it, vi } from 'vitest'
import { navigate, setLeaveGuard } from './location.ts'

afterEach(() => {
  window.history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

describe('the leave guard', () => {
  it('holds a navigation it refuses, until forced, and clears only itself', () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const asked: string[] = []
    const clear = setLeaveGuard((to) => {
      asked.push(to)
      return to.startsWith('/settings')
    })
    navigate('/settings/radio')
    expect(window.location.pathname).toBe('/settings/radio')
    navigate('/activity')
    expect(window.location.pathname).toBe('/settings/radio')
    navigate('/activity', { force: true })
    expect(window.location.pathname).toBe('/activity')
    expect(asked).toEqual(['/settings/radio', '/activity'])
    // A newer guard isn't cleared by the old one's clear.
    const other = setLeaveGuard(() => false)
    clear()
    navigate('/')
    expect(window.location.pathname).toBe('/activity')
    other()
    navigate('/')
    expect(window.location.pathname).toBe('/')
  })
})
