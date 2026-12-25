// The demo's simulated D-Star link control (#723).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeSnapshot } from '../decode.ts'
import { decodeLinks } from '../links/api.ts'
import { DSTAR_REFLECTORS_PATH, decodeDstarList } from '../links/dstarList.ts'
import { demoEvents, demoResponse, demoSnapshot, installDemo, setDemoAuth, setDemoHotspot } from './install.ts'
import { resetDemoLinks } from './links.ts'
import {
  DEMO_DSTAR_LINK_MS,
  DEMO_DSTAR_SILENT,
  DEMO_DSTAR_START,
  demoDstarChange,
  demoDstarLinks,
  demoDstarList,
  demoDstarProvider,
  resetDemoDstarLinks,
  setDemoDstarVariant,
} from './dstarLinks.ts'

afterEach(() => resetDemoDstarLinks())

const NOW = Date.parse('2026-12-20T20:00:00Z')
const LATER = NOW + DEMO_DSTAR_LINK_MS
const post = (body: unknown, now = NOW, onAir = false) =>
  demoDstarChange(typeof body === 'string' ? body : JSON.stringify(body), now, onAir)
const link = (target: string, now = NOW) => post({ action: 'link', target }, now)

describe('demo D-Star link control', () => {
  it('starts linked, with a provider that takes no REF', () => {
    expect(demoDstarLinks(NOW)).toEqual([{ reflector: DEMO_DSTAR_START, protocol: 'dextra', linked: true, outgoing: true }])
    const [provider] = decodeLinks({ providers: [demoDstarProvider(NOW)] })
    expect(provider).toMatchObject({ mode: 'dstar', callMode: 'D-Star', how: 'live', actions: ['link', 'unlink'], dstar: { prefixes: ['XRF', 'DCS', 'XLX'] } })
    expect(demoDstarProvider(NOW).state.links).toEqual(demoDstarLinks(NOW))
  })

  it('links: linking at once, linked about two seconds later, the old link gone', async () => {
    const r = link('dcs001c')
    expect(r.status).toBe(202)
    expect(await r.json()).toEqual({ mode: 'dstar', action: 'link', how: 'live', sent: ['link N0CALL C to DCS001 C'] })
    expect(demoDstarLinks(NOW)).toEqual([{ reflector: 'DCS001 C', protocol: 'dcs', linked: false, outgoing: true }])
    expect(demoDstarLinks(LATER - 1)[0]?.linked).toBe(false)
    expect(demoDstarLinks(LATER)).toEqual([{ reflector: 'DCS001 C', protocol: 'dcs', linked: true, outgoing: true }])
  })

  it('takes an XLX name, which has no list, and a module written with a space', () => {
    expect(link(' xlx020 a ').status).toBe(202)
    expect(demoDstarLinks(LATER)).toEqual([{ reflector: 'XLX020 A', protocol: 'dcs', linked: true, outgoing: true }])
  })

  it('unlinks at once', async () => {
    const r = post({ action: 'unlink' })
    expect(r.status).toBe(202)
    expect((await r.json()).sent).toEqual(['unlink N0CALL C'])
    expect(demoDstarLinks(NOW)).toEqual([])
    expect(demoDstarProvider(LATER).state.links).toEqual([])
  })

  it('accepts a name the gateway does not know: the current link drops, and nothing links', () => {
    expect(demoDstarLinks(NOW)[0]?.reflector).toBe(DEMO_DSTAR_START)
    expect(link('XRF999 A').status).toBe(202)
    expect(demoDstarLinks(NOW)).toEqual([])
    expect(demoDstarLinks(LATER + 60_000)).toEqual([])
  })

  it('changes nothing when asked for the target already linked', () => {
    expect(link('DCS001 C').status).toBe(202)
    expect(demoDstarLinks(LATER + 1)[0]?.linked).toBe(true)
    expect(link('DCS001 C', LATER + 1).status).toBe(202)
    expect(demoDstarLinks(LATER + 1)).toEqual([{ reflector: 'DCS001 C', protocol: 'dcs', linked: true, outgoing: true }])
    expect(link(DEMO_DSTAR_START, LATER + 1).status).toBe(202)
    expect(demoDstarLinks(LATER + 1)[0]).toMatchObject({ reflector: DEMO_DSTAR_START, linked: false })
  })

  it('keeps a link in progress going when asked for it again', () => {
    expect(link('DCS001 C').status).toBe(202)
    expect(link('DCS001 C', NOW + 1000).status).toBe(202)
    expect(demoDstarLinks(NOW + 1000)[0]?.linked).toBe(false)
    expect(demoDstarLinks(NOW + DEMO_DSTAR_LINK_MS)[0]).toMatchObject({ reflector: 'DCS001 C', linked: true })
  })

  it('changes nothing when asked for the link it starts with', () => {
    expect(link(DEMO_DSTAR_START).status).toBe(202)
    expect(demoDstarLinks(NOW)[0]?.linked).toBe(true)
  })

  it('has a reflector that never answers', () => {
    expect(link(`${DEMO_DSTAR_SILENT} A`).status).toBe(202)
    expect(demoDstarLinks(LATER + 60_000)).toEqual([{ reflector: `${DEMO_DSTAR_SILENT} A`, protocol: 'dcs', linked: false, outgoing: true }])
  })

  it('refuses what the hotspot refuses, in its words, and changes nothing', async () => {
    const error = async (r: Response) => ({ status: r.status, error: (await r.json()).error as string })
    expect(await error(link('REF001 C'))).toEqual({ status: 422, error: expect.stringContaining('REF reflectors need DPlus') })
    expect(await error(link('XRF75 C'))).toEqual({ status: 422, error: expect.stringContaining("XRF75 C isn't a D-Star reflector module") })
    expect(await error(link('ABC123 C'))).toMatchObject({ status: 422 })
    expect(await error(link('XRF757 1'))).toMatchObject({ status: 422 })
    expect(await error(link(''))).toEqual({ status: 422, error: 'Choose a reflector and module to link to, like XRF757 C.' })
    expect(await error(post({ action: 'link' }))).toMatchObject({ status: 422 })
    expect(await error(post({ action: 'jump' }))).toMatchObject({ status: 400 })
    expect(await error(post('not json'))).toMatchObject({ status: 400 })
    expect(await error(post('null'))).toMatchObject({ status: 400 })
    expect(demoDstarLinks(LATER)[0]?.reflector).toBe(DEMO_DSTAR_START)
  })

  it('asks first while a D-Star call is on air, before it checks the target', async () => {
    for (const body of [{ action: 'link', target: 'DCS001 C' }, { action: 'unlink' }, { action: 'link', target: 'REF001 C' }]) {
      const r = post(body, NOW, true)
      expect(r.status).toBe(409)
      expect(await r.json()).toMatchObject({ confirm_required: true, busy: ['D-Star'], error: expect.stringContaining('A D-Star call is on air') })
    }
    expect(demoDstarLinks(NOW)[0]?.reflector).toBe(DEMO_DSTAR_START)
    expect(post({ action: 'link', target: 'DCS001 C', confirm: true }, NOW, true).status).toBe(202)
    expect(demoDstarLinks(NOW)[0]?.reflector).toBe('DCS001 C')
    expect(post({ action: 'link', target: 'REF001 C', confirm: true }, NOW, true).status).toBe(422)
  })

  it('?demo-dstar=on-air keeps a call on air; any other value is the plain demo', () => {
    setDemoDstarVariant('on-air')
    expect(post({ action: 'unlink' }).status).toBe(409)
    expect(post({ action: 'unlink', confirm: true }).status).toBe(202)
    for (const value of ['', 'other', null, undefined]) {
      setDemoDstarVariant(value)
      expect(post({ action: 'unlink' }).status).toBe(202)
    }
  })

  it('lists reflectors with and without named modules, or none with ?demo-dstar=no-list', () => {
    const list = decodeDstarList(demoDstarList(NOW))
    expect(list.state).toBe('ok')
    expect(list.updated).toBe(NOW - 2 * 86_400_000)
    expect(list.reflectors.length).toBeGreaterThanOrEqual(4)
    expect(list.reflectors.find((r) => r.name === 'XRF757')?.modules).toContainEqual({ letter: 'C', name: 'HISPANO' })
    expect(list.reflectors.find((r) => r.name === 'DCS001')?.modules).toEqual([])
    expect(list.reflectors.map((r) => r.name)).toContain(DEMO_DSTAR_SILENT)
    setDemoDstarVariant('no-list')
    expect(decodeDstarList(demoDstarList(NOW))).toEqual({ state: 'missing', reflectors: [] })
  })
})

describe('the demo hotspot', () => {
  afterEach(() => {
    resetDemoLinks()
    setDemoAuth('signed-in')
    setDemoHotspot('mmdvm')
  })
  const dstar = (now: number, body: unknown) => demoResponse('POST', '/api/v1/links/dstar', now, JSON.stringify(body))

  it('lists D-Star with the other providers and reports its links on the stream', async () => {
    const list = decodeLinks(await demoResponse('GET', '/api/v1/links', NOW).json())
    expect(list.map((p) => p.mode)).toEqual(['ysf', 'dmr', 'dstar'])
    const before = demoSnapshot(NOW)
    expect(decodeSnapshot(before).dstar_links).toEqual([{ reflector: DEMO_DSTAR_START, protocol: 'dextra', linked: true, outgoing: true }])
    expect(dstar(NOW, { action: 'link', target: 'XRF012 B' }).status).toBe(202)
    const linking = demoSnapshot(NOW)
    expect(demoEvents(before, linking)).toEqual([
      { name: 'link', data: expect.objectContaining({ dstar_links: [{ reflector: 'XRF012 B', protocol: 'dextra', linked: false, outgoing: true }] }) },
    ])
    expect(demoEvents(linking, demoSnapshot(LATER))[0]?.data).toMatchObject({ dstar_links: [{ reflector: 'XRF012 B', linked: true }] })
    expect(dstar(LATER, { action: 'unlink' }).status).toBe(202)
    expect(demoSnapshot(LATER).dstar_links).toEqual([])
  })

  it('reports the dropped link on the stream when a name is unknown', () => {
    const before = demoSnapshot(NOW)
    expect(dstar(NOW, { action: 'link', target: 'XRF999 A' }).status).toBe(202)
    expect(demoEvents(before, demoSnapshot(NOW))).toEqual([{ name: 'link', data: expect.objectContaining({ dstar_links: [] }) }])
  })

  it('keeps D-Star out of the modes until the panel is there to show it', () => {
    expect(demoSnapshot(NOW).modes).not.toHaveProperty('D-Star')
  })

  it('serves the reflector list and takes a change only for a session', async () => {
    const list = decodeDstarList(await demoResponse('GET', DSTAR_REFLECTORS_PATH, NOW).json())
    expect(list.reflectors.map((r) => r.name)).toContain('XRF757')
    setDemoAuth('signed-out')
    expect(demoResponse('GET', DSTAR_REFLECTORS_PATH, NOW).status).toBe(401)
    expect(dstar(NOW, { action: 'unlink' }).status).toBe(401)
    // A viewer still reads the provider and its links (#509).
    const viewed = decodeLinks(await demoResponse('GET', '/api/v1/links', NOW).json())
    expect(viewed.find((p) => p.mode === 'dstar')?.dstar).toEqual({ prefixes: ['XRF', 'DCS', 'XLX'] })
  })

  it('has D-Star off on the M17 hotspot', async () => {
    setDemoHotspot('m17')
    const list = decodeLinks(await demoResponse('GET', '/api/v1/links', NOW).json())
    expect(list.find((p) => p.mode === 'dstar')).toMatchObject({ how: 'unavailable', reason: expect.stringContaining('D-Star is off') })
    const r = dstar(NOW, { action: 'unlink' })
    expect(r.status).toBe(409)
    expect((await r.json()).error).toContain('D-Star is off on this hotspot')
    expect(decodeDstarList(await demoResponse('GET', DSTAR_REFLECTORS_PATH, NOW).json())).toEqual({ state: 'missing', reflectors: [] })
    expect(demoSnapshot(NOW)).not.toHaveProperty('dstar_links')
  })

  it('reads ?demo-dstar when installed', async () => {
    vi.stubGlobal('fetch', vi.fn())
    vi.stubGlobal('EventSource', class {})
    try {
      window.history.replaceState(null, '', '/?demo-dstar=on-air')
      installDemo()
      const unlink = (confirm: boolean) => fetch('/api/v1/links/dstar', { method: 'POST', body: JSON.stringify({ action: 'unlink', confirm }) })
      expect(await (await unlink(false)).json()).toMatchObject({ confirm_required: true })
      expect((await unlink(true)).status).toBe(202)
    } finally {
      window.history.replaceState(null, '', '/')
      vi.unstubAllGlobals()
      document.getElementById('ferrospot-demo-build')?.remove()
    }
  })
})
