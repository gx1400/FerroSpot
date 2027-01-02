// The demo M17 hotspot's link control (#704): the provider, a change with
// its restart, and a request held while a call is on air.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeSnapshot } from '../decode.ts'
import { decodeLinks } from '../links/api.ts'
import { decodeM17List } from '../links/m17List.ts'
import { demoEvents, demoHold, demoResponse, demoSnapshot, installDemo, setDemoAuth, setDemoHotspot } from './install.ts'
import { resetDemoConfig, setDemoConfig } from './config.ts'
import { demoLinksResponse } from './links.ts'
import { M17_SCRIPT, m17SnapshotAt } from './m17.ts'
import {
  DEMO_M17_HANG_MS,
  DEMO_M17_HOLD_MS,
  DEMO_M17_LIVE_MS,
  DEMO_M17_SILENT,
  DEMO_M17_POLL_MS,
  DEMO_M17_REFLECTORS,
  DEMO_M17_REFUSED,
  DEMO_M17_RESTART_MS,
  demoM17Hold,
  demoM17Busy,
  resetDemoM17Links,
  setDemoM17Variant,
  withDemoM17Link,
} from './m17Links.ts'
import { PERIOD_S } from './scenario.ts'

const LOOP = PERIOD_S * 1000
const T0 = Math.ceil(Date.UTC(2026, 11, 23) / LOOP) * LOOP
const at = (s: number) => T0 + s * 1000
/** Between calls (past the hang time), and during the first call of the loop. */
const QUIET = at(38)
const ON_AIR = at(M17_SCRIPT[0]!.at + 1)

const post = (mode: string, body: unknown, now = QUIET) =>
  demoLinksResponse('POST', `/api/v1/links/${mode}`, now, typeof body === 'string' ? body : JSON.stringify(body), 'm17')!
/** The M17 provider's `targets`, as the hotspot sends them (`links/m17.rs`). */
const targets = async (now = QUIET): Promise<{ reflectors: string[]; own: unknown[]; current: { reflector: string | null; module: string | null } }> => {
  const list = await demoLinksResponse('GET', '/api/v1/links', now, undefined, 'm17')!.json()
  return list.providers.find((p: { mode: string }) => p.mode === 'm17').capabilities.targets
}
const link = (now: number) => withDemoM17Link(m17SnapshotAt(now), now).m17_gateway

afterEach(() => {
  resetDemoM17Links()
  resetDemoConfig()
  setDemoHotspot('mmdvm')
  setDemoAuth('signed-in')
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

describe('demo M17 link control', () => {
  it('lists M17 as changed through a restart, and the other modes as off', async () => {
    const raw = await demoLinksResponse('GET', '/api/v1/links', QUIET, undefined, 'm17')!.json()
    const list = decodeLinks(raw)
    expect(list.map((p) => [p.mode, p.how])).toEqual([
      ['ysf', 'unavailable'],
      ['dmr', 'unavailable'],
      ['dstar', 'unavailable'],
      ['m17', 'restart'],
    ])
    expect(list[0]?.reason).toContain('YSF is off')
    expect(list[3]).toMatchObject({ callMode: 'M17', actions: ['link', 'unlink'] })
    expect(await targets()).toMatchObject({
      kind: 'm17-reflectors',
      reflectors: [...DEMO_M17_REFLECTORS],
      current: { reflector: 'M17-DEMO', module: 'C' },
    })
    expect(DEMO_M17_REFLECTORS.length).toBeGreaterThanOrEqual(3)
    expect(raw.providers[3].state.gateway).toMatchObject({ action: 'linking', reason: 'established' })
    // The default hotspot has no M17 provider, as before.
    const usual = (await demoLinksResponse('GET', '/api/v1/links', QUIET)!.json()).providers
    expect(usual.map((p: { mode: string }) => p.mode)).not.toContain('m17')
  })

  it('links after a restart of about three seconds, and the stream says so', async () => {
    const r = post('m17', { action: 'link', target: 'm17-xor a' })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ applied: true, report: { restarted: ['m17-gateway'], restart_errors: [] } })
    // Saved at once: the config has it before m17-gateway reports it.
    expect((await targets()).current).toEqual({ reflector: 'M17-XOR', module: 'A' })
    expect(link(QUIET)).toMatchObject({ action: 'linking', reason: 'startup', reflector: 'M17-XOR', module: 'A' })
    const ready = QUIET + DEMO_M17_RESTART_MS
    expect(link(ready - 1)?.reason).toBe('startup')
    expect(link(ready)).toMatchObject({ action: 'linking', reason: 'established', reflector: 'M17-XOR', module: 'A' })
    expect(decodeSnapshot(withDemoM17Link(m17SnapshotAt(ready), ready)).m17_gateway?.reflector).toBe('M17-XOR')
    // A chosen link doesn't follow the scenario's relinking spell.
    expect(link(at(120) + LOOP)?.action).toBe('linking')
    setDemoHotspot('m17')
    expect(demoEvents(demoSnapshot(ready - 1), demoSnapshot(ready)).map((e) => e.name)).toContain('link')
  })

  it('lists the saved config\'s own reflectors as a hotspot does (#740)', async () => {
    expect((await targets()).own).toEqual([])
    const own = (lines: string[]) => setDemoConfig(`[hostfiles.own]\nm17 = ${JSON.stringify(lines)}\n`)
    own(['# the club', 'URF999 urf.example.org 17000', '', 'M17-XOR 192.0.2.5 17010', 'M17-SEC m17.example.org 17000'])
    const listed = await targets()
    // The downloaded order stays; one only you have goes where its name sorts.
    expect(listed.reflectors).toEqual(['M17-DEMO', 'M17-M17', 'M17-SEC', 'M17-XOR', 'M17-USA', 'M17-EUR', 'M17-ENC', 'URF018', 'URF999'])
    expect(listed.own).toEqual([
      { name: 'M17-SEC', address: 'm17.example.org', replaces: false },
      { name: 'M17-XOR', address: '192.0.2.5', replaces: true },
      { name: 'URF999', address: 'urf.example.org', replaces: false },
    ])
    expect(post('m17', { action: 'link', target: 'M17-SEC A' }).status).toBe(200)
    // With no downloaded list yet, yours are the list and can be linked.
    setDemoM17Variant('no-list')
    expect((await targets()).reflectors).toEqual(['M17-SEC', 'M17-XOR', 'URF999'])
    expect(post('m17', { action: 'link', target: 'URF999 B' }).status).toBe(200)
    expect(post('m17', { action: 'link', target: 'M17-M17 B' }).status).toBe(422)
    // A list with a bad line isn't used (the hotspot would have refused it).
    own(['M17-SEC m17.example.org 17000', 'M17-BAD'])
    expect(await targets()).toMatchObject({ reflectors: [], own: [] })
    expect(post('m17', { action: 'link', target: 'M17-SEC A' }).status).toBe(503)
  })

  it('unlinks: m17-gateway stops, then reports no link', async () => {
    expect(await post('m17', { action: 'unlink' }).json()).toMatchObject({ applied: true })
    expect(link(QUIET)).toMatchObject({ action: 'unlinked', reason: 'shutdown' })
    expect(link(QUIET + DEMO_M17_RESTART_MS)).toBeUndefined()
    expect((await targets()).current).toEqual({ reflector: null, module: null })
  })

  it('refuses what a hotspot refuses, and changes nothing', async () => {
    for (const target of ['M17-XOR', 'M17-XOR A B', '', 'M17-XOR 1', 'M17-XOR AB', 'M17-NOPE A']) {
      expect(post('m17', { action: 'link', target }).status, target).toBe(422)
    }
    expect(post('m17', { action: 'link' }).status).toBe(422)
    expect((await post('m17', { action: 'link', target: 'm17-nope a' }).json()).error).toContain("M17-NOPE isn't in the M17 reflector list")
    expect(post('m17', 'not json').status).toBe(400)
    expect(post('m17', { action: 'jump' }).status).toBe(400)
    expect(post('ysf', { action: 'unlink' }).status).toBe(409)
    expect(post('dmr', { action: 'unlink', slot: 2 }).status).toBe(409)
    expect(post('dstar', { action: 'unlink' }).status).toBe(409)
    expect(post('p25', { action: 'unlink' }).status).toBe(404)
    expect(demoLinksResponse('PUT', '/api/v1/links/m17', QUIET, undefined, 'm17')).toBeUndefined()
    expect(link(QUIET)).toMatchObject({ reason: 'established', reflector: 'M17-DEMO', module: 'C' })
  })

  it('opens without the reflector list, or with the link refused', async () => {
    setDemoM17Variant('no-list')
    expect(await targets()).toMatchObject({ reflectors: [], current: { reflector: 'M17-DEMO', module: 'C' } })
    expect(post('m17', { action: 'link', target: 'M17-XOR A' }).status).toBe(503)
    // Unlinking needs no list.
    expect(post('m17', { action: 'unlink' }).status).toBe(200)
    resetDemoM17Links()
    setDemoM17Variant('failed')
    // Opens on a refused relink, with the scenario's link to go back to (#847).
    expect(link(QUIET)).toMatchObject({ action: 'failed', reason: 'rejected', reflector: 'M17-DEMO', module: 'B', previous: { reflector: 'M17-DEMO', module: 'C' } })
    // Linking elsewhere is the way out.
    post('m17', { action: 'link', target: 'M17-M17 C' })
    expect(link(QUIET + DEMO_M17_RESTART_MS)).toMatchObject({ reason: 'established', reflector: 'M17-M17' })
    setDemoM17Variant('anything else')
    resetDemoM17Links()
    expect(link(QUIET)?.action).toBe('linking')
  })
})

describe('a request while an M17 call is on air', () => {
  /** A clock that `sleep` moves, so a hold runs without waiting. */
  const clock = (start: number) => {
    let now = start
    return { now: () => now, sleep: async (ms: number) => void (now += ms) }
  }

  const unlink = JSON.stringify({ action: 'unlink' })
  const first = M17_SCRIPT[0]!
  /** The first call's end, and the short call's (40 s, 0.6 s long, 7.4 s
   * before the next one). */
  const FIRST_END = at(first.at + first.dur)
  const SHORT_END = at(40.6)

  it('is held until the call ends and the hang time is over, then says it waited', async () => {
    expect(DEMO_M17_HANG_MS).toBe(5000)
    expect(demoM17Busy(QUIET)).toBe(false)
    expect(demoM17Busy(ON_AIR)).toBe(true)
    const c = clock(ON_AIR)
    expect(await demoM17Hold(c.now, undefined, c.sleep)).toEqual({ waited: true })
    expect(c.now()).toBe(FIRST_END + DEMO_M17_HANG_MS)
    expect(demoM17Busy(c.now())).toBe(false)
    expect(demoM17Busy(c.now() - DEMO_M17_POLL_MS)).toBe(true)
    // The whole request: held, then saved with `waited: true`.
    setDemoHotspot('m17')
    const held = clock(ON_AIR)
    const r = await demoHold('POST', '/api/v1/links/m17', unlink, undefined, held.now, held.sleep)
    expect(await r?.json()).toMatchObject({ applied: true, waited: true })
    expect(link(held.now())).toMatchObject({ action: 'unlinked' })
    resetDemoM17Links()
    // Nothing on air: not held at all, and `waited: false`.
    const quiet = clock(QUIET)
    expect(await demoM17Hold(quiet.now, undefined, quiet.sleep)).toEqual({ waited: false })
    const at_once = await demoHold('POST', '/api/v1/links/m17', unlink, undefined, quiet.now, quiet.sleep)
    expect(await at_once?.json()).toMatchObject({ applied: true, waited: false })
    expect(quiet.now()).toBe(QUIET)
    expect(await post('m17', { action: 'unlink' }).json()).toMatchObject({ waited: false })
  })

  it('is held for the hang time after a call, and not after it', async () => {
    expect(demoM17Busy(SHORT_END - 1)).toBe(true)
    const soon = clock(SHORT_END + 2000)
    expect(await demoM17Hold(soon.now, undefined, soon.sleep)).toEqual({ waited: true })
    expect(soon.now()).toBe(SHORT_END + DEMO_M17_HANG_MS)
    let slept = 0
    const later = SHORT_END + 6000
    expect(demoM17Busy(later)).toBe(false)
    expect(await demoM17Hold(() => later, undefined, async () => void slept++)).toEqual({ waited: false })
    expect(slept).toBe(0)
  })

  it('refuses a bad request at once, even with a call on air, and changes nothing', async () => {
    setDemoHotspot('m17')
    const sleep = vi.fn(async () => undefined)
    const answer = async (body: string) => (await demoHold('POST', '/api/v1/links/m17', body, undefined, () => ON_AIR, sleep))?.status
    expect(await answer(JSON.stringify({ action: 'link', target: 'M17-NOPE C' }))).toBe(422)
    expect(await answer('not json')).toBe(400)
    expect(await answer('null')).toBe(400)
    setDemoM17Variant('no-list')
    expect(await answer(JSON.stringify({ action: 'link', target: 'M17-XOR A' }))).toBe(503)
    expect(sleep).not.toHaveBeenCalled()
    expect(link(ON_AIR)).toMatchObject({ reflector: 'M17-DEMO', module: 'C' })
    expect((await targets(ON_AIR)).current).toEqual({ reflector: 'M17-DEMO', module: 'C' })
  })

  it('is refused as busy when the call outlasts the hold', async () => {
    let slept = 0
    const r = await demoM17Hold(() => ON_AIR, undefined, async (ms) => void (slept += ms))
    expect(slept).toBe(DEMO_M17_HOLD_MS)
    expect(r).toBeInstanceOf(Response)
    expect((r as Response).status).toBe(409)
    expect(await (r as Response).json()).toMatchObject({ applied: false, busy: ['M17'] })
  })

  it('changes nothing once the page stops waiting', async () => {
    const stop = new AbortController()
    const c = clock(ON_AIR)
    const held = demoM17Hold(c.now, stop.signal, async (ms) => {
      await c.sleep(ms)
      stop.abort()
    })
    await expect(held).rejects.toMatchObject({ name: 'AbortError' })
    expect(link(c.now())).toMatchObject({ reflector: 'M17-DEMO', module: 'C' })
  })

  it('holds only a signed-in M17 change on the M17 hotspot', async () => {
    const busy = () => ON_AIR
    const never = new AbortController()
    never.abort()
    // Not held: answered at once, whatever the signal says.
    expect(await demoHold('POST', '/api/v1/links/m17', unlink, never.signal, busy)).toBeUndefined()
    setDemoHotspot('m17')
    expect(await demoHold('GET', '/api/v1/links', undefined, never.signal, busy)).toBeUndefined()
    expect(await demoHold('POST', '/api/v1/links/ysf', unlink, never.signal, busy)).toBeUndefined()
    setDemoAuth('signed-out')
    expect(await demoHold('POST', '/api/v1/links/m17', unlink, never.signal, busy)).toBeUndefined()
    expect(demoResponse('POST', '/api/v1/links/m17', ON_AIR, unlink).status).toBe(401)
    setDemoAuth('signed-in')
    await expect(demoHold('post', '/api/v1/links/m17', unlink, never.signal, busy)).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('the demo M17 reflector list (#844)', () => {
  const list = async (path = '/api/v1/hostfiles/m17-reflectors') => {
    const r = demoResponse('GET', path, QUIET)
    return { status: r.status, body: await r.json() }
  }

  it('lists every name the link control takes, with one case of each module choice', async () => {
    setDemoHotspot('m17')
    const { status, body } = await list()
    expect(status).toBe(200)
    const decoded = decodeM17List(body)
    expect(decoded.state).toBe('ok')
    expect(decoded.updated).toBe(QUIET - 2 * 86_400_000)
    // The same names, in the same order, as the link control's targets.
    expect(decoded.reflectors.map((r) => r.name)).toEqual((await targets()).reflectors)
    const by = Object.fromEntries(decoded.reflectors.map((r) => [r.name, r]))
    const letters = (name: string) => by[name]!.modules.map((m) => m.letter).join('')
    expect(letters(DEMO_M17_REFUSED.reflector)).toBe('')
    expect(letters('M17-M17')).toHaveLength(9)
    expect(by['M17-XOR']!.modules).toEqual([
      { letter: 'A', name: 'Main' },
      { letter: 'C', name: 'Club net' },
    ])
    expect(letters('M17-USA')).toBe('A')
    expect(by['M17-EUR']).toMatchObject({ modules: [{ name: '' }, { name: '' }], encrypted: ['E'] })
    // Only encrypted modules: nothing the hotspot can use.
    expect(by['M17-ENC']).toMatchObject({ modules: [], encrypted: ['A', 'B'] })
    // A URF, with a short list for *Other module*; the rest are M17 only.
    expect(by.URF018).toMatchObject({ type: 'urf', modules: [{ letter: 'A' }, { letter: 'D' }] })
    expect(decoded.reflectors.filter((r) => r.type === 'urf').map((r) => r.name)).toEqual(['URF018'])
    // In the demo's host list too, so the URF links (here, with a module its list lacks).
    expect(post('m17', { action: 'link', target: 'URF018 Q' }).status).toBe(200)
  })

  it('has no list before it downloads, none on the MMDVM hotspot, and none signed out', async () => {
    setDemoHotspot('m17')
    setDemoM17Variant('no-list')
    expect(decodeM17List((await list()).body)).toEqual({ state: 'missing', reflectors: [] })
    setDemoM17Variant(undefined)
    setDemoHotspot('mmdvm')
    expect(decodeM17List((await list()).body)).toEqual({ state: 'missing', reflectors: [] })
    setDemoHotspot('m17')
    setDemoAuth('signed-out')
    expect((await list()).status).toBe(401)
  })
})

describe('the installed demo', () => {
  it('answers the M17 hotspot\'s link requests through fetch', async () => {
    vi.stubGlobal('fetch', vi.fn())
    vi.stubGlobal('EventSource', class {})
    vi.useFakeTimers({ now: QUIET })
    try {
      window.history.replaceState(null, '', '/?demo-m17=failed')
      installDemo()
      const list = decodeLinks(await (await fetch('/api/v1/links')).json())
      expect(list.find((p) => p.mode === 'm17')?.how).toBe('restart')
      expect(demoSnapshot(QUIET).m17_gateway?.action).toBe('failed')
      const r = await fetch('/api/v1/links/m17', { method: 'POST', body: JSON.stringify({ action: 'link', target: 'M17-XOR A' }) })
      expect(await r.json()).toMatchObject({ applied: true })
      expect(demoSnapshot(QUIET + DEMO_M17_RESTART_MS).m17_gateway).toMatchObject({ reason: 'established', reflector: 'M17-XOR', module: 'A' })
      // During a call the answer comes only once the call has ended.
      vi.setSystemTime(ON_AIR)
      let answered = false
      const held = fetch('/api/v1/links/m17', { method: 'POST', body: JSON.stringify({ action: 'unlink' }) }).then((res) => {
        answered = true
        return res.json()
      })
      await vi.advanceTimersByTimeAsync(DEMO_M17_POLL_MS * 2)
      expect(answered).toBe(false)
      expect(demoSnapshot(Date.now()).m17_gateway?.reflector).toBe('M17-XOR')
      await vi.advanceTimersByTimeAsync(M17_SCRIPT[0]!.dur * 1000)
      // The call has ended, but the hang time holds it a little longer.
      expect(answered).toBe(false)
      await vi.advanceTimersByTimeAsync(at(M17_SCRIPT[0]!.at + M17_SCRIPT[0]!.dur) + DEMO_M17_HANG_MS - Date.now())
      expect(await held).toMatchObject({ applied: true, waited: true })
      expect(demoM17Busy(Date.now())).toBe(false)
      expect(demoSnapshot(Date.now()).m17_gateway).toMatchObject({ action: 'unlinked' })
    } finally {
      vi.useRealTimers()
      document.getElementById('ferrospot-demo-build')?.remove()
    }
  })
})

describe('the live M17 hotspot (#819, ?demo-m17=live)', () => {
  const clock = (start: number) => {
    let now = start
    return { now: () => now, sleep: async (ms: number) => void (now += ms) }
  }
  const linkXor = JSON.stringify({ action: 'link', target: 'M17-XOR A' })

  it('changes links live: taken at once, held for a call by m17-gateway, and saved as the startup link', async () => {
    setDemoM17Variant('live')
    setDemoHotspot('m17')
    const list = decodeLinks(await demoLinksResponse('GET', '/api/v1/links', QUIET, undefined, 'm17')!.json())
    expect(list.find((p) => p.mode === 'm17')?.how).toBe('live')
    // On air: the answer comes at once, and the link changes once M17 is idle.
    const c = clock(ON_AIR)
    const r = await demoHold('POST', '/api/v1/links/m17', linkXor, undefined, c.now, c.sleep)
    expect(r?.status).toBe(202)
    expect(await r?.json()).toMatchObject({ how: 'live', action: 'link', kept: true })
    // Saved as the startup link at once, so it is kept after a restart.
    expect((await targets(c.now())).current).toEqual({ reflector: 'M17-XOR', module: 'A' })
    await vi.waitFor(() => expect(link(c.now())).toMatchObject({ action: 'linking', reason: 'remote', reflector: 'M17-XOR' }))
    expect(link(c.now() + DEMO_M17_LIVE_MS)).toMatchObject({ action: 'linking', reason: 'established', reflector: 'M17-XOR', module: 'A' })
    // Unlinked stays reported: m17-gateway keeps running.
    const u = clock(QUIET)
    await demoHold('POST', '/api/v1/links/m17', JSON.stringify({ action: 'unlink' }), undefined, u.now, u.sleep)
    await vi.waitFor(() => expect(link(u.now() + 60_000)).toMatchObject({ action: 'unlinked', reason: 'remote' }))
    expect((await targets(u.now())).current).toEqual({ reflector: null, module: null })
    // A bad request is still refused at once.
    const bad = await demoHold('POST', '/api/v1/links/m17', JSON.stringify({ action: 'link', target: 'M17-NOPE A' }), undefined, u.now, u.sleep)
    expect(bad?.status).toBe(422)
  })

  it("never gets an answer from M17-EUR, so the panel's Still linking can be seen", async () => {
    setDemoM17Variant('live')
    setDemoHotspot('m17')
    const c = clock(QUIET)
    await demoHold('POST', '/api/v1/links/m17', JSON.stringify({ action: 'link', target: `${DEMO_M17_SILENT} B` }), undefined, c.now, c.sleep)
    await vi.waitFor(() => expect(link(c.now())).toMatchObject({ action: 'linking', reason: 'remote', reflector: DEMO_M17_SILENT }))
    expect(link(c.now() + 3_600_000)).toMatchObject({ action: 'linking', reason: 'remote' })
  })

  it('refuses M17-DEMO B, offering the link that was up, and Relink to it links again (#847)', async () => {
    setDemoM17Variant('live')
    setDemoHotspot('m17')
    const c = clock(QUIET)
    const to = (target: string) => demoHold('POST', '/api/v1/links/m17', JSON.stringify({ action: 'link', target }), undefined, c.now, c.sleep)
    await to(`${DEMO_M17_REFUSED.reflector} ${DEMO_M17_REFUSED.module}`)
    await vi.waitFor(() => expect(link(c.now())).toMatchObject({ action: 'linking', reason: 'remote', module: 'B' }))
    const back = { reflector: 'M17-DEMO', module: 'C' }
    expect(link(c.now() + DEMO_M17_LIVE_MS)).toEqual({ action: 'failed', reason: 'rejected', reflector: 'M17-DEMO', module: 'B', since: expect.any(String), previous: back })
    // Refused again: the same way back.
    c.sleep(DEMO_M17_LIVE_MS)
    await to('M17-DEMO B')
    await vi.waitFor(() => expect(link(c.now())).toMatchObject({ action: 'linking', module: 'B' }))
    expect(link(c.now() + DEMO_M17_LIVE_MS)).toMatchObject({ action: 'failed', previous: back })
    c.sleep(DEMO_M17_LIVE_MS)
    await to('M17-DEMO C')
    await vi.waitFor(() => expect(link(c.now())).toMatchObject({ action: 'linking', module: 'C' }))
    expect(link(c.now() + DEMO_M17_LIVE_MS)).toEqual({ action: 'linking', reason: 'established', ...back, since: expect.any(String) })
  })
})
