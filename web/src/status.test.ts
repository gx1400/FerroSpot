// DMR network login state (#193): what the Networks card and the status bar say.
import { describe, expect, it } from 'vitest'
import type { Feed, NetworkLink, Snapshot } from './feed.ts'
import { clockRows, dmrNetworkStatus, networkState, powerRows } from './status.ts'

const SNAP: Snapshot = { connected: true, services: {}, last_heard: [] }
const feed = (over: Partial<Snapshot>): Feed => ({ stream: 'open', snapshot: { ...SNAP, ...over } })
const nets = (n: Record<string, Partial<NetworkLink>>) =>
  feed({
    dmr_networks: Object.fromEntries(
      Object.entries(n).map(([k, v]) => [k, { action: 'linking', since: 't', ...v }]),
    ),
  })

describe('networkState', () => {
  it('reads the server’s state, or upstream’s action without one', () => {
    expect(networkState({ action: 'linking', state: 'logged_in', since: 't' })).toBe('logged_in')
    expect(networkState({ action: 'linking', since: 't' })).toBe('logged_in')
    expect(networkState({ action: 'failed', since: 't' })).toBe('failed')
    expect(networkState({ action: 'linking', state: 'unlinked', since: 't' })).toBe('unlinked')
  })
})

describe('dmrNetworkStatus', () => {
  it('waits, then reports the gateway until it names a network', () => {
    expect(dmrNetworkStatus({ stream: 'connecting' })).toEqual({ tone: 'pending', text: 'Waiting' })
    expect(dmrNetworkStatus(feed({}))).toEqual({ tone: 'pending', text: 'No report' })
    const up = feed({ services: { 'dmr-gateway': 't' } })
    expect(dmrNetworkStatus(up)).toMatchObject({ tone: 'ok', text: 'Gateway reporting' })
    expect(dmrNetworkStatus(up, true)).toEqual({ tone: 'ok', text: 'Gateway up' })
  })

  it('says logged in, with every network’s name', () => {
    expect(dmrNetworkStatus(nets({ BM: { state: 'logged_in' } }))).toEqual({ tone: 'ok', text: 'Logged in', detail: 'BM' })
    const two = nets({ BM: {}, TGIF: { state: 'logged_in' } })
    expect(dmrNetworkStatus(two)).toEqual({ tone: 'ok', text: 'Logged in', detail: 'BM, TGIF' })
    // The status bar pill says the state; its values name the networks (#130).
    expect(dmrNetworkStatus(two, true)).toEqual({ tone: 'ok', text: 'Logged in' })
  })

  it('names the network that is not logged in, why, and what to do', () => {
    const auth = dmrNetworkStatus(nets({ BM: { action: 'failed', state: 'failed', reason: 'auth' } }))
    expect(auth).toMatchObject({ tone: 'error', text: 'Login failed' })
    expect(auth.detail).toMatch(/^BM: The network refused the password. Check/)
    const both = nets({
      BM: { action: 'unlinked', state: 'unlinked', reason: 'stopped' },
      TGIF: { action: 'failed', state: 'failed', reason: 'timeout' },
    })
    expect(dmrNetworkStatus(both)).toMatchObject({ tone: 'warn', text: 'Not logged in' })
    expect(dmrNetworkStatus(both).detail).toMatch(/^BM \(\+1 more\): The DMR gateway stopped/)
    // A reason the UI doesn't know, or none, still points somewhere.
    const odd = dmrNetworkStatus(nets({ BM: { action: 'x', state: 'unknown', reason: 'weird' } }))
    expect(odd).toEqual({ tone: 'warn', text: 'Not logged in', detail: 'BM: Check the network in Settings → Network logins.' })
    expect(dmrNetworkStatus(nets({ BM: { action: 'failed' } }), true)).toMatchObject({ text: 'Login failed' })
  })
})

describe('clockRows (#442)', () => {
  const health = (clock_synced?: boolean) =>
    ({ state: 'ok', data: { status: 'ok', version: '0.1.0', clock_synced } }) as const
  it('is a warning row only while the clock is not synchronised', () => {
    expect(clockRows({ state: 'loading' })).toEqual([])
    expect(clockRows({ state: 'error', message: 'x' })).toEqual([])
    // Unreadable (left out) and synchronised: no row.
    expect(clockRows(health())).toEqual([])
    expect(clockRows(health(true))).toEqual([])
    const rows = clockRows(health(false))
    expect(rows).toEqual([['Clock', { tone: 'warn', text: 'Not synchronised yet', detail: expect.any(String) }, 'clock']])
    expect(rows[0]?.[1].detail).toContain('This goes by itself once it has the time')
  })
})

describe('powerRows (#443)', () => {
  const health = (under_voltage?: 'ok' | 'seen') =>
    ({ state: 'ok', data: { status: 'ok', version: '0.1.0', under_voltage } }) as const
  it('is a warning row only once under-voltage was seen', () => {
    expect(powerRows({ state: 'loading' })).toEqual([])
    expect(powerRows({ state: 'error', message: 'x' })).toEqual([])
    expect(powerRows(health())).toEqual([])
    expect(powerRows(health('ok'))).toEqual([])
    const rows = powerRows(health('seen'))
    expect(rows).toEqual([['Power', { tone: 'warn', text: 'Under-voltage seen', detail: expect.any(String) }, 'power']])
    expect(rows[0]?.[1].detail).toContain('power the modem hat from the Pi')
  })
})
