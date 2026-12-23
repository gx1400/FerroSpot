// `?demo-off=YSF` (#415): the demo with modes turned off, for the Networks
// page's and card's *Off:* row and their screenshots.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { demoSnapshot, installDemo, setDemoOff } from './install.ts'

describe('?demo-off', () => {
  afterEach(() => {
    setDemoOff([])
    window.history.replaceState(null, '', '/')
  })

  it('turns the named modes off and leaves the rest as they were', () => {
    const now = Date.UTC(2026, 11, 19, 12, 2, 30)
    expect(demoSnapshot(now).modes?.YSF?.enabled).toBe(true)
    vi.stubGlobal('EventSource', class {})
    vi.stubGlobal('fetch', vi.fn())
    window.history.replaceState(null, '', '/?demo-off=YSF,P25')
    installDemo()
    vi.unstubAllGlobals()
    document.getElementById('ferrospot-demo-build')?.remove()
    const modes = demoSnapshot(now).modes
    expect(modes?.YSF).toMatchObject({ enabled: false, supported: true })
    expect(modes?.DMR?.enabled).toBe(true)
    // A mode the snapshot doesn't list isn't added.
    expect(modes && 'P25' in modes).toBe(false)
  })
})
