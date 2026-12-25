// Restart one service (#126): the requests and the confirm dialog’s words.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SIGNED_OUT_MESSAGE } from '../api.ts'
import { authState, resetAuth } from '../auth/session.ts'
import { isReachable, reportContact } from '../contact.ts'
import type { RestartWait } from '../decode.ts'
import { callOnAir, impactText, requestRestart, restartWait, stopRestart } from './restart.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** Answer the next request with `res`; returns the fetch stub. */
function answer(res: Response | Error) {
  const fetch = vi.fn(() => (res instanceof Error ? Promise.reject(res) : Promise.resolve(res)))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetAuth()
  reportContact(true)
})

describe('requestRestart', () => {
  it('posts to the service with the CSRF token and reads a restart', async () => {
    resetAuth({ status: 'signed-in', user: { username: 'a', role: 'admin' }, csrf: 'tok' })
    const fetch = answer(json({ restarted: 'dmrgateway' }))
    expect(await requestRestart('dmrgateway', 'idle')).toEqual({ kind: 'restarted' })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/v1/services/dmrgateway/restart?when=idle')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBe('tok')
  })

  it('reads a wait with its modes, cut to what a row can show', async () => {
    answer(json({ waiting: 'dmrgateway', modes: ['DMR', 7, 'x'.repeat(40)] }, 202))
    expect(await requestRestart('dmrgateway', 'idle')).toEqual({ kind: 'waiting', modes: ['DMR', 'x'.repeat(16)] })
    answer(json({ waiting: 'dmrgateway' }, 202))
    expect(await requestRestart('dmrgateway', 'idle')).toEqual({ kind: 'waiting', modes: [] })
  })

  it('tells the hotspot’s own 502 (the restart failed) from a proxy’s', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    answer(json({ error: "The service didn't restart; see the server log." }, 502))
    expect(await requestRestart('dmrgateway', 'now')).toEqual({ kind: 'failed' })
    expect(isReachable()).toBe(true)
    answer(new Response('Bad Gateway', { status: 502 }))
    const bare = await requestRestart('dmrgateway', 'now')
    expect(bare.kind).toBe('error')
    expect(isReachable()).toBe(false)
  })

  it('puts every other refusal in the request words', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const message = async (status: number) => {
      answer(json({ error: 'x' }, status))
      const got = await requestRestart('dmrgateway', 'idle')
      return got.kind === 'error' ? got.message : got.kind
    }
    expect(await message(404)).toMatch(/doesn't offer this yet/)
    expect(await message(429)).toMatch(/Too many requests/)
    expect(await message(503)).toMatch(/starting up or shutting down/)
  })

  it('reports no answer, and a session that ended', async () => {
    answer(new TypeError('offline'))
    expect(await requestRestart('dmrgateway', 'idle')).toEqual({ kind: 'error', message: expect.stringMatching(/did not answer/) })
    expect(isReachable()).toBe(false)
    resetAuth({ status: 'signed-in', user: { username: 'a', role: 'admin' }, csrf: 'tok' })
    answer(json({ error: 'Sign in first.' }, 401))
    expect(await requestRestart('dmrgateway', 'idle')).toEqual({ kind: 'error', message: SIGNED_OUT_MESSAGE })
    expect(authState().status).toBe('signed-out')
  })
})

describe('stopRestart', () => {
  it('sends DELETE and says whether a wait was stopped', async () => {
    const fetch = answer(json({ stopped: true }))
    expect(await stopRestart('mmdvm-host')).toEqual({ kind: 'stopped', stopped: true })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/v1/services/mmdvm-host/restart')
    expect(init.method).toBe('DELETE')
    // Nothing waited any more: no error.
    answer(json({ stopped: false }))
    expect(await stopRestart('mmdvm-host')).toEqual({ kind: 'stopped', stopped: false })
  })

  it('reports a refusal and no answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    answer(json({ error: 'x' }, 404))
    expect(await stopRestart('nope')).toEqual({ kind: 'error', message: expect.stringMatching(/doesn't offer this yet/) })
    answer(new TypeError('offline'))
    expect((await stopRestart('nope')).kind).toBe('error')
  })
})

describe('the confirm dialog’s words', () => {
  const on = (m: { name: string }) => m.name === 'DMR' || m.name === 'YSF'

  it('says what the restart cuts', () => {
    expect(impactText('mmdvm-host', on)).toBe('DMR and YSF go off the air for a few seconds.')
    expect(impactText('mmdvm-host', (m) => m.name === 'DMR')).toBe('DMR goes off the air for a few seconds.')
    expect(impactText('ysfgateway', on)).toBe('YSF loses the network for a few seconds.')
    expect(impactText('mosquitto', on)).toBe('Nothing goes off the air.')
    expect(impactText('mmdvm-display', on)).toBe('Nothing goes off the air.')
    // A gateway whose mode is off cuts nothing.
    expect(impactText('dstargateway', on)).toBe('Nothing goes off the air.')
  })

  it('finds the call a restart would interrupt', () => {
    expect(callOnAir('dmrgateway', ['DMR'])).toEqual(['DMR'])
    expect(callOnAir('ysfgateway', ['DMR'])).toEqual([])
    expect(callOnAir('mmdvm-host', ['YSF', 'DMR'])).toEqual(['DMR', 'YSF'])
    expect(callOnAir('mosquitto', ['DMR'])).toEqual([])
  })
})

const wait = (services: string[], job = 'restart'): RestartWait => ({ job, services, modes: ['DMR'], since: 100, until: 700 })

describe('restartWait', () => {
  it('takes only the service’s own restart for its wait', () => {
    expect(restartWait([wait(['ysfgateway']), wait(['dmrgateway'], 'apply'), wait(['dmrgateway'], 'dmr_ids')], 'dmrgateway')).toBeUndefined()
    expect(restartWait([wait(['ysfgateway']), wait(['dmrgateway'])], 'dmrgateway')).toEqual(wait(['dmrgateway']))
    expect(restartWait(undefined, 'dmrgateway')).toBeUndefined()
  })
})
