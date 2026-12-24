import { describe, expect, it } from 'vitest'
import schemaJson from '../fixtures/config-schema.json'
import fixture from '../fixtures/config-redacted.toml?raw'
import { BUILT_SETTINGS, SETTINGS_PAGES } from '../routes.ts'
import { t } from '../i18n/index.ts'
import { ENGINE_PAGES, PAGE_WORDS, PAGES, pagePaths, pageSpec } from './pages.ts'
import { floatPaths, newTable, parsePath, pathText, resolve, schemaAt, settingAt, tagOf, variant, type Schema } from './schema.ts'
import { parseToml } from './toml.ts'

const root = schemaJson as unknown as Schema
const doc = parseToml(fixture)
const at = (path: string, d = doc) => settingAt(root, parsePath(path), d)

describe('settings from the schema', () => {
  it('knows each kind of setting', () => {
    expect(at('station.callsign')).toMatchObject({ kind: 'string', optional: false, secret: false })
    expect(at('station.dmr_id')).toMatchObject({ kind: 'integer', optional: false, min: 0, max: 4294967295 })
    expect(at('station.latitude')).toMatchObject({ kind: 'number', optional: true })
    expect(at('station.duplex')).toMatchObject({ kind: 'boolean', default: false })
    expect(at('dmr.color_code')).toMatchObject({ kind: 'integer', min: 0, max: 15 })
    expect(at('dmr.beacons.mode')).toMatchObject({ kind: 'choice', choices: ['off', 'network', 'timed'], default: 'off' })
    expect(at('rf.region')).toMatchObject({ kind: 'choice', optional: true, choices: ['itu1', 'itu2', 'itu3'] })
    expect(at('rf.band_check')).toMatchObject({ kind: 'choice', choices: ['enforce', 'override'] })
    expect(at('dmr.networks')).toMatchObject({ kind: 'list' })
    expect(at('dmr.networks[1].password')).toMatchObject({ kind: 'string', secret: true, optional: true })
    expect(at('dmr.networks[0].pass_all_tg')).toMatchObject({ kind: 'list' })
    expect(at('station.cw_id')).toMatchObject({ kind: 'table' })
    expect(at('nope.nothing')).toBeUndefined()
    expect(at('station.callsign.deeper')).toBeUndefined()
  })

  it('follows the variant the config holds', () => {
    expect(at('modem.kind')).toMatchObject({ kind: 'choice', choices: ['serial', 'null', 'sx1255'] })
    expect(at('mqtt.mode')).toMatchObject({ kind: 'choice', choices: ['embedded', 'external'] })
    expect(at('modem.port')).toMatchObject({ kind: 'string' })
    const none = { ...doc, modem: { kind: 'null' } }
    expect(at('modem.port', none)).toBeUndefined()
    expect(at('mqtt.host')).toBeUndefined()
    const external = { ...doc, mqtt: { mode: 'external', host: 'b' } }
    expect(at('mqtt.host', external)).toMatchObject({ kind: 'string', optional: false })
    expect(at('mqtt.password', external)).toMatchObject({ secret: true })
    expect(at('mqtt.port', external)).toMatchObject({ kind: 'integer', max: 65535, optional: true })
  })

  it('finds the field that picks a variant, and the variant for a value', () => {
    const modem = resolve(root.properties!.modem, root)!
    expect(tagOf(modem, root)).toBe('kind')
    expect(variant(modem, root, { kind: 'null' }).properties).not.toHaveProperty('port')
    expect(variant(modem, root, 'odd').properties).toHaveProperty('port')
    expect(tagOf(resolve(root.properties!.station, root)!, root)).toBeUndefined()
    expect(variant({ oneOf: [{ type: 'string' }] }, root, 'x')).toEqual({ type: 'string' })
    expect(variant({}, root, 'x')).toEqual({})
    expect(resolve({ $ref: '#/$defs/Missing' }, root)).toBeUndefined()
    expect(schemaAt(root, ['dmr', 'networks', 0, 'name'], {}).schema).toMatchObject({ type: 'string' })
    expect(schemaAt(root, ['nope', 'x'], {}).schema).toBeUndefined()
    // A table left out reads as its default's variant (#348).
    expect(settingAt(root, ['display', 'type'], {})).toEqual({ kind: 'choice', optional: false, secret: false, tag: true, choices: ['none', 'oled', 'nextion'], default: 'none' })
    expect(settingAt(root, ['mqtt', 'mode'], {})?.default).toBe('embedded')
    expect(settingAt(root, ['modem', 'kind'], {})).not.toHaveProperty('default')
  })

  it('makes a new table from the schema, keeping what fits', () => {
    const net = resolve(root.$defs!.DmrNetwork, root)
    expect(newTable(net, root)).toMatchObject({ name: '', address: '', enabled: true, port: 62031 })
    const modem = resolve(root.properties!.modem, root)!
    const serial = variant(modem, root, { kind: 'serial' })
    expect(newTable(serial, root, { kind: 'null', port: '/dev/x' })).toEqual({ kind: 'serial', port: '/dev/x', speed: 115200, rx_offset_hz: 0, tx_offset_hz: 0 })
    expect(newTable(variant(modem, root, { kind: 'null' }), root, { kind: 'serial', port: '/dev/x' })).toEqual({ kind: 'null' })
    expect(newTable(undefined, root)).toEqual({})
    expect(newTable({ properties: { n: { type: 'integer' } }, required: ['n'] }, root)).toEqual({ n: undefined })
  })

  it('knows which settings are floats', () => {
    const isFloat = floatPaths(root)
    expect(isFloat('station.latitude')).toBe(true)
    expect(isFloat('station.latitude')).toBe(true)
    expect(isFloat('station.dmr_id')).toBe(false)
    expect(isFloat('dmr.networks.port')).toBe(false)
    expect(isFloat('mqtt.port')).toBe(false)
    expect(isFloat('no.such')).toBe(false)
  })

  it('writes and reads paths as the server does', () => {
    expect(pathText(['dmr', 'networks', 1, 'name'])).toBe('dmr.networks[1].name')
    expect(parsePath('dmr.networks[1].name')).toEqual(['dmr', 'networks', 1, 'name'])
    expect(pathText([])).toBe('')
  })
})

describe('the settings pages', () => {
  it('show only settings the schema has', () => {
    const net = { ...doc, mqtt: { mode: 'external', host: 'x' } }
    // A radio kind's own settings (the SX1255's correction) are in its variant.
    const sx1255 = { ...net, modem: { kind: 'sx1255' } }
    // A screen's settings are in its type's variant (#348).
    const oled = { ...net, display: { type: 'oled' } }
    const nextion = { ...net, display: { type: 'nextion' } }
    for (const page of PAGES) {
      for (const s of page.sections) {
        const fields = 'list' in s ? s.list.fields.map((f) => `${s.list.path}[0].${f.path}`) : s.fields.map((f) => f.path)
        for (const f of fields) expect(at(f, net) ?? at(f, sx1255) ?? at(f, oled) ?? at(f, nextion), f).toBeDefined()
      }
    }
  })

  it('are the built settings pages of the route table, with its words', () => {
    expect([...BUILT_SETTINGS].sort()).toEqual([...ENGINE_PAGES, 'security'].sort())
    expect(Object.keys(PAGE_WORDS)).toEqual(SETTINGS_PAGES.map((p) => p.page))
    for (const p of SETTINGS_PAGES) {
      expect(t(PAGE_WORDS[p.page]!.title)).toBe(p.title)
      expect(t(PAGE_WORDS[p.page]!.summary)).toBe(p.summary)
    }
    expect(pageSpec('radio')?.page).toBe('radio')
    expect(pageSpec(undefined)).toBeUndefined()
    expect(pagePaths(pageSpec('networks')!)).toEqual({ fields: ['ysf.startup'], tables: ['dmr.networks'] })
  })

  it('show a field only when it applies', () => {
    const spec = pageSpec('modes')!.sections[0]!
    const fields = 'fields' in spec ? spec.fields : []
    const interval = fields.find((f) => f.path === 'dmr.beacons.interval_s')!
    expect(interval.when!({ dmr: { enabled: true, beacons: { mode: 'timed' } } })).toBe(true)
    expect(interval.when!({ dmr: { enabled: true, beacons: { mode: 'off' } } })).toBe(false)
    expect(interval.when!({ dmr: { enabled: true } })).toBe(false)
    expect(interval.when!({})).toBe(false)
  })
})
