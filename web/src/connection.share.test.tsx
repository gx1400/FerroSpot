// The shared feed keeps unchanged parts of a frame (#154, share.ts), so
// components that read them don't render again for an equal frame.
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStatusFeed } from './connection.ts'
import type { Feed } from './feed.ts'

class FakeEventSource {
  static last: FakeEventSource | undefined
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  readyState = 0
  constructor() {
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {
    this.readyState = 2
  }
  emit(type: string, data?: string) {
    const ev = data === undefined ? new Event(type) : new MessageEvent(type, { data })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
}

const CALL = {
  mode: 'DMR',
  source: 'rf',
  from: 'N0CALL',
  to: 'TG 91',
  started: '2026-12-18T10:00:00Z',
  duration_s: 3,
  state: 'end',
}
const frame = (services: Record<string, string> = { 'mmdvm-host': '2026-12-18T10:00:00Z' }) =>
  JSON.stringify({ status: { connected: true, services, last_heard: [CALL] } })

const seen: Feed[] = []
function Probe() {
  seen.push(useStatusFeed())
  return null
}
const es = () => FakeEventSource.last!
const last = () => seen[seen.length - 1]!

beforeEach(() => {
  seen.length = 0
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 200 }))))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('shared feed frames', () => {
  it('does not render again for a frame equal to the last one', () => {
    const { unmount } = render(<Probe />)
    es().emit('open')
    es().emit('snapshot', frame())
    const renders = seen.length
    const feed = last()
    es().emit('snapshot', frame())
    expect(seen.length).toBe(renders)
    expect(last()).toBe(feed)
    unmount()
  })

  it('keeps the unchanged calls when only a service timestamp moves', () => {
    const { unmount } = render(<Probe />)
    es().emit('snapshot', frame())
    const calls = last().snapshot!.last_heard
    es().emit('snapshot', frame({ 'mmdvm-host': '2026-12-18T10:00:09Z' }))
    expect(last().snapshot!.services['mmdvm-host']).toBe('2026-12-18T10:00:09Z')
    expect(last().snapshot!.last_heard).toBe(calls)
    unmount()
  })

  it('an equal frame still clears an unreadable one, and opens the feed', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { unmount } = render(<Probe />)
    es().emit('snapshot', frame())
    es().emit('snapshot', '{not json')
    expect(last().unreadable).toBe(true)
    es().emit('snapshot', frame())
    expect(last().unreadable).toBeUndefined()
    es().emit('error')
    expect(last().stream).toBe('error')
    es().emit('snapshot', frame())
    expect(last().stream).toBe('open')
    unmount()
  })
})
