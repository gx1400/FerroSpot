import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BATCH_MS, openStatusStream, retryDelay, RETRY_MAX_MS, RETRY_MIN_MS } from './stream.ts'

/** EventSource double with a settable `readyState` (0 connecting, 1 open, 2 closed). */
class FakeEventSource {
  static all: FakeEventSource[] = []
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  readyState = 0
  closed = false
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.all.push(this)
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.closed = true
    this.readyState = 2
  }
  emit(type: string, data?: string) {
    const ev = data === undefined ? new Event(type) : new MessageEvent(type, { data })
    this.listeners.get(type)?.forEach((fn) => fn(ev))
  }
  /** The browser gave up: an error reply such as 502. */
  fail() {
    this.readyState = 2
    this.emit('error')
  }
}

const last = () => FakeEventSource.all[FakeEventSource.all.length - 1]
const handlers = () => ({ snapshot: vi.fn(), unreadable: vi.fn(), state: vi.fn() })
const STATUS = { connected: true, services: {}, last_heard: [] }
const GOOD = JSON.stringify({ status: STATUS })

beforeEach(() => {
  FakeEventSource.all = []
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('retryDelay', () => {
  it('doubles from 1 s and stops at 15 s', () => {
    const none = () => 0
    expect([0, 1, 2, 3, 4, 5, 50].map((a) => retryDelay(a, none))).toEqual([
      1000, 2000, 4000, 8000, RETRY_MAX_MS, RETRY_MAX_MS, RETRY_MAX_MS,
    ])
  })

  it('takes up to 20 % off at random', () => {
    expect(retryDelay(0, () => 1)).toBe(RETRY_MIN_MS * 0.8)
    expect(retryDelay(10, () => 0.5)).toBe(RETRY_MAX_MS * 0.9)
  })
})

describe('openStatusStream', () => {
  it('passes heartbeats on, also unreadable ones (#187)', () => {
    const on = { ...handlers(), heartbeat: vi.fn() }
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    openStatusStream('/s', on)
    const beat = { interval_ms: 5000, server_ms: 1, version: '0.1.0' }
    last()?.emit('heartbeat', JSON.stringify(beat))
    expect(on.heartbeat).toHaveBeenLastCalledWith(beat)
    last()?.emit('heartbeat', '{"interval_ms":-1}')
    expect(on.heartbeat).toHaveBeenLastCalledWith(undefined)
    expect(on.unreadable).not.toHaveBeenCalled()
    // Handlers without a heartbeat callback ignore them.
    openStatusStream('/t', handlers())
    last()?.emit('heartbeat', JSON.stringify(beat))
  })

  it('stall closes an open stream and reconnects with backoff; Try now can force it', () => {
    const on = handlers()
    const ctl = openStatusStream('/s', on)
    const first = last()!
    first.readyState = 1
    ctl.retryNow()
    expect(FakeEventSource.all).toHaveLength(1)
    ctl.stall()
    expect(first.closed).toBe(true)
    expect(on.state).toHaveBeenLastCalledWith('error')
    vi.advanceTimersByTime(999)
    expect(FakeEventSource.all).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeEventSource.all).toHaveLength(2)
    last()!.readyState = 1
    ctl.retryNow(true)
    expect(FakeEventSource.all).toHaveLength(3)
    ctl.close()
    ctl.stall()
    vi.advanceTimersByTime(60_000)
    expect(FakeEventSource.all).toHaveLength(3)
  })

  it('passes good frames on and reports unreadable ones', () => {
    const on = handlers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    openStatusStream('/s', on)
    const es = last()
    expect(es?.url).toBe('/s')
    es?.emit('open')
    expect(on.state).toHaveBeenCalledWith('open')
    es?.emit('snapshot', GOOD)
    expect(on.snapshot).toHaveBeenCalledWith({ connected: true, services: {}, last_heard: [] })
    es?.emit('snapshot', '{not json')
    es?.emit('snapshot', JSON.stringify({ status: { connected: 'yes', services: {}, last_heard: [] } }))
    expect(on.unreadable).toHaveBeenCalledTimes(2)
    expect(on.snapshot).toHaveBeenCalledTimes(1)
  })

  it('leaves retrying to the browser while it is still trying', () => {
    const on = handlers()
    openStatusStream('/s', on)
    last()?.emit('error') // readyState 0: the browser reconnects by itself
    expect(on.state).toHaveBeenCalledWith('error')
    vi.advanceTimersByTime(60_000)
    expect(FakeEventSource.all).toHaveLength(1)
  })

  it('reconnects with growing delays after the browser gives up', () => {
    const on = handlers()
    openStatusStream('/s', on)
    last()?.fail()
    expect(FakeEventSource.all[0]?.closed).toBe(true)
    vi.advanceTimersByTime(999)
    expect(FakeEventSource.all).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(FakeEventSource.all).toHaveLength(2)

    last()?.fail()
    vi.advanceTimersByTime(1999)
    expect(FakeEventSource.all).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(FakeEventSource.all).toHaveLength(3)

    // A second error event for the same source schedules nothing more.
    last()?.fail()
    last()?.emit('error')
    vi.advanceTimersByTime(4000)
    expect(FakeEventSource.all).toHaveLength(4)
  })

  it('starts the delays over once connected again', () => {
    const on = handlers()
    openStatusStream('/s', on)
    last()?.fail()
    vi.advanceTimersByTime(1000)
    last()?.fail()
    vi.advanceTimersByTime(2000)
    last()?.emit('open')
    last()?.fail()
    vi.advanceTimersByTime(1000)
    expect(FakeEventSource.all).toHaveLength(4)
  })

  it('also starts over after a good frame', () => {
    openStatusStream('/s', handlers())
    last()?.fail()
    vi.advanceTimersByTime(1000)
    last()?.emit('snapshot', GOOD)
    last()?.fail()
    vi.advanceTimersByTime(1000)
    expect(FakeEventSource.all).toHaveLength(3)
  })

  it('closing stops the stream and any pending reconnect', () => {
    const stream = openStatusStream('/s', handlers())
    last()?.fail()
    stream.close()
    vi.advanceTimersByTime(60_000)
    expect(FakeEventSource.all).toHaveLength(1)

    const stream2 = openStatusStream('/s', handlers())
    const es = last()
    stream2.close()
    expect(es?.closed).toBe(true)
    es?.fail()
    vi.advanceTimersByTime(60_000)
    expect(FakeEventSource.all).toHaveLength(2)
  })

  it('retryNow skips the wait for a pending reconnect', () => {
    const on = handlers()
    const stream = openStatusStream('/s', on)
    last()?.fail()
    stream.retryNow()
    expect(FakeEventSource.all).toHaveLength(2)
    expect(on.state).toHaveBeenLastCalledWith('connecting')
    // The cancelled timer does not open a third source later.
    vi.advanceTimersByTime(60_000)
    expect(FakeEventSource.all).toHaveLength(2)
  })

  it('retryNow replaces a source the browser is still retrying', () => {
    const stream = openStatusStream('/s', handlers())
    const first = last()
    first?.emit('error') // still CONNECTING
    stream.retryNow()
    expect(first?.closed).toBe(true)
    expect(FakeEventSource.all).toHaveLength(2)
  })

  it('retryNow does nothing while open or after close', () => {
    const stream = openStatusStream('/s', handlers())
    const es = last()
    if (es) es.readyState = 1
    stream.retryNow()
    expect(FakeEventSource.all).toHaveLength(1)
    stream.close()
    stream.retryNow()
    expect(FakeEventSource.all).toHaveLength(1)
  })
})

describe('typed events (#146)', () => {
  const CALL = {
    mode: 'DMR',
    source: 'rf',
    slot: 2,
    from: 'N0CALL',
    to: 'TG 91',
    started: '2026-12-19T10:00:00Z',
    state: 'start',
  }
  /** A frame scheduler the test runs by hand. */
  const frames = () => {
    const queue: (() => void)[] = []
    const schedule = vi.fn((fn: () => void) => void queue.push(fn))
    const run = () => queue.splice(0).forEach((fn) => fn())
    return { schedule, run }
  }
  const open = (extra: Record<string, unknown> = {}) => {
    const on = { ...handlers(), ...extra }
    const f = frames()
    const stream = openStatusStream('/s', on, f.schedule)
    last()?.emit('snapshot', GOOD)
    return { on, f, es: last(), stream }
  }
  const send = (es: FakeEventSource | undefined, name: string, data: unknown) =>
    es?.emit(name, JSON.stringify(data))

  it('applies changes once per frame, after the snapshot', () => {
    const { on, f, es } = open()
    expect(on.snapshot).toHaveBeenCalledTimes(1)
    send(es, 'call', { action: 'start', call: CALL })
    send(es, 'call', { action: 'update', call: { ...CALL, rssi_dbm: -70 } })
    send(es, 'link', { ysf_link: 'FCS00290', dmr_networks: null, ysf_gateway: null })
    expect(f.schedule).toHaveBeenCalledTimes(1)
    expect(on.snapshot).toHaveBeenCalledTimes(1)
    f.run()
    expect(on.snapshot).toHaveBeenCalledTimes(2)
    expect(on.snapshot).toHaveBeenLastCalledWith({
      ...STATUS,
      ysf_link: 'FCS00290',
      last_heard: [{ ...CALL, rssi_dbm: -70 }],
    })
    // A new frame for the next change.
    send(es, 'modem', { mode: 'DMR', modem_open: true })
    expect(f.schedule).toHaveBeenCalledTimes(2)
    f.run()
    expect(on.snapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: 'DMR', modem_open: true }),
    )
  })

  it('ignores changes before the first snapshot and from a replaced source', () => {
    const on = handlers()
    const f = frames()
    const stream = openStatusStream('/s', on, f.schedule)
    send(last(), 'call', { action: 'start', call: CALL })
    expect(f.schedule).not.toHaveBeenCalled()
    last()?.emit('snapshot', GOOD)
    const old = last()
    stream.retryNow(true)
    send(old, 'call', { action: 'start', call: CALL })
    expect(f.schedule).not.toHaveBeenCalled()
  })

  it('skips a frame when nothing changed, and stops after close', () => {
    const { on, f, es, stream } = open()
    send(es, 'health', { status: 'ok', version: '1', broker_connected: true })
    expect(f.schedule).not.toHaveBeenCalled()
    send(es, 'service', { run: [], last_seen: { 'mmdvm-host': 'x' } })
    expect(f.schedule).toHaveBeenCalledTimes(1)
    // The page left before the frame ran.
    stream.close()
    f.run()
    expect(on.snapshot).toHaveBeenCalledTimes(1)
  })

  it('drops changes that fail the checks and keeps the last good status', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { on, f, es } = open()
    send(es, 'call', { action: 'start', call: { ...CALL, from: 42 } })
    f.run()
    expect(on.unreadable).toHaveBeenCalledTimes(1)
    expect(on.snapshot).toHaveBeenCalledTimes(1)
    // A bad shape is unreadable at once; later good changes still apply.
    send(es, 'call', { action: 'start' })
    expect(on.unreadable).toHaveBeenCalledTimes(2)
    send(es, 'call', { action: 'start', call: CALL })
    f.run()
    expect(on.snapshot).toHaveBeenLastCalledWith({ ...STATUS, last_heard: [CALL] })
  })

  it('hands on the history, health, config status and applies', () => {
    const history = vi.fn()
    const health = vi.fn()
    const config = vi.fn()
    const apply = vi.fn()
    const on = { ...handlers(), history, health, config, apply }
    openStatusStream('/s', on, frames().schedule)
    const es = last()
    send(es, 'snapshot', {
      status: STATUS,
      history: { calls: [CALL], minutes: [{ t: 60, calls: 2, modes: { DMR: 2 } }, { t: 120, calls: 0 }], samples: [] },
      health: { status: 'ok', version: '1.0', broker_connected: true },
      config: { present: true, valid: true },
      services: null,
    })
    // The minute counters (#130) in milliseconds; one without modes has none.
    expect(history).toHaveBeenCalledWith([CALL], [
      { t: 60_000, modes: { DMR: 2 } },
      { t: 120_000, modes: {} },
    ])
    // A snapshot whose history has no counters hands on the calls alone.
    send(es, 'snapshot', { status: STATUS, history: { calls: [CALL] } })
    expect(history).toHaveBeenLastCalledWith([CALL], undefined)
    expect(health).toHaveBeenCalledWith({ status: 'ok', version: '1.0' })
    expect(config).toHaveBeenCalledWith({ present: true, valid: true })
    send(es, 'health', { status: 'ok', version: '1.1', broker_connected: false })
    expect(health).toHaveBeenLastCalledWith({ status: 'ok', version: '1.1' })
    send(es, 'config', { present: true, valid: false, error: 'bad' })
    expect(config).toHaveBeenLastCalledWith({ present: true, valid: false, error: 'bad' })
    send(es, 'apply', { applied: true })
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('hands on the restarts waiting for a call, from the snapshot and service events (#179)', () => {
    const waits = vi.fn()
    const on = { ...handlers(), waits }
    openStatusStream('/s', on, frames().schedule)
    const es = last()
    const WAIT = { job: 'dmr_ids', services: ['mmdvm-host'], modes: ['DMR'], since: 100, until: 700 }
    send(es, 'snapshot', { status: STATUS, services: { run: [], last_seen: {}, waiting: [WAIT] } })
    expect(waits).toHaveBeenLastCalledWith([WAIT])
    send(es, 'service', { run: [], last_seen: {}, waiting: [] })
    expect(waits).toHaveBeenLastCalledWith([])
    // A server without the list (older) says nothing about it.
    send(es, 'service', { run: [], last_seen: {} })
    send(es, 'snapshot', { status: STATUS, services: null })
    expect(waits).toHaveBeenCalledTimes(2)
    expect(on.unreadable).not.toHaveBeenCalled()
  })

  it('hands on the run state from the snapshot and service events (#146)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const services = vi.fn()
    const on = { ...handlers(), services }
    openStatusStream('/s', on, frames().schedule)
    const es = last()
    const UP = { name: 'mmdvm-host', state: 'running', since: 1_800_000_000 }
    send(es, 'snapshot', { status: STATUS, services: { run: [UP], last_seen: {}, waiting: [] } })
    expect(services).toHaveBeenLastCalledWith([UP])
    // `since` is null while the supervisor doesn't know it.
    send(es, 'service', { run: [{ name: 'mmdvm-host', state: 'stopped', since: null }], last_seen: {} })
    expect(services).toHaveBeenLastCalledWith([{ name: 'mmdvm-host', state: 'stopped' }])
    // A service event without the run state says nothing about it.
    send(es, 'service', { last_seen: {}, waiting: [] })
    expect(services).toHaveBeenCalledTimes(2)
    // A snapshot without it says so: the caller asks REST.
    send(es, 'snapshot', { status: STATUS, services: null })
    expect(services).toHaveBeenLastCalledWith(undefined)
    send(es, 'snapshot', { status: STATUS })
    expect(services).toHaveBeenCalledTimes(4)
    expect(on.unreadable).not.toHaveBeenCalled()
    // A run state that fails the decoders is dropped and flagged.
    send(es, 'service', { run: [{ name: 'mmdvm-host', state: 'exploded' }] })
    expect(services).toHaveBeenCalledTimes(4)
    expect(on.unreadable).toHaveBeenCalledTimes(1)
    // Handlers without the callback ignore it.
    openStatusStream('/t', handlers(), frames().schedule)
    send(last(), 'snapshot', { status: STATUS, services: { run: [UP] } })
    send(last(), 'service', { run: [UP] })
  })

  it('hands on the GPS from the snapshot and each gps event (#284)', () => {
    const gps = vi.fn()
    openStatusStream('/s', { ...handlers(), gps }, frames().schedule)
    const es = last()
    send(es, 'snapshot', { status: STATUS })
    expect(gps).not.toHaveBeenCalled()
    send(es, 'snapshot', { status: STATUS, gps: null })
    expect(gps).toHaveBeenLastCalledWith(null)
    send(es, 'gps', { enabled: true })
    expect(gps).toHaveBeenLastCalledWith({ enabled: true })
  })

  it('works without the optional handlers', () => {
    const on = handlers()
    openStatusStream('/s', on, frames().schedule)
    const es = last()
    send(es, 'snapshot', {
      status: STATUS,
      history: { calls: [] },
      health: { status: 'ok', version: '1' },
      config: { present: false, valid: false },
    })
    send(es, 'config', { present: false, valid: false })
    send(es, 'apply', { applied: false, reason: 'invalid' })
    expect(on.unreadable).not.toHaveBeenCalled()
  })

  it("checks the history's radio id (#181)", () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const on = { ...handlers(), history: vi.fn() }
    openStatusStream('/s', on, frames().schedule)
    send(last(), 'snapshot', { status: STATUS, history: { calls: [], radio_id: '0DEM0RAD10000000000000000Z' } })
    expect(on.history).toHaveBeenCalledWith([], undefined)
    send(last(), 'snapshot', { status: STATUS, history: { calls: [], radio_id: 7 } })
    expect(on.unreadable).toHaveBeenCalledTimes(1)
    expect(on.history).toHaveBeenCalledTimes(1)
    // All or nothing: a bad history id doesn't apply the status either.
    expect(on.snapshot).toHaveBeenCalledTimes(1)
  })

  it('reports a snapshot that is not an object', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const on = handlers()
    openStatusStream('/s', on, frames().schedule)
    last()?.emit('snapshot', '[]')
    expect(on.unreadable).toHaveBeenCalledTimes(1)
  })

  it('batches on a timer task of its own by default, not in a frame (#234)', () => {
    const raf = vi.fn()
    vi.stubGlobal('requestAnimationFrame', raf)
    const on = handlers()
    openStatusStream('/s', on)
    last()?.emit('snapshot', GOOD)
    send(last(), 'call', { action: 'start', call: CALL })
    send(last(), 'call', { action: 'update', call: { ...CALL, rssi_dbm: -70 } })
    expect(on.snapshot).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(BATCH_MS)
    expect(on.snapshot).toHaveBeenCalledTimes(2)
    expect(on.snapshot).toHaveBeenLastCalledWith({ ...STATUS, last_heard: [{ ...CALL, rssi_dbm: -70 }] })
    expect(raf).not.toHaveBeenCalled()
  })
})

describe('reopen (#234)', () => {
  it('reconnects at once to the URL as it is now, without saying connecting', () => {
    let url = '/a'
    const on = handlers()
    const stream = openStatusStream(() => url, on)
    const first = last()
    expect(first?.url).toBe('/a')
    url = '/b'
    stream.reopen()
    expect(first?.readyState).toBe(2)
    expect(FakeEventSource.all).toHaveLength(2)
    expect(last()?.url).toBe('/b')
    expect(on.state).not.toHaveBeenCalledWith('connecting')
    // Frames from the closed source are ignored.
    first?.emit('snapshot', GOOD)
    expect(on.snapshot).not.toHaveBeenCalled()
    last()?.emit('snapshot', GOOD)
    expect(on.snapshot).toHaveBeenCalledOnce()
    // After close, nothing reopens.
    stream.close()
    stream.reopen()
    expect(FakeEventSource.all).toHaveLength(2)
  })

  it('reopens at once while a reconnect waits for its backoff', () => {
    const on = handlers()
    const stream = openStatusStream('/s', on)
    last()?.fail()
    expect(FakeEventSource.all).toHaveLength(1)
    stream.reopen()
    expect(FakeEventSource.all).toHaveLength(2)
    // The pending retry was cancelled: no third source later.
    vi.advanceTimersByTime(60_000)
    expect(FakeEventSource.all).toHaveLength(2)
  })
})
