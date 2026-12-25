import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authState, resetAuth } from '../auth/session.ts'
import { LOCAL_RADIO } from '../currentRadio.ts'
import { apply, ApiError, configBase, getConfig, getSchema, preview, validate } from './api.ts'

const BASE = configBase(LOCAL_RADIO)
const reply = (body: unknown, status = 200) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

let fetchMock: ReturnType<typeof vi.fn>
const answer = (r: Response | ((url: string, init: RequestInit) => Promise<Response>)) => {
  fetchMock = vi.fn(typeof r === 'function' ? r : () => Promise.resolve(r.clone()))
  vi.stubGlobal('fetch', fetchMock)
}

beforeEach(() => {
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('the config API', () => {
  it('is the local one today', () => {
    expect(BASE).toBe('/api/v1/config')
    expect(configBase({ id: 'other' })).toBe('/api/v1/config')
  })

  it('reads the config, or says there is none', async () => {
    answer(reply('[station]\n'))
    expect(await getConfig(BASE)).toBe('[station]\n')
    expect(fetchMock.mock.calls[0]![1].headers).toMatchObject({ Accept: 'application/toml' })
    expect(fetchMock.mock.calls[0]![1].headers).not.toHaveProperty('X-CSRF-Token')
    answer(reply({ error: 'x' }, 404))
    expect(await getConfig(BASE)).toBeUndefined()
    answer(reply({ error: 'x' }, 409))
    await expect(getConfig(BASE)).rejects.toThrow(/has mistakes/)
    answer(reply('', 500))
    await expect(getConfig(BASE)).rejects.toThrow(/^The hotspot ran into a problem answering\. Open System → Logs/)
    answer(reply('', 413))
    await expect(getConfig(BASE)).rejects.toThrow(/^That is more than the hotspot accepts in one go\. Remove/)
  })

  it('reads the DMR ID fix of a refusal, and sends it only when asked (#490)', async () => {
    const fix = { field: 'station.dmr_id', old: 123456701, station_id: 1234567, essid: 1, network: 0, network_name: 'BM' }
    const refused = { valid: false, errors: [{ path: 'station.dmr_id', kind: 'invalid_value', message: 'm' }], more: 0 }
    answer(reply({ ...refused, fix }, 422))
    expect((await validate(BASE, 'x')).fix).toEqual({ old: 123456701, station_id: 1234567, essid: 1, network: 0, network_name: 'BM' })
    expect(await preview(BASE, 'x')).toHaveProperty('fix.station_id', 1234567)
    expect(await apply(BASE, 'x', 'now')).toHaveProperty('fix.essid', 1)
    // A fix the page can't read is left out; the mistakes still stand.
    answer(reply({ ...refused, fix: { old: 'x' } }, 422))
    const v = await validate(BASE, 'x')
    expect(v.fix).toBeUndefined()
    expect(v.errors).toHaveLength(1)
    answer(reply({ valid: true, errors: [], warnings: [] }))
    await validate(BASE, 'x', undefined, true)
    await validate(BASE, 'x')
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/v1/config/validate?fix=dmr_id', '/api/v1/config/validate'])
    answer(reply({ changes: [], more: 0, restarts: [] }))
    await preview(BASE, 'x', undefined, true)
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/v1/config/preview?fix=dmr_id')
    answer(reply({ report: { restarted: [], restart_errors: [] } }))
    await apply(BASE, 'x', 'idle', undefined, true)
    await apply(BASE, 'x', 'now')
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/v1/config?when=idle&fix=dmr_id', '/api/v1/config?when=now'])
  })

  it('reads the schema, and refuses something else', async () => {
    answer(reply({ properties: {} }))
    expect(await getSchema(BASE)).toEqual({ properties: {} })
    answer(reply('not json'))
    await expect(getSchema(BASE)).rejects.toThrow(/could not read/)
    answer(reply('', 502))
    await expect(getSchema(BASE)).rejects.toThrow(/Open System → Logs to see why/)
  })

  it('checks a draft, with the CSRF token', async () => {
    answer(reply({ valid: true, errors: [], warnings: [{ path: 'station.cw_id', message: 'off' }] }))
    expect(await validate(BASE, 'x')).toEqual({ errors: [], more: 0, warnings: [{ path: 'station.cw_id', message: 'off' }] })
    expect(fetchMock.mock.calls[0]![1].headers).toMatchObject({ 'X-CSRF-Token': 'tok', 'Content-Type': 'application/toml' })
    answer(reply({ valid: true, warnings: 'odd' }))
    expect((await validate(BASE, 'x')).warnings).toEqual([])
    const error = { path: 'station.callsign', message: 'must be upper case', kind: 'invalid_value' }
    answer(reply({ valid: false, errors: [error] }, 422))
    expect(await validate(BASE, 'x')).toEqual({ errors: [error], more: 0, warnings: [] })
    answer(reply({ valid: false, errors: 'nope' }, 422))
    await expect(validate(BASE, 'x')).rejects.toThrow(/could not read/)
    answer(reply('', 500))
    await expect(validate(BASE, 'x')).rejects.toThrow(/Open System → Logs to see why/)
    answer(reply('', 429))
    await expect(validate(BASE, 'x')).rejects.toThrow(/^Too many requests in a short time\. Wait/)
  })

  it('previews a draft: changes without secrets, restarts and busy modes', async () => {
    answer(
      reply({
        valid: true,
        changes: [
          { path: 'station.callsign', kind: 'changed', old: 'N0CALL', new: 'N0RC', secret: false },
          { path: 'dmr.networks[0].password', kind: 'changed', old: null, new: null, secret: true },
          { path: 'dmr.networks[0].pass_all_tg', kind: 'added', old: null, new: [1, 2] },
          { path: 'ysf.startup', kind: 'removed', old: 'X', new: null, secret: false },
        ],
        more: 0,
        restarts: ['mmdvm-host'],
        busy: ['DMR'],
      }),
    )
    expect(await preview(BASE, 'x')).toEqual({
      changes: [
        { path: 'station.callsign', kind: 'changed', old: 'N0CALL', new: 'N0RC', secret: false },
        { path: 'dmr.networks[0].password', kind: 'changed', secret: true },
        { path: 'dmr.networks[0].pass_all_tg', kind: 'added', new: '[1, 2]', secret: false },
        { path: 'ysf.startup', kind: 'removed', old: 'X', secret: false },
      ],
      more: 0,
      restarts: ['mmdvm-host'],
      busy: ['DMR'],
    })
    answer(reply({ valid: true, changes: [], more: 0, restarts: [] }))
    expect((await preview(BASE, 'x')) as { busy: string[] }).toMatchObject({ busy: [] })
    answer(reply({ valid: false, errors: [], more: 3 }, 422))
    expect(await preview(BASE, 'x')).toEqual({ errors: [], more: 3 })
    answer(reply({ valid: true, changes: 'x' }))
    await expect(preview(BASE, 'x')).rejects.toThrow(/could not read/)
    answer(reply('', 503))
    await expect(preview(BASE, 'x')).rejects.toThrow(/^The hotspot is starting up or shutting down/)
  })

  it('applies now or when idle, and reads every answer', async () => {
    answer(reply({ applied: true, report: { restarted: ['dmrgateway'], restart_errors: ['x'] }, waited: true }))
    expect(await apply(BASE, 'x', 'idle')).toEqual({ applied: true, restarted: ['dmrgateway'], restartFailed: 1, waited: true })
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/v1/config?when=idle')
    expect(fetchMock.mock.calls[0]![1].method).toBe('PUT')
    answer(reply({ applied: true }))
    await expect(apply(BASE, 'x', 'now')).rejects.toThrow(/could not read/)
    answer(reply({ applied: false, errors: [] }, 422))
    expect(await apply(BASE, 'x', 'now')).toEqual({ applied: false, errors: [], more: 0 })
    answer(reply({ applied: false, busy: ['DMR', 3] }, 409))
    expect(await apply(BASE, 'x', 'idle')).toEqual({ applied: false, busy: ['DMR'] })
    answer(reply({ applied: false }, 409))
    await expect(apply(BASE, 'x', 'now')).rejects.toThrow(/^Something changed on the hotspot in the meantime\. Reload/)
    // The server's sentence with its own next step is shown as it is.
    const full = 'Too many changes are already waiting for a call to end. Try again later.'
    answer(reply({ applied: false, error: full }, 503))
    await expect(apply(BASE, 'x', 'idle')).rejects.toThrow(full)
    // One that names server internals isn't.
    answer(reply({ applied: false, error: 'failed to write configuration; see server logs' }, 500))
    await expect(apply(BASE, 'x', 'now')).rejects.toThrow(/^The hotspot ran into a problem answering\. Open System → Logs/)
    answer(reply({ error: 'demo' }, 403))
    await expect(apply(BASE, 'x', 'now')).rejects.toThrow(/refused the change/)
  })

  it('says when the hotspot is out of reach, slow or signed out', async () => {
    answer(() => Promise.reject(new TypeError('Failed to fetch')))
    await expect(getConfig(BASE)).rejects.toThrow(/did not answer\. Check/)
    answer(reply('', 401))
    await expect(getConfig(BASE)).rejects.toBeInstanceOf(ApiError)
    expect(authState().status).not.toBe('signed-in')
    vi.useFakeTimers()
    answer(
      (_: string, init: RequestInit) =>
        new Promise<Response>((_r, reject) => {
          const fail = () => reject(new DOMException('aborted', 'AbortError'))
          if (init.signal!.aborted) fail()
          else init.signal!.addEventListener('abort', fail)
        }),
    )
    const slow = getConfig(BASE)
    vi.advanceTimersByTime(10_000)
    await expect(slow).rejects.toThrow(/did not answer in time/)
    // An abort by the caller is passed on as it is.
    const ctrl = new AbortController()
    ctrl.abort()
    await expect(getConfig(BASE, ctrl.signal)).rejects.toThrow('aborted')
    const later = new AbortController()
    const pending = apply(BASE, 'x', 'idle', later.signal)
    later.abort()
    await expect(pending).rejects.toThrow('aborted')
  })
})
