import { describe, expect, it } from 'vitest'
import {
  decodeRestartWaits,
  cleanText,
  decodeConfigStatus,
  decodeHealth,
  decodeHeartbeat,
  decodeRadioId,
  decodeServiceRuns,
  decodeServices,
  decodeSnapshot,
  DecodeError,
  MAX_CALLS,
  MAX_DIAGNOSTICS,
  MAX_MODEM_MODES,
  MAX_MODES,
  MAX_NETWORKS,
  MAX_SERVICE_STATES,
  MAX_SERVICES,
  MAX_TEXT,
  RUN_STATES,
} from './decode.ts'
import station from './fixtures/station-snapshot.json'

const CALL = {
  mode: 'DMR',
  source: 'rf',
  slot: 2,
  from: 'N0CALL',
  from_id: 1234567,
  to: 'TG 91',
  started: '2026-12-16T16:40:00.000Z',
  duration_s: 4.2,
  ber_pct: 0.1,
  loss_pct: 0.4,
  rssi_dbm: -61,
  state: 'end',
}

const SNAPSHOT = {
  connected: true,
  mode: 'DMR',
  modem_open: true,
  modem_problem: 'Firmware is old',
  ysf_link: 'FCS00290',
  services: { 'mmdvm-host': '2026-12-16T16:40:00.000Z' },
  last_heard: [CALL],
}

describe('decodeSnapshot', () => {
  it('passes a well-formed snapshot through unchanged', () => {
    expect(decodeSnapshot(structuredClone(SNAPSHOT))).toEqual(SNAPSHOT)
  })

  it("keeps the host's addresses and refuses one that isn't an address (#972)", () => {
    const addresses = [{ name: 'eth0', ipv4: '192.168.1.20', ipv6: '2001:db8::20' }, { name: 'wlan0' }]
    expect(decodeSnapshot({ ...SNAPSHOT, addresses }).addresses).toEqual(addresses)
    expect(decodeSnapshot({ ...SNAPSHOT, addresses: [] }).addresses).toEqual([])
    for (const bad of [{ name: 'eth0', ipv4: '192.168.1' }, { name: 'eth0', ipv6: 'fe80::1%eth0' }, { name: 'eth0', ipv4: 7 }]) {
      expect(() => decodeSnapshot({ ...SNAPSHOT, addresses: [bad] })).toThrow(/address/)
    }
  })

  it('keeps a D-Star notice and station facts, RPT1 spaces untouched (#633)', () => {
    const ignored = { kind: 'wrong_repeater', call: 'NZ0P', rpt1: 'NZ0P  B ', at: '2026-12-22T18:36:55.000Z' }
    const dstar = { callsign: 'NZ0P', module: 'B' }
    const s = decodeSnapshot({ ...SNAPSHOT, dstar_ignored: ignored, station: { dmr_id: 1, modem: 'serial', dstar } })
    expect(s.dstar_ignored).toEqual(ignored)
    expect(s.station?.dstar).toEqual(dstar)
    // A sent value this UI can't show as received is left out, not changed.
    for (const rpt1 of ['NZ0P\tB', 'NZ0P    BB', '', 7]) {
      expect(decodeSnapshot({ ...SNAPSHOT, dstar_ignored: { ...ignored, rpt1 } }).dstar_ignored?.rpt1).toBeUndefined()
    }
    // A newer server's kind shows nothing rather than rejecting the frame.
    expect(decodeSnapshot({ ...SNAPSHOT, dstar_ignored: { ...ignored, kind: 'new' } }).dstar_ignored).toBeUndefined()
  })

  it('keeps the late-entry flag and rejects one that is not true or false (#178)', () => {
    const late = { ...CALL, state: 'start', late_entry: true }
    expect(decodeSnapshot({ ...SNAPSHOT, last_heard: [late] }).last_heard[0]).toEqual(late)
    expect(() => decodeSnapshot({ ...SNAPSHOT, last_heard: [{ ...CALL, late_entry: 'yes' }] })).toThrow(DecodeError)
  })

  it('takes the radio id in the server form only, and cleans the name (#181)', () => {
    const id = '7ZZZZZZZZZZZZZZZZZZZZZZZZZ'
    const s = decodeSnapshot({ ...SNAPSHOT, radio_id: id, radio_name: 'shack\u202e-pi' })
    expect([s.radio_id, s.radio_name]).toEqual([id, 'shack-pi'])
    expect(decodeRadioId(undefined, 'x')).toBeUndefined()
    expect(decodeRadioId('0000000000000000000000000A', 'x')).toBe('0000000000000000000000000A')
    // Too short, lower case, `U` (not Crockford), more than 128 bits, not text.
    for (const bad of [id.slice(1), id.toLowerCase(), `U${id.slice(1)}`, `8${id.slice(1)}`, 42]) {
      expect(() => decodeSnapshot({ ...SNAPSHOT, radio_id: bad })).toThrow('snapshot.radio_id: expected a radio id')
    }
  })

  it('leaves out absent and null optional fields and drops unknown ones', () => {
    const s = decodeSnapshot({
      connected: false,
      mode: null,
      services: {},
      last_heard: [{ ...CALL, slot: null, duration_s: undefined }],
      something_new: { nested: true },
    })
    expect(s).toEqual({
      connected: false,
      services: {},
      last_heard: [{ ...CALL, slot: undefined, duration_s: undefined }],
    })
    expect(Object.keys(s)).toEqual(['connected', 'services', 'last_heard'])
    expect(Object.keys(s.last_heard[0] ?? {})).not.toContain('slot')
  })

  it.each([
    ['not an object', 'nope', 'snapshot: expected an object'],
    ['an array', [], 'snapshot: expected an object'],
    ['null', null, 'snapshot: expected an object'],
    ['connected missing', { ...SNAPSHOT, connected: undefined }, 'snapshot.connected'],
    ['connected as text', { ...SNAPSHOT, connected: 'yes' }, 'snapshot.connected'],
    ['mode as a number', { ...SNAPSHOT, mode: 7 }, 'snapshot.mode: expected text'],
    ['mode as an object', { ...SNAPSHOT, mode: { toString: 'x' } }, 'snapshot.mode'],
    ['modem_open as text', { ...SNAPSHOT, modem_open: 'true' }, 'snapshot.modem_open'],
    ['services as a list', { ...SNAPSHOT, services: ['x'] }, 'snapshot.services'],
    ['a service time as a number', { ...SNAPSHOT, services: { a: 1 } }, 'snapshot.services.a'],
    ['last_heard not a list', { ...SNAPSHOT, last_heard: {} }, 'snapshot.last_heard'],
    ['a null call', { ...SNAPSHOT, last_heard: [null] }, 'snapshot.last_heard[0]'],
    [
      'duration as text',
      { ...SNAPSHOT, last_heard: [{ ...CALL, duration_s: '4.2' }] },
      'snapshot.last_heard[0].duration_s: expected a number',
    ],
    [
      'BER as an object',
      { ...SNAPSHOT, last_heard: [{ ...CALL, ber_pct: {} }] },
      'snapshot.last_heard[0].ber_pct',
    ],
    [
      'an infinite RSSI',
      { ...SNAPSHOT, last_heard: [{ ...CALL, rssi_dbm: Infinity }] },
      'snapshot.last_heard[0].rssi_dbm',
    ],
    [
      'a caller as an object',
      { ...SNAPSHOT, last_heard: [{ ...CALL, from: { name: 'x' } }] },
      'snapshot.last_heard[0].from',
    ],
  ])('rejects %s', (_, value, message) => {
    expect(() => decodeSnapshot(value)).toThrow(DecodeError)
    expect(() => decodeSnapshot(value)).toThrow(message)
  })

  it('takes the caller from the DMR ID database, and ignores a lookup it does not know', () => {
    const named = { ...CALL, name: 'Jason\u202e', location: 'Frenchtown, Montana', lookup: 'found' }
    const s = decodeSnapshot({ ...SNAPSHOT, last_heard: [named, { ...CALL, lookup: 'maybe' }, { ...CALL, lookup: 'not_found' }] })
    expect(s.last_heard[0]).toMatchObject({ name: 'Jason', location: 'Frenchtown, Montana', lookup: 'found' })
    expect(s.last_heard[1]).not.toHaveProperty('lookup')
    expect(s.last_heard[2]?.lookup).toBe('not_found')
    expect(() => decodeSnapshot({ ...SNAPSHOT, last_heard: [{ ...CALL, name: 7 }] })).toThrow('last_heard[0].name')
  })

  it('keeps at most MAX_CALLS calls, newest first', () => {
    const calls = Array.from({ length: MAX_CALLS + 10 }, (_, i) => ({ ...CALL, from_id: i }))
    const s = decodeSnapshot({ ...SNAPSHOT, last_heard: calls })
    expect(s.last_heard).toHaveLength(MAX_CALLS)
    expect(s.last_heard[0]?.from_id).toBe(0)
  })

  it('keeps at most MAX_SERVICES services, the known ones always', () => {
    const services: Record<string, unknown> = {}
    for (let i = 0; i < 5000; i++) services[`aaa-flood-${i}`] = 't'
    services['ysf-gateway'] = 'y'
    services['mmdvm-host'] = 'm'
    // Past the cap: never read, so a bad value there cannot reject the frame.
    services['zzz-bad'] = 42
    const s = decodeSnapshot({ ...SNAPSHOT, services })
    const keys = Object.keys(s.services)
    expect(keys).toHaveLength(MAX_SERVICES)
    expect(keys.slice(0, 2)).toEqual(['mmdvm-host', 'ysf-gateway'])
    expect(keys[2]).toBe('aaa-flood-0')
    expect(s.services['mmdvm-host']).toBe('m')
  })

  it('keeps every service under the cap, in the order sent', () => {
    const s = decodeSnapshot({ ...SNAPSHOT, services: { b: '1', 'dmr-gateway': '2', a: '3' } })
    expect(Object.keys(s.services)).toEqual(['dmr-gateway', 'b', 'a'])
  })

  it('treats prototype names as ordinary keys', () => {
    const raw = JSON.parse(
      '{"connected":true,"services":{"__proto__":"t1","constructor":"t2"},"last_heard":[]}',
    ) as unknown
    const s = decodeSnapshot(raw)
    expect(Object.getPrototypeOf(s.services)).toBe(Object.prototype)
    expect(Object.keys(s.services).sort()).toEqual(['__proto__', 'constructor'])
    expect(s.services['constructor']).toBe('t2')
    // Only own keys exist; readers use own-key lookups (format.ts serviceList).
    expect(Object.hasOwn(decodeSnapshot({ ...SNAPSHOT, services: {} }).services, 'toString')).toBe(
      false,
    )
  })

  it('cleans text from the air: callers, targets, modes and service names', () => {
    const s = decodeSnapshot({
      ...SNAPSHOT,
      mode: 'DMR\u0000',
      services: { 'evil\u202eservice': 't' },
      last_heard: [{ ...CALL, from: 'N0\u202eCALL\u2066', to: 'TG\u000a91' }],
    })
    expect(s.mode).toBe('DMR')
    expect(Object.keys(s.services)).toEqual(['evilservice'])
    expect(s.last_heard[0]?.from).toBe('N0CALL')
    expect(s.last_heard[0]?.to).toBe('TG 91')
  })
})

describe('decodeSnapshot: station state (#37)', () => {
  // Written by `snapshot_json_matches_the_web_fixture` in feed/station.rs.
  it('passes the station state the server sends through unchanged', () => {
    expect(decodeSnapshot(structuredClone(station))).toEqual(station)
  })

  it('reads mode capabilities and refuses an unknown status (#419)', () => {
    const caps = {
      DMR: { status: 'supported', assumed: true },
      M17: { status: 'unsupported_by_software', needs: 'm17_on_mmdvm' },
    }
    expect(decodeSnapshot({ ...SNAPSHOT, capabilities: caps }).capabilities).toEqual(caps)
    expect(() => decodeSnapshot({ ...SNAPSHOT, capabilities: { DMR: { status: 'maybe' } } })).toThrow()
  })

  it('takes every optional station field, and leaves out absent ones', () => {
    const full = {
      ...SNAPSHOT,
      modem: {
        protocol: 1,
        unknown_protocol: 3,
        address: '0x22',
        overflows: { adc: 0, dac: 0, rx: 0, tx: 0, at: 't' },
      },
      dmr_networks: { XLX: { action: 'linking', module: 'D', since: 't' } },
      ysf_gateway: { action: 'unlinked', since: 't' },
      m17_gateway: { action: 'failed', reason: 'rejected', reflector: 'M17-M17', module: 'B', since: 't', previous: { reflector: 'M17-M17', module: 'C' } },
      modes: { DMR: { enabled: true, supported: false, fault: 'unsupported' } },
    }
    expect(decodeSnapshot(structuredClone(full))).toEqual(full)
    expect(Object.keys(decodeSnapshot({ ...full, modem: {} }).modem ?? {})).toEqual([])
  })

  it.each([
    ['modem as a list', { modem: [] }, 'snapshot.modem: expected an object'],
    ['a negative protocol', { modem: { protocol: -1 } }, 'snapshot.modem.protocol'],
    ['modem modes not a list', { modem: { modes: 'DMR' } }, 'snapshot.modem.modes'],
    [
      'an overflow count as text',
      { modem: { overflows: { adc: '1', dac: 0, rx: 0, tx: 0, at: 't' } } },
      'snapshot.modem.overflows.adc',
    ],
    [
      'a network without its action',
      { dmr_networks: { BM: { since: 't' } } },
      'snapshot.dmr_networks.BM.action',
    ],
    ['ysf_gateway as text', { ysf_gateway: 'linked' }, 'snapshot.ysf_gateway'],
    ['m17_gateway as text', { m17_gateway: 'linked' }, 'snapshot.m17_gateway'],
    ['an M17 link without its action', { m17_gateway: { since: 't' } }, 'snapshot.m17_gateway.action'],
    ['an M17 module as a number', { m17_gateway: { action: 'linking', module: 3, since: 't' } }, 'snapshot.m17_gateway.module'],
    [
      'a fractional frequency',
      { radio: { rx_frequency_hz: 1.5, tx_frequency_hz: 1, duplex: false } },
      'snapshot.radio.rx_frequency_hz',
    ],
    [
      'duplex as text',
      { radio: { rx_frequency_hz: 1, tx_frequency_hz: 1, duplex: 'no' } },
      'snapshot.radio.duplex',
    ],
    ['a mode without enabled', { modes: { DMR: {} } }, 'snapshot.modes.DMR.enabled'],
  ])('rejects %s', (_, extra, message) => {
    expect(() => decodeSnapshot({ ...SNAPSHOT, ...extra })).toThrow(message)
  })

  it('keeps at most the server’s number of networks, modes and modem modes', () => {
    const many = (n: number, v: unknown) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i}`, v]))
    const s = decodeSnapshot({
      ...SNAPSHOT,
      modem: { modes: Array.from({ length: MAX_MODEM_MODES + 5 }, (_, i) => `M${i}`) },
      dmr_networks: many(MAX_NETWORKS + 5, { action: 'linking', since: 't' }),
      modes: many(MAX_MODES + 5, { enabled: true }),
    })
    expect(s.modem?.modes).toHaveLength(MAX_MODEM_MODES)
    expect(Object.keys(s.dmr_networks ?? {})).toHaveLength(MAX_NETWORKS)
    expect(Object.keys(s.modes ?? {})).toHaveLength(MAX_MODES)
  })

  it('cleans text from the air: firmware, network names and reflectors', () => {
    const s = decodeSnapshot({
      ...SNAPSHOT,
      modem: { firmware: 'MMDVM\u202e v1', modes: ['DMR\u0000'] },
      dmr_networks: { 'Brand\u2066Meister': { action: 'failed', reason: 'auth', since: 't' } },
      ysf_gateway: { action: 'linking', reflector: 'FCS\n001', since: 't' },
    })
    expect(s.modem?.firmware).toBe('MMDVM v1')
    expect(s.modem?.modes).toEqual(['DMR'])
    expect(Object.keys(s.dmr_networks ?? {})).toEqual(['BrandMeister'])
    expect(s.ysf_gateway?.reflector).toBe('FCS 001')
  })

  it('cleans and caps the M17 link, and reads null as no m17-gateway (#275)', () => {
    const s = decodeSnapshot({
      ...SNAPSHOT,
      m17_gateway: { action: 'linking', reflector: 'M17\u202e-M17\n', module: 'C\u0000', since: 't', extra: 1 },
    })
    expect(s.m17_gateway).toEqual({ action: 'linking', reflector: 'M17-M17', module: 'C', since: 't' })
    const long = decodeSnapshot({ ...SNAPSHOT, m17_gateway: { action: 'x', reflector: 'R'.repeat(500), since: 't' } })
    expect(Array.from(long.m17_gateway?.reflector ?? '')).toHaveLength(MAX_TEXT)
    expect(decodeSnapshot({ ...SNAPSHOT, m17_gateway: null })).not.toHaveProperty('m17_gateway')
    expect(decodeSnapshot(SNAPSHOT)).not.toHaveProperty('m17_gateway')
  })

  it('reads an SPI radio (#275)', () => {
    const modem = { firmware: 'SX1255', modes: ['M17'], connection: 'spi', port: '/dev/spidev0.0' }
    expect(decodeSnapshot({ ...SNAPSHOT, modem }).modem).toEqual(modem)
  })
})

describe('cleanText', () => {
  it.each([
    ['C0 controls', 'a\u0001b\u001fc\u007f', 'abc'],
    ['C1 controls', 'a\u0085b\u009bc', 'abc'],
    ['BiDi overrides and embeddings', '\u202aa\u202bb\u202cc\u202dd\u202ee', 'abcde'],
    ['BiDi isolates', '\u2066a\u2067b\u2068c\u2069', 'abc'],
    ['marks, zero-width space and BOM', '\u200ea\u200fb\u061cc\u200bd\ufeff\u2060e', 'abcde'],
    ['line breaks and tabs (one space)', ' line one\r\n\tline two  ', 'line one line two'],
  ])('removes %s', (_, raw, clean) => {
    expect(cleanText(raw)).toBe(clean)
  })

  it('keeps ordinary letters in any script, and joiners some scripts need', () => {
    expect(cleanText('Ḱ 日本 עברית 👩\u200d💻 क्\u200dष')).toBe('Ḱ 日本 עברית 👩\u200d💻 क्\u200dष')
  })

  it('cuts long text with an ellipsis, by character not code unit', () => {
    expect(cleanText('x'.repeat(MAX_TEXT))).toHaveLength(MAX_TEXT)
    const cut = cleanText('😀'.repeat(MAX_TEXT + 5))
    expect(Array.from(cut)).toHaveLength(MAX_TEXT)
    expect(cut.endsWith('…')).toBe(true)
    expect(cleanText('abcdef', 4)).toBe('abc…')
  })
})

describe('REST decoders', () => {
  it('decodes health', () => {
    expect(decodeHealth({ status: 'ok', version: '0.1.0', extra: 1 })).toEqual({
      status: 'ok',
      version: '0.1.0',
    })
    expect(() => decodeHealth({ status: 1, version: '0.1.0' })).toThrow('health.status')
    // The commit (#420), left out when it doesn't look like one.
    expect(decodeHealth({ status: 'ok', version: '0.1.0', revision: 'fbe8c29' }).revision).toBe('fbe8c29')
    expect(decodeHealth({ status: 'ok', version: '0.1.0', revision: 'FBE8C29<' })).toEqual({ status: 'ok', version: '0.1.0' })
    expect(decodeHeartbeat({ interval_ms: 1, server_ms: 1, version: '0.1.0', revision: 'fbe8c29' }).revision).toBe(
      'fbe8c29',
    )
    // Under-voltage (#443): a word this UI doesn't know says nothing.
    for (const under_voltage of ['ok', 'seen'] as const) {
      expect(decodeHealth({ status: 'ok', version: '0.1.0', under_voltage })).toEqual({
        status: 'ok',
        version: '0.1.0',
        under_voltage,
      })
    }
    expect(decodeHealth({ status: 'ok', version: '0.1.0', under_voltage: 'throttled' })).toEqual({
      status: 'ok',
      version: '0.1.0',
    })
    // The clock (#442): only a boolean says anything.
    for (const clock_synced of [true, false]) {
      expect(decodeHealth({ status: 'ok', version: '0.1.0', clock_synced })).toEqual({
        status: 'ok',
        version: '0.1.0',
        clock_synced,
      })
    }
    expect(decodeHealth({ status: 'ok', version: '0.1.0', clock_synced: 'no' })).toEqual({
      status: 'ok',
      version: '0.1.0',
    })
    // A configured default layout that isn't used (#426 part B6b); an
    // unknown reason, or no object, says nothing.
    const h = (default_layout: unknown) => decodeHealth({ status: 'ok', version: '0.1.0', default_layout })
    expect(h({ problem: 'newer', path: '/config/layout.json' }).default_layout).toEqual({ problem: 'newer', path: '/config/layout.json' })
    expect(h({ problem: 'damaged', path: 7 }).default_layout).toEqual({ problem: 'damaged' })
    for (const bad of [{ problem: 'gone' }, 'damaged', null]) expect(h(bad).default_layout).toBeUndefined()
    expect(() => decodeHealth('ok')).toThrow(DecodeError)
    expect(
      decodeHeartbeat({ interval_ms: 5000, server_ms: 1797654634623, version: '0.1.0' }),
    ).toEqual({
      interval_ms: 5000,
      server_ms: 1797654634623,
      version: '0.1.0',
    })
    expect(() => decodeHeartbeat({ interval_ms: 5000, server_ms: -1, version: '0.1.0' })).toThrow(
      'heartbeat.server_ms',
    )
  })

  it('decodes config status and keeps the error to one short line', () => {
    expect(decodeConfigStatus({ present: true, valid: true })).toEqual({
      present: true,
      valid: true,
    })
    const long = `line one\nline two\n${'x'.repeat(400)}`
    const c = decodeConfigStatus({ present: true, valid: false, error: long })
    expect(c.error?.startsWith('line one line two x')).toBe(true)
    expect(c.error).not.toMatch(/\n/)
    expect(Array.from(c.error ?? '')).toHaveLength(300)
    expect(() => decodeConfigStatus({ present: 'yes', valid: true })).toThrow(
      'config status.present',
    )
    expect(() => decodeConfigStatus({ present: true, valid: false, error: 5 })).toThrow(
      'config status.error',
    )
    const warning = { path: 'station.cw_id.enabled', message: 'Station identification is off' }
    expect(decodeConfigStatus({ present: true, valid: true, warnings: [warning] })).toEqual({
      present: true,
      valid: true,
      warnings: [warning],
    })
    expect(() =>
      decodeConfigStatus({ present: true, valid: true, warnings: [{ path: 'x' }] }),
    ).toThrow('config status.warnings')
  })
})

describe('the public demo’s data', () => {
  it('passes the decoders unchanged over a whole loop', async () => {
    const { PERIOD_S, snapshotAt } = await import('./demo/scenario.ts')
    for (let s = 0; s < PERIOD_S; s += 5) {
      const snap = snapshotAt(Date.UTC(2026, 11, 17) + s * 1000)
      expect(decodeSnapshot(JSON.parse(JSON.stringify(snap)))).toEqual(snap)
    }
  })
})

describe('config status diagnostics (#120)', () => {
  const DIAG = {
    path: 'station.callsign',
    message: 'must be 3-8 letters and digits',
    kind: 'invalid_value',
    line: 3,
    column: 12,
    excerpt: 'callsign = "N0 CALL"',
    hint: 'Use letters and digits only.',
  }
  const status = (over: Record<string, unknown>) => ({ present: true, valid: false, ...over })

  it('decodes the mistakes and the count of the rest, as diagnostic.rs sends them', () => {
    const minimal = { path: 'mode', message: 'unknown key', kind: 'unknown_key' }
    expect(decodeConfigStatus(status({ errors: [DIAG, minimal], more: 3 }))).toEqual(
      status({ errors: [DIAG, minimal], more: 3 }),
    )
    expect(decodeConfigStatus(status({ errors: [], more: 0 }))).toEqual(
      status({ errors: [], more: 0 }),
    )
    // Text in a mistake is cleaned like any other text from the server.
    const c = decodeConfigStatus(status({ errors: [{ ...DIAG, message: 'bad\u202e\nvalue' }] }))
    expect(c.errors?.[0]?.message).toBe('bad value')
  })

  it('reads the line of a host-file list of your own next to the message (#740)', () => {
    const own = { path: 'hostfiles.own.m17', message: 'line 3: M17-SEC is already on line 1', kind: 'invalid_value' }
    const lines = [
      { kind: 'repeat', line: 3, value: 'M17-SEC', other_line: 1 },
      { kind: 'shape', line: 2 },
      { kind: 'too_many', count: 200 },
      // A kind from a newer hotspot is kept: the page falls back to the message.
      { kind: 'number', line: 4, value: 'x' },
    ]
    const errors = lines.map((list_line) => ({ ...own, list_line }))
    expect(decodeConfigStatus(status({ errors })).errors).toEqual(errors)
    // Text from the list is cleaned and bounded like any other.
    const odd = decodeConfigStatus(status({ errors: [{ ...own, list_line: { kind: 'name', line: 1, value: 'a\u202eb' } }] }))
    expect(odd.errors?.[0]?.list_line?.value).toBe('ab')
    for (const bad of [{ line: 1 }, { kind: 'name', line: -1 }, { kind: 'name', value: 5 }, 'name']) {
      expect(() => decodeConfigStatus(status({ errors: [{ ...own, list_line: bad }] }))).toThrow()
    }
  })

  it('takes exactly MAX_DIAGNOSTICS mistakes and rejects more', () => {
    const full = Array.from({ length: MAX_DIAGNOSTICS }, () => DIAG)
    expect(decodeConfigStatus(status({ errors: full })).errors).toHaveLength(MAX_DIAGNOSTICS)
    expect(() => decodeConfigStatus(status({ errors: [...full, DIAG] }))).toThrow(
      `config status.errors: expected a list of at most ${MAX_DIAGNOSTICS}`,
    )
  })

  it.each([
    ['errors not a list', { errors: {} }, 'config status.errors'],
    ['a null mistake', { errors: [null] }, 'config status.errors[0]'],
    ['a mistake without a path', { errors: [{ ...DIAG, path: undefined }] }, '.path'],
    ['a numeric message', { errors: [{ ...DIAG, message: 7 }] }, '.message: expected text'],
    ['a kind that is not text', { errors: [{ ...DIAG, kind: { x: 1 } }] }, '.kind'],
    ['a text line number', { errors: [{ ...DIAG, line: '3' }] }, '.line'],
    ['a negative column', { errors: [{ ...DIAG, column: -1 }] }, '.column'],
    ['a fractional line', { errors: [{ ...DIAG, line: 1.5 }] }, '.line'],
    ['a numeric hint', { errors: [{ ...DIAG, hint: 1 }] }, '.hint'],
    ['an object excerpt', { errors: [{ ...DIAG, excerpt: {} }] }, '.excerpt'],
    ['a negative more', { more: -1 }, 'config status.more: expected a whole number'],
    ['a NaN more', { more: Number.NaN }, 'config status.more'],
    ['an infinite more', { more: Number.POSITIVE_INFINITY }, 'config status.more'],
    ['a fractional more', { more: 2.5 }, 'config status.more'],
    ['a text more', { more: '4' }, 'config status.more'],
  ])('rejects %s', (_, over, message) => {
    expect(() => decodeConfigStatus(status(over))).toThrow(DecodeError)
    expect(() => decodeConfigStatus(status(over))).toThrow(message)
  })
})

describe('decodeServices', () => {
  // As `GET /api/v1/services` sends it (`supervise.rs`), for_secs only when known.
  const REPLY = {
    services: [
      { name: 'mosquitto', state: 'running', for_secs: 86_400 },
      { name: 'mmdvm-host', state: 'waiting_for_config', for_secs: 0 },
      { name: 'dmrgateway', state: 'unknown' },
      { name: 'ysfgateway', state: 'stopped', for_secs: 12 },
    ],
  }

  it('passes a well-formed reply through unchanged', () => {
    expect(decodeServices(structuredClone(REPLY))).toEqual(REPLY)
    expect(decodeServices({ services: [] })).toEqual({ services: [] })
  })

  it('takes every state the server sends', () => {
    for (const state of RUN_STATES) {
      expect(decodeServices({ services: [{ name: 'x', state }] }).services[0]?.state).toBe(state)
    }
  })

  it("takes a back-off's next try and a reflector wait's name (#742)", () => {
    const r = decodeServices({
      services: [
        { name: 'm17-gateway', state: 'backing_off', next_try: 1_800_000_000, delay_secs: 64, reflector: null },
        { name: 'm17-gateway', state: 'waiting_for_reflector', reflector: 'M17\u202e-SEC' },
      ],
    })
    expect(r.services).toEqual([
      { name: 'm17-gateway', state: 'backing_off', next_try: 1_800_000_000, delay_secs: 64 },
      { name: 'm17-gateway', state: 'waiting_for_reflector', reflector: 'M17-SEC' },
    ])
    expect(() => decodeServices({ services: [{ name: 'x', state: 'backing_off', next_try: -1 }] })).toThrow()
  })

  it('leaves out a null for_secs, drops unknown fields and cleans names', () => {
    const r = decodeServices({
      services: [{ name: 'mmdvm\u202e-host\n', state: 'off', for_secs: null, pid: 7 }],
      extra: true,
    })
    expect(r).toEqual({ services: [{ name: 'mmdvm-host', state: 'off' }] })
    expect(Object.keys(r.services[0] ?? {})).toEqual(['name', 'state'])
  })

  it('takes exactly MAX_SERVICE_STATES services and rejects more', () => {
    const full = Array.from({ length: MAX_SERVICE_STATES }, () => ({ name: 'x', state: 'off' }))
    expect(decodeServices({ services: full }).services).toHaveLength(MAX_SERVICE_STATES)
    expect(() => decodeServices({ services: [...full, { name: 'y', state: 'off' }] })).toThrow(
      `services.services: expected a list of at most ${MAX_SERVICE_STATES}`,
    )
  })

  it('takes every service the server manages, D-Star and M17 included', () => {
    const names = ['mosquitto', 'mmdvm-host', 'dmrgateway', 'ysfgateway', 'mmdvm-display', 'dstargateway', 'm17-gateway']
    const r = decodeServices({ services: names.map((name) => ({ name, state: 'off' })) })
    expect(r.services.map((s) => s.name)).toEqual(names)
    expect(MAX_SERVICE_STATES).toBe(names.length)
  })

  const one = (entry: unknown) => ({ services: [entry] })
  it.each([
    ['not an object', 'nope', 'services: expected an object'],
    ['null', null, 'services: expected an object'],
    ['services missing', {}, 'services.services: expected a list'],
    ['services as an object', { services: { mosquitto: 'running' } }, 'services.services'],
    ['a null entry', one(null), 'services.services[0]: expected an object'],
    ['a name missing', one({ state: 'running' }), 'services.services[0].name: expected text'],
    ['a numeric name', one({ name: 1, state: 'running' }), '.name: expected text'],
    ['a state missing', one({ name: 'x' }), 'services.services[0].state: expected one of'],
    ['a state the server never sends', one({ name: 'x', state: 'exploded' }), '.state'],
    ['a state in other case', one({ name: 'x', state: 'Running' }), '.state'],
    ['a numeric state', one({ name: 'x', state: 0 }), '.state'],
    ['a negative for_secs', one({ name: 'x', state: 'off', for_secs: -1 }), '.for_secs'],
    ['a fractional for_secs', one({ name: 'x', state: 'off', for_secs: 1.5 }), '.for_secs'],
    ['a text for_secs', one({ name: 'x', state: 'off', for_secs: '5' }), '.for_secs'],
    ['an infinite for_secs', one({ name: 'x', state: 'off', for_secs: Infinity }), '.for_secs'],
  ])('rejects %s', (_, reply, message) => {
    expect(() => decodeServices(reply)).toThrow(DecodeError)
    expect(() => decodeServices(reply)).toThrow(message)
  })
})

describe('decodeServiceRuns (#146)', () => {
  it('reads the stream run state: since in Unix seconds, null when unknown', () => {
    expect(
      decodeServiceRuns([
        { name: 'mosquitto', state: 'running', since: 1_800_000_000 },
        { name: 'mmdvm-display', state: 'off', since: null },
      ]),
    ).toEqual([
      { name: 'mosquitto', state: 'running', since: 1_800_000_000 },
      { name: 'mmdvm-display', state: 'off' },
    ])
  })

  it('rejects an unknown state, a negative time and more services than the server has', () => {
    expect(() => decodeServiceRuns([{ name: 'x', state: 'exploded' }])).toThrow('run[0].state')
    expect(() => decodeServiceRuns([{ name: 'x', state: 'off', since: -1 }])).toThrow('run[0].since')
    const full = Array.from({ length: MAX_SERVICE_STATES + 1 }, () => ({ name: 'x', state: 'off' }))
    expect(() => decodeServiceRuns(full)).toThrow(DecodeError)
    expect(() => decodeServiceRuns(null)).toThrow('run: expected a list')
  })
})

describe('decodeRestartWaits (#179)', () => {
  const WAIT = { job: 'apply', services: ['mmdvm-host'], modes: ['DMR'], since: 10, until: 610 }

  it('keeps each wait, cleaned and bounded', () => {
    expect(decodeRestartWaits([WAIT, { ...WAIT, job: 'dmr\u202eids', extra: 1 }])).toEqual([
      WAIT,
      { ...WAIT, job: 'dmrids' },
    ])
    expect(decodeRestartWaits(Array.from({ length: 20 }, () => WAIT))).toHaveLength(8)
    expect(decodeRestartWaits([])).toEqual([])
  })

  it('rejects a list that breaks the contract', () => {
    expect(() => decodeRestartWaits(null)).toThrow('waiting: expected a list')
    expect(() => decodeRestartWaits([{ ...WAIT, until: -1 }])).toThrow('waiting[0].until')
    expect(() => decodeRestartWaits([{ ...WAIT, modes: 'DMR' }])).toThrow('waiting[0].modes')
  })
})
