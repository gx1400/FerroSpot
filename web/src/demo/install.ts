// Public demo (decision 21): replace the network transport so the unchanged
// app runs without a FerroSpot server. Only `/api/v1/*` requests and the
// status stream are faked; nothing leaves the browser. Loaded by `main.tsx`
// in `vite build --mode demo` only, so normal builds don't contain it.
import type { ConfigStatus, Health } from '../api.ts'
import type { HttpsStatus } from '../https.ts'
import { STREAM_URL } from '../feed.ts'
import { snapshotAt } from './scenario.ts'

/** Present in the demo bundle only; CI checks normal builds don't contain it. */
export const DEMO_MARKER = 'ferrospot-demo-build'

const REPO_URL = 'https://github.com/gx1400/FerroSpot'
const TICK_MS = 1000

const health: Health = { status: 'ok', version: 'demo' }
const configStatus: ConfigStatus = { present: true, valid: true }
/** HTTPS off, as on a fresh install; the settings form still opens. */
const https: HttpsStatus = {
  mode: 'off',
  state: 'off',
  port: null,
  redirect_http: false,
  overridden_by_env: [],
  certificate: null,
  next_renewal: null,
  last_error: null,
  last_error_at: null,
  activity: null,
  dns_secret_set: false,
  challenge_port: null,
  saved: { mode: 'off', port: 8443, redirect_http: false, extra_names: [] },
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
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
      case '/api/v1/https':
        return json(https)
    }
  }
  if (m === 'POST' && path === '/api/v1/config/validate') {
    return json({ valid: true, errors: [] })
  }
  if ((m === 'PUT' && path === '/api/v1/config') || path.startsWith('/api/v1/https/')) {
    return json({ error: 'This is a demo: nothing is saved.' }, 403)
  }
  return json({ error: 'Not available in the demo' }, 404)
}

/** EventSource for the status stream: a snapshot every second while it changes. */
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
  private last = ''

  constructor(url: string | URL) {
    super()
    this.url = String(url)
    setTimeout(() => {
      if (this.readyState === 2) return
      this.readyState = 1
      this.dispatch(new Event('open'))
      this.tick()
      this.timer = setInterval(() => this.tick(), TICK_MS)
    }, 150)
  }

  private dispatch(ev: Event) {
    this.dispatchEvent(ev)
    if (ev.type === 'open') this.onopen?.(ev)
    if (ev.type === 'error') this.onerror?.(ev)
  }

  private tick() {
    const data = JSON.stringify(snapshotAt(Date.now()))
    // The server only sends on change; so does the demo.
    if (data === this.last) return
    this.last = data
    this.dispatch(new MessageEvent('status', { data }))
  }

  close() {
    this.readyState = 2
    clearInterval(this.timer)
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
