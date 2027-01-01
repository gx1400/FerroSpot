// `?demo-addresses=one|none|unknown` (#972): the host's addresses in the
// demo, for the simple view's screenshots; a demo viewer gets none.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { demoSnapshot, installDemo, setDemoAddresses, setDemoAuth } from './install.ts'
import { DEMO_ADDRESSES } from './scenario.ts'

const now = Date.UTC(2026, 11, 23, 12, 2, 45)

describe('?demo-addresses', () => {
  afterEach(() => {
    setDemoAddresses(null)
    setDemoAuth('signed-in')
    window.history.replaceState(null, '', '/')
  })

  it('has both interfaces by default, and one, none or unknown when asked', () => {
    expect(demoSnapshot(now).addresses).toEqual(DEMO_ADDRESSES)
    vi.stubGlobal('EventSource', class {})
    vi.stubGlobal('fetch', vi.fn())
    window.history.replaceState(null, '', '/?demo-addresses=one')
    installDemo()
    vi.unstubAllGlobals()
    document.getElementById('ferrospot-demo-build')?.remove()
    expect(demoSnapshot(now).addresses).toEqual(DEMO_ADDRESSES.slice(0, 1))
    setDemoAddresses('none')
    expect(demoSnapshot(now).addresses).toEqual([])
    setDemoAddresses('unknown')
    expect('addresses' in demoSnapshot(now)).toBe(false)
  })

  it('gives a demo viewer none, as the server does for one away from the hotspot', () => {
    setDemoAuth('signed-out')
    expect('addresses' in demoSnapshot(now)).toBe(false)
  })
})
