// Display cases the first coverage report showed untested (issue #72).
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App.tsx'
import type { Call, Feed } from './feed.ts'
import { callDuration, clock } from './format.ts'
import { configStatus, modeStatus, modemStatus } from './status.ts'

class FakeEventSource {
  static last: FakeEventSource | undefined
  readonly listeners = new Map<string, ((ev: Event) => void)[]>()
  constructor() {
    FakeEventSource.last = this
  }
  addEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  close() {}
  emit(type: string, data: unknown) {
    const ev = new MessageEvent(type, { data: JSON.stringify(data) })
    act(() => this.listeners.get(type)?.forEach((fn) => fn(ev)))
  }
}

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response('not found', { status: 404 }))),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('format edge cases', () => {
  it('shows a dash for an unparseable time', () => {
    expect(clock('not a time')).toBe('—')
  })

  it('shows an active call with an unparseable start as active', () => {
    const call: Call = {
      mode: 'YSF',
      source: 'rf',
      from: 'N0CALL',
      to: 'X',
      started: '?',
      state: 'start',
    }
    expect(callDuration(call, Date.now())).toBe('active')
  })
})

describe('modeStatus', () => {
  it('maps every mode MMDVM-Host reports', () => {
    const feed = (mode?: string): Feed => ({
      stream: 'open',
      snapshot: { connected: true, mode, services: {}, last_heard: [] },
    })
    expect(modeStatus(feed('LOCKOUT'))).toEqual({ tone: 'warn', text: 'Lockout' })
    expect(modeStatus(feed('error'))).toEqual({ tone: 'error', text: 'Error' })
    expect(modeStatus(feed('Idle'))).toEqual({ tone: 'pending', text: 'Idle' })
    expect(modeStatus(feed('YSF'))).toEqual({ tone: 'ok', text: 'YSF' })
    expect(modeStatus(feed(undefined))).toEqual({ tone: 'pending', text: 'Unknown' })
  })
})

describe('status edge cases', () => {
  it('names an invalid config without a reason', () => {
    expect(configStatus({ state: 'ok', data: { present: true, valid: false } })).toEqual({
      tone: 'error',
      text: 'Invalid',
      detail: 'Unknown error',
    })
  })

  it('warns about an open modem that reports a problem', () => {
    const snapshot = {
      connected: true,
      modem_open: true,
      modem_problem: 'TX timeout',
      services: {},
      last_heard: [],
    }
    expect(modemStatus({ stream: 'open', snapshot })).toEqual({
      tone: 'warn',
      text: 'Open',
      detail: 'TX timeout',
    })
  })
})

describe('App health checks', () => {
  it('shows a request that fails with a non-Error value', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject('offline (string rejection)')),
    )
    render(<App />)
    expect((await screen.findAllByText(/offline \(string rejection\)/)).length).toBeGreaterThan(0)
  })
})

describe('App services list', () => {
  it('lists unknown services after the known ones, sorted', async () => {
    render(<App />)
    FakeEventSource.last?.emit('status', {
      connected: true,
      services: { 'z-gateway': new Date().toISOString(), 'm17-gateway': new Date().toISOString() },
      last_heard: [],
    })
    const list = await screen.findByRole('heading', { name: 'Services' })
    const text = list.closest('section')?.textContent ?? ''
    const order = ['MMDVM-Host', 'DMRGateway', 'YSFGateway', 'm17-gateway', 'z-gateway'].map((n) =>
      text.indexOf(n),
    )
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })
})

describe('Display row (#217)', () => {
  const emitStatus = () =>
    FakeEventSource.last?.emit('status', { connected: true, services: {}, last_heard: [] })
  const servicesText = async () =>
    (await screen.findByRole('heading', { name: 'Services' })).closest('section')?.textContent ?? ''

  it('is left out while nothing reports a display', async () => {
    render(<App />)
    emitStatus()
    expect(await servicesText()).not.toContain('Display')
  })

  it('reads Off when the supervisor says no display is set up', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url.endsWith('/api/v1/services')
            ? new Response(JSON.stringify({ services: [{ name: 'mmdvm-display', state: 'off' }] }), {
                headers: { 'Content-Type': 'application/json' },
              })
            : new Response('not found', { status: 404 }),
        ),
      ),
    )
    render(<App />)
    emitStatus()
    await waitFor(async () => expect(await servicesText()).toContain('Display'))
    expect(await servicesText()).toContain('Turned off in your configuration')
  })
})

describe('main entry point', () => {
  it('renders the app into #root', async () => {
    const root = document.createElement('div')
    root.id = 'root'
    document.body.append(root)
    await import('./main.tsx')
    await waitFor(() => expect(root.querySelector('h1')).not.toBeNull())
    root.remove()
  })
})
