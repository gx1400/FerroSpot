// The demo M17 hotspot's link control (#704, `?demo-m17`): the `m17`
// provider of `GET /api/v1/links` and `POST /api/v1/links/m17`, answered in
// the tab as a hotspot answers them (`links/m17.rs`). A change is "saved" at
// once and the simulated m17-gateway restarts with it, reporting the new
// link a few seconds later. A bad request is refused at once; a valid one
// is held while M17 is busy (a call on air, or the 5 s hang time after it),
// as the hotspot holds it.
//
// `?demo-m17=failed` opens with the link refused by the reflector, and
// `?demo-m17=no-list` before the reflector list has downloaded.
import type { M17GatewayLink, Snapshot } from '../feed.ts'
import { checkLines } from '../settings/hostfiles/own.ts'
import { demoOwnM17 } from './config.ts'
import { M17_MODULE, M17_REFLECTOR, m17SnapshotAt } from './m17.ts'

/** How long the simulated m17-gateway takes to restart and link. */
export const DEMO_M17_RESTART_MS = 3000
/** How often a held request looks whether the call has ended. */
export const DEMO_M17_POLL_MS = 250
/** The longest a request is held for a call (the hotspot's is 10 minutes;
 * the scenario's calls are seconds long). */
export const DEMO_M17_HOLD_MS = 60_000

/** The demo's `M17Hosts.txt`. Nothing is ever sent to a reflector. */
export const DEMO_M17_REFLECTORS: readonly string[] = [M17_REFLECTOR, 'M17-M17', 'M17-XOR', 'M17-USA', 'M17-EUR']

/** What the picker lists, as the hotspot builds it (`listed` in
 * `links/m17.rs`): the downloaded names in their order, a reflector only
 * the saved config's own entries have where its name sorts, and which are
 * yours. */
function listed() {
  const lines = demoOwnM17()
  const entries = checkLines(lines).length > 0 ? [] : lines.map((l) => l.trim().split(/\s+/))
  const names = variant === 'no-list' ? [] : [...DEMO_M17_REFLECTORS]
  const own = entries
    .flatMap(([name, address]) => (name && address && !name.startsWith('#') ? [{ name, address }] : []))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((o) => {
      const replaces = names.includes(o.name)
      if (!replaces) {
        const at = names.findIndex((n) => n > o.name)
        names.splice(at < 0 ? names.length : at, 0, o.name)
      }
      return { ...o, replaces }
    })
  return { reflectors: names, own }
}

export type DemoM17Variant = 'failed' | 'no-list'
let variant: DemoM17Variant | undefined

/** What `?demo-m17=<value>` asks for; any other value is the plain hotspot. */
export function setDemoM17Variant(value: string | null | undefined): void {
  variant = value === 'failed' || value === 'no-list' ? value : undefined
}

interface Change {
  /** What the config links to now; `null` once unlinked. */
  link: { reflector: string; module: string } | null
  /** When it was saved, and when the restarted m17-gateway reports it. */
  saved: number
  ready: number
}
let change: Change | undefined

/** Back to the scenario's own link (tests). */
export function resetDemoM17Links(): void {
  change = undefined
  variant = undefined
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')

/** m17-gateway's link report after a change from the demo's controls: it
 * stops, starts with the new config, then the reflector accepts the link. */
function reported(c: Change, now: number): M17GatewayLink | undefined {
  if (c.link === null) {
    // Restarted with no reflector, it has no link to report.
    return now < c.ready ? { action: 'unlinked', reason: 'shutdown', since: iso(c.saved) } : undefined
  }
  return now < c.ready
    ? { action: 'linking', reason: 'startup', ...c.link, since: iso(c.saved) }
    : { action: 'linking', reason: 'established', ...c.link, since: iso(c.ready) }
}

/** The M17 scenario's snapshot with the link as the demo's controls set it. */
export function withDemoM17Link(s: Snapshot, now: number): Snapshot {
  if (change) {
    const { m17_gateway: _old, ...rest } = s
    const link = reported(change, now)
    return link ? { ...rest, m17_gateway: link } : rest
  }
  if (variant === 'failed' && s.m17_gateway) {
    return { ...s, m17_gateway: { ...s.m17_gateway, action: 'failed', reason: 'rejected' } }
  }
  return s
}

/** The `m17` entry of `GET /api/v1/links`. */
export function demoM17Provider(now: number) {
  const current = change ? change.link : { reflector: M17_REFLECTOR, module: M17_MODULE }
  return {
    mode: 'm17',
    call_mode: 'M17',
    capabilities: {
      how: 'restart',
      actions: ['link', 'unlink'],
      targets: {
        kind: 'm17-reflectors',
        format: '<reflector> <module>',
        ...listed(),
        modules: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
        current: { reflector: current?.reflector ?? null, module: current?.module ?? null },
      },
      parrot: { how: 'radio', destination: 'ECHO' },
    },
    state: { gateway: withDemoM17Link(m17SnapshotAt(now), now).m17_gateway ?? null },
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/** `<reflector> <module>` checked as the hotspot checks it. */
function target(text: string): { reflector: string; module: string } | Response {
  const parts = text.trim().split(/\s+/).filter(Boolean)
  if (parts.length !== 2) return json({ error: 'Choose a reflector and a module, like M17-M17 C.' }, 422)
  const [reflector, module] = parts.map((p) => p.toUpperCase()) as [string, string]
  if (!/^[A-Z]$/.test(module)) return json({ error: 'A module is one letter, A to Z. Check the module and try again.' }, 422)
  const { reflectors } = listed()
  // Your own reflectors can be linked with no downloaded list.
  if (variant === 'no-list' && reflectors.length === 0) {
    return json(
      { error: "The hotspot doesn't have its M17 reflector list yet. Wait a few minutes for it to download, then try again." },
      503,
    )
  }
  if (!reflectors.includes(reflector)) {
    return json({ error: `${reflector} isn't in the M17 reflector list. Choose a reflector from the list.` }, 422)
  }
  return { reflector, module }
}

/** A checked M17 change: what the config will link to (`null` to unlink). */
export interface DemoM17Plan {
  link: Change['link']
}

/** The body of `POST /api/v1/links/m17` checked as the hotspot checks it
 * (`links::run` → `m17::plan`), before any wait for a call: the change, or
 * the `400`, `422` or `503` answer. */
export function demoM17Plan(body?: string): DemoM17Plan | Response {
  let parsed: { action?: unknown; target?: unknown } = {}
  try {
    parsed = (JSON.parse(body ?? '') ?? {}) as typeof parsed
  } catch {
    // Answered below, as a request that doesn't say what to change.
  }
  if (parsed.action !== 'link' && parsed.action !== 'unlink') {
    return json({ error: "The request didn't say what to change. Reload the page and try again." }, 400)
  }
  if (parsed.action === 'unlink') return { link: null }
  const checked = target(typeof parsed.target === 'string' ? parsed.target : '')
  return checked instanceof Response ? checked : { link: checked }
}

/** Save a checked change and restart the simulated m17-gateway: the config
 * apply's answer, as on a hotspot (`config_put_response`). `waited` says
 * whether the request was held for a call. */
export function demoM17Commit(plan: DemoM17Plan, now: number, waited = false): Response {
  change = { link: plan.link, saved: now, ready: now + DEMO_M17_RESTART_MS }
  return json({
    applied: true,
    report: { config_changed: true, changed: ['m17-gateway.ini'], restarted: ['m17-gateway'], restart_errors: [] },
    waited,
  })
}

/** The answer to `POST /api/v1/links/m17` when no call holds it. */
export function demoM17Change(body: string | undefined, now: number): Response {
  const plan = demoM17Plan(body)
  return plan instanceof Response ? plan : demoM17Commit(plan, now)
}

/** How long M17 stays busy after its last call ended, so a reply isn't cut
 * off (the hotspot's `HANG_TIME`, `apply/idle.rs`). */
export const DEMO_M17_HANG_MS = 5000

/** Whether M17 is busy: a call on air, or one that ended less than the hang
 * time ago. */
export function demoM17Busy(now: number): boolean {
  return m17SnapshotAt(now).last_heard.some(
    (c) => c.state === 'start' || Date.parse(c.started) + (c.duration_s ?? 0) * 1000 > now - DEMO_M17_HANG_MS,
  )
}

/** Hold a link request while M17 is busy. Resolves with whether it waited
 * once M17 is idle, or with the hotspot's refusal when the call outlasts
 * the hold; rejects, changing nothing, when the page stops waiting. */
export async function demoM17Hold(
  now: () => number = Date.now,
  signal?: AbortSignal,
  sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<Response | { waited: boolean }> {
  let held = 0
  for (; demoM17Busy(now()); held += DEMO_M17_POLL_MS) {
    if (held >= DEMO_M17_HOLD_MS) {
      return json(
        {
          applied: false,
          error: 'A call is still in progress on M17, so nothing was changed. Apply now to interrupt it, or try again later.',
          busy: ['M17'],
        },
        409,
      )
    }
    await sleep(DEMO_M17_POLL_MS)
    if (signal?.aborted) throw new DOMException('The wait was stopped.', 'AbortError')
  }
  return { waited: held > 0 }
}

/** `POST /api/v1/links/m17` on the M17 hotspot, in the order a hotspot
 * answers it: a bad request is refused at once, even with a call on air;
 * only a valid change is held while M17 is busy, then saved. */
export async function demoM17Request(
  body: string | undefined,
  now: () => number = Date.now,
  signal?: AbortSignal,
  sleep?: (ms: number) => Promise<unknown>,
): Promise<Response> {
  const plan = demoM17Plan(body)
  if (plan instanceof Response) return plan
  const held = await demoM17Hold(now, signal, sleep)
  return held instanceof Response ? held : demoM17Commit(plan, now(), held.waited)
}
