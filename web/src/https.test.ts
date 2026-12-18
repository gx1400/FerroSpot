import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkForm,
  day,
  fieldOf,
  fromForm,
  getHttps,
  httpsStatus,
  httpsUrl,
  inDays,
  lockedFields,
  LETS_ENCRYPT,
  parseHttpsStatus,
  removeDnsSecret,
  retryHttps,
  saveDnsSecret,
  saveHttpsSettings,
  toForm,
  type HttpsSettings,
  type HttpsStatus,
} from './https.ts'

const NOW = Date.UTC(2027, 0, 10, 12)
const DAY = 86_400
const nowS = NOW / 1000

const STATUS: HttpsStatus = {
  mode: 'self_signed',
  state: 'serving',
  port: 8443,
  redirect_http: false,
  overridden_by_env: [],
  certificate: {
    names: ['localhost', 'hotspot.local'],
    not_before: nowS - DAY,
    not_after: nowS + 300 * DAY,
    fingerprint_sha256: 'AB:CD',
    issuer: 'CN=FerroSpot hotspot',
    self_signed: true,
  },
  next_renewal: nowS + 270 * DAY,
  last_error: null,
  last_error_at: null,
  activity: null,
  dns_secret_set: false,
  challenge_port: null,
  saved: {
    mode: 'self_signed',
    port: 8443,
    redirect_http: false,
    extra_names: [],
  },
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('parseHttpsStatus', () => {
  it('accepts the server shape', () => {
    expect(parseHttpsStatus(JSON.parse(JSON.stringify(STATUS)))).toEqual(STATUS)
  })

  it('refuses a reply with a wrong field instead of guessing', () => {
    expect(() => parseHttpsStatus(null)).toThrow(/HTTPS status: expected an object/)
    expect(() => parseHttpsStatus({ ...STATUS, mode: 'bogus' })).toThrow(/HTTPS status.mode/)
    expect(() => parseHttpsStatus({ ...STATUS, state: 'maybe' })).toThrow(/state/)
    expect(() => parseHttpsStatus({ ...STATUS, port: 'x' })).toThrow(/port/)
    expect(() => parseHttpsStatus({ ...STATUS, certificate: { names: [1] } })).toThrow(
      /certificate.names\[0\]/,
    )
    expect(() => parseHttpsStatus({ ...STATUS, last_error: { message: 'x' } })).toThrow(
      /last_error.next_step/,
    )
    expect(() => parseHttpsStatus({ ...STATUS, saved: { mode: 'nope' } })).toThrow(/saved.mode/)
    expect(() =>
      parseHttpsStatus({ ...STATUS, saved: { ...STATUS.saved, acme: { domains: [] } } }),
    ).toThrow(/saved.acme/)
  })

  it('cleans text, keeps settings whole and decodes every settings field', () => {
    const path = `/config/tls/${'a'.repeat(300)}.pem`
    const saved: HttpsSettings = {
      mode: 'acme',
      port: 8443,
      redirect_http: true,
      extra_names: ['hotspot.lan'],
      cert_file: path,
      key_file: 'key.pem',
      acme: {
        domains: ['hotspot.example.org'],
        contact_email: 'op@example.org',
        directory_url: 'https://acme.example/dir',
        ca_file: 'ca.pem',
        accept_terms: true,
        challenge: 'dns-01',
        http01_port: 8081,
        renew_days_before: 30,
        dns: {
          provider: 'rfc2136',
          server: '192.168.1.53',
          port: 53,
          zone: 'example.org',
          tsig_key_name: 'acme',
          tsig_algorithm: 'hmac-sha512',
          propagation_secs: 30,
        },
      },
    }
    const s = parseHttpsStatus({
      ...STATUS,
      last_error: { message: 'Bro\u202eken\nline', next_step: 'Fix it.' },
      activity: 'Ordering\u0000',
      challenge_port: 8081,
      unknown_field: 1,
      saved,
    })
    expect(s.last_error).toEqual({ message: 'Broken line', next_step: 'Fix it.' })
    expect(s.activity).toBe('Ordering')
    expect(s.challenge_port).toBe(8081)
    expect(s.saved).toEqual(saved)
    expect('unknown_field' in s).toBe(false)
    // null and absent optional settings are left out.
    const bare = parseHttpsStatus({
      ...STATUS,
      saved: { ...STATUS.saved, cert_file: null, acme: null },
    })
    expect(bare.saved).toEqual(STATUS.saved)
  })
})

describe('display', () => {
  it('counts days in plain words', () => {
    expect(inDays(nowS + 3 * DAY + 10, NOW)).toBe('in 3 days')
    expect(inDays(nowS + DAY + 10, NOW)).toBe('tomorrow')
    expect(inDays(nowS + 10, NOW)).toBe('today')
    expect(inDays(nowS - 10, NOW)).toBe('yesterday')
    expect(inDays(nowS - 3 * DAY, NOW)).toBe('3 days ago')
    expect(day(nowS)).toMatch(/2027/)
  })

  it('maps every state to one System row', () => {
    expect(httpsStatus({ state: 'loading' }, NOW).tone).toBe('pending')
    expect(httpsStatus({ state: 'error', message: 'HTTP 500' }, NOW)).toEqual({
      tone: 'error',
      text: 'Unavailable',
      detail: 'HTTP 500',
    })
    const ok = (data: Partial<HttpsStatus>) =>
      httpsStatus({ state: 'ok', data: { ...STATUS, ...data } }, NOW)
    expect(ok({ state: 'off', mode: 'off' })).toEqual({
      tone: 'ok',
      text: 'Off',
      detail: 'Plain HTTP only',
    })
    expect(ok({ state: 'starting', activity: 'Requesting…' })).toEqual({
      tone: 'pending',
      text: 'Starting',
      detail: 'Requesting…',
    })
    expect(ok({ state: 'starting' }).detail).toBeUndefined()
    expect(ok({ state: 'error', last_error: { message: 'Port busy', next_step: '' } })).toEqual({
      tone: 'error',
      text: 'Not running',
      detail: 'Port busy',
    })
    expect(ok({}).tone).toBe('ok')
    expect(ok({}).text).toBe('On, port 8443')
    expect(ok({}).detail).toMatch(/^Certificate valid until/)
    expect(ok({ port: null, certificate: null })).toEqual({
      tone: 'ok',
      text: 'On',
      detail: undefined,
    })
    expect(ok({ last_error: { message: 'Renewal failed', next_step: '' } })).toMatchObject({
      tone: 'warn',
      detail: 'Renewal failed',
    })
    const soon = { ...STATUS.certificate!, not_after: nowS + 5 * DAY }
    expect(ok({ certificate: soon })).toMatchObject({
      tone: 'warn',
      detail: 'Certificate expires in 5 days',
    })
    const gone = { ...STATUS.certificate!, not_after: nowS - DAY }
    expect(ok({ certificate: gone }).tone).toBe('error')
    expect(ok({ certificate: gone }).detail).toMatch(/^Certificate expired/)
  })

  it('builds the HTTPS address from the page host', () => {
    expect(httpsUrl(STATUS, 'hotspot.local:8080')).toBe('https://hotspot.local:8443/')
    expect(httpsUrl({ ...STATUS, port: 443 }, '[::1]:8080')).toBe('https://[::1]/')
    expect(httpsUrl({ ...STATUS, state: 'error' }, 'h')).toBeNull()
    expect(httpsUrl({ ...STATUS, port: null }, 'h')).toBeNull()
  })
})

describe('settings form', () => {
  const acme: HttpsSettings = {
    mode: 'acme',
    port: 8443,
    redirect_http: true,
    extra_names: ['a.lan'],
    cert_file: '/data/c.pem',
    key_file: null,
    acme: {
      domains: ['h.example.org', 'w.example.org'],
      contact_email: 'op@example.org',
      directory_url: LETS_ENCRYPT,
      ca_file: null,
      accept_terms: true,
      challenge: 'dns-01',
      http01_port: 8081,
      renew_days_before: 30,
      dns: {
        provider: 'rfc2136',
        server: 'ns.example.org',
        port: 53,
        zone: 'example.org',
        tsig_key_name: 'ferrospot',
        tsig_algorithm: 'hmac-sha512',
        propagation_secs: 30,
      },
    },
  }

  it('round-trips saved settings', () => {
    expect(fromForm(toForm(acme))).toEqual(acme)
    expect(checkForm(toForm(acme))).toEqual({})
  })

  it('starts from defaults without settings', () => {
    const f = toForm(null)
    expect(f).toMatchObject({ mode: 'off', port: '8443', redirect_http: false })
    // DNS-01 is suggested first: it needs no open port.
    expect(f).toMatchObject({ challenge: 'dns-01', http01_port: '8081' })
    expect(fromForm(f)).toEqual({
      mode: 'off',
      port: 8443,
      redirect_http: false,
      extra_names: [],
      cert_file: null,
      key_file: null,
      acme: null,
    })
  })

  it('keeps other modes’ fields, splits lists and trims', () => {
    const f = {
      ...toForm(null),
      mode: 'acme' as const,
      challenge: 'http-01' as const,
      domains: ' a.example.org,  b.example.org ',
      extra_names: 'x.lan y.lan',
      directory_url: ' ',
      ca_file: ' /ca.pem ',
    }
    const s = fromForm(f)
    expect(s.extra_names).toEqual(['x.lan', 'y.lan'])
    expect(s.acme?.domains).toEqual(['a.example.org', 'b.example.org'])
    expect(s.acme?.directory_url).toBe(LETS_ENCRYPT)
    expect(s.acme?.ca_file).toBe('/ca.pem')
    expect(s.acme?.dns).toBeNull()
    // Leaving ACME keeps what was typed for it.
    expect(fromForm({ ...f, mode: 'off' }).acme?.domains).toHaveLength(2)
  })

  it('marks number fields that are not whole numbers', () => {
    const f = { ...toForm(acme), port: '84a', dns_port: '', renew_days_before: '1.5' }
    expect(checkForm(f)).toEqual({
      port: 'Enter a whole number.',
      dns_port: 'Enter a whole number.',
      renew_days_before: 'Enter a whole number.',
    })
    // Fields of sections that won't be saved aren't checked.
    expect(checkForm({ ...toForm(null), renew_days_before: 'x', dns_port: 'x' })).toEqual({})
    expect(Number.isNaN(fromForm({ ...toForm(null), port: 'x' }).port)).toBe(true)
  })

  it('maps server paths to fields', () => {
    expect(fieldOf('web.https.port')).toBe('port')
    expect(fieldOf('web.https.acme.domains[1]')).toBe('domains')
    expect(fieldOf('web.https.extra_names[0]')).toBe('extra_names')
    expect(fieldOf('web.https.acme')).toBe('domains')
    expect(fieldOf('web.https.acme.dns')).toBe('dns_server')
    expect(fieldOf('web.https.acme.dns.zone')).toBe('dns_zone')
    expect(fieldOf('station.callsign')).toBe('form')
    expect(fieldOf('')).toBe('form')
  })

  it('locks fields set by the environment', () => {
    expect([
      ...lockedFields(['FSP_HTTPS_MODE', 'FSP_HTTPS_PORT', 'FSP_HTTPS_REDIRECT_HTTP', 'X']),
    ]).toEqual(['mode', 'port', 'redirect_http'])
    expect([...lockedFields(['FSP_HTTPS_CERT_FILE', 'FSP_HTTPS_KEY_FILE'])]).toEqual([
      'cert_file',
      'key_file',
    ])
  })
})

describe('API calls', () => {
  const respond = (status: number, body?: unknown) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status })),
      ),
    )

  it('fetches and checks the status', async () => {
    respond(200, STATUS)
    expect(await getHttps()).toEqual(STATUS)
    respond(500)
    await expect(getHttps()).rejects.toThrow('HTTP 500')
  })

  it('sends settings, secrets and retries with the right method and body', async () => {
    respond(200, { applied: true })
    expect(await saveHttpsSettings(STATUS.saved!)).toEqual({ ok: true })
    expect(await retryHttps()).toEqual({ ok: true })
    expect(await saveDnsSecret('c2VjcmV0')).toEqual({ ok: true })
    expect(await removeDnsSecret()).toEqual({ ok: true })
    const calls = vi
      .mocked(fetch)
      .mock.calls.map(([path, init]) => [path, init?.method, init?.body])
    expect(calls).toEqual([
      ['/api/v1/https/settings', 'PUT', JSON.stringify(STATUS.saved)],
      ['/api/v1/https/retry', 'POST', undefined],
      ['/api/v1/https/dns-secret', 'PUT', '{"secret":"c2VjcmV0"}'],
      ['/api/v1/https/dns-secret', 'DELETE', undefined],
    ])
  })

  it('turns refusals into a message and field errors', async () => {
    respond(422, {
      applied: false,
      errors: [
        { path: 'web.https.port', message: 'must not be 0', hint: 'Change `port`: it must not be 0.' },
        { path: 'web.https.port', message: 'second' },
        { path: 'web.https.cert_file', message: 'must be in /config/tls', hint: 'Put it there.' },
        { message: 'no path' },
        'junk',
        { path: 'web.https.port', message: 7 },
      ],
    })
    expect(await saveHttpsSettings(STATUS.saved!)).toEqual({
      ok: false,
      message: 'Some settings need fixing: see the marked fields.',
      fields: {
        'web.https.port': 'must not be 0',
        'web.https.cert_file': 'must be in /config/tls. Put it there.',
        '': 'no path',
      },
    })
    respond(409, { error: 'save the station settings first' })
    expect(await retryHttps()).toMatchObject({ message: 'save the station settings first' })
    // A body of the wrong shape is ignored: the HTTP status speaks instead.
    respond(422, { error: 5, errors: [{ path: 'web.https.port', message: 'x' }] })
    expect(await retryHttps()).toEqual({
      ok: false,
      message: "The station didn't accept this (HTTP 422).",
      fields: {},
    })
    respond(500)
    expect(await removeDnsSecret()).toMatchObject({
      message: "The station didn't accept this (HTTP 500).",
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    )
    expect(await retryHttps()).toMatchObject({ message: "The station can't be reached: offline" })
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject('down')),
    )
    expect(await retryHttps()).toMatchObject({ message: "The station can't be reached: down" })
  })
})
