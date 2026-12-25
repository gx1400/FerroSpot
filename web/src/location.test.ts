// The leave guard (#337 part 2): `navigate` and `leave` ask it first.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { leave, navigate, setLeaveGuard } from './location.ts'

afterEach(() => {
  window.history.replaceState(null, '', '/')
})

describe('the leave guard', () => {
  it('lets every move through while none is set', () => {
    const go = vi.fn()
    leave('/login', go)
    expect(go).toHaveBeenCalledOnce()
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    navigate('/activity')
    expect(window.location.pathname).toBe('/activity')
  })

  it('holds a move it returns true for, and makes it when it calls go', () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    let held: (() => void) | undefined
    const guard = vi.fn((to: string, go: () => void) => {
      if (to.startsWith('/settings')) return false
      held = go
      return true
    })
    const remove = setLeaveGuard(guard)
    navigate('/settings/modes')
    expect(window.location.pathname).toBe('/settings/modes')
    navigate('/activity')
    expect(window.location.pathname).toBe('/settings/modes')
    held!()
    expect(window.location.pathname).toBe('/activity')
    // The page already shown is no move at all: the guard isn't asked.
    guard.mockClear()
    navigate('/activity')
    expect(guard).not.toHaveBeenCalled()
    // A removed guard asks no more; removing an old one keeps a newer one.
    const newer = vi.fn(() => true)
    const removeNewer = setLeaveGuard(newer)
    remove()
    navigate('/')
    expect(newer).toHaveBeenCalledOnce()
    removeNewer()
    navigate('/')
    expect(window.location.pathname).toBe('/')
  })
})
