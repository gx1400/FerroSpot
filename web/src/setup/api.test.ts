// The setup draft's API (#127 part B1): the decoder and the requests.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getJson, REQUEST_TIMEOUT_MS, SIGNED_OUT_MESSAGE, TIMEOUT_MESSAGE, UNREADABLE_MESSAGE } from '../api.ts'
import { resetAuth } from '../auth/session.ts'
import { LOCAL_RADIO } from '../currentRadio.ts'
import {
  clearSetupDraft,
  decodeSetupDraft,
  getSetupDraft,
  isStepId,
  MAX_STEP_LEN,
  saveSetupDraft,
  setupDraftPath,
  type SetupDraft,
} from './api.ts'

const DRAFT: SetupDraft = { version: 1, step: 'modem', config: { station: { callsign: 'N0CALL' } } }

const reply = (body: unknown, status = 200) =>
  new Response(body === undefined ? 'not json' : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetAuth()
})

describe('setup draft replies', () => {
  it('reads a draft, and no draft', () => {
    expect(decodeSetupDraft(DRAFT)).toEqual(DRAFT)
    expect(decodeSetupDraft(null)).toBeNull()
  })

  it('rejects what breaks the contract', () => {
    expect(() => decodeSetupDraft({ ...DRAFT, version: 2 })).toThrow(/version/)
    expect(() => decodeSetupDraft({ ...DRAFT, step: 'Modem' })).toThrow(/step/)
    expect(() => decodeSetupDraft({ ...DRAFT, step: 7 })).toThrow(/step/)
    expect(() => decodeSetupDraft({ ...DRAFT, config: [] })).toThrow(/config/)
    expect(() => decodeSetupDraft('draft')).toThrow()
  })

  it('checks step ids as the hotspot does', () => {
    expect(isStepId('review')).toBe(true)
    expect(isStepId('a'.repeat(MAX_STEP_LEN))).toBe(true)
    for (const bad of ['', 'a'.repeat(MAX_STEP_LEN + 1), 'Station', 'a b', '../x']) expect(isStepId(bad)).toBe(false)
  })
})

describe('setup draft requests', () => {
  it('reads the radio’s draft', async () => {
    const fetchMock = vi.fn(async () => reply(DRAFT))
    vi.stubGlobal('fetch', fetchMock)
    expect(await getSetupDraft(LOCAL_RADIO)).toEqual(DRAFT)
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(setupDraftPath(LOCAL_RADIO))
    vi.stubGlobal('fetch', vi.fn(async () => reply(null)))
    expect(await getSetupDraft(LOCAL_RADIO)).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => reply({ version: 9 })))
    await expect(getJson('/api/v1/setup/draft', decodeSetupDraft)).rejects.toThrow(UNREADABLE_MESSAGE)
  })

  it('saves and clears with the CSRF token', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await saveSetupDraft(LOCAL_RADIO, DRAFT)).toBe(true)
    expect(await clearSetupDraft(LOCAL_RADIO)).toBe(true)
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][]
    const [path, put] = calls[0]!
    const [, del] = calls[1]!
    expect(path).toBe('/api/v1/setup/draft')
    expect(put.method).toBe('PUT')
    expect(JSON.parse(put.body as string)).toEqual(DRAFT)
    expect((put.headers as Record<string, string>)['X-CSRF-Token']).toBe('tok')
    expect((put.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    expect(del.method).toBe('DELETE')
    expect(del.body).toBeUndefined()
    expect((del.headers as Record<string, string>)['Content-Type']).toBeUndefined()
  })

  it('sends no token without a session', async () => {
    resetAuth({ status: 'signed-out' })
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    await clearSetupDraft(LOCAL_RADIO)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBeUndefined()
  })

  it('says why a write failed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({}, 401)))
    expect(await saveSetupDraft(LOCAL_RADIO, DRAFT)).toBe(SIGNED_OUT_MESSAGE)
    const why = "Could not save the setup's progress. Open System → Logs to see why, then try again."
    vi.stubGlobal('fetch', vi.fn(async () => reply({ error: why }, 500)))
    expect(await saveSetupDraft(LOCAL_RADIO, DRAFT)).toBe(why)
    vi.stubGlobal('fetch', vi.fn(async () => reply(undefined, 500)))
    expect(await clearSetupDraft(LOCAL_RADIO)).toMatch(/problem/)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline')
      }),
    )
    expect(await saveSetupDraft(LOCAL_RADIO, DRAFT)).toMatch(/answer/)
  })

  it('gives up on a write the hotspot doesn’t answer in time', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          (_: string, init: RequestInit) =>
            new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
        ),
      )
      const saved = saveSetupDraft(LOCAL_RADIO, DRAFT)
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
      expect(await saved).toBe(TIMEOUT_MESSAGE)
    } finally {
      vi.useRealTimers()
    }
  })
})
