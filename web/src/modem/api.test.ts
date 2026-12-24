// The modem probe's API (#127 part A3): decoders and requests.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuth } from '../auth/session.ts'
import { SIGNED_OUT_MESSAGE, UNREADABLE_MESSAGE } from '../api.ts'
import { DEMO_MODEM_REFUSALS, demoModemPorts, demoModemProbe } from '../demo/modem.ts'
import { plainLanguageProblems } from '../plain-language.ts'
import {
  decodeModemPorts,
  decodeModemProbe,
  getModemPorts,
  MAX_MODEM_PORTS,
  MODEM_PROBE_PATH,
  MODEM_REFUSALS,
  MODEM_SPEEDS,
  probeModem,
} from './api.ts'

const reply = (body: unknown, status = 200) =>
  new Response(body === undefined ? 'not json' : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const FOUND = {
  port: '/dev/ttyACM0',
  outcome: 'found',
  speed: 115_200,
  protocol: 2,
  description: 'MMDVM_HS_Hat-v1.6.1',
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetAuth()
})

describe('modem port list', () => {
  it('reads every port with what the server knows', () => {
    expect(decodeModemPorts(demoModemPorts)).toEqual(demoModemPorts.ports)
    expect(decodeModemPorts({ ports: [] })).toEqual([])
  })

  it('reads why a port is refused, for every reason the server gives (#516)', () => {
    const port = { path: '/dev/ttyS0', kind: 'uart', configured: false, in_use: true }
    for (const reason of MODEM_REFUSALS) {
      expect(decodeModemPorts({ ports: [{ ...port, reason }] })).toEqual([{ ...port, reason }])
    }
    expect(Object.keys(DEMO_MODEM_REFUSALS).sort()).toEqual([...MODEM_REFUSALS].sort())
    expect(() => decodeModemPorts({ ports: [{ ...port, reason: 'busy' }] })).toThrow(/reason/)
  })

  it('rejects what breaks the contract', () => {
    const port = { path: '/dev/ttyS0', kind: 'uart', configured: false, in_use: false }
    expect(() => decodeModemPorts({ ports: [{ ...port, kind: 'pci' }] })).toThrow(/kind/)
    expect(() => decodeModemPorts({ ports: [{ ...port, in_use: 'no' }] })).toThrow(/in_use/)
    expect(() => decodeModemPorts({ ports: Array(MAX_MODEM_PORTS + 1).fill(port) })).toThrow(/at most/)
    expect(() => decodeModemPorts([])).toThrow()
  })

  it('is fetched from the server', async () => {
    const fetchMock = vi.fn(async () => reply(demoModemPorts))
    vi.stubGlobal('fetch', fetchMock)
    expect(await getModemPorts()).toHaveLength(5)
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/modem/ports')
  })

  it('fails on a server error instead of listing no ports (#517)', async () => {
    const failed = { code: 'failed', error: 'Could not list the serial ports. Open System → Logs to see why, then try again.' }
    vi.stubGlobal('fetch', vi.fn(async () => reply(failed, 500)))
    await expect(getModemPorts()).rejects.toThrow(/problem/)
  })
})

describe('modem probe replies', () => {
  it('reads each outcome', () => {
    expect(decodeModemProbe(FOUND)).toEqual(FOUND)
    const v1 = { ...FOUND, protocol: 1 }
    expect(decodeModemProbe(v1)).toEqual(v1)
    const unknown = { port: '/dev/ttyACM0', outcome: 'unknown_protocol', speed: 57_600, protocol: 9, message: 'Update it.' }
    expect(decodeModemProbe(unknown)).toEqual(unknown)
    const silent = { port: '/dev/ttyACM0', outcome: 'no_answer', tried: [...MODEM_SPEEDS], message: 'Check it.' }
    expect(decodeModemProbe(silent)).toEqual(silent)
    const closed = { port: '/dev/ttyACM0', outcome: 'unavailable', reason: 'permission', message: 'Check it.' }
    expect(decodeModemProbe(closed)).toEqual(closed)
  })

  it('rejects an outcome it does not know, or one with missing parts', () => {
    expect(() => decodeModemProbe({ ...FOUND, outcome: 'maybe' })).toThrow(/outcome/)
    expect(() => decodeModemProbe({ ...FOUND, outcome: 'toString' })).toThrow(/outcome/)
    expect(() => decodeModemProbe(null)).toThrow(/outcome/)
    expect(() => decodeModemProbe('found')).toThrow(/outcome/)
    expect(() => decodeModemProbe({ ...FOUND, speed: -1 })).toThrow(/speed/)
    expect(() => decodeModemProbe({ ...FOUND, description: 7 })).toThrow(/description/)
    expect(() => decodeModemProbe({ outcome: 'unavailable', port: 'p', reason: 'gone', message: 'm' })).toThrow(/reason/)
  })
})

describe('probing a port', () => {
  it('posts the port with the CSRF token and reads the answer', async () => {
    const fetchMock = vi.fn(async () => reply(FOUND))
    vi.stubGlobal('fetch', fetchMock)
    expect(await probeModem('/dev/ttyACM0')).toEqual(FOUND)
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe(MODEM_PROBE_PATH)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ port: '/dev/ttyACM0' })
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBe('tok')
  })

  it('sends no token without a session', async () => {
    resetAuth({ status: 'signed-out' })
    const fetchMock = vi.fn(async () => reply(FOUND))
    vi.stubGlobal('fetch', fetchMock)
    await probeModem('/dev/ttyACM0')
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBeUndefined()
  })

  it('shows the server’s plain words for a refusal', async () => {
    const { status, reply: refusal } = demoModemProbe(JSON.stringify({ port: '/dev/ttyAMA0' }))
    vi.stubGlobal('fetch', vi.fn(async () => reply(refusal, status)))
    expect(await probeModem('/dev/ttyAMA0')).toBe((refusal as { error: string }).error)
  })

  it('says when it could not probe at all', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({}, 401)))
    expect(await probeModem('/dev/ttyACM0')).toBe(SIGNED_OUT_MESSAGE)
    vi.stubGlobal('fetch', vi.fn(async () => reply(undefined, 500)))
    expect(await probeModem('/dev/ttyACM0')).toMatch(/problem/)
    vi.stubGlobal('fetch', vi.fn(async () => reply({ outcome: 'later' })))
    expect(await probeModem('/dev/ttyACM0')).toBe(UNREADABLE_MESSAGE)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline')
      }),
    )
    expect(await probeModem('/dev/ttyACM0')).toMatch(/answer/)
  })
})

/** The server's other words, as `modem_probe.rs` and its `http.rs` send
 * them; the demo's copies are checked against the server by a Rust test. */
const SERVER_WORDS = [
  "FerroSpot isn't allowed to open this port. Check that the device is passed to the container, then try again.",
  'This port has gone away. Check the cable, then choose the port again.',
  "This isn't a serial port. Choose another port.",
  'Another program is using this port. Choose another port, or stop that program first.',
  'The port stopped working during the test. Check the cable, then try again.',
  "The modem answered, but with a protocol version FerroSpot doesn't know. Update the modem's firmware, then try again.",
  'Another modem test or a settings change is running. Wait a few seconds, then try again.',
  'Could not list the serial ports. Open System → Logs to see why, then try again.',
  'Could not test the modem. Open System → Logs to see why, then try again.',
]

describe('the server’s words', () => {
  it('are plain and say what to do next', () => {
    const demo = ['/dev/ttyAMA0', '/dev/ttyACM0', '/dev/nope', '/dev/ttyUSB1'].map((port) => {
      const o = demoModemProbe(JSON.stringify({ port })).reply as { error?: string; message?: string }
      return o.error ?? o.message ?? ''
    })
    const words = [...SERVER_WORDS, ...demo, ...Object.values(DEMO_MODEM_REFUSALS)]
    for (const text of words) expect([text, plainLanguageProblems({ text }, { problem: true })]).toEqual([text, []])
  })
})
