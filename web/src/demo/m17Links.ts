// The demo M17 hotspot's link control (#704, `?demo-m17`): the `m17`
// provider of `GET /api/v1/links` and `POST /api/v1/links/m17`, answered in
// the tab as a hotspot answers them (`links/m17.rs`). A change is "saved" at
// once and the simulated m17-gateway restarts with it, reporting the new
// link a few seconds later. A bad request is refused at once; a valid one
// is held while M17 is busy (a call on air, or the 5 s hang time after it),
// as the hotspot holds it.
//
// `?demo-m17=failed` opens with a relink refused by the reflector (#847),
// with the scenario's link to go back to, and `?demo-m17=no-list` before
// the reflector list has downloaded.
// `?demo-m17=live` is a hotspot whose m17-gateway changes links live
// through its control service (#819): the request is taken at once, held
// inside m17-gateway while M17 is busy, then made without a restart, and
// saved as the startup link. There, M17-EUR never answers a link:
// m17-gateway stays linking to it; and M17-DEMO B is refused (#847), which
// leaves the hotspot not linked.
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
export const DEMO_M17_REFLECTORS: readonly string[] = [M17_REFLECTOR, 'M17-M17', 'M17-XOR', 'M17-USA', 'M17-EUR', 'M17-ENC', 'URF018']

/** What the demo's `reflectors.json` says about each of those reflectors
 * (#844): `[listed name, country, modules with their names, encrypted
 * modules]`. One case each for the link panel's module choice:
 * - `M17-DEMO` lists no modules, so any letter may be typed (and #847's
 *   refused `M17-DEMO B` stays a reflector's refusal, not the guard's);
 * - `M17-M17` lists nine, more than fit as segments;
 * - `M17-XOR` lists two, both named;
 * - `M17-USA` lists one;
 * - `M17-EUR` lists two without names, and an encrypted one besides;
 * - `M17-ENC` lists only encrypted ones, which the hotspot can't use;
 * - `URF018` is a URF, whose short list may be incomplete (*Other module*).
 * Illustrative, like the rest of the demo. */
const DEMO_M17_DETAILS: Readonly<Record<string, readonly [string, string, readonly (readonly [string, string])[], string]>> = {
  [M17_REFLECTOR]: ['FerroSpot demo', 'US', [], ''],
  'M17-M17': [
    'M17 Project',
    'US',
    [
      ['A', 'Main'],
      ['B', 'Tech talk'],
      ['C', 'Chat'],
      ['D', ''],
      ['E', 'Europe'],
      ['F', ''],
      ['G', 'Nets'],
      ['H', ''],
      ['T', 'Test'],
    ],
    '',
  ],
  'M17-XOR': [
    'XOR reflector',
    'GB',
    [
      ['A', 'Main'],
      ['C', 'Club net'],
    ],
    '',
  ],
  'M17-USA': ['USA', 'US', [['A', '']], ''],
  'M17-EUR': [
    'Europe',
    'DE',
    [
      ['A', ''],
      ['C', ''],
    ],
    'E',
  ],
  'M17-ENC': ['Encrypted net', 'NL', [], 'AB'],
  'URF018': [
    'URF018 multimode',
    'US',
    [
      ['A', 'All modes'],
      ['D', 'D-Star bridge'],
    ],
    '',
  ],
}

/** `GET /api/v1/hostfiles/m17-reflectors` (`app/targets.rs`): an entry per
 * name in the demo's `M17Hosts.txt`, with the details above. */
export function demoM17List(now: number) {
  if (variant === 'no-list') return { state: 'missing', generated_at: null, modified: null, entries: [] }
  const made = iso(now - 2 * 86_400_000)
  const entries = DEMO_M17_REFLECTORS.map((name) => {
    const [title, country, modules, encrypted] = DEMO_M17_DETAILS[name] ?? ['', '', [], '']
    return [name, title, country, '', modules, encrypted, name.startsWith('URF') ? 'urf' : 'm17']
  })
  return { state: 'ok', generated_at: made, modified: Math.floor(now / 1000) - 2 * 86_400, entries }
}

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

export type DemoM17Variant = 'failed' | 'no-list' | 'live'
let variant: DemoM17Variant | undefined

/** What `?demo-m17=<value>` asks for; any other value is the plain hotspot. */
export function setDemoM17Variant(value: string | null | undefined): void {
  variant = value === 'failed' || value === 'no-list' || value === 'live' ? value : undefined
}

/** How long the simulated reflector takes to accept a live link. */
export const DEMO_M17_LIVE_MS = 1500
/** On the live hotspot, the reflector that never accepts a link, so the
 * panel's *Still linking* can be seen (#819). */
export const DEMO_M17_SILENT = 'M17-EUR'

/** On the live hotspot, the target the reflector refuses (#847): a module
 * the demo's own reflector doesn't have, so m17-gateway drops the link it
 * had and ends up not linked. */
export const DEMO_M17_REFUSED = { reflector: M17_REFLECTOR, module: 'B' } as const

interface Change {
  /** What the config links to now; `null` once unlinked. */
  link: { reflector: string; module: string } | null
  /** When it was saved, and when the restarted m17-gateway reports it. */
  saved: number
  ready: number
  /** Made live (no restart). */
  live?: boolean
  /** The reflector refuses it (#847), and the link that was up before. */
  refused?: { previous?: { reflector: string; module: string } }
}
let change: Change | undefined
/** The startup link a live change saved, at once (#819). */
let kept: Change['link'] | undefined

/** Back to the scenario's own link (tests). */
export function resetDemoM17Links(): void {
  change = undefined
  kept = undefined
  variant = undefined
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')

/** m17-gateway's link report after a change from the demo's controls: it
 * stops, starts with the new config, then the reflector accepts the link. */
function reported(c: Change, now: number): M17GatewayLink | undefined {
  if (c.live) {
    // m17-gateway keeps running: unlinked stays reported, a new link goes
    // `remote` then `established` (gx1400/m17#2's link messages).
    if (c.link === null) return { action: 'unlinked', reason: 'remote', since: iso(c.saved) }
    if (now < c.ready) return { action: 'linking', reason: 'remote', ...c.link, since: iso(c.saved) }
    // Refused (#847): the hotspot reports the link that was up before.
    if (c.refused) return { action: 'failed', reason: 'rejected', ...c.link, since: iso(c.ready), ...c.refused }
    return { action: 'linking', reason: 'established', ...c.link, since: iso(c.ready) }
  }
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
  // Opens refused (#847): a relink from the scenario's link to a module the
  // reflector doesn't have, with the scenario's link to go back to.
  if (variant === 'failed' && s.m17_gateway) {
    return {
      ...s,
      m17_gateway: { ...s.m17_gateway, action: 'failed', reason: 'rejected', module: DEMO_M17_REFUSED.module, previous: { reflector: M17_REFLECTOR, module: M17_MODULE } },
    }
  }
  return s
}

/** The `m17` entry of `GET /api/v1/links`. */
export function demoM17Provider(now: number) {
  // A live change is saved as the startup link as soon as it's taken.
  const current = kept !== undefined ? kept : change && !change.live ? change.link : { reflector: M17_REFLECTOR, module: M17_MODULE }
  return {
    mode: 'm17',
    call_mode: 'M17',
    capabilities: {
      how: variant === 'live' ? 'live' : 'restart',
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
  if (variant === 'live') return demoM17Live(plan, now, sleep)
  const held = await demoM17Hold(now, signal, sleep)
  return held instanceof Response ? held : demoM17Commit(plan, now(), held.waited)
}

/** `POST /api/v1/links/m17` on the live hotspot (`?demo-m17=live`): taken
 * at once (`202`), as m17-gateway's control service takes it, and saved as
 * the startup link; the change is made once M17 is idle, with no restart.
 * The page leaving changes nothing here: m17-gateway already has the
 * request. */
export function demoM17Live(
  plan: DemoM17Plan,
  now: () => number = Date.now,
  sleep?: (ms: number) => Promise<unknown>,
): Response {
  kept = plan.link
  void demoM17Hold(now, undefined, sleep).then((held) => {
    if (held instanceof Response) return
    const at = now()
    const silent = plan.link?.reflector === DEMO_M17_SILENT
    const refuses = plan.link?.reflector === DEMO_M17_REFUSED.reflector && plan.link.module === DEMO_M17_REFUSED.module
    // The way back is the link that is up as the change is made, or the one
    // an earlier refusal already offered (the hotspot keeps it, `feed/m17.rs`).
    const up = withDemoM17Link(m17SnapshotAt(at), at).m17_gateway
    const previous = up?.action === 'linking' && up.reason === 'established' && up.reflector && up.module ? { reflector: up.reflector, module: up.module } : up?.previous
    change = {
      link: plan.link,
      saved: at,
      ready: silent ? Infinity : at + DEMO_M17_LIVE_MS,
      live: true,
      ...(refuses && { refused: previous ? { previous } : {} }),
    }
  })
  const what = plan.link ? `link to ${plan.link.reflector} ${plan.link.module}, live when idle` : 'unlink, live when idle'
  return json({ mode: 'm17', action: plan.link ? 'link' : 'unlink', how: 'live', sent: [what], kept: true }, 202)
}
