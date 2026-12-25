// The demo's D-Star link control (#723): the `dstar` provider of
// `GET /api/v1/links`, `POST /api/v1/links/dstar` and
// `GET /api/v1/hostfiles/dstar-reflectors`, answered in the tab as a hotspot
// answers them (`links/dstar.rs`, `app/targets.rs`). The simulated
// DStarGateway reports a new link as *linking* at once and as linked about
// two seconds later. Nothing is ever sent to a reflector.
//
// What it simulates besides a plain link and unlink:
// - a name its host files don't have: accepted, the current link dropped,
//   and nothing links;
// - the target already linked or linking: accepted, and nothing changes;
// - `DEMO_DSTAR_SILENT`, a listed reflector that never answers;
// - REF refused, because the demo has DPlus off;
// - `?demo-dstar=on-air`: a D-Star call is on air, so a change asks first;
// - `?demo-dstar=no-list`: the reflector list hasn't been downloaded.
import type { DstarLink } from '../feed.ts'

/** How long a reflector takes to answer the simulated gateway. */
export const DEMO_DSTAR_LINK_MS = 2000

/** The link the demo starts with. */
export const DEMO_DSTAR_START = 'XRF757 C'
/** A listed reflector that never answers a link. Made up. */
export const DEMO_DSTAR_SILENT = 'DCS999'

/** The demo's list, in the server's shape: `[name, listed name, country,
 * description, [[module, its name], ...]]`. One has named modules, one
 * names none. Shaped like real entries; the descriptions say what is made up. */
export const DEMO_DSTAR_REFLECTORS: readonly [string, string, string, string, [string, string][]][] = [
  ['XRF757', 'XRF757 Spain', 'ES', 'Demo entry', [['A', 'ENG'], ['B', ''], ['C', 'HISPANO']]],
  ['XRF012', 'XRF012 Demo (made up)', 'US', 'FerroSpot demo reflector', [['A', ''], ['B', '']]],
  ['DCS001', 'DCS001 Germany', 'DE', 'Demo entry', []],
  [DEMO_DSTAR_SILENT, 'DCS999 Never answers (made up)', '', 'Linking to it never completes', [['A', '']]],
]

export type DemoDstarVariant = 'on-air' | 'no-list'
let variant: DemoDstarVariant | undefined

/** What `?demo-dstar=<value>` asks for; any other value is the plain demo. */
export function setDemoDstarVariant(value: string | null | undefined): void {
  variant = value === 'on-air' || value === 'no-list' ? value : undefined
}

interface Change {
  /** The target asked for (`XRF757 C`); `null` once unlinked. */
  target: string | null
  /** When the gateway took it. */
  at: number
}
let change: Change | undefined

/** Back to the demo's own link (tests). */
export function resetDemoDstarLinks(): void {
  change = undefined
  variant = undefined
}

/** The protocol DStarGateway links a name over. */
const protocol = (target: string) => (target.startsWith('XRF') ? 'dextra' : target.startsWith('REF') ? 'dplus' : 'dcs')

/** DStarGateway's links at `now`, as its remote control lists them. */
export function demoDstarLinks(now: number): DstarLink[] {
  const target = change ? change.target : DEMO_DSTAR_START
  if (target === null) return []
  const answered = !change || (!target.startsWith(DEMO_DSTAR_SILENT) && now >= change.at + DEMO_DSTAR_LINK_MS)
  return [{ reflector: target, protocol: protocol(target), linked: answered, outgoing: true }]
}

/** The `dstar` entry of `GET /api/v1/links`. DPlus is off, so no `REF`. */
export function demoDstarProvider(now: number) {
  return {
    mode: 'dstar',
    call_mode: 'D-Star',
    capabilities: {
      how: 'live',
      actions: ['link', 'unlink'],
      targets: {
        kind: 'dstar-reflectors',
        format: 'three letters, three letters or digits, a space and the module: XRF757 C',
        prefixes: ['XRF', 'DCS', 'XLX'],
      },
      parrot: { how: 'urcall', urcall: '       E' },
    },
    state: { links: demoDstarLinks(now) },
  }
}

/** `GET /api/v1/hostfiles/dstar-reflectors`. */
export function demoDstarList(now: number) {
  if (variant === 'no-list') return { state: 'missing', generated_at: null, modified: null, entries: [] }
  const made = new Date(now - 2 * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z')
  return { state: 'ok', generated_at: made, modified: Math.floor(now / 1000) - 2 * 86_400, entries: DEMO_DSTAR_REFLECTORS }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/** `target` as the gateway names it, or the hotspot's refusal (`dstar.rs`). */
function named(target: string): string | Response {
  let t = target.trim().toUpperCase()
  if (t === '') return json({ error: 'Choose a reflector and module to link to, like XRF757 C.' }, 422)
  // `XRF757C` as radios type it: put the space in.
  if (t.length === 7 && !t.includes(' ')) t = `${t.slice(0, 6)} ${t.slice(6)}`
  if (!/^(REF|XRF|DCS|XLX)[A-Z0-9]{3} [A-Z]$/.test(t)) {
    return json({ error: `${t} isn't a D-Star reflector module. Write it like XRF757 C, DCS001 C or XLX020 A.` }, 422)
  }
  if (t.startsWith('REF')) {
    return json(
      { error: 'REF reflectors need DPlus, which is off on this hotspot (and a callsign registered for it). Choose an XRF, DCS or XLX reflector.' },
      422,
    )
  }
  return t
}

interface Body {
  action?: unknown
  target?: unknown
  confirm?: unknown
}

/** The answer to `POST /api/v1/links/dstar`, in the hotspot's order: the
 * on-air question first, then the target's checks, then the change.
 * `onAir` is whether the scenario has a D-Star call on air. */
export function demoDstarChange(body: string | undefined, now: number, onAir = false): Response {
  let parsed: Body = {}
  try {
    parsed = (JSON.parse(body ?? '') ?? {}) as Body
  } catch {
    // Answered below, as a request that doesn't say what to change.
  }
  if (parsed.action !== 'link' && parsed.action !== 'unlink') {
    return json({ error: "The request didn't say what to change. Reload the page and try again." }, 400)
  }
  if (parsed.confirm !== true && (onAir || variant === 'on-air')) {
    return json(
      {
        error: 'A D-Star call is on air. Changing the link now cuts it off for everyone listening. Try again when it ends, or confirm to go ahead.',
        busy: ['D-Star'],
        confirm_required: true,
      },
      409,
    )
  }
  const sent = (what: string) => json({ mode: 'dstar', action: parsed.action, how: 'live', sent: [what] }, 202)
  if (parsed.action === 'unlink') {
    change = { target: null, at: now }
    return sent('unlink N0CALL C')
  }
  const target = named(typeof parsed.target === 'string' ? parsed.target : '')
  if (target instanceof Response) return target
  const reply = sent(`link N0CALL C to ${target}`)
  // The target already linked or linking: DStarGateway has nothing to do.
  if ((change ? change.target : DEMO_DSTAR_START) === target) return reply
  // XLX names have no list, so the demo's gateway knows them all. For an XRF
  // or DCS name it doesn't list, it drops the current link first and then
  // only logs a warning, so nothing is linked afterwards.
  const known = target.startsWith('XLX') || DEMO_DSTAR_REFLECTORS.some(([name]) => name === target.slice(0, 6))
  change = { target: known ? target : null, at: now }
  return reply
}
