// The station's DMR IDs against RadioID (#441): the words, the System health
// row, the warnings on Settings → Station and → Network logins, and the decoder.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeEventSource } from './activity/test-feed.ts'
import App from './App.tsx'
import { resetAuth } from './auth/session.ts'
import { decodeSnapshot } from './decode.ts'
import { demoConfigResponse, resetDemoConfig } from './demo/config.ts'
import type { IdCheck, Snapshot, StationSettings } from './feed.ts'
import { resetEditor } from './settings/store.ts'
import { fieldProblem, idProblem, radioidBase, stationIdRows } from './stationId.ts'

const OTHER =
  "RadioID lists 1234567 for N0CLL, not N0CALL. Check the callsign or ID; networks refuse a login that doesn't match."
const MISSING_TAIL = 'A mistyped, new or expired ID stops every DMR login: check the number, or renew it at RadioID.net.'
const MISSING = `RadioID doesn't list 1234567. ${MISSING_TAIL}`

/** The demo's station (demo/config.ts: N0CALL, 1234567, BM on 123456701). */
const station = (radioid?: IdCheck): StationSettings => ({ dmr_id: 1234567, modem: 'serial', radioid })
const check = (...ids: IdCheck['ids']): IdCheck => ({ callsign: 'N0CALL', ids })

describe('the words', () => {
  it('maps an ESSID to its base ID and checks only 7 and 9 digits', () => {
    expect(radioidBase(1234567)).toBe(1234567)
    expect(radioidBase(123456701)).toBe(1234567)
    expect(radioidBase(12345670)).toBeUndefined()
    expect(radioidBase(310996)).toBeUndefined()
  })

  it('says what RadioID lists, or nothing when it agrees', () => {
    const c = check()
    expect(idProblem({ id: 1234567, result: 'ok' }, c)).toBeUndefined()
    expect(idProblem({ id: 1234567, result: 'other', listed: 'N0CLL' }, c)).toBe(OTHER)
    expect(idProblem({ id: 1234567, result: 'missing' }, c)).toBe(MISSING)
  })

  it('has a health row only while RadioID disagrees', () => {
    expect(stationIdRows(undefined)).toEqual([])
    expect(stationIdRows(station())).toEqual([])
    expect(stationIdRows(station(check({ id: 1234567, result: 'ok' })))).toEqual([])
    expect(stationIdRows(station(check({ id: 1234567, result: 'other', listed: 'N0CLL' })))).toEqual([
      ['DMR ID', { tone: 'warn', text: 'Other callsign', detail: OTHER }, 'station-id'],
    ])
    const tgif = { id: 3100000, network: 'TGIF', result: 'missing' } as const
    const rows = stationIdRows(station(check({ id: 1234567, result: 'ok' }, tgif)))
    const status = rows[0]![1]
    expect(status.text).toBe('Not in RadioID')
    expect(status.detail).toBe(`TGIF: RadioID doesn't list 3100000. ${MISSING_TAIL}`)
  })

  it('warns on a field only while it holds what was checked', () => {
    const tgif = { id: 3100000, network: 'TGIF', result: 'missing' } as const
    const c = check({ id: 1234567, result: 'other', listed: 'N0CLL' }, tgif)
    expect(fieldProblem(c, 1234567, 'N0CALL')).toBe(OTHER)
    expect(fieldProblem(undefined, 1234567, 'N0CALL')).toBeUndefined()
    expect(fieldProblem(c, 1234568, 'N0CALL'), 'the ID edited').toBeUndefined()
    expect(fieldProblem(c, 1234567, 'K0NEW'), 'the callsign edited').toBeUndefined()
    expect(fieldProblem(c, undefined, 'N0CALL'), 'no ID').toBeUndefined()
    // A network's own ID finds the result for its base ID, whichever login
    // the server named it after: TGIF's, or the station's for BM's ESSID.
    expect(fieldProblem(c, 310000001, 'N0CALL')).toMatch(/doesn't list 3100000/)
    expect(fieldProblem(c, 123456701, 'N0CALL'), "the station's ID with an ESSID").toBe(OTHER)
    expect(fieldProblem(c, 123456801, 'N0CALL'), 'not checked').toBeUndefined()
  })

  it('decodes the check, and refuses an unknown verdict', () => {
    const snap = (radioid: unknown) => ({
      connected: true,
      services: {},
      last_heard: [],
      station: { dmr_id: 1, modem: 'null', radioid },
    })
    const c = check({ id: 1234567, network: 'BM', result: 'other', listed: 'N0CLL' })
    expect(decodeSnapshot(snap(c)).station?.radioid).toEqual(c)
    expect(decodeSnapshot(snap(undefined)).station?.radioid).toBeUndefined()
    expect(() => decodeSnapshot(snap(check({ id: 1, result: 'maybe' as 'ok' })))).toThrow()
  })
})

describe('in the app', () => {
  beforeEach(() => {
    vi.stubGlobal('EventSource', FakeEventSource)
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    resetDemoConfig()
    resetEditor()
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://localhost')
        const body = typeof init?.body === 'string' ? init.body : undefined
        const r = await demoConfigResponse(init?.method ?? 'GET', url, body, () => 0, init?.signal ?? undefined)
        return r ?? new Response('not found', { status: 404 })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    FakeEventSource.last = undefined
    window.history.replaceState(null, '', '/')
  })

  const feed = (st: StationSettings) => {
    const status: Snapshot = { connected: true, services: {}, last_heard: [], station: st }
    FakeEventSource.last?.emit('snapshot', { status })
  }

  it('adds a DMR ID row to System health while RadioID disagrees', async () => {
    render(<App />)
    feed(station(check({ id: 1234567, result: 'ok' })))
    const card = await screen.findByRole('region', { name: 'System health' })
    expect(within(card).queryByTestId('station-id')).toBeNull()
    feed(station(check({ id: 1234567, result: 'other', listed: 'N0CLL' })))
    const row = within(card).getByTestId('station-id')
    expect(row).toHaveTextContent('Other callsign')
    expect(row).toHaveTextContent(OTHER)
  })

  it('warns under the DMR ID on Settings → Station until it is edited', async () => {
    window.history.replaceState(null, '', '/settings/station')
    render(<App />)
    const field = await screen.findByLabelText('DMR ID')
    expect(screen.queryByText(OTHER)).toBeNull()
    feed(station(check({ id: 1234567, result: 'other', listed: 'N0CLL' })))
    const warning = screen.getByText(OTHER).closest('.cfg-warn')!
    expect(field.getAttribute('aria-describedby')?.split(' ')).toContain(warning.id)
    act(() => {
      fireEvent.change(field, { target: { value: '1234568' } })
    })
    expect(screen.queryByText(OTHER)).toBeNull()
  })

  it("warns under a network's own login ID on Settings → Network logins", async () => {
    window.history.replaceState(null, '', '/settings/networks')
    render(<App />)
    const select = await screen.findByLabelText('Hotspot suffix (ESSID)')
    act(() => {
      fireEvent.change(select, { target: { value: 'custom' } })
    })
    const field = screen.getByLabelText('Login ID')
    // BM logs in with 123456701: the station's ID with ESSID 01. The server
    // checks that ID once, as the station's, and BM's field still says so.
    feed(station(check({ id: 1234567, result: 'missing' })))
    const warning = screen.getByText(MISSING).closest('.cfg-warn')!
    expect(field.getAttribute('aria-describedby')?.split(' ')).toContain(warning.id)
    feed(station(check({ id: 1234567, result: 'ok' }, { id: 7654321, network: 'BM', result: 'missing' })))
    expect(screen.queryByText(MISSING)).toBeNull()
    // A login on another DMR ID: its own warning, never RadioID's as well
    // (fs-ux's #622 line 13).
    act(() => {
      fireEvent.change(field, { target: { value: '765432101' } })
    })
    feed(station(check({ id: 1234567, result: 'ok' }, { id: 7654321, network: 'BM', result: 'missing' })))
    expect(screen.getByText(/doesn't start with your DMR ID 1234567/)).toBeInTheDocument()
    expect(screen.queryByText(MISSING.replace('1234567', '7654321'))).toBeNull()
  })
})
