// Link control requests (#241): decoding the providers and the answers to a change.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import { decodeLinks, postLink } from './api.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
  vi.unstubAllGlobals()
  resetAuth()
})

describe('decodeLinks', () => {
  it('keeps what it knows and drops the rest', () => {
    const out = decodeLinks({
      providers: [
        {
          mode: 'dmr',
          capabilities: {
            how: 'live',
            reason: 'r',
            actions: ['link', 'jump', 'unlink'],
            targets: {
              slots: [
                { slot: 2, how: 'live', reason: { kind: 'rule', talkgroup: 9 }, ranges: [[1, 9], [3], 'x'], statics: [{ talkgroup: 91, name: 'World' }, { talkgroup: 3100, name: '' }, { talkgroup: 'x' }, 'x'] },
                { how: 'live' },
                'x',
              ],
              profile: { network: 'BM', source: 'brandmeister_api', fetched_at: 1_766_000_000, editable: false },
            },
            parrot: { how: 'radio', private_call: 9990, slots: [1, 'x'], network: 'BM', search: 's' },
          },
          state: { selected: { 2: 91, x: 1, 1: 'y' } },
        },
        { mode: 'ysf', call_mode: 'YSF', capabilities: { how: 'restart', parrot: { how: 'other' } } },
        { mode: 'm17' },
        { call_mode: 'no mode' },
        'junk',
      ],
    })
    expect(out).toEqual([
      {
        mode: 'dmr',
        callMode: 'DMR',
        how: 'live',
        reason: 'r',
        actions: ['link', 'unlink'],
        slots: [
          { slot: 2, how: 'live', ranges: [[1, 9]], key: 9, statics: [{ talkgroup: 91, name: 'World' }, { talkgroup: 3100 }] },
        ],
        statics: { network: 'BM', fetchedAt: 1_766_000_000_000 },
        parrot: { how: 'radio', privateCall: 9990, slots: [1], network: 'BM', search: 's' },
        selected: { 2: 91 },
      },
      { mode: 'ysf', callMode: 'YSF', how: 'restart', actions: [], slots: [], selected: {} },
      { mode: 'm17', callMode: 'M17', how: 'unavailable', actions: [], slots: [], selected: {} },
    ])
    // A slot without the other lists keeps them unknown, not empty.
    expect(out[0]?.slots[0]).not.toHaveProperty('dynamic')
    expect(() => decodeLinks({})).toThrow()
    expect(() => decodeLinks(null)).toThrow()
  })
})

describe('decodeLinks, the M17 provider', () => {
  const m17 = (targets: unknown) =>
    decodeLinks({ providers: [{ mode: 'm17', call_mode: 'M17', capabilities: { how: 'restart', actions: ['link', 'unlink'], targets } }] })[0]

  it('keeps the reflector list and the configured link', () => {
    const targets = {
      kind: 'm17-reflectors',
      format: '<reflector> <module>',
      reflectors: ['M17-M17', '', 7, 'M17-XOR'],
      modules: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      current: { reflector: 'M17-M17', module: 'C' },
    }
    expect(m17(targets)).toEqual({
      mode: 'm17',
      callMode: 'M17',
      how: 'restart',
      actions: ['link', 'unlink'],
      slots: [],
      selected: {},
      m17: { reflectors: ['M17-M17', 'M17-XOR'], own: [], current: { reflector: 'M17-M17', module: 'C' } },
    })
  })

  it('has no current link when the config links to none, and an empty list before the download', () => {
    // As the server sends it when `[m17]` has no reflector.
    expect(m17({ kind: 'm17-reflectors', reflectors: [], current: { reflector: null, module: null } })?.m17).toEqual({ reflectors: [], own: [] })
    expect(m17({ kind: 'm17-reflectors', current: { reflector: 'M17-M17', module: null } })?.m17).toEqual({
      reflectors: [],
      own: [],
      current: { reflector: 'M17-M17' },
    })
    expect(m17({ kind: 'm17-reflectors', reflectors: 'x', current: 'x', own: 'x' })?.m17).toEqual({ reflectors: [], own: [] })
  })

  it('keeps which reflectors are yours (#740), and only listed ones', () => {
    const own = [
      { name: 'M17-SEC', address: 'm17.example.org', replaces: false },
      { name: 'M17-XOR', address: '192.0.2.5', replaces: true },
      // Not in the list, no address, not an entry: none can carry the tag.
      { name: 'M17-GONE', address: '192.0.2.6', replaces: false },
      { name: 'M17-SEC' },
      'M17-SEC',
    ]
    expect(m17({ kind: 'm17-reflectors', reflectors: ['M17-SEC', 'M17-XOR'], own })?.m17?.own).toEqual([
      { name: 'M17-SEC', address: 'm17.example.org', replaces: false },
      { name: 'M17-XOR', address: '192.0.2.5', replaces: true },
    ])
    // `replaces` is true only when the hotspot says so.
    expect(m17({ kind: 'm17-reflectors', reflectors: ['M17-SEC'], own: [{ name: 'M17-SEC', address: 'a.example.org' }] })?.m17?.own).toEqual([
      { name: 'M17-SEC', address: 'a.example.org', replaces: false },
    ])
  })

  it('is absent for another kind of target', () => {
    expect(m17({ kind: 'ysf-reflectors', reflectors: ['M17-M17'] })).not.toHaveProperty('m17')
    expect(m17(null)).not.toHaveProperty('m17')
  })
})

describe('decodeLinks, the D-Star provider (#723)', () => {
  const dstar = (targets: unknown) =>
    decodeLinks({ providers: [{ mode: 'dstar', call_mode: 'D-Star', capabilities: { how: 'live', actions: ['link', 'unlink'], targets } }] })[0]

  it('keeps the prefixes a target may start with: REF only when the hotspot sends it', () => {
    expect(dstar({ kind: 'dstar-reflectors', format: 'x', prefixes: ['XRF', 'DCS', 'XLX'] })).toEqual({
      mode: 'dstar',
      callMode: 'D-Star',
      how: 'live',
      actions: ['link', 'unlink'],
      slots: [],
      selected: {},
      dstar: { prefixes: ['XRF', 'DCS', 'XLX'] },
    })
    expect(dstar({ kind: 'dstar-reflectors', prefixes: ['XRF', 'REF', 'ref', 'TOOLONG', 7, ''] })?.dstar).toEqual({ prefixes: ['XRF', 'REF'] })
  })

  it('has no prefixes when none are sent, and is absent for another kind of target', () => {
    expect(dstar({ kind: 'dstar-reflectors', prefixes: 'XRF' })?.dstar).toEqual({ prefixes: [] })
    expect(dstar({ kind: 'm17-reflectors', prefixes: ['XRF'] })).not.toHaveProperty('dstar')
    expect(dstar(null)).not.toHaveProperty('dstar')
  })
})

describe('decodeLinks, a slot read from the BrandMeister profile', () => {
  it('keeps the dynamic, timed and auto-static lists as well as the statics', () => {
    const [dmr] = decodeLinks({
      providers: [
        {
          mode: 'dmr',
          capabilities: {
            how: 'live',
            targets: {
              slots: [
                {
                  slot: 2,
                  how: 'live',
                  statics: [],
                  dynamic: [{ talkgroup: 3100, name: 'USA' }, { talkgroup: 'x' }],
                  timed: [{ talkgroup: 310, name: '' }],
                  auto_static: [{ talkgroup: 91 }],
                  blocked: [{ talkgroup: 1 }],
                },
                // A slot picked from the radio has no rule, so no key.
                { slot: 1, how: 'radio', reason: { kind: 'pass_all', talkgroup: 9 }, statics: [], dynamic: 'x', timed: null },
              ],
            },
          },
        },
      ],
    })
    expect(dmr?.slots).toEqual([
      {
        slot: 2,
        how: 'live',
        ranges: [],
        statics: [],
        dynamic: [{ talkgroup: 3100, name: 'USA' }],
        timed: [{ talkgroup: 310 }],
        autoStatic: [{ talkgroup: 91 }],
      },
      // Not lists: left unknown.
      { slot: 1, how: 'radio', ranges: [], statics: [] },
    ])
  })
})

describe('postLink', () => {
  it('sends the CSRF token and reads each answer', async () => {
    resetAuth({ status: 'signed-in', user: { username: 'a', role: 'admin' }, csrf: 'tok' })
    const fetch = vi.fn(async () => json({ sent: ['UnLink', 3] }, 202))
    vi.stubGlobal('fetch', fetch)
    expect(await postLink('ysf', { action: 'unlink' })).toEqual({ ok: true, sent: ['UnLink'] })
    expect(fetch).toHaveBeenCalledWith('/api/v1/links/ysf', expect.objectContaining({ method: 'POST', body: '{"action":"unlink"}' }))
    const init = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1]
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBe('tok')

    fetch.mockResolvedValueOnce(json({ confirm_required: true }, 409))
    expect(await postLink('ysf', { action: 'unlink' })).toEqual({ ok: false, confirm: true, message: expect.stringContaining('A call is on air') })
    fetch.mockResolvedValueOnce(json({ error: 'YSF is off on this hotspot. Turn it on in Settings → Modes first.' }, 409))
    expect(await postLink('ysf', { action: 'unlink' })).toEqual({ ok: false, message: 'YSF is off on this hotspot. Turn it on in Settings → Modes first.' })
    fetch.mockResolvedValueOnce(new Response('not json', { status: 202 }))
    expect(await postLink('ysf', { action: 'unlink' })).toEqual({ ok: true, sent: [] })
    fetch.mockResolvedValueOnce(json({}, 401))
    expect(await postLink('ysf', { action: 'unlink' })).toEqual({ ok: false, message: 'Your session ended. Sign in again.' })
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const r = await postLink('ysf', { action: 'unlink' })
    expect(r.ok).toBe(false)
  })

  it('reads a restart-based change (M17): saved, refused as busy, or restarted badly', async () => {
    const report = (restart_errors: string[]) => ({ applied: true, report: { restarted: ['m17-gateway'], restart_errors }, waited: false })
    const fetch = vi.fn(async () => json(report([])))
    vi.stubGlobal('fetch', fetch)
    const link = { action: 'link', target: 'M17-XOR A' } as const
    expect(await postLink('m17', link)).toEqual({ ok: true, sent: [] })
    fetch.mockResolvedValueOnce(json(report(['service restart failed; see server logs'])))
    expect(await postLink('m17', link)).toEqual({ ok: true, sent: [], restartFailed: true })
    // Still on air after the hotspot's wait: nothing was changed.
    const still = 'A call is still in progress on M17, so nothing was changed. Apply now to interrupt it, or try again later.'
    fetch.mockResolvedValueOnce(json({ applied: false, error: still, busy: ['M17'] }, 409))
    expect(await postLink('m17', link)).toEqual({ ok: false, busy: true, message: still })
    // Another 409 (the settings file can't be changed) isn't that.
    fetch.mockResolvedValueOnce(json({ error: 'Fix it in Settings first.' }, 409))
    expect(await postLink('m17', link)).toEqual({ ok: false, message: 'Fix it in Settings first.' })
    fetch.mockResolvedValueOnce(json({ applied: true, report: 'x' }))
    expect(await postLink('m17', link)).toEqual({ ok: true, sent: [] })
  })

  it('can be stopped while the hotspot holds it for a call', async () => {
    const contact = vi.spyOn(await import('../contact.ts'), 'reportContact')
    const stop = new AbortController()
    const fetch = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        }),
    )
    vi.stubGlobal('fetch', fetch)
    const held = postLink('m17', { action: 'unlink' }, stop.signal)
    stop.abort()
    expect(await held).toEqual({ ok: false, stopped: true, message: '' })
    expect(fetch.mock.calls[0]?.[1].signal).toBe(stop.signal)
    // Stopping says nothing about whether the hotspot answers.
    expect(contact).not.toHaveBeenCalled()
    // A network failure with a signal that wasn't used is still a failure.
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const r = await postLink('m17', { action: 'unlink' }, new AbortController().signal)
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/\S/) })
    expect(r).not.toHaveProperty('stopped')
    expect(contact).toHaveBeenCalledWith(false)
    contact.mockRestore()
  })

  it('works without a session token too', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({}, 202)))
    expect(await postLink('dmr', { action: 'unlink', slot: 2 })).toEqual({ ok: true, sent: [] })
  })
})
