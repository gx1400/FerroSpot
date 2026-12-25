// The demo's link control (#241): `GET /api/v1/links` and
// `POST /api/v1/links/{mode}` answered in the tab, and the simulated gateway
// reporting the new link a moment later, so the stream's `link` event and
// the controls behave as on a hotspot. YSF links live; DMR slot 2 has a
// dynamic talkgroup rule (talkgroups 1 to 999999) keyed on TG 9, as on
// *Radio and web* (#510), slot 1 passes every talkgroup, as a BrandMeister
// hotspot with one such rule would.
import type { Snapshot } from '../feed.ts'
import { demoKeyReport } from './config.ts'
import { demoDstarChange, demoDstarLinks, demoDstarProvider, resetDemoDstarLinks } from './dstarLinks.ts'
import { demoM17Change, demoM17Provider } from './m17Links.ts'
import { demoReflectors } from './reflectors.ts'
import { snapshotAt } from './scenario.ts'

/** How long the simulated gateway takes to report a new link. */
export const DEMO_LINK_DELAY_MS = 1500

interface YsfOverride {
  /** The reflector linked, or `null` once unlinked. */
  link: string | null
  /** When the gateway reports it. */
  at: number
}

let ysf: YsfOverride | undefined
const selected: Record<number, number> = {}

/** Back to the scenario's own links (tests). */
export function resetDemoLinks(): void {
  ysf = undefined
  for (const k of Object.keys(selected)) delete selected[Number(k)]
  resetDemoDstarLinks()
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')

/** The scenario's snapshot with the links changed from the demo's controls,
 * and the simulated DStarGateway's links (#723). Nothing draws those until
 * the scenario's `modes` turn D-Star on, with the panel. */
export function withDemoLinks(snapshot: Snapshot, now: number): Snapshot {
  const s: Snapshot = { ...snapshot, dstar_links: demoDstarLinks(now) }
  if (!ysf || now < ysf.at) return s
  const { ysf_link: _old, ...rest } = s
  if (ysf.link === null) {
    return { ...rest, ysf_gateway: { action: 'unlinked', reason: 'remote', since: iso(ysf.at) } }
  }
  const protocol = ysf.link.startsWith('FCS') ? 'fcs' : 'ysf'
  return {
    ...rest,
    ysf_link: ysf.link,
    ysf_gateway: { action: 'linking', reason: 'remote', reflector: ysf.link, protocol, since: iso(ysf.at) },
  }
}

const RANGE: [number, number] = [1, 999_999]
const DISCONNECT = 4000

function providers(now: number) {
  const s = withDemoLinks(snapshotAt(now), now)
  const key = demoKeyReport()
  return {
    providers: [
      {
        mode: 'ysf',
        call_mode: 'YSF',
        capabilities: {
          how: 'live',
          actions: ['link', 'unlink'],
          targets: { kind: 'ysf-reflectors', list: '/api/v1/hostfiles/ysf-reflectors' },
          parrot: { how: 'link', search: 'parrot' },
        },
        state: { linked: s.ysf_link ?? null, gateway: s.ysf_gateway ?? null },
      },
      {
        mode: 'dmr',
        call_mode: 'DMR',
        capabilities: {
          how: 'live',
          actions: ['link', 'unlink'],
          targets: {
            kind: 'talkgroups',
            slots: [
              { slot: 1, how: 'radio', statics: [{ talkgroup: 312752, name: null }] },
              { slot: 2, how: 'live', reason: { kind: 'rule', talkgroup: 9 }, ranges: [RANGE], networks: ['BM'], statics: [{ talkgroup: 3100, name: 'USA Nationwide' }] },
            ],
            // BrandMeister's statics (#413), as the hotspot read them a minute ago.
            profile: { network: 'BM', source: 'brandmeister_api', fetched_at: Math.floor(Date.now() / 1000) - 60, editable: false },
            // The BrandMeister API key check (#508), signed in only on a hotspot.
            ...(key && { api_key: key }),
          },
          parrot: { how: 'radio', private_call: 9990, slots: [1, 2], network: 'BM' },
        },
        state: { networks: s.dmr_networks ?? {}, selected: { ...selected } },
      },
      demoDstarProvider(now),
    ],
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const onAir = (now: number, mode: string) =>
  snapshotAt(now).last_heard.some((c) => c.state === 'start' && c.mode === mode)

interface Body {
  action?: unknown
  target?: unknown
  slot?: unknown
  confirm?: unknown
}

function linkYsf(body: Body, now: number): Response {
  if (body.action === 'unlink') {
    ysf = { link: null, at: now + DEMO_LINK_DELAY_MS }
    return json({ mode: 'ysf', action: 'unlink', how: 'live', sent: ['UnLink'] }, 202)
  }
  const target = typeof body.target === 'string' ? body.target.trim() : ''
  const list = demoReflectors(now)
  const room = list.fcs.entries.find(([id]) => id === target.toUpperCase())
  const refl = list.ysf.entries.find(([id, name]) => id === target || name.toUpperCase() === target.toUpperCase())
  if (!room && !refl) {
    return json({ error: `${target || 'That'} isn't in the YSF reflector list. Choose a reflector from the list.` }, 422)
  }
  const name = room ? room[0] : refl![1]
  ysf = { link: name, at: now + DEMO_LINK_DELAY_MS }
  const sent = room ? `LinkFCS ${room[0].slice(3)}` : `LinkYSF ${refl![0]}`
  return json({ mode: 'ysf', action: 'link', how: 'live', sent: [sent] }, 202)
}

function linkDmr(body: Body): Response {
  const slot = body.slot ?? 2
  if (slot !== 2) {
    return json(
      { error: 'That slot has no dynamic talkgroup rule, so its talkgroup is picked from the radio. Choose another slot.' },
      422,
    )
  }
  if (body.action === 'unlink') {
    delete selected[2]
    return json({ mode: 'dmr', action: 'unlink', how: 'live', sent: [`DynTG 2 ${DISCONNECT}`] }, 202)
  }
  const tg = typeof body.target === 'string' && /^\d+$/.test(body.target.trim()) ? Number(body.target.trim()) : NaN
  if (!(tg >= RANGE[0] && tg <= RANGE[1]) || tg === DISCONNECT) {
    return json({ error: "That talkgroup isn't one this slot can switch to. Choose a talkgroup in its range." }, 422)
  }
  selected[2] = tg
  return json({ mode: 'dmr', action: 'link', how: 'live', sent: [`DynTG 2 ${tg}`] }, 202)
}

/** A mode that is off on this hotspot, as `GET /api/v1/links` lists it. */
const off = (mode: string, callMode: string) => ({
  mode,
  call_mode: callMode,
  capabilities: {
    how: 'unavailable',
    reason: `${callMode} is off on this hotspot. Turn it on in Settings → Modes to change its links.`,
    actions: [],
    targets: null,
  },
  state: { linked: null },
})

/** The M17 hotspot (`?demo-m17`, #704): M17 only, changed through a restart. */
function m17LinksResponse(method: string, mode: string | undefined, now: number, body?: string): Response | undefined {
  if (method === 'GET' && !mode) {
    return json({ providers: [off('ysf', 'YSF'), off('dmr', 'DMR'), off('dstar', 'D-Star'), demoM17Provider(now)] })
  }
  if (method !== 'POST' || !mode) return undefined
  if (mode === 'ysf' || mode === 'dmr' || mode === 'dstar') {
    const callMode = mode === 'dstar' ? 'D-Star' : mode.toUpperCase()
    return json({ error: `${callMode} is off on this hotspot. Turn it on in Settings → Modes first.` }, 409)
  }
  return mode === 'm17' ? demoM17Change(body, now) : undefined
}

/** The demo's answer for a link control request, or `undefined` for any
 * other path. `hotspot` is the one the demo simulates. */
export function demoLinksResponse(
  method: string,
  path: string,
  now: number,
  body?: string,
  hotspot: 'mmdvm' | 'm17' = 'mmdvm',
): Response | undefined {
  const mode = /^\/api\/v1\/links\/([a-z0-9]+)$/.exec(path)?.[1]
  if (hotspot === 'm17' && (mode || path === '/api/v1/links')) {
    const answer = m17LinksResponse(method, mode, now, body)
    if (answer) return answer
  }
  if (method === 'GET' && path === '/api/v1/links') return json(providers(now))
  if (method !== 'POST' || !mode) return undefined
  if (mode === 'dstar') return demoDstarChange(body, now, onAir(now, 'D-Star'))
  if (mode !== 'ysf' && mode !== 'dmr') {
    return json({ error: "This hotspot can't change links for that mode. Choose YSF, DMR or D-Star." }, 404)
  }
  let parsed: Body
  try {
    parsed = JSON.parse(body ?? '') as Body
  } catch {
    return json({ error: "The request didn't say what to change. Reload the page and try again." }, 400)
  }
  if (parsed.action !== 'link' && parsed.action !== 'unlink') {
    return json({ error: "The request didn't say what to change. Reload the page and try again." }, 400)
  }
  const callMode = mode === 'ysf' ? 'YSF' : 'DMR'
  if (parsed.confirm !== true && onAir(now, callMode)) {
    return json(
      {
        error: `A ${callMode} call is on air. Changing the link now cuts it off for everyone listening. Try again when it ends, or confirm to go ahead.`,
        busy: [callMode],
        confirm_required: true,
      },
      409,
    )
  }
  return mode === 'ysf' ? linkYsf(parsed, now) : linkDmr(parsed)
}
