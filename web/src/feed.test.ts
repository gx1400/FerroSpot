import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStatusFeed } from './connection.ts'
import { decodeSnapshot } from './decode.ts'
import { STREAM_URL, type Snapshot } from './feed.ts'
import fixture from './fixtures/station-snapshot.json'

/** Minimal EventSource stand-in (jsdom has none). */
class FakeEventSource {
  static last: FakeEventSource | undefined
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  closed = false
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.closed = true
  }
  emit(type: string, data?: string) {
    const ev = data === undefined ? new Event(type) : new MessageEvent(type, { data })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
}

const source = () => FakeEventSource.last as FakeEventSource

describe('useStatusFeed', () => {
  beforeEach(() => {
    vi.stubGlobal('EventSource', FakeEventSource)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('tracks the stream state and keeps the last good snapshot', () => {
    const { result, unmount } = renderHook(() => useStatusFeed())
    expect(source().url).toBe(STREAM_URL)
    expect(result.current).toEqual({ stream: 'connecting' })

    source().emit('open')
    expect(result.current.stream).toBe('open')

    const good = { connected: true, services: {}, last_heard: [] }
    source().emit('snapshot', JSON.stringify({ status: good }))
    expect(result.current.snapshot).toEqual(good)

    // A malformed event keeps the last good snapshot and is flagged (#62).
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    source().emit('snapshot', '{not json')
    expect(result.current).toEqual({ stream: 'open', snapshot: good, unreadable: true })
    source().emit('snapshot', JSON.stringify({ status: { ...good, last_heard: 'oops' } }))
    expect(result.current.snapshot).toEqual(good)

    source().emit('error')
    expect(result.current).toEqual({ stream: 'error', snapshot: good, unreadable: true })

    unmount()
    expect(source().closed).toBe(true)
  })
})

// The web `Snapshot` type against the JSON the server really sends: the
// fixture is written by `snapshot_json_matches_the_web_fixture` in
// `crates/ferrospot/src/feed/station.rs`.

// Every key of `Snapshot`; `satisfies` fails the typecheck if one isn't a key.
const SNAPSHOT_KEYS = [
  'connected',
  'host',
  'radio_id',
  'radio_name',
  'mode',
  'modem_open',
  'modem_problem',
  'ysf_link',
  'modem',
  'dmr_networks',
  'ysf_gateway',
  'm17_gateway',
  'dstar_links',
  'radio',
  'modes',
  'capabilities',
  'station',
  'id_holdoff',
  'id_cut',
  'services',
  'last_heard',
] as const satisfies readonly (keyof Snapshot)[]

describe('Snapshot type', () => {
  it('has a field for every key the server sends', () => {
    const keys = Object.keys(fixture)
    for (const k of keys) expect(SNAPSHOT_KEYS).toContain(k)
  })

  it('reads the station state the server sends', () => {
    // The fixture fits the type as it is, and the live feed's checks keep it.
    // JSON imports type strings as `string`: the station's lookup default
    // (#304) is checked as the value it is.
    expect(fixture.station.lookup).toBe('qrz')
    const typed: Snapshot = { ...fixture, station: { ...fixture.station, lookup: 'qrz' } }
    const s = decodeSnapshot(fixture)
    expect(s).toEqual(typed)
    expect(s.modem?.firmware).toBe('MMDVM_HS_Hat-v1.6.1 (simulated)')
    expect(s.modem?.connection).toBe('uart')
    expect(s.modem?.port).toBe('/dev/ttyAMA0')
    expect(s.modem?.overflows?.adc).toBe(2)
    expect(s.dmr_networks?.BrandMeister).toEqual({
      action: 'failed',
      state: 'failed',
      reason: 'auth',
      since: '2026-12-16T16:39:58.000Z',
    })
    expect(s.ysf_gateway?.reflector).toBe('FCS00120')
    expect(s.radio).toEqual({
      rx_frequency_hz: 438_800_000,
      tx_frequency_hz: 431_200_000,
      duplex: true,
    })
    expect(s.host).toBe('ferro-pi5')
    expect(s.modes?.DMR).toEqual({ enabled: true, supported: true })
  })
})
