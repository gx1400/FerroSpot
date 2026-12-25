// The demo's config API (decision 21, #40): the settings pages run on a
// made-up hotspot whose config lives in this tab only. Validation checks a
// few settings the way the server words them, the preview diffs the draft
// against what was applied and names the services the server would
// restart, and `?when=idle` waits for the scenario's call to end. Nothing
// leaves the browser. Callsigns, IDs and passwords are made up.
import schema from '../fixtures/config-schema.json'
import bandPlan from '../fixtures/band-plan.json'
import type { ListLine } from '../api.ts'
import { checkLines } from '../settings/hostfiles/own.ts'
import { bandProblems, decodeBandPlan, isRegion, standardRx } from '../settings/radio/bandPlan.ts'
import type { DmrFix } from '../settings/api.ts'
import { dropSecrets, PLACEHOLDER, withDmrFix } from '../settings/model.ts'
import { pathText } from '../settings/schema.ts'
import { isTable, parseToml, stringifyToml, type Doc, type Value } from '../settings/toml.ts'
import { snapshotAt } from './scenario.ts'

export const DEMO_CONFIG = `[station]
callsign = "N0CALL"
dmr_id = 1234567
duplex = true
location = "Springfield, IL"
description = "FerroSpot demo hotspot"
latitude = 39.7817
longitude = -89.6501

[station.cw_id]
enabled = true
interval_min = 10

[modem]
kind = "serial"
port = "/dev/ttyAMA0"
speed = 115200
rx_offset_hz = 0
tx_offset_hz = 0

[rf]
rx_frequency_hz = 438800000
tx_frequency_hz = 433800000
region = "itu2"

[dmr]
enabled = true
color_code = 1

[[dmr.networks]]
name = "BM"
address = "demo.brandmeister.example"
port = 62031
password = "demo-password"
id = 123456701
pass_all_tg = [1, 2]
pass_all_pc = [1, 2]
# Slot 1 on Radio and web (#510): the preset rule; slot 2 on Radio only.
tg_dyn_rewrite = [[1, 1, 4000, 5000, 9, 9999999, 9990, 4000]]

[ysf]
enabled = true
startup = "DEMO-REFLECTOR"

[gps]
enabled = true
host = "gpsd.local"
port = 2947
sky_card = true
`

/** The secrets the server never sends back (`writeOnly` in the schema). */
const SECRET = /^(dmr\.networks\[\d+\]\.(password|api_key)|mqtt\.password)$/

/** `doc` with every secret taken out but the placeholder, as the hotspot
 * keeps a setup draft (`drop_secrets` in secrets.rs, decision 96). */
export const demoDropSecrets = (doc: Doc): Doc => dropSecrets(doc, (p) => SECRET.test(pathText(p)))

let saved: Doc = parseToml(DEMO_CONFIG)

/** Back to the demo's own config (tests). */
export function resetDemoConfig(): void {
  saved = parseToml(DEMO_CONFIG)
}

/** The M17 hotspot's config (`?demo-m17`, as examples/sx1255.toml): the
 * SX1255 shield, M17 only. */
export const DEMO_M17_CONFIG = `[station]
callsign = "N0CALL"
dmr_id = 1234567
duplex = false

[modem]
kind = "sx1255"

[rf]
rx_frequency_hz = 433475000
tx_frequency_hz = 433475000
region = "itu2"

[m17]
enabled = true
`

/** The M17 hotspot's config as the saved one. `dmrLeftOn`
 * (`?demo-m17=old-config`): DMR is still on from before the radio was
 * changed, which Settings → Modes warns about (#724). */
export function setDemoM17Config(dmrLeftOn = false): void {
  saved = parseToml(dmrLeftOn ? `${DEMO_M17_CONFIG}\n[dmr]\nenabled = true\n` : DEMO_M17_CONFIG)
}

/** A config of the test's own as the saved one (tests). */
export function setDemoConfig(text: string): void {
  saved = parseToml(text)
}

/** The lines of `[hostfiles.own] m17` in the saved config. */
export function demoOwnM17(): string[] {
  const own = isTable(saved.hostfiles) && isTable(saved.hostfiles.own) ? saved.hostfiles.own.m17 : undefined
  return Array.isArray(own) ? own.map(String) : []
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/** Every setting as `path → value`, lists of tables by entry. */
function flatten(v: Value | undefined, path: string, out: Map<string, Value>): Map<string, Value> {
  if (isTable(v)) {
    for (const [k, x] of Object.entries(v)) flatten(x, path ? `${path}.${k}` : k, out)
  } else if (Array.isArray(v) && v.length > 0 && v.every(isTable)) {
    v.forEach((x, i) => flatten(x, `${path}[${i}]`, out))
  } else if (v !== undefined) {
    out.set(path, v)
  }
  return out
}

/** With each placeholder replaced by the stored secret, as `secrets.rs` does. */
function restore(doc: Doc): Doc {
  const out = structuredClone(doc)
  const nets = isTable(out.dmr) && Array.isArray(out.dmr.networks) ? out.dmr.networks : []
  const old = isTable(saved.dmr) && Array.isArray(saved.dmr.networks) ? saved.dmr.networks : []
  for (const n of nets) {
    if (!isTable(n) || n.password !== PLACEHOLDER) continue
    const before = old.find((o) => isTable(o) && o.name === n.name && o.address === n.address)
    n.password = isTable(before) ? before.password : undefined
  }
  return out
}

/** The config as `GET /api/v1/config` shows it: secrets as placeholders. */
function shown(doc: Doc): string {
  const out = structuredClone(doc)
  const nets = isTable(out.dmr) && Array.isArray(out.dmr.networks) ? out.dmr.networks : []
  for (const n of nets) if (isTable(n) && n.password !== undefined) n.password = PLACEHOLDER
  return stringifyToml(out, (p) => p === 'station.latitude' || p === 'station.longitude')
}

interface Diagnostic {
  path: string
  message: string
  kind: string
  hint?: string
  list_line?: ListLine
}

/** A few of the server's checks, in its words (`validate.rs`). */
export function demoCheck(doc: Doc): Diagnostic[] {
  const errors: Diagnostic[] = []
  const station = isTable(doc.station) ? doc.station : {}
  if (typeof station.callsign !== 'string' || !/^[A-Z0-9]{3,8}$/.test(station.callsign)) {
    errors.push({
      path: 'station.callsign',
      kind: 'invalid_value',
      message: 'must be 3 to 8 upper-case letters and digits',
      hint: 'Enter your licence callsign in capitals, e.g. N0CALL.',
    })
  }
  const id = station.dmr_id
  if (typeof id !== 'number' || id < 1 || id > 16_777_215) {
    errors.push({ path: 'station.dmr_id', kind: 'out_of_range', message: 'must be from 1 to 16777215', hint: 'Enter the 7-digit DMR ID from RadioID.net.' })
  }
  const rf = isTable(doc.rf) ? doc.rf : {}
  for (const key of ['rx_frequency_hz', 'tx_frequency_hz']) {
    const f = rf[key]
    if (typeof f !== 'number' || f < 1 || f > 2_000_000_000) {
      errors.push({ path: `rf.${key}`, kind: 'out_of_range', message: 'must be from 1 Hz to 2 GHz', hint: 'Enter the frequency in MHz, e.g. 438.8.' })
    }
  }
  errors.push(...demoBandCheck(doc))
  // The form refuses a colour code over 15 from the schema (#569); this is the
  // hotspot's own check, for a file that reaches it some other way.
  const cc = isTable(doc.dmr) ? doc.dmr.color_code : undefined
  if (typeof cc === 'number' && cc > 15) {
    errors.push({ path: 'dmr.color_code', kind: 'out_of_range', message: 'must be between 0 and 15', hint: 'Change `color_code`: it must be between 0 and 15.' })
  }
  // Your own M17 reflectors (own_hosts.rs): each bad line with its number
  // and kind, the first 10 one by one and the rest counted.
  const hostfiles = isTable(doc.hostfiles) && isTable(doc.hostfiles.own) ? doc.hostfiles.own.m17 : undefined
  const bad = checkLines(Array.isArray(hostfiles) ? hostfiles.map(String) : [])
  const listed = bad.slice(0, 10).map((list_line) => ({ list_line, message: `line ${list_line.line ?? 201}: ${list_line.kind}` }))
  if (bad.length > 10) listed.push({ list_line: { kind: 'more', count: bad.length - 10 }, message: `${bad.length - 10} more lines have errors` })
  errors.push(...listed.map((e) => ({ path: 'hostfiles.own.m17', kind: 'invalid_value', ...e })))
  // A Nextion's backlight is a percentage; the schema allows a byte, so this
  // is the hotspot's own check (validate.rs), and the field has no range line
  // to say it (#570).
  const display = isTable(doc.display) ? doc.display : {}
  if (display.type === 'nextion') {
    for (const key of ['brightness', 'idle_brightness']) {
      const v = display[key]
      if (typeof v === 'number' && v > 100) {
        errors.push({ path: `display.${key}`, kind: 'out_of_range', message: 'must be 0 to 100 (%)', hint: `Change \`${key}\`: it must be 0 to 100 (%).` })
      }
    }
  }
  const nets = isTable(doc.dmr) && Array.isArray(doc.dmr.networks) ? doc.dmr.networks : []
  nets.forEach((n, i) => {
    if (isTable(n) && (typeof n.name !== 'string' || n.name.trim() === '')) {
      errors.push({ path: `dmr.networks[${i}].name`, kind: 'missing_key', message: 'must not be empty', hint: 'Give the network a short name, e.g. BM.' })
    }
    if (isTable(n) && (typeof n.address !== 'string' || n.address.trim() === '')) {
      errors.push({ path: `dmr.networks[${i}].address`, kind: 'missing_key', message: 'must not be empty', hint: "Enter the master server from the network's self-care page." })
    }
  })
  return errors
}

const PLAN = decodeBandPlan(bandPlan)!

/** The band check (`validate_band`), in the server's words: frequencies in
 * an amateur band of the region, the duplex pair in one band, and with the
 * standard offset the standard pair. */
export function demoBandCheck(doc: Doc): Diagnostic[] {
  const rf = isTable(doc.rf) ? doc.rf : {}
  const station = isTable(doc.station) ? doc.station : {}
  const duplex = station.duplex === true
  // Out-of-range frequencies have their own error and get no band one.
  const inRange = (v: unknown) => (typeof v === 'number' && v >= 1 && v <= 2_000_000_000 ? v : undefined)
  const tx = inRange(rf.tx_frequency_hz)
  const rx = inRange(rf.rx_frequency_hz)
  const out: Diagnostic[] = []
  if (!duplex && tx !== undefined && rx !== undefined && rx !== tx) {
    out.push({ path: 'rf.tx_frequency_hz', kind: 'invalid_value', message: 'must equal rx_frequency_hz on a simplex hotspot', hint: 'Turn duplex on, or use one frequency.' })
  }
  if (!isRegion(rf.region) || rf.band_check === 'override') return out
  const region = rf.region
  const name = PLAN[region].name
  const list = PLAN[region].bands.map((b) => `${b.name} (${b.low_hz / 1e6}-${b.high_hz / 1e6} MHz)`).join(', ')
  for (const p of bandProblems(PLAN, region, duplex, tx, duplex ? rx : undefined)) {
    const path = p.field === 'tx' ? 'rf.tx_frequency_hz' : 'rf.rx_frequency_hz'
    out.push(
      p.problem === 'outside'
        ? { path, kind: 'invalid_value', message: `must be inside an amateur band of ${name}: ${list}`, hint: 'Check the frequency, or set band_check = "override" if your licence allows it.' }
        : { path, kind: 'invalid_value', message: `must be in the same band as tx_frequency_hz, ${p.band.name}` },
    )
  }
  if (duplex && rf.offset === 'standard' && tx !== undefined) {
    const pair = standardRx(PLAN, region, tx)
    if (!pair.ok) out.push({ path: 'rf.offset', kind: 'invalid_value', message: 'must be "custom": there is no standard offset for this frequency' })
    else if (pair.rx_hz !== rx) out.push({ path: 'rf.rx_frequency_hz', kind: 'invalid_value', message: `must be ${pair.rx_hz / 1e6} MHz, the standard pair` })
  }
  return out
}

/** Which services a changed setting restarts (`apply/impact.rs`, roughly). */
function restartsFor(path: string): string[] {
  if (path.startsWith('dmr.networks')) return ['dmrgateway']
  if (path.startsWith('display.')) return ['mmdvm-display']
  if (path.startsWith('station.')) return ['mmdvm-host', 'dmrgateway', 'ysfgateway']
  if (/^(rf|modem)\./.test(path)) return ['mmdvm-host']
  if (path.startsWith('dmr.')) return ['mmdvm-host', 'dmrgateway']
  if (path.startsWith('ysf.')) return ['mmdvm-host', 'ysfgateway']
  if (path.startsWith('mqtt.')) return ['mosquitto', 'mmdvm-host', 'dmrgateway', 'ysfgateway']
  // Your own M17 reflectors (#740): the list m17-gateway reads.
  if (path === 'hostfiles.own.m17') return ['m17-gateway']
  return []
}

const ORDER = ['mosquitto', 'mmdvm-host', 'dmrgateway', 'ysfgateway', 'mmdvm-display', 'm17-gateway']

/** Whether `doc` runs m17-gateway (`m17::enabled`): M17 on, on an SX1255.
 * A config that doesn't has no list for it, so nothing of M17's restarts.
 * The demo is a stand-in, not the rule: it restarts m17-gateway for any change
 * to `hostfiles.own.m17`, even one of notes or spacing only, which the
 * hotspot writes as the same file and so restarts nothing (docs/ux.md). */
const runsM17 = (doc: Doc): boolean => isTable(doc.m17) && doc.m17.enabled === true && isTable(doc.modem) && doc.modem.kind === 'sx1255'

/** The modes a restart of these services interrupts (`apply/idle.rs`). */
function interrupted(restarts: string[]): string[] {
  const modes = new Set<string>()
  for (const s of restarts) {
    if (s === 'dmrgateway') modes.add('DMR')
    else if (s === 'ysfgateway') modes.add('YSF')
    else if (s === 'm17-gateway') modes.add('M17')
    else if (s !== 'mmdvm-display') ['DMR', 'YSF'].forEach((m) => modes.add(m))
  }
  return [...modes]
}

/** The modes with a call on air in the scenario now. */
function onAir(now: number): string[] {
  return [...new Set(snapshotAt(now).last_heard.filter((c) => c.state === 'start').map((c) => c.mode))]
}

export function demoPreview(candidate: Doc, now: number) {
  const before = flatten(saved, '', new Map())
  const after = flatten(candidate, '', new Map())
  const changes: { path: string; kind: string; old: Value | null; new: Value | null; secret: boolean }[] = []
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const a = before.get(path)
    const b = after.get(path)
    if (JSON.stringify(a) === JSON.stringify(b)) continue
    const secret = SECRET.test(path)
    changes.push({
      path,
      kind: a === undefined ? 'added' : b === undefined ? 'removed' : 'changed',
      old: secret ? null : (a ?? null),
      new: secret ? null : (b ?? null),
      secret,
    })
  }
  const restarts = ORDER.filter((s) => (s !== 'm17-gateway' || runsM17(candidate)) && changes.some((c) => restartsFor(c.path).includes(s)))
  const busy = interrupted(restarts).filter((m) => onAir(now).includes(m))
  return { valid: true, current: 'valid', changes, more: 0, busy, restarts }
}

/** The longest the demo waits for its scenario's call to end. */
export const DEMO_IDLE_BOUND_MS = 60_000

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The DMR ID fix for `doc`, as `dmr_id::proposal` gives it: a 9-digit
 * station ID that doesn't end in 00, one BrandMeister network that can take
 * the suffix, and a config that is then valid. */
export function demoDmrFix(doc: Doc): DmrFix | undefined {
  const old = isTable(doc.station) ? doc.station.dmr_id : undefined
  if (typeof old !== 'number' || old < 100_000_000 || old > 999_999_999 || old % 100 === 0) return undefined
  const nets = isTable(doc.dmr) && Array.isArray(doc.dmr.networks) ? doc.dmr.networks : []
  const takers = nets.flatMap((n, network) => (isTable(n) && /brandmeister/i.test(String(n.address)) && (n.id === undefined || n.id === old) ? [{ n, network }] : []))
  const essid = old % 100
  const [one] = takers
  if (takers.length !== 1 || (one!.n.essid !== undefined && one!.n.essid !== essid)) return undefined
  const fix = { old, station_id: Math.floor(old / 100), essid, network: one!.network, network_name: String(one!.n.name) }
  return demoCheck(withDmrFix(doc, fix)).length === 0 ? fix : undefined
}

/** The answer to a config request, or `undefined` for any other path. */
export async function demoConfigResponse(
  method: string,
  url: URL,
  body: string | undefined,
  now = Date.now,
  signal?: AbortSignal,
): Promise<Response | undefined> {
  const m = method.toUpperCase()
  const path = url.pathname
  if (!path.startsWith('/api/v1/config') || path === '/api/v1/config/status') return undefined
  if (m === 'GET' && path === '/api/v1/config') {
    return new Response(shown(saved), { headers: { 'Content-Type': 'application/toml; charset=utf-8' } })
  }
  if (m === 'GET' && path === '/api/v1/config/schema') return json(schema)
  // The band plan the Radio page pairs frequencies from (#172), as served.
  if (m === 'GET' && path === '/api/v1/config/band-plan') return json(bandPlan)
  if (m !== 'POST' && m !== 'PUT') return undefined
  let doc: Doc
  try {
    doc = restore(parseToml(body ?? ''))
  } catch (err) {
    return json({ valid: false, errors: [{ path: '', kind: 'syntax', message: String(err) }], more: 0 }, 422)
  }
  // A station ID that is a BrandMeister login ID gets the fix proposed, and
  // `?fix=dmr_id` makes it, as the hotspot does (#490, `dmr_id.rs`).
  const fix = demoDmrFix(doc)
  const fixed = !!fix && url.searchParams.get('fix') === 'dmr_id'
  if (fixed) doc = withDmrFix(doc, fix)
  const errors = demoCheck(doc)
  if (errors.length) return json({ valid: false, errors, more: 0, ...(fix && !fixed && { fix }) }, 422)
  if (path === '/api/v1/config/validate') return json({ valid: true, errors: [], warnings: [] })
  if (path === '/api/v1/config/preview') return json(demoPreview(doc, now()))
  if (m === 'PUT' && path === '/api/v1/config') {
    const p = demoPreview(doc, now())
    let waited = false
    if (url.searchParams.get('when') === 'idle') {
      for (let waitedMs = 0; demoPreview(doc, now()).busy.length > 0; waitedMs += 500) {
        if (waitedMs >= DEMO_IDLE_BOUND_MS) {
          return json({ applied: false, error: 'A call is still in progress, so nothing was changed.', busy: p.busy }, 409)
        }
        waited = true
        await sleep(500)
        // The page stopped waiting (or applies now instead): nothing changes.
        if (signal?.aborted) throw new DOMException('The wait was stopped.', 'AbortError')
      }
    }
    saved = doc
    return json({
      applied: true,
      report: { config_changed: p.changes.length > 0, changed: [], restarted: p.restarts, restart_errors: [] },
      ...(url.searchParams.has('when') && { waited }),
    })
  }
  return undefined
}
