// Public demo (decision 21): replace the network transport so the unchanged
// app runs without a FerroSpot server. Only `/api/v1/*` requests and the
// status stream are faked; nothing leaves the browser. Loaded by `main.tsx`
// in `vite build --mode demo` only, so normal builds don't contain it.
import type { ConfigStatus, Health } from '../api.ts'
import { sameCall } from '../events.ts'
import { STREAM_URL, type Snapshot } from '../feed.ts'
import { snapshotAt } from './scenario.ts'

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

/** Sign-in in the demo (#10): signed in from the start. `?demo-login` opens
 * on the sign-in page and `?demo-setup` on the first-run admin page; any
 * user name, password and setup code work there. */
export type DemoAuth = 'signed-in' | 'signed-out' | 'setup'
let demoAuth: DemoAuth = 'signed-in'

export function setDemoAuth(state: DemoAuth): void {
  demoAuth = state
}

function demoSession(): Response {
  if (demoAuth === 'signed-in') {
    return json({
      authenticated: true,
      user: { username: 'demo', role: 'admin' },
      csrf_token: 'demo',
    })
  }
  return json({ authenticated: false, setup_required: demoAuth === 'setup' })
}

const health: Health = { status: 'ok', version: 'demo' }
const configStatus: ConfigStatus = { present: true, valid: true }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Every service up for a day (the demo has no supervisor to read). */
const demoServices = {
  services: ['mosquitto', 'mmdvm-host', 'dmrgateway', 'ysfgateway'].map((name) => ({
    name,
    state: 'running',
    for_secs: 86_400,
  })),
}

/** The demo API: the read endpoints the UI uses, and harmless writes. */
export function demoResponse(method: string, path: string, now = Date.now()): Response {
  const m = method.toUpperCase()
  if (m === 'GET') {
    switch (path) {
      case '/api/v1/health':
        return json(health)
      case '/api/v1/config/status':
        return json(configStatus)
      case '/api/v1/status':
        return json(snapshotAt(now))
      case '/api/v1/services':
        return json(demoServices)
      case '/api/v1/auth/session':
        return demoSession()
    }
  }
  if (m === 'POST' && (path === '/api/v1/auth/login' || path === '/api/v1/auth/setup')) {
    demoAuth = 'signed-in'
    return demoSession()
  }
  if (m === 'POST' && path === '/api/v1/auth/logout') {
    demoAuth = 'signed-out'
    return new Response(null, { status: 204 })
  }
  if (m === 'POST' && path === '/api/v1/config/validate') {
    return json({ valid: true, errors: [] })
  }
  if (m === 'PUT' && path === '/api/v1/config') {
    return json({ error: 'This is a demo: nothing is saved.' }, 403)
  }
  return json({ error: 'Not available in the demo' }, 404)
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
})

const linkPart = (s: Snapshot) => ({
  ysf_link: s.ysf_link ?? null,
  dmr_networks: s.dmr_networks ?? null,
  ysf_gateway: s.ysf_gateway ?? null,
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
    out.push({ name: 'call', data: { action, call } })
  }
  if (!same(modemPart(prev), modemPart(next))) out.push({ name: 'modem', data: modemPart(next) })
  if (!same(linkPart(prev), linkPart(next))) out.push({ name: 'link', data: linkPart(next) })
  if (prev.connected !== next.connected) {
    out.push({ name: 'health', data: { ...health, broker_connected: next.connected } })
  }
  return out
}

/** The stream's first event: the status, the history it has (the demo's
 * calls) and the REST status a page would otherwise fetch. */
export function demoSnapshot(status: Snapshot): unknown {
  return {
    status,
    history: { calls: status.last_heard, minutes: [], samples: [] },
    health: { ...health, broker_connected: status.connected },
    config: configStatus,
    services: null,
  }
}

/** EventSource for the typed stream: a `snapshot`, then each second the
 * events for what changed, with ids, and a `heartbeat` every 5 s. */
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
  private last: Snapshot | undefined
  private seq = 0
  lastEventId = ''

  constructor(url: string | URL) {
    super()
    this.url = String(url)
    setTimeout(() => {
      if (this.readyState === 2) return
      this.readyState = 1
      this.dispatch(new Event('open'))
      this.tick()
      this.timer = setInterval(() => this.tick(), TICK_MS)
      this.beat = setInterval(() => this.heartbeat(), HEARTBEAT_MS)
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
    const next = snapshotAt(Date.now())
    const prev = this.last
    this.last = next
    if (!prev) {
      this.send('snapshot', demoSnapshot(next))
      return
    }
    // The server only sends what changed; so does the demo.
    for (const ev of demoEvents(prev, next)) this.send(ev.name, ev.data)
  }

  close() {
    this.readyState = 2
    clearInterval(this.timer)
    clearInterval(this.beat)
  }
}

function showBanner() {
  const bar = document.createElement('div')
  bar.id = DEMO_MARKER
  bar.setAttribute('role', 'note')
  Object.assign(bar.style, {
    padding: '0.5rem 1rem',
    textAlign: 'center',
    background: 'var(--warn-bg)',
    color: 'var(--warn-fg)',
    borderBottom: '1px solid var(--border)',
    fontSize: '0.9rem',
  })
  const link = document.createElement('a')
  link.href = REPO_URL
  link.textContent = 'FerroSpot on GitHub'
  link.style.color = 'inherit'
  bar.append('Demo with simulated data: no radio, no server, nothing is saved. ', link)
  document.body.prepend(bar)
}

export function installDemo() {
  const params = new URLSearchParams(window.location.search)
  if (params.has('demo-stall')) setDemoStall(Date.now() + STALL_AFTER_MS)
  if (params.has('demo-login')) setDemoAuth('signed-out')
  if (params.has('demo-setup')) setDemoAuth('setup')
  const realFetch = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : null
    const url = new URL(req ? req.url : String(input), window.location.href)
    if (url.origin === window.location.origin && url.pathname.startsWith('/api/')) {
      const method = init?.method ?? req?.method ?? 'GET'
      return Promise.resolve(demoResponse(method, url.pathname))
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
