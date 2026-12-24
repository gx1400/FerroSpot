import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Call } from '../feed.ts'
import { createStore } from '../store.ts'
import { DASHBOARD_HISTORY_CALLS, MAX_CALLS, MAX_HISTORY_CALLS } from '../decode.ts'
import {
  callHistory,
  HISTORY_CAP,
  historyCap,
  knownSince,
  mergeHistory,
  useCallHistory,
  useKeepHistory,
  type CallHistory,
} from './history.ts'
import { FakeEventSource, makeCall, sendCalls } from './test-feed.ts'

const NOW = Date.parse('2026-12-18T12:00:00Z')
const at = (s: number, from = 'N0CALL'): Call => makeCall(-s, { from }, NOW)

describe('mergeHistory', () => {
  it('appends kept calls older than the newest snapshot', () => {
    const kept = [at(30, 'C'), at(20, 'B'), at(10, 'A')]
    const latest = [at(50, 'E'), at(40, 'D'), at(30, 'C')]
    expect(mergeHistory(kept, latest).map((c) => c.from)).toEqual(['E', 'D', 'C', 'B', 'A'])
  })

  it('lets the snapshot replace what it covers (a call that ended)', () => {
    const active = { ...at(10, 'A'), state: 'start', duration_s: undefined }
    const ended = at(10, 'A')
    expect(mergeHistory([active], [ended])).toEqual([ended])
  })

  it('keeps everything when the snapshot is empty (a restarted server)', () => {
    const kept = [at(10, 'A'), at(5, 'B')]
    expect(mergeHistory(kept, [])).toEqual(kept)
  })

  it('drops kept calls with unreadable times and caps the length', () => {
    const odd = { ...at(1, 'X'), started: 'garbage' }
    expect(mergeHistory([odd, at(1, 'A')], [at(9, 'B')]).map((c) => c.from)).toEqual(['B', 'A'])
    const many = Array.from({ length: 10 }, (_, i) => at(-i))
    expect(mergeHistory(many, [at(100)], 4)).toHaveLength(4)
    expect(HISTORY_CAP).toBeGreaterThanOrEqual(50)
  })
})

describe('knownSince (#383)', () => {
  /** `n` calls, newest first, one every 10 s, the newest `newest` s ago. */
  const run = (n: number, newest = 0) => Array.from({ length: n }, (_, i) => makeCall(newest + i * 10, {}, NOW))
  const startOf = (c: Call) => Date.parse(c.started)

  it('is whole as far back as it goes from a list below its cap', () => {
    expect(knownSince(-Infinity, [], [[run(49), MAX_CALLS]], run(49))).toBe(-Infinity)
    // Below its cap after a cut-short one: the server had nothing more.
    expect(knownSince(NOW, run(3), [[run(10), MAX_CALLS]], run(10))).toBe(-Infinity)
  })

  it('starts at the oldest call of a list at its cap', () => {
    const latest = run(50)
    expect(knownSince(-Infinity, [], [[latest, MAX_CALLS]], latest)).toBe(startOf(latest.at(-1)!))
  })

  it('joins on to what it knew when the list reaches back to the newest kept call', () => {
    const kept = run(50, 30)
    const latest = run(50)
    const before = startOf(kept.at(-1)!)
    expect(knownSince(before, kept, [[latest, MAX_CALLS]], mergeHistory(kept, latest))).toBe(before)
    // One that starts after the newest kept call may leave a gap.
    const later = run(50, 600)
    const gap = run(50)
    expect(knownSince(-Infinity, later.slice(-1), [[gap, MAX_CALLS]], gap)).toBe(startOf(gap.at(-1)!))
  })

  it('takes the furthest reach of the lists that came together', () => {
    const history = run(DASHBOARD_HISTORY_CALLS)
    const latest = run(50)
    expect(knownSince(-Infinity, [], [[history, DASHBOARD_HISTORY_CALLS], [latest, MAX_CALLS]], latest)).toBe(
      startOf(latest.at(-1)!),
    )
  })

  it('says nothing new from lists at their cap without a readable start', () => {
    const odd = Array.from({ length: 2 }, () => ({ ...at(1), started: 'garbage' }))
    expect(knownSince(NOW, [], [[odd, 2]], odd)).toBe(NOW)
  })

  it('starts no earlier than the oldest kept call once the history is full', () => {
    const merged = run(5)
    expect(knownSince(-Infinity, [], [[merged, MAX_CALLS]], merged, 5)).toBe(startOf(merged.at(-1)!))
    const odd = Array.from({ length: 5 }, () => ({ ...at(1), started: 'garbage' }))
    expect(knownSince(-Infinity, [], [[run(2), MAX_CALLS]], odd, 5)).toBe(-Infinity)
  })

  it("tells the dashboard's few calls from the whole hour", () => {
    expect(historyCap(0)).toBe(DASHBOARD_HISTORY_CALLS)
    expect(historyCap(DASHBOARD_HISTORY_CALLS)).toBe(DASHBOARD_HISTORY_CALLS)
    expect(historyCap(DASHBOARD_HISTORY_CALLS + 1)).toBe(MAX_HISTORY_CALLS)
  })
})

describe('the feed history', () => {
  beforeEach(() => vi.stubGlobal('EventSource', FakeEventSource))
  afterEach(() => {
    vi.unstubAllGlobals()
    FakeEventSource.last = undefined
  })

  it('keeps calls that scroll out of the snapshot while subscribed, and forgets them after', () => {
    const seen: CallHistory[] = []
    const stop = callHistory.subscribe(() => seen.push(callHistory.get()))
    expect(callHistory.get()).toMatchObject({ ready: false, stream: 'connecting', calls: [] })

    FakeEventSource.last!.emit('open')
    expect(callHistory.get()).toMatchObject({ ready: false, stream: 'open' })

    const a = makeCall(60, { from: 'A' })
    const b = makeCall(30, { from: 'B' })
    const c = makeCall(10, { from: 'C' })
    sendCalls([b, a])
    expect(callHistory.get().ready).toBe(true)
    sendCalls([c, b])
    expect(callHistory.get().calls.map((x) => x.from)).toEqual(['C', 'B', 'A'])

    // A frame whose calls didn't change keeps the same list.
    const before = callHistory.get().calls
    sendCalls([c, b])
    expect(callHistory.get().calls).toBe(before)
    expect(seen.length).toBeGreaterThan(0)

    // The stream drops: still ready, with the calls kept.
    FakeEventSource.last!.emit('error')
    expect(callHistory.get()).toMatchObject({ ready: true, stream: 'error' })
    expect(callHistory.get().calls).toHaveLength(3)

    stop()
    expect(callHistory.get()).toEqual({ calls: [], ready: false, stream: 'connecting' })
  })

  it('knows from when its calls are whole (#383)', () => {
    const stop = callHistory.subscribe(() => {})
    FakeEventSource.last!.emit('open')
    // A busy hotspot: its last 50 calls and the dashboard's 8 of its history.
    const busy = Array.from({ length: MAX_CALLS }, (_, i) => makeCall(i * 20))
    FakeEventSource.last!.emit('snapshot', {
      status: { connected: true, services: {}, last_heard: busy },
      history: { calls: busy.slice(0, DASHBOARD_HISTORY_CALLS) },
    })
    const oldest = Date.parse(busy.at(-1)!.started)
    expect(callHistory.get().knownSince).toBe(oldest)
    // A live call keeps it: the list still reaches back to what was kept.
    sendCalls([makeCall(0, { from: 'K0NEW' }), ...busy.slice(0, -1)])
    expect(callHistory.get().knownSince).toBe(oldest)
    // The whole hour (the Activity page's `history` topic) fills it in.
    FakeEventSource.last!.emit('snapshot', {
      status: { connected: true, services: {}, last_heard: busy },
      history: { calls: [...busy, makeCall(3000)] },
    })
    expect(callHistory.get().knownSince).toBe(-Infinity)
    stop()
    expect(callHistory.get().knownSince).toBeUndefined()
  })

  it("hands on the server's minute counters, kept across later snapshots (#130)", () => {
    const stop = callHistory.subscribe(() => {})
    FakeEventSource.last!.emit('open')
    expect(callHistory.get().counts).toBeUndefined()
    const before = Date.now()
    FakeEventSource.last!.emit('snapshot', {
      status: { connected: true, services: {}, last_heard: [makeCall(10)] },
      history: { calls: [makeCall(10)], minutes: [{ t: 120, calls: 1, modes: { DMR: 1 } }] },
    })
    const counts = callHistory.get().counts!
    expect(counts.minutes).toEqual([{ t: 120_000, modes: { DMR: 1 } }])
    expect(counts.at).toBeGreaterThanOrEqual(before)
    // A later snapshot without a history keeps them.
    FakeEventSource.last!.emit('snapshot', { status: { connected: true, services: {}, last_heard: [makeCall(5)] } })
    expect(callHistory.get().counts).toBe(counts)
    stop()
    expect(callHistory.get().counts).toBeUndefined()
  })

  it('starts from the server history the stream sends (#146)', () => {
    const stop = callHistory.subscribe(() => {})
    const latest = makeCall(10)
    const hour = [makeCall(10), makeCall(600, { from: 'K1ABC' }), makeCall(3000, { from: 'W1AW' })]
    FakeEventSource.last!.emit('snapshot', {
      status: { connected: true, services: {}, last_heard: [latest] },
      history: { calls: hour },
    })
    expect(callHistory.get().calls.map((c) => c.from)).toEqual(['N0CALL', 'K1ABC', 'W1AW'])
    // Later changes to the recent calls keep the older history.
    const next = makeCall(1, { from: 'N0NEW' })
    sendCalls([next, latest])
    expect(callHistory.get().calls.map((c) => c.from)).toEqual(['N0NEW', 'N0CALL', 'K1ABC', 'W1AW'])
    stop()
  })

  it('useKeepHistory records without re-rendering; useCallHistory reads it', () => {
    let keeperRenders = 0
    function Keeper() {
      keeperRenders++
      useKeepHistory()
      return null
    }
    function Reader() {
      return <p data-testid="n">{useCallHistory().calls.length}</p>
    }
    const { getByTestId, rerender } = render(<Keeper />)
    sendCalls([makeCall(5), makeCall(9, { from: 'K0DEMO' })])
    expect(keeperRenders).toBe(1)
    rerender(
      <>
        <Keeper />
        <Reader />
      </>,
    )
    expect(getByTestId('n')).toHaveTextContent('2')
  })

  it('reads any history source (the seam for the live stream, #146)', () => {
    const source = createStore<CallHistory>({ calls: [at(1)], ready: true, stream: 'open' })
    function Reader() {
      const h = useCallHistory(source)
      return <p data-testid="n">{`${h.calls.length} ${h.stream}`}</p>
    }
    const { getByTestId } = render(<Reader />)
    expect(getByTestId('n')).toHaveTextContent('1 open')
  })
})
