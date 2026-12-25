// The demo's restart route (#126): what the System page's Restart gets on
// simulated data.
import { afterEach, describe, expect, it } from 'vitest'
import { decodeSystem } from '../system/api.ts'
import { restartWait } from '../system/restart.ts'
import { demoResponse, demoRestart, setDemoAuth } from './install.ts'
import { DEMO_RESTART_WAIT_MS, demoRestartResponse, demoRestartWaits, resetDemoRestarts } from './restart.ts'
import { demoSystem } from './system.ts'

/** The start of a scenario loop; a DMR call is on air 20 s in, nobody 150 s in. */
const LOOP = Date.UTC(2026, 11, 19, 12, 0, 0)
const CALL = LOOP + 20_000
const QUIET = LOOP + 150_000

const url = (service: string, query = '') => new URL(`http://demo.test/api/v1/services/${service}/restart${query}`)
const row = (name: string, now: number) => decodeSystem(demoSystem(now)).services.find((s) => s.name === name)!

afterEach(() => {
  resetDemoRestarts()
  setDemoAuth('signed-in')
})

describe('demo restart (#126)', () => {
  it('restarts at once when no call is on air', async () => {
    const res = demoRestartResponse('POST', url('dmrgateway', '?when=idle'), QUIET)!
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ restarted: 'dmrgateway' })
    const after = row('dmrgateway', QUIET + 2_000)
    expect(after.last_restart).toEqual({ result: 'restarted', at: QUIET / 1000 })
    // One more than the demo's own restart, and up since then.
    expect(after.restarts).toBe(2)
    expect(after.for_secs).toBe(2)
    expect(row('ysfgateway', QUIET).last_restart).toBeUndefined()
  })

  it('waits about 3 s for the simulated call, then succeeds', async () => {
    const res = demoRestartResponse('POST', url('dmrgateway', '?when=idle'), CALL)!
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ waiting: 'dmrgateway', modes: ['DMR'] })
    // Listed for the page, the status bar's notice and a second tab.
    const listed = decodeSystem(demoSystem(CALL + 1_000)).waiting
    expect(restartWait(listed, 'dmrgateway')).toMatchObject({ modes: ['DMR'], since: CALL / 1000, until: CALL / 1000 + 600 })
    expect(await demoResponse('GET', '/api/v1/services', CALL + 1_000).json()).toMatchObject({ waiting: [{ job: 'restart', services: ['dmrgateway'] }] })
    // A second request joins the wait.
    expect(demoRestartResponse('POST', url('dmrgateway', '?when=idle'), CALL + 1_000)!.status).toBe(202)
    expect(demoRestartWaits(CALL + 1_000)).toHaveLength(1)
    const done = CALL + DEMO_RESTART_WAIT_MS
    expect(demoRestartWaits(done)).toEqual([])
    expect(row('dmrgateway', done).last_restart).toEqual({ result: 'restarted', at: done / 1000 })
  })

  it('doesn’t hold a service back for a call it doesn’t carry', () => {
    expect(demoRestartResponse('POST', url('ysfgateway', '?when=idle'), CALL)!.status).toBe(200)
    expect(demoRestartResponse('POST', url('mosquitto', '?when=idle'), CALL)!.status).toBe(200)
    expect(demoRestartResponse('POST', url('mmdvm-host', '?when=idle'), CALL)!.status).toBe(202)
  })

  it('Restart now replaces the wait', async () => {
    demoRestartResponse('POST', url('dmrgateway', '?when=idle'), CALL)
    const res = demoRestartResponse('POST', url('dmrgateway', '?when=now'), CALL + 1_000)!
    expect(await res.json()).toEqual({ restarted: 'dmrgateway' })
    expect(demoRestartWaits(CALL + 1_000)).toEqual([])
    // Without `when` it restarts now, as the hotspot does.
    expect(demoRestartResponse('POST', url('dmrgateway'), CALL + 2_000)!.status).toBe(200)
    expect(row('dmrgateway', CALL + 2_000).restarts).toBe(3)
  })

  it('Stop waiting ends the wait with nothing restarted', async () => {
    demoRestartResponse('POST', url('dmrgateway', '?when=idle'), CALL)
    expect(await demoRestartResponse('DELETE', url('dmrgateway'), CALL + 1_000)!.json()).toEqual({ stopped: true })
    const after = row('dmrgateway', CALL + 5_000)
    expect(after.last_restart).toEqual({ result: 'cancelled', at: CALL / 1000 + 1 })
    expect(after.restarts).toBe(1)
    // A late or second click is harmless.
    expect(await demoRestartResponse('DELETE', url('dmrgateway'), CALL + 5_000)!.json()).toEqual({ stopped: false })
  })

  it('refuses what the hotspot refuses, and leaves other requests alone', () => {
    expect(demoRestartResponse('POST', url('nope'), QUIET)!.status).toBe(404)
    expect(demoRestartResponse('POST', url('dmrgateway', '?when=later'), QUIET)!.status).toBe(400)
    expect(demoRestartResponse('GET', url('dmrgateway'), QUIET)).toBeUndefined()
    expect(demoRestartResponse('POST', new URL('http://demo.test/api/v1/services'), QUIET)).toBeUndefined()
    setDemoAuth('signed-out')
    expect(demoRestart('POST', url('dmrgateway'), QUIET)!.status).toBe(401)
    setDemoAuth('signed-in')
    expect(demoRestart('POST', url('dmrgateway'), QUIET)!.status).toBe(200)
  })
})
