// Restart one service (#126): the requests and what a Services row says.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SIGNED_OUT_MESSAGE } from '../api.ts'
import { authState, resetAuth } from '../auth/session.ts'
import { isReachable, reportContact } from '../contact.ts'
import type { RestartWait } from '../decode.ts'
import type { LastRestart, SystemService } from './api.ts'
import {
  afterRestart,
  afterStop,
  callOnAir,
  impactText,
  observe,
  requestRestart,
  restartWait,
  rowState,
  statusLine,
  stopRestart,
  type Local,
} from './restart.ts'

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

const service = (last_restart?: LastRestart): SystemService => ({ name: 'dmrgateway', state: 'running', restarts: 0, last_restart })
const OLD: LastRestart = { result: 'restarted', at: 50 }

describe('rowState', () => {
  it('shows only a wait on a page that did nothing: never an old result', () => {
    expect(rowState(service(OLD), [])).toEqual({ kind: 'idle' })
    expect(rowState(service(), undefined)).toEqual({ kind: 'idle' })
    expect(rowState(service(), [wait(['dmrgateway'])])).toEqual({ kind: 'waiting', modes: ['DMR'] })
  })

  it('leaves an apply’s wait to the status bar', () => {
    expect(rowState(service(), [wait(['dmrgateway'], 'apply')])).toEqual({ kind: 'idle' })
  })

  it('is running while this page’s request is on its way, even over a wait', () => {
    expect(rowState(service(), [wait(['dmrgateway'])], { phase: 'sending' })).toEqual({ kind: 'running' })
  })

  it('keeps this page’s own result', () => {
    const local: Local = { phase: 'ended', state: { kind: 'failed' } }
    expect(rowState(service(OLD), [], local)).toEqual({ kind: 'failed' })
  })

  it('waits on a report older than the wait, then shows how the wait ended', () => {
    const watching: Local = { phase: 'watching', modes: ['DMR'], before: OLD, reported: false }
    // The report was fetched before the 202.
    expect(rowState(service(OLD), [], watching)).toEqual({ kind: 'waiting', modes: ['DMR'] })
    const results: [LastRestart, unknown][] = [
      [{ result: 'restarted', at: 120 }, { kind: 'done', at: 120 }],
      [{ result: 'failed', at: 120 }, { kind: 'failed' }],
      [{ result: 'busy', at: 700, modes: ['DMR'] }, { kind: 'stillBusy', modes: ['DMR'] }],
      [{ result: 'busy', at: 700 }, { kind: 'stillBusy', modes: [] }],
      [{ result: 'cancelled', at: 110 }, { kind: 'cancelled' }],
    ]
    for (const [last, shown] of results) expect(rowState(service(last), [], watching)).toEqual(shown)
  })

  it('goes quiet when a wait the report listed ends without a result', () => {
    // The hotspot shut down, or started again and forgot its results.
    const watching: Local = { phase: 'watching', modes: ['DMR'], before: OLD, reported: true }
    expect(rowState(service(OLD), [], watching)).toEqual({ kind: 'idle' })
    expect(rowState(service(), [], watching)).toEqual({ kind: 'idle' })
  })
})

describe('observe', () => {
  it('watches a wait the report lists, another tab’s too', () => {
    expect(observe(service(OLD), [])).toBeUndefined()
    const seen = observe(service(OLD), [wait(['dmrgateway'])])
    expect(seen).toEqual({ phase: 'watching', modes: ['DMR'], before: OLD, reported: true })
    // The second tab then shows the result the first tab's wait got.
    expect(rowState(service({ result: 'restarted', at: 130 }), [], seen)).toEqual({ kind: 'done', at: 130 })
    // A new wait replaces an earlier result.
    expect(observe(service(OLD), [wait(['dmrgateway'])], { phase: 'ended', state: { kind: 'cancelled' } })).toEqual(seen)
  })

  it('marks this page’s wait as reported, and otherwise changes nothing', () => {
    const own: Local = { phase: 'watching', modes: ['DMR'], reported: false }
    expect(observe(service(), [wait(['dmrgateway'])], own)).toEqual({ ...own, reported: true })
    const reported: Local = { ...own, reported: true }
    expect(observe(service(), [wait(['dmrgateway'])], reported)).toBe(reported)
    expect(observe(service(), [], own)).toBe(own)
    const sending: Local = { phase: 'sending' }
    expect(observe(service(), [wait(['dmrgateway'])], sending)).toBe(sending)
  })
})

describe('after an answer', () => {
  it('turns a restart’s answer into the row’s state', () => {
    expect(afterRestart({ kind: 'restarted' }, OLD, 200)).toEqual({ phase: 'ended', state: { kind: 'done', at: 200 } })
    expect(afterRestart({ kind: 'waiting', modes: ['YSF'] }, OLD, 200)).toEqual({ phase: 'watching', modes: ['YSF'], before: OLD, reported: false })
    expect(afterRestart({ kind: 'failed' }, undefined, 200)).toEqual({ phase: 'ended', state: { kind: 'failed' } })
    expect(afterRestart({ kind: 'error', message: 'm' }, undefined, 200)).toEqual({ phase: 'ended', state: { kind: 'error', message: 'm' } })
  })

  it('turns Stop waiting’s answer into the row’s state', () => {
    const watching: Local = { phase: 'watching', modes: ['DMR'], reported: true }
    expect(afterStop({ kind: 'stopped', stopped: true }, watching)).toEqual({ phase: 'ended', state: { kind: 'cancelled' } })
    // Too late: the next report says how the wait ended.
    expect(afterStop({ kind: 'stopped', stopped: false }, watching)).toBe(watching)
    expect(afterStop({ kind: 'error', message: 'm' }, watching)).toEqual({ phase: 'ended', state: { kind: 'error', message: 'm' } })
  })
})

describe('statusLine', () => {
  const clock = (iso: string) => `at-${iso.slice(11, 16)}`
  const line = (state: Parameters<typeof statusLine>[0]) => statusLine(state, 'DMRGateway', clock)

  it('says nothing while idle', () => {
    expect(line({ kind: 'idle' })).toBeUndefined()
  })

  it('offers Restart now and Stop waiting while it waits', () => {
    expect(line({ kind: 'waiting', modes: ['DMR', 'YSF'] })).toEqual({
      text: 'Waiting for the call on DMR and YSF to end.',
      actions: ['now', 'stop'],
      busy: true,
    })
    expect(line({ kind: 'waiting', modes: [] })?.text).toBe('Waiting for the call to end.')
    expect(line({ kind: 'running' })).toEqual({ text: 'Restarting…', actions: [], busy: true })
  })

  it('reports a result calmly', () => {
    // 2026-12-19 12:02:30Z
    expect(line({ kind: 'done', at: 1_797_681_750 })).toEqual({ text: 'Restarted at at-12:02.', actions: [] })
    expect(line({ kind: 'cancelled' })).toEqual({ text: 'Not restarted.', actions: [] })
  })

  it('warns after giving up, with Restart now', () => {
    expect(line({ kind: 'stillBusy', modes: ['DMR'] })).toEqual({
      text: "The call on DMR is still going after 10 minutes, so DMRGateway wasn't restarted. Restart now to interrupt it, or try again once the call ends.",
      tone: 'warn',
      actions: ['now'],
    })
    expect(line({ kind: 'stillBusy', modes: [] })?.text).toMatch(/^The call is still going after 10 minutes, so DMRGateway wasn't restarted\./)
  })

  it('alerts on a failure, pointing at the log', () => {
    expect(line({ kind: 'failed' })).toEqual({
      text: "DMRGateway didn't restart. Its log shows why.",
      tone: 'error',
      alert: true,
      log: 'Its log',
      actions: [],
    })
    expect(line({ kind: 'error', message: 'No answer.' })).toEqual({ text: 'No answer.', tone: 'error', alert: true, actions: [] })
  })
})
