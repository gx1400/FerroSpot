// Public demo (decision 21): replace the network transport so the unchanged
// app runs without a FerroSpot server. Only `/api/v1/*` requests and the
// status stream are faked; nothing leaves the browser. Loaded by `main.tsx`
// in `vite build --mode demo` only, so normal builds don't contain it.
import type { ConfigStatus, Health } from '../api.ts'
import { sameCall } from '../events.ts'
import { demoKeepResponse, demoLinksResponse, withDemoLinks } from './links.ts'
import { STREAM_URL, type Call, type Snapshot } from '../feed.ts'
import { DASHBOARD_HISTORY_CALLS } from '../decode.ts'
import { demoGps, demoGpsProbe, demoGpsSettings, GPS_EVERY_MS } from './gps.ts'
import { demoConfigResponse, demoDropSecrets, setDemoM17Config } from './config.ts'
import { demoLogHistory, demoLogsBetween } from './logs.ts'
import { demoModemPorts, demoModemProbe } from './modem.ts'
import { setDemoParrot, withDemoParrot } from './parrot.ts'
import { demoReflectors } from './reflectors.ts'
import { demoDstarList, setDemoDstarVariant } from './dstarLinks.ts'
import { demoRestartResponse, demoRestartWaits } from './restart.ts'
import { m17HourAt, m17SnapshotAt } from './m17.ts'
import { demoM17List, demoM17Request, setDemoM17Variant, withDemoM17Link } from './m17Links.ts'
import { DEMO_ADDRESSES, DEMO_RADIO_ID, hourAt, snapshotAt, waitsAt } from './scenario.ts'
import { demoSystem } from './system.ts'
import { demoHttps, demoHttpsState, type DemoHttpsState } from './https.ts'
import { decodeSetupDraft, type SetupDraft } from '../setup/api.ts'
import { PASSWORD_PATH, ruleBreak, type RuleBreak } from '../auth/password.ts'
import './demo.css'

/** The setup's draft (`setupDraftPath` in setup/api.ts). */
const SETUP_DRAFT = '/api/v1/setup/draft'

/** Present in the demo bundle only; CI checks normal builds don't contain it. */
export const DEMO_MARKER = 'ferrospot-demo-build'

const REPO_URL = 'https://github.com/gx1400/FerroSpot'
const TICK_MS = 1000
/** The server's heartbeat interval (`HEARTBEAT_INTERVAL` in app.rs, #187). */
export const HEARTBEAT_MS = 5000

/** Hidden demo control (#187): with `?demo-stall` in the URL, the simulated
 * hotspot stops sending anything a few seconds after the page loads, as a
 * hung server would, so the Live pill's Stale and Offline states can be
 * seen. Set by `installDemo`; `Infinity` means never. */
export const STALL_AFTER_MS = 4000
let stallAt = Infinity

/** Stall the demo stream at `at` (ms since the epoch), or never. */
export function setDemoStall(at: number): void {
  stallAt = at
}

/** Sign-in in the demo (#10): signed in from the start. `?demo-viewer`
 * opens as an anonymous viewer (decision 53), `?demo-login` on the sign-in
 * page with the anonymous view off, and `?demo-setup` on the first-run admin
 * page; any user name, password and setup code work there. */
export type DemoAuth = 'signed-in' | 'signed-out' | 'setup'
let demoAuth: DemoAuth = 'signed-in'
/** `[auth] anonymous_view`: on, as on a new hotspot; Settings → Security
 * changes it. */
let demoAnonymous = true

export function setDemoAuth(state: DemoAuth, anonymousView = true): void {
  demoAuth = state
  demoAnonymous = anonymousView
}

/** The demo account's dashboard layout (#296) and the station default an
 * admin sets (#426 part B6), kept in this tab only. */
let demoLayout: unknown = null
let demoDefaultLayout: unknown = null

export function resetDemoLayout(): void {
  demoLayout = null
  demoDefaultLayout = null
  demoLayoutFile = null
  demoEnforced = false
}

/** `?demo-layout-file` (#426 part B6b): the config names a default layout
 * file, `[dashboard] default_layout`; `=damaged` for one that isn't used. */
let demoLayoutFile: 'ok' | 'damaged' | null = null
const DEMO_LAYOUT_PATH = '/config/layout.json'

/** `?demo-enforced` (#426 part B6c): `[dashboard] disable_user_layouts`. */
let demoEnforced = false

export function setDemoEnforced(on: boolean): void {
  demoEnforced = on
}

export function setDemoLayoutFile(value: string | null): void {
  demoLayoutFile = value === null ? null : value === 'damaged' ? 'damaged' : 'ok'
}

/** Where the demo's default comes from, as `layout.rs` says it. */
function demoLayoutSource() {
  const source = demoDefaultLayout ? 'here' : demoLayoutFile === 'ok' ? 'file' : 'built_in'
  return { source, path: demoLayoutFile && DEMO_LAYOUT_PATH, problem: demoLayoutFile === 'damaged' ? 'damaged' : null }
}

/** `/api/v1/health`, with the row for a damaged layout file. */
function demoHealth(): Health {
  if (demoLayoutFile !== 'damaged') return health
  return { ...health, default_layout: { problem: 'damaged', ...(demoAuth === 'signed-in' && { path: DEMO_LAYOUT_PATH }) } }
}

/** The first-run setup's progress (#127), kept in this tab only. */
let demoSetupDraft: unknown = null

export function resetDemoSetupDraft(): void {
  demoSetupDraft = null
}

/** The server's words for a new password it refuses (`check_new_password`). */
const RULE_REPLY: Record<RuleBreak, string> = {
  short: 'The password must be at least 12 characters long.',
  long: 'The password must be at most 256 bytes long.',
  control: 'The password must not contain control characters.',
}

/** Settings → Account (#701): the new password is checked as the hotspot
 * checks it, then taken; nothing is stored, since any password signs in to
 * the demo, and this tab stays signed in. */
function demoPasswordChange(body: string | undefined): Response {
  if (demoAuth !== 'signed-in') return json({ error: 'Sign in first.' }, 401)
  let next: unknown
  try {
    next = (JSON.parse(body ?? '') as { new_password?: unknown }).new_password
  } catch {
    // Not JSON: refused below.
  }
  if (typeof next !== 'string') return json({ error: 'Send the current and the new password.' }, 400)
  const broken = ruleBreak(next)
  return broken ? json({ error: RULE_REPLY[broken] }, 422) : new Response(null, { status: 204 })
}

function demoSession(): Response {
  if (demoAuth === 'signed-in') {
    return json({
      authenticated: true,
      user: { username: 'demo', role: 'admin' },
      csrf_token: 'demo',
    })
  }
  const setup = demoAuth === 'setup'
  return json({ authenticated: false, setup_required: setup, anonymous_view: demoAnonymous && !setup })
}

/** Which hotspot the demo simulates: the default MMDVM duplex hat, or with
 * `?demo-m17` an M17 hotspot (#275) where m17-gateway drives an SPI radio. */
export type DemoHotspot = 'mmdvm' | 'm17'
let demoHotspot: DemoHotspot = 'mmdvm'

/** The restart waits the demo shows. The scenario's wait is MMDVM-Host
 * waiting for a DMR call, so the M17 hotspot, with no DMR and MMDVM-Host
 * off, has none. */
function demoWaitsAt(now: number): ReturnType<typeof waitsAt> {
  return [...(demoHotspot === 'm17' ? [] : waitsAt(now)), ...demoRestartWaits(now)]
}

/** The restart route (#126, restart.ts), signed in only. */
export const demoRestart = (method: string, url: URL, now: number) =>
  demoRestartResponse(method, url, now, demoAuth === 'signed-in')

export function setDemoHotspot(hotspot: DemoHotspot): void {
  demoHotspot = hotspot
}

/** First start (#109): `?demo-fresh` opens as a hotspot without a config
 * file, so the dashboard's first-start card shows. */
let demoFresh = false

export function setDemoFresh(on: boolean): void {
  demoFresh = on
}

/** `?demo-off=YSF` (or `YSF,DMR`): those modes are off in the config, so the
 * Networks page and card show them in their *Off:* row (#415). */
let demoOff: readonly string[] = []

export function setDemoOff(modes: readonly string[]): void {
  demoOff = modes
}

/** `?demo-https=degraded` (or off, starting, selfsigned, error): the HTTPS
 * state Settings → Security shows (#100); on with own files otherwise. */
let demoHttpsAt: DemoHttpsState = 'on'

export function setDemoHttps(state: DemoHttpsState): void {
  demoHttpsAt = state
}

/** `?demo-addresses=one` (or none, unknown): the host's addresses (#972);
 * both demo interfaces otherwise. */
let demoAddresses: string | null = null

export function setDemoAddresses(variant: string | null): void {
  demoAddresses = variant
}

function withDemoAddresses(s: Snapshot): Snapshot {
  const { addresses: _addresses, ...rest } = s
  if (demoAddresses === 'unknown') return rest
  const addresses = demoAddresses === 'none' ? [] : DEMO_ADDRESSES.slice(0, demoAddresses === 'one' ? 1 : undefined)
  return { ...rest, addresses }
}

function withDemoOff(s: Snapshot): Snapshot {
  if (demoOff.length === 0 || !s.modes) return s
  const modes = { ...s.modes }
  for (const m of demoOff) if (modes[m]) modes[m] = { ...modes[m], enabled: false }
  return { ...s, modes }
}

/** The status as the hotspot tells it: without device paths and master
 * addresses for a viewer, as the server does (`auth/viewer.rs`), and
 * without the config's station facts on first start. */
export function demoSnapshot(now: number): Snapshot {
  const scripted = withDemoAddresses(
    withDemoOff(
      demoHotspot === 'm17'
        ? withDemoM17Link(m17SnapshotAt(now), now)
        : withDemoParrot(withDemoLinks(snapshotAt(now), now), now),
    ),
  )
  const { station: _station, ...unconfigured } = scripted
  const s: Snapshot = demoFresh ? unconfigured : scripted
  if (demoAuth === 'signed-in') return s
  // A demo viewer isn't at the hotspot's own screen (decision 145).
  const { addresses: _addresses, ...out } = s
  if (s.modem) {
    const { port: _port, address: _address, ...modem } = s.modem
    out.modem = modem
  }
  if (s.station) {
    const { modem_port: _modemPort, dmr, ...station } = s.station
    out.station = {
      ...station,
      ...(dmr && { dmr: { ...dmr, networks: dmr.networks.map(({ address: _a, port: _p, ...n }) => n) } }),
    }
  }
  return out
}

const health: Health = { status: 'ok', version: 'demo' }
const configStatus: ConfigStatus = { present: true, valid: true }
const noConfig: ConfigStatus = { present: false, valid: false }
/** The config status, from REST or the stream: none with `?demo-fresh`. */
const demoConfig = (): ConfigStatus => (demoFresh ? noConfig : configStatus)

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** The demo's build (#259): the pins of this checkout, as an image would say. */
const DEMO_COMMIT = '97ac45e6b2a1f0c3d4e5f60718293a4b5c6d7e8f'
/** A `main` build's version, as `git describe` makes it (#420). */
const DEMO_VERSION = '0.1.0-dev.42+g97ac45e'
export const demoAbout = {
  version: DEMO_VERSION,
  revision: DEMO_COMMIT,
  channel: 'dev',
  build: {
    version: DEMO_VERSION,
    channel: 'dev',
    commit: DEMO_COMMIT,
    ref: 'main',
    built: '2026-12-19T18:00:00Z',
    image_tag: 'main',
    arch: 'arm64',
    upstream: [
      ['MMDVM-Host', 'MMDVMHost', '84afb18238186f0e2091f9e4556d020ec5e8fadd'],
      ['DMRGateway', 'DMRGateway', '45135141068e2f3581806c5c1600237841daa93e'],
      ['YSFGateway', 'YSFClients', '27c62771328af0283a54346c113bfee9936944a4'],
      ['MMDVM-Display', 'MMDVM-Display', '478ba9110fbdf4b8dd2598de4b4a0b5c6e61e9f2'],
    ].map(([name, repo, commit]) => ({ name, repo: `https://github.com/g4klx/${repo}`, commit })),
  },
  updates: { check_daily: false, url: 'https://api.github.com/repos/gx1400/FerroSpot' },
}

/** The update check finds the demo's build current; the demo asks no one. */
export function demoCheck(now: number) {
  return {
    checked_at: Math.floor(now / 1000),
    automatic: false,
    status: 'up_to_date',
    branch: { name: 'main', commit: DEMO_COMMIT, newer: false, url: `${REPO_URL}/commit/${DEMO_COMMIT}` },
  }
}

/** Every service up for a day (the demo has no supervisor to read), and no
 * display fitted, as on most hotspots (#217). */
const demoServices = {
  services: [
    ...['mosquitto', 'mmdvm-host', 'dmrgateway', 'ysfgateway'].map((name) => ({
      name,
      state: 'running',
      for_secs: 86_400,
    })),
    { name: 'mmdvm-display', state: 'off' },
    { name: 'm17-gateway', state: 'off' },
  ],
}

/** An M17 hotspot (decision 51): the broker and m17-gateway run;
 * MMDVM-Host, the DMR and YSF gateways and the display are off. */
const m17Services = {
  services: [
    { name: 'mosquitto', state: 'running', for_secs: 86_400 },
    ...['mmdvm-host', 'dmrgateway', 'ysfgateway', 'mmdvm-display'].map((name) => ({ name, state: 'off' })),
    { name: 'm17-gateway', state: 'running', for_secs: 86_400 },
  ],
}

/** The hotspot's services (`demoServices`, or `m17Services` with
 * `?demo-m17`) as the stream's `services.run` sends it (`services_now` in
 * `stream.rs`): `since` in Unix seconds, rounded down to 10 s; `null` when
 * unknown. */
export const demoRun = (now: number) =>
  (demoHotspot === 'm17' ? m17Services : demoServices).services.map((s) => ({
    name: s.name,
    state: s.state,
    since: 'for_secs' in s ? Math.floor((Math.floor(now / 1000) - s.for_secs) / 10) * 10 : null,
  }))

/** The demo API: the read endpoints the UI uses, and harmless writes. */
export function demoResponse(method: string, path: string, now = Date.now(), body?: string): Response {
  const m = method.toUpperCase()
  if (m === 'GET') {
    switch (path) {
      case '/api/v1/health':
        return json(demoHealth())
      case '/api/v1/config/status':
        return json(demoConfig())
      case '/api/v1/status':
        return json(demoSnapshot(now))
      case '/api/v1/services':
        return json({ ...(demoHotspot === 'm17' ? m17Services : demoServices), waiting: demoWaitsAt(now) })
      case '/api/v1/auth/session':
        return demoSession()
      case '/api/v1/about':
        return json(demoAuth === 'signed-in' ? demoAbout : { ...demoAbout, updates: undefined })
      case '/api/v1/auth/settings':
        return json({ anonymous_view: demoAnonymous })
      case '/api/v1/https':
        return demoAuth === 'signed-in' ? json(demoHttps(demoHttpsAt, now)) : json({ error: 'Sign in first.' }, 401)
      case '/api/v1/me/layout':
        return demoAuth === 'signed-in' ? json(demoLayout) : json({ error: 'Sign in first.' }, 401)
      case '/api/v1/layout/default':
        return json(demoDefaultLayout ?? (demoLayoutFile === 'ok' ? { version: 2 } : null))
      case '/api/v1/layout/policy':
        return json({ user_layouts_disabled: demoEnforced })
      case '/api/v1/layout/default/source':
        return demoAuth === 'signed-in' ? json(demoLayoutSource()) : json({ error: 'Sign in first.' }, 401)
      case '/api/v1/gps':
        return json(demoGps(now, demoAuth !== 'signed-in'))
      case '/api/v1/gps/settings':
        return json(demoGpsSettings)
      case '/api/v1/hostfiles/ysf-reflectors':
        return json(demoReflectors(now))
      case '/api/v1/hostfiles/dstar-reflectors':
        // Signed in only, as on a hotspot (`auth/policy.rs`); the M17 hotspot
        // has D-Star off and no list.
        if (demoAuth !== 'signed-in') return json({ error: 'Sign in first.' }, 401)
        return json(demoHotspot === 'm17' ? { state: 'missing', generated_at: null, modified: null, entries: [] } : demoDstarList(now))
      case '/api/v1/hostfiles/m17-reflectors':
        // Signed in only, as on a hotspot; only the M17 hotspot has M17 on.
        if (demoAuth !== 'signed-in') return json({ error: 'Sign in first.' }, 401)
        return json(demoHotspot === 'm17' ? demoM17List(now) : { state: 'missing', generated_at: null, modified: null, entries: [] })
      case '/api/v1/system':
        return demoAuth === 'signed-in' ? json(demoSystem(now)) : json({ error: 'Sign in first.' }, 401)
      case '/api/v1/modem/ports':
        return demoAuth === 'signed-in' ? json(demoModemPorts) : json({ error: 'Sign in first.' }, 401)
      case SETUP_DRAFT:
        return demoAuth === 'signed-in' ? json(demoSetupDraft) : json({ error: 'Sign in first.' }, 401)
    }
  }
  if ((m === 'PUT' || m === 'DELETE') && path === SETUP_DRAFT) {
    if (demoAuth !== 'signed-in') return json({ error: 'Sign in first.' }, 401)
    if (m === 'DELETE') {
      demoSetupDraft = null
      return new Response(null, { status: 204 })
    }
    let sent: unknown
    try {
      sent = JSON.parse(body ?? '')
    } catch {
      return json({ error: 'Not a setup draft.' }, 400)
    }
    // Checked and stored as the hotspot does (setup_draft.rs): what isn't a
    // draft is refused with 422, and the passwords are taken out.
    let draft: SetupDraft | null
    try {
      draft = decodeSetupDraft(sent)
    } catch (err) {
      return json({ error: `Not a setup draft: ${(err as Error).message}.` }, 422)
    }
    if (!draft) return json({ error: 'Not a setup draft.' }, 422)
    demoSetupDraft = { ...draft, config: demoDropSecrets(draft.config) }
    return new Response(null, { status: 204 })
  }
  if (m === 'PUT' && (path === '/api/v1/me/layout' || path === '/api/v1/layout/default') && demoAuth === 'signed-in') {
    let doc: unknown
    try {
      doc = JSON.parse(body ?? '')
    } catch {
      return json({ error: 'Not a layout.' }, 400)
    }
    if (path === '/api/v1/me/layout' && demoEnforced) return json({ error: "This hotspot's layout is set by its owner.", code: 'user_layouts_disabled' }, 403)
    if (path === '/api/v1/me/layout') demoLayout = doc
    else demoDefaultLayout = doc
    return new Response(null, { status: 204 })
  }
  if (m === 'DELETE' && path === '/api/v1/layout/default' && demoAuth === 'signed-in') {
    demoDefaultLayout = null
    return new Response(null, { status: 204 })
  }
  if (m === 'PUT' && path === '/api/v1/auth/settings') {
    // Kept in this tab only, like everything in the demo.
    try {
      demoAnonymous = (JSON.parse(body ?? '') as { anonymous_view?: unknown }).anonymous_view === true
    } catch {
      return json({ applied: false, error: 'Send {"anonymous_view": true} or false.' }, 422)
    }
    return json({ applied: true })
  }
  if (m === 'POST' && path === '/api/v1/about/check-update') {
    return json(demoCheck(now))
  }
  if (m === 'POST' && (path === '/api/v1/auth/login' || path === '/api/v1/auth/setup')) {
    demoAuth = 'signed-in'
    return demoSession()
  }
  if (m === 'POST' && path === PASSWORD_PATH) return demoPasswordChange(body)
  if (m === 'POST' && path === '/api/v1/auth/logout') {
    demoAuth = 'signed-out'
    return new Response(null, { status: 204 })
  }
  if (m === 'POST' && path === '/api/v1/gps/test') {
    return json(demoGpsProbe)
  }
  if (m === 'POST' && path === '/api/v1/modem/probe') {
    if (demoAuth !== 'signed-in') return json({ error: 'Sign in first.' }, 401)
    const { status, reply } = demoModemProbe(body)
    return json(reply, status)
  }
  if (m === 'PUT' && path === '/api/v1/gps/settings') {
    return json({ error: 'This is a demo: nothing is saved.' }, 403)
  }
  if (m === 'POST' && path === '/api/v1/config/validate') {
    return json({ valid: true, errors: [] })
  }
  if (m === 'PUT' && path === '/api/v1/config') {
    return json({ error: 'This is a demo: nothing is saved.' }, 403)
  }
  // Link control (#241), as on a hotspot: the list is open to viewers while
  // the anonymous view is on (#509, decision 98), a change needs a session.
  if (path.startsWith('/api/v1/links')) {
    const viewer = demoAuth === 'signed-out' && demoAnonymous && m === 'GET'
    if (demoAuth !== 'signed-in' && !viewer) return json({ error: 'Sign in first.' }, 401)
    const links = demoLinksResponse(m, path, now, body, demoHotspot)
    if (links) return links
  }
  return json({ error: 'Not available in the demo' }, 404)
}

/** The M17 hotspot's `POST /api/v1/links/m17` (#704), which a hotspot may
 * hold while M17 is busy: checked first, so a bad request is refused at
 * once; a valid change is held, then saved (`waited: true`), or refused as
 * busy when the call outlasts the hold. Rejects when the page stops
 * waiting, and nothing is changed. `undefined` for any other request, which
 * is answered as usual. */
export async function demoHold(
  method: string,
  path: string,
  body?: string,
  signal?: AbortSignal,
  now: () => number = Date.now,
  sleep?: (ms: number) => Promise<unknown>,
): Promise<Response | undefined> {
  // YSF's *Keep after restart* (#610) takes a moment too, as an apply does.
  if (demoHotspot === 'mmdvm' && demoAuth === 'signed-in') {
    const kept = await demoKeepResponse(method.toUpperCase(), path, now(), body)
    if (kept) return kept
  }
  const held = demoHotspot === 'm17' && demoAuth === 'signed-in' && method.toUpperCase() === 'POST' && path === '/api/v1/links/m17'
  return held ? demoM17Request(body, now, signal, sleep) : undefined
}

/** One typed stream event (decision 44). */
export interface DemoEvent {
  name: string
  data: unknown
}

const modemPart = (s: Snapshot) => ({
  mode: s.mode ?? null,
  modem_open: s.modem_open ?? null,
  modem_problem: s.modem_problem ?? null,
  modem: s.modem ?? null,
  radio: s.radio ?? null,
  modes: s.modes ?? null,
  station: s.station ?? null,
  id_holdoff: s.id_holdoff ?? null,
  id_cut: s.id_cut ?? null,
})

const linkPart = (s: Snapshot) => ({
  ysf_link: s.ysf_link ?? null,
  dmr_networks: s.dmr_networks ?? null,
  ysf_gateway: s.ysf_gateway ?? null,
  m17_gateway: s.m17_gateway ?? null,
  dstar_links: s.dstar_links ?? null,
})

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** The events the server would send between two snapshots (`Hub::changed`
 * in `stream.rs`): each new or changed call oldest first, then `modem`,
 * `link` and `health` when their fields changed. */
export function demoEvents(prev: Snapshot, next: Snapshot): DemoEvent[] {
  const out: DemoEvent[] = []
  for (const call of [...next.last_heard].reverse()) {
    const old = prev.last_heard.find((c) => sameCall(c, call))
    if (old && same(old, call)) continue
    let action: string
    if (!old) action = call.state === 'start' ? 'start' : 'end'
    else action = old.state === 'start' && call.state !== 'start' ? 'end' : 'update'
    out.push({ name: 'call', data: { action, call, radio_id: DEMO_RADIO_ID } })
  }
  if (!same(modemPart(prev), modemPart(next))) out.push({ name: 'modem', data: modemPart(next) })
  if (!same(linkPart(prev), linkPart(next))) out.push({ name: 'link', data: linkPart(next) })
  if (prev.connected !== next.connected) {
    out.push({ name: 'health', data: { ...demoHealth(), broker_connected: next.connected } })
  }
  return out
}

/** The server's minute counters for `calls` (`Minute` in
 * `crates/ferrospot/src/stream/history.rs`), oldest first: calls started per
 * minute (Unix seconds) and mode. */
export function demoMinutes(calls: readonly Call[]): { t: number; calls: number; modes: Record<string, number> }[] {
  const out = new Map<number, { t: number; calls: number; modes: Record<string, number> }>()
  for (const c of calls) {
    const t = Math.floor(Date.parse(c.started) / 60_000) * 60
    const m = out.get(t) ?? { t, calls: 0, modes: {} }
    m.calls++
    m.modes[c.mode] = (m.modes[c.mode] ?? 0) + 1
    out.set(t, m)
  }
  return [...out.values()].sort((a, b) => a.t - b.t)
}

/** The stream's first event: the status, the history it has (the demo's
 * calls: its latest few, or with the `history` topic the whole hour, as the
 * server's) and the REST status a page would otherwise fetch. A viewer's has
 * no `config`, as the server's (`auth/viewer.rs`, decision 53); with
 * `?demo-fresh` it is the no-config status, so the first-start card shows
 * (#109). */
export function demoStreamSnapshot(status: Snapshot, logsAt?: number, now = Date.now(), whole = false): unknown {
  const hour = demoHotspot === 'm17' ? m17HourAt : hourAt
  const calls = whole ? hour(now) : status.last_heard.slice(0, DASHBOARD_HISTORY_CALLS)
  return {
    status,
    history: { calls, minutes: demoMinutes(hour(now)), samples: [], radio_id: DEMO_RADIO_ID },
    health: { ...demoHealth(), broker_connected: status.connected },
    ...(demoAuth === 'signed-in' && { config: demoConfig() }),
    // The run state and the restarts waiting for a call (#179).
    services: { run: demoRun(now), waiting: demoWaitsAt(now) },
    gps: demoGps(Date.now(), demoAuth !== 'signed-in'),
    // With `?topics=log` (#28): every line kept, as the server's `logs`.
    ...(logsAt !== undefined && { logs: demoLogHistory(logsAt) }),
  }
}

/** Whether a stream URL asks for `topic`. */
const wantsTopic = (url: string, topic: string): boolean =>
  (new URL(url, 'http://demo').searchParams.get('topics') ?? '').split(',').some((t) => t.trim() === topic)
/** Whether a stream URL asks for the `log` topic. */
export const wantsLogs = (url: string): boolean => wantsTopic(url, 'log')
/** Whether a stream URL asks for the whole `history` (#234). */
export const wantsHistory = (url: string): boolean => wantsTopic(url, 'history')

/** EventSource for the typed stream: a `snapshot`, then each second the
 * events for what changed, with ids, and a `heartbeat` every 5 s. With the
 * `log` topic, the snapshot has the log and new lines come as `log` events
 * without ids (#28). A viewer asking for it gets an error, as the server's
 * 401 (decision 53). */
export class DemoEventSource extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSED = 2
  readonly url: string
  readonly withCredentials = false
  readyState = 0
  onopen: ((ev: Event) => void) | null = null
  onmessage: ((ev: MessageEvent) => void) | null = null
  onerror: ((ev: Event) => void) | null = null
  private timer: ReturnType<typeof setInterval> | undefined
  private beat: ReturnType<typeof setInterval> | undefined
  private gps: ReturnType<typeof setInterval> | undefined
  private last: Snapshot | undefined
  private lastWaits = '[]'
  private seq = 0
  /** With the `log` topic: the time up to which lines were sent. */
  private logsSent: number | undefined
  lastEventId = ''

  constructor(url: string | URL) {
    super()
    this.url = String(url)
    const logs = wantsLogs(this.url)
    setTimeout(() => {
      if (this.readyState === 2) return
      if (logs && demoAuth !== 'signed-in') {
        this.readyState = 2
        this.dispatch(new Event('error'))
        return
      }
      if (logs) this.logsSent = Date.now()
      this.readyState = 1
      this.dispatch(new Event('open'))
      this.tick()
      this.timer = setInterval(() => this.tick(), TICK_MS)
      this.beat = setInterval(() => this.heartbeat(), HEARTBEAT_MS)
      // The GPS as the server coalesces it: one `gps` event per 5 s.
      this.gps = setInterval(() => {
        if (Date.now() < stallAt) this.send('gps', demoGps(Date.now(), demoAuth !== 'signed-in'))
      }, GPS_EVERY_MS)
    }, 150)
  }

  private dispatch(ev: Event) {
    this.dispatchEvent(ev)
    if (ev.type === 'open') this.onopen?.(ev)
    if (ev.type === 'error') this.onerror?.(ev)
  }

  private heartbeat() {
    if (Date.now() >= stallAt) return
    const data = JSON.stringify({
      interval_ms: HEARTBEAT_MS,
      server_ms: Date.now(),
      version: health.version,
    })
    this.dispatch(new MessageEvent('heartbeat', { data }))
  }

  private send(name: string, data: unknown) {
    this.lastEventId = `demo-${++this.seq}`
    this.dispatch(
      new MessageEvent(name, { data: JSON.stringify(data), lastEventId: this.lastEventId }),
    )
  }

  private tick() {
    if (Date.now() >= stallAt) return
    const now = Date.now()
    const next = demoSnapshot(now)
    const prev = this.last
    this.last = next
    const waits = JSON.stringify(demoWaitsAt(now))
    const waitsChanged = waits !== this.lastWaits
    this.lastWaits = waits
    if (!prev) {
      this.send('snapshot', demoStreamSnapshot(next, this.logsSent, now, wantsHistory(this.url)))
      return
    }
    // The server only sends what changed; so does the demo.
    for (const ev of demoEvents(prev, next)) this.send(ev.name, ev.data)
    if (waitsChanged) this.send('service', { run: demoRun(now), waiting: JSON.parse(waits) as unknown })
    if (this.logsSent !== undefined) {
      for (const line of demoLogsBetween(this.logsSent, now)) {
        this.dispatch(new MessageEvent('log', { data: JSON.stringify(line) }))
      }
      this.logsSent = now
    }
  }

  close() {
    this.readyState = 2
    clearInterval(this.timer)
    clearInterval(this.beat)
    clearInterval(this.gps)
  }
}

/** Set once the notice is dismissed: `sessionStorage`, so this tab only. */
export const DEMO_NOTICE_KEY = 'ferrospot.demo.notice-dismissed'

/** Storage can throw (disabled, private mode): the notice then just shows
 * again on the next load. */
function noticeDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(DEMO_NOTICE_KEY) !== null
  } catch {
    return false
  }
}

/** The demo's one notice (#130): a one-line banner that can be dismissed
 * for this tab. Dismissed, the `aside` stays in the page, hidden, so the
 * build keeps its marker (decision 21); the tab title keeps "(demo)". */
function showBanner() {
  // A labelled landmark, so it isn't content outside every landmark (axe
  // `region`), and screen-reader users can find or skip it like the rest.
  const bar = document.createElement('aside')
  bar.id = DEMO_MARKER
  bar.className = 'demo-banner'
  bar.setAttribute('aria-label', 'Demo')
  const link = document.createElement('a')
  link.href = REPO_URL
  link.textContent = 'FerroSpot on GitHub'
  const text = document.createElement('p')
  text.append('Demo: simulated data, nothing is saved. ', link)
  const dismiss = document.createElement('button')
  dismiss.type = 'button'
  dismiss.className = 'demo-dismiss'
  dismiss.setAttribute('aria-label', 'Dismiss demo notice')
  dismiss.textContent = '×'
  dismiss.addEventListener('click', () => {
    bar.hidden = true
    try {
      window.sessionStorage.setItem(DEMO_NOTICE_KEY, '1')
    } catch {
      // Not remembered.
    }
    // The button is gone: focus goes to the page, not to the body.
    document.querySelector('main')?.focus()
  })
  bar.append(text, dismiss)
  bar.hidden = noticeDismissed()
  document.body.prepend(bar)
}

export function installDemo() {
  const params = new URLSearchParams(window.location.search)
  if (params.has('demo-stall')) setDemoStall(Date.now() + STALL_AFTER_MS)
  if (params.has('demo-viewer')) setDemoAuth('signed-out')
  if (params.has('demo-login')) setDemoAuth('signed-out', false)
  if (params.has('demo-setup')) setDemoAuth('setup')
  if (params.has('demo-m17')) {
    setDemoHotspot('m17')
    setDemoM17Variant(params.get('demo-m17'))
    setDemoM17Config(params.get('demo-m17') === 'old-config')
  }
  if (params.has('demo-dstar')) setDemoDstarVariant(params.get('demo-dstar'))
  if (params.has('demo-fresh')) setDemoFresh(true)
  if (params.has('demo-addresses')) setDemoAddresses(params.get('demo-addresses'))
  if (params.has('demo-parrot')) setDemoParrot(params.get('demo-parrot'))
  if (params.has('demo-layout-file')) setDemoLayoutFile(params.get('demo-layout-file'))
  if (params.has('demo-enforced')) setDemoEnforced(true)
  if (params.has('demo-off')) setDemoOff((params.get('demo-off') ?? '').split(',').filter(Boolean))
  if (params.has('demo-https')) setDemoHttps(demoHttpsState(params.get('demo-https')))
  const realFetch = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : null
    const url = new URL(req ? req.url : String(input), window.location.href)
    if (url.origin === window.location.origin && url.pathname.startsWith('/api/')) {
      const method = init?.method ?? req?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : undefined
      // The settings pages' config API (#40) lives in its own module.
      const signal = init?.signal ?? undefined
      return demoConfigResponse(method, url, body, Date.now, signal).then(
        async (r) =>
          r ?? demoRestart(method, url, Date.now()) ?? (await demoHold(method, url.pathname, body, signal)) ?? demoResponse(method, url.pathname, Date.now(), body),
      )
    }
    return realFetch(input, init)
  }

  const RealEventSource = window.EventSource
  window.EventSource = new Proxy(RealEventSource, {
    construct(target, args: [string | URL, EventSourceInit?]) {
      const url = new URL(String(args[0]), window.location.href)
      if (url.origin === window.location.origin && url.pathname === STREAM_URL) {
        return new DemoEventSource(url) as unknown as EventSource
      }
      return new target(...args)
    },
  })

  // The app shell sets the title on every navigation (App.tsx), after this
  // runs, so mark it again whenever it changes.
  markTitle()
  new MutationObserver(markTitle).observe(document.head, {
    subtree: true,
    childList: true,
    characterData: true,
  })
  showBanner()
}

const TITLE_SUFFIX = ' (demo)'

/** Ends the tab title with "(demo)", once. */
export function markTitle(): void {
  if (!document.title.endsWith(TITLE_SUFFIX)) {
    document.title = `${document.title}${TITLE_SUFFIX}`
  }
}
