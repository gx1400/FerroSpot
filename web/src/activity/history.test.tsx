import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Call } from '../feed.ts'
import { createStore } from '../store.ts'
import { callHistory, HISTORY_CAP, mergeHistory, useCallHistory, useKeepHistory, type CallHistory } from './history.ts'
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
