// The demo's service restarts (#126): the hotspot's restart route on
// simulated data. A restart "when idle" waits about 3 s when a simulated
// call is on air on a mode it would cut, then succeeds; nothing is
// restarted, and it is all forgotten on reload.
import type { RestartWait } from '../decode.ts'
import { interrupted } from '../serviceModes.ts'
import { snapshotAt } from './scenario.ts'

/** How long the demo's restart waits for its simulated call. */
export const DEMO_RESTART_WAIT_MS = 3_000

/** The hotspot's managed services (`MANAGED` in apply.rs). */
const MANAGED = ['mosquitto', 'mmdvm-host', 'dmrgateway', 'ysfgateway', 'dstargateway', 'm17-gateway', 'mmdvm-display']

interface Restarted {
  /** A wait: when it began and ends (ms), and the modes it waits for. */
  wait?: { since: number; until: number; modes: string[] }
  last?: { result: 'restarted' | 'cancelled'; at: number }
  /** Restarts so far, and when the last one was (ms). */
  count: number
  at?: number
}

const state = new Map<string, Restarted>()

const entry = (service: string): Restarted => {
  let e = state.get(service)
  if (!e) state.set(service, (e = { count: 0 }))
  return e
}

function restarted(e: Restarted, at: number): void {
  e.wait = undefined
  e.last = { result: 'restarted', at: Math.floor(at / 1000) }
  e.count += 1
  e.at = at
}

/** `service` as of `now`: a wait whose time is up has restarted it. */
function settled(service: string, now: number): Restarted | undefined {
  const e = state.get(service)
  if (e?.wait && now >= e.wait.until) restarted(e, e.wait.until)
  return e
}

/** What the demo's restarts add to a service's row in `/api/v1/system`. */
export function demoRestarted(service: string, now: number): { last_restart?: Restarted['last']; restarts: number; for_secs?: number } {
  const e = settled(service, now)
  return {
    last_restart: e?.last,
    restarts: e?.count ?? 0,
    for_secs: e?.at === undefined ? undefined : Math.max(0, Math.floor((now - e.at) / 1000)),
  }
}

/** The demo's restarts waiting for a call, as the hotspot lists them. */
export function demoRestartWaits(now: number): RestartWait[] {
  return MANAGED.flatMap((service) => {
    const wait = settled(service, now)?.wait
    if (!wait) return []
    const since = Math.floor(wait.since / 1000)
    return [{ job: 'restart', services: [service], modes: wait.modes, since, until: since + 600 }]
  })
}

/** Forget every restart (tests). */
export function resetDemoRestarts(): void {
  state.clear()
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** The modes with a call on air in the scenario at `now`. */
const onAir = (now: number) => snapshotAt(now).last_heard.filter((c) => c.state === 'start').map((c) => c.mode)

/** The demo's `POST` and `DELETE /api/v1/services/{name}/restart`, as
 * app/restart.rs answers them; `undefined` for any other request. */
export function demoRestartResponse(method: string, url: URL, now: number, signedIn = true, busy: readonly string[] = onAir(now)): Response | undefined {
  const service = /^\/api\/v1\/services\/([^/]+)\/restart$/.exec(url.pathname)?.[1]
  const m = method.toUpperCase()
  if (service === undefined || (m !== 'POST' && m !== 'DELETE')) return undefined
  if (!signedIn) return json({ error: 'Sign in first.' }, 401)
  if (!MANAGED.includes(service)) return json({ error: 'This hotspot has no service by that name.' }, 404)
  const e = entry(service)
  settled(service, now)
  if (m === 'DELETE') {
    const stopped = e.wait !== undefined
    if (stopped) {
      e.wait = undefined
      e.last = { result: 'cancelled', at: Math.floor(now / 1000) }
    }
    return json({ stopped })
  }
  const when = url.searchParams.get('when') ?? 'now'
  if (when !== 'now' && when !== 'idle') return json({ error: 'The when parameter must be now or idle.' }, 400)
  const modes = when === 'idle' ? interrupted([service], (mode) => busy.includes(mode.name)) : []
  if (modes.length === 0 && (when === 'now' || !e.wait)) {
    restarted(e, now)
    return json({ restarted: service })
  }
  // One wait per service: a second request joins the first.
  e.wait ??= { since: now, until: now + DEMO_RESTART_WAIT_MS, modes }
  return json({ waiting: service, modes }, 202)
}
