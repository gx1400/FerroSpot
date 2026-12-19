// Test helpers for code that reads the live feed: an EventSource stand-in
// (jsdom has none) that tests push frames through, and call/snapshot makers.
import { act } from '@testing-library/react'
import type { Call, Snapshot } from '../feed.ts'

export class FakeEventSource {
  static last: FakeEventSource | undefined
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {}
  emit(type: string, data?: unknown) {
    const ev = data === undefined ? new Event(type) : new MessageEvent(type, { data: JSON.stringify(data) })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
}

/** Push a snapshot holding `calls` through the last opened stream. */
export function sendCalls(calls: Call[]): void {
  const snapshot: Snapshot = { connected: true, services: {}, last_heard: calls }
  FakeEventSource.last!.emit('snapshot', { status: snapshot })
}

/** Push `calls` (newest first, any number) as a run of snapshots of at
 * most 50 (the decoder's cap), oldest first, as a hotspot on air for a
 * while would have sent them. */
export function sendHistory(calls: Call[]): void {
  for (let end = calls.length; end > 0; end -= 50) sendCalls(calls.slice(Math.max(0, end - 50), end))
}

/** A finished call that started `secondsAgo` before `now`. */
export function makeCall(secondsAgo: number, over: Partial<Call> = {}, now = Date.now()): Call {
  return {
    mode: 'DMR',
    source: 'rf',
    slot: 2,
    from: 'N0CALL',
    from_id: 1234567,
    to: 'TG 91',
    started: new Date(now - secondsAgo * 1000).toISOString(),
    duration_s: 4,
    state: 'end',
    ...over,
  }
}
