// Settings → Security → HTTPS: the state line, the problem words and the
// Open over HTTPS link (#100 part C1, fs-ux's UI criteria lines 4 to 7).
import { describe, expect, it } from 'vitest'
import { DEMO_HTTPS_STATES, demoHttps } from '../demo/https.ts'
import { sinceWhen } from '../format.ts'
import { decodeHttps, type HttpsStatus } from './api.ts'
import { openOverHttps, problemWords, stateLine } from './view.ts'

const NOW = Date.UTC(2026, 11, 21, 15, 0)
const at = (state: Parameters<typeof demoHttps>[0]) => demoHttps(state, NOW)
const page = (href: string) => {
  const u = new URL(href)
  return { protocol: u.protocol, hostname: u.hostname, pathname: u.pathname, search: u.search, hash: u.hash }
}

describe('stateLine', () => {
  it('words every state, with a tone that tells degraded from on', () => {
    expect(stateLine(at('off'))).toEqual({ tone: 'off', state: 'Off.', detail: 'The dashboard is served over plain HTTP.' })
    expect(stateLine(at('starting'))).toEqual({ tone: 'pending', state: 'Starting…' })
    expect(stateLine(at('on'))).toEqual({ tone: 'ok', state: 'On, port 8443.', detail: 'Own certificate files.' })
    expect(stateLine(at('selfsigned'))).toMatchObject({ tone: 'ok', detail: 'Self-signed certificate.' })
    expect(stateLine(at('degraded'))).toEqual({
      tone: 'warn',
      state: 'On, with a problem.',
      detail: 'Still serving the certificate it had.',
    })
    expect(stateLine(at('error'))).toEqual({ tone: 'error', state: 'Not serving.' })
  })

  it('says On without a port when the hotspot sends none', () => {
    const { port: _, ...rest } = at('on')
    expect(stateLine(rest as HttpsStatus).state).toBe('On.')
  })
})

describe('problemWords', () => {
  const problem = at('error').last_error!

  it('words a known code from en.json, with its params', () => {
    expect(problemWords({ ...problem, params: { port: '9443' }, message: 'x', next_step: 'y' })).toEqual({
      message: 'Port 9443 is already used by another program.',
      next: 'Choose a different HTTPS port, or stop the program using it.',
    })
  })

  it("falls back to the server's English for an unknown code or a missing param", () => {
    const english = { message: 'Server words.', next: 'Server next step.' }
    const sent = { message: english.message, next_step: english.next }
    expect(problemWords({ code: 'fromTheFuture', params: {}, ...sent })).toEqual(english)
    expect(problemWords({ code: 'portInUse', params: {}, ...sent })).toEqual(english)
    expect(problemWords({ code: 'toString', params: {}, ...sent })).toEqual(english)
  })
})

describe('openOverHttps', () => {
  it("links to the page's own host when the certificate names it", () => {
    expect(openOverHttps(at('on'), page('http://pi5.local:8080/settings/security?x=1#https'))).toBe(
      'https://pi5.local:8443/settings/security?x=1#https',
    )
  })

  it('uses the first DNS name when the page came by IP', () => {
    expect(openOverHttps(at('on'), page('http://10.10.100.130:8080/settings/security'))).toBe(
      'https://hotspot.example.net:8443/settings/security',
    )
  })

  it('matches a wildcard for one label, and leaves out port 443', () => {
    const s = at('on')
    const wild = { ...s, port: 443, certificate: { ...s.certificate!, names: ['*.ferro.example.net'] } }
    expect(openOverHttps(wild, page('http://pi5.ferro.example.net:8080/'))).toBe('https://pi5.ferro.example.net/')
    // No DNS name to fall back on: a wildcard isn't one.
    expect(openOverHttps(wild, page('http://a.pi5.ferro.example.net:8080/'))).toBeUndefined()
  })

  it('shows no link when no name fits, over HTTPS, or unless HTTPS is plainly on', () => {
    const s = at('on')
    const byIp = { ...s, certificate: { ...s.certificate!, names: ['192.168.1.40'] } }
    expect(openOverHttps(byIp, page('http://10.0.0.1:8080/'))).toBeUndefined()
    expect(openOverHttps(byIp, page('http://192.168.1.40:8080/'))).toBe('https://192.168.1.40:8443/')
    expect(openOverHttps(s, page('https://pi5.local:8443/'))).toBeUndefined()
    for (const state of ['off', 'starting', 'degraded', 'error'] as const) {
      expect(openOverHttps(at(state), page('http://pi5.local:8080/'))).toBeUndefined()
    }
  })

  it('brackets an IPv6 address', () => {
    const s = at('selfsigned')
    expect(openOverHttps(s, page('http://[fe80::1]:8080/'))).toBe('https://[fe80::1]:8443/')
  })
})

describe('demo HTTPS states', () => {
  it('each decodes as the hotspot would send it, nulls included', () => {
    for (const state of DEMO_HTTPS_STATES) {
      const sent = JSON.parse(JSON.stringify({ source: null, port: null, certificate: null, last_error: null, last_error_at: null, ...at(state) }))
      expect(decodeHttps(sent)).toEqual(at(state))
    }
  })

  it('rejects a reply that is not a status', () => {
    expect(() => decodeHttps({ ...at('on'), state: 'sleeping' })).toThrow()
    expect(() => decodeHttps({ ...at('on'), port: 70000 })).toThrow()
  })
})

describe('sinceWhen', () => {
  it('gives the time today, and the day too before today', () => {
    const today = Date.UTC(2026, 11, 21, 14, 2)
    expect(sinceWhen(today, NOW, false, true)).toBe('14:02')
    expect(sinceWhen(today - 86_400_000, NOW, false, true)).toMatch(/Dec 20.*14:02|20 Dec.*14:02/)
    expect(sinceWhen(Number.NaN, NOW)).toBe('—')
  })
})
