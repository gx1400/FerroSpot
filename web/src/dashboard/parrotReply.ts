// Logged in, but nothing came back (#446, docs/ux.md "Networks"): after an
// RF private call to a DMR network's parrot ends, the parrot plays it back.
// When nothing at all arrives from the network within REPLY_WINDOW_MS, the
// login works but the return traffic doesn't: NAT or a firewall (findings 27
// and 48 of docs/research/hotspot-usability-2026.md). Only the parrot call
// counts: an RF group call expects no answer, and a quiet talkgroup is normal.
import { useEffect, useReducer } from 'react'
import { feedSource, hotspotNow } from '../connection.ts'
import type { Call, Feed, ParrotRoute, Snapshot } from '../feed.ts'
import { t } from '../i18n/index.ts'
import { networkState } from '../status.ts'
import { useStore } from '../store.ts'
import type { NetworkRow } from './tiles.ts'

/** How long after the parrot call ends something must have come back.
 * BrandMeister plays the call back a second or two after the unkey; the rest
 * is margin for a slow internet link and a slot busy with other traffic. */
export const REPLY_WINDOW_MS = 15_000

/** A key-up too short to carry voice may not be played back, and the line
 * must never raise a false alarm: shorter parrot calls don't count. */
export const MIN_PARROT_CALL_S = 1

/** Quick start §7, Troubleshooting: the NAT and firewall advice. */
export const RETURN_TRAFFIC_HELP = 'https://github.com/gx1400/FerroSpot/blob/main/docs/quick-start.md#7-troubleshooting'

/** An unanswered parrot call: the network it went to and when (hotspot
 * time, ms) its window closes. */
export interface ParrotWait {
  network: string
  due: number
}

const ms = (iso: string) => {
  const t = Date.parse(iso)
  return Number.isNaN(t) ? undefined : t
}

/** The route `c` took if it is an RF private call to the parrot on its slot
 * (`station.dmr.parrot`); the call sheet's BER verdict uses the same match
 * (#447). */
export const parrotRoute = (c: Call, routes: readonly ParrotRoute[]): ParrotRoute | undefined =>
  c.mode === 'DMR' && c.source === 'rf' ? routes.find((r) => r.slot === c.slot && c.to === String(r.private_call)) : undefined

/** The newest RF parrot call, if it ended while its network was logged in
 * and nothing has come back since it started. The server says where a
 * parrot call goes on each slot (`station.dmr.parrot`); a slot it can't tell
 * (several networks, a rewrite) has no route, so no check. Calls from the
 * network don't say which network they came from: any DMR network call
 * counts as an answer, which can miss a fault but never raises a false one. */
export function parrotWait(s: Pick<Snapshot, 'station' | 'dmr_networks' | 'last_heard'> | undefined): ParrotWait | undefined {
  const routes = s?.station?.dmr?.parrot ?? []
  const calls = s?.last_heard ?? []
  const routeOf = (c: Call) => parrotRoute(c, routes)
  const sent = calls.find((c) => routeOf(c) !== undefined)
  const route = sent && routeOf(sent)
  // Still keyed up, or MMDVM-Host refused it: nothing went out yet.
  if (!sent || !route || sent.duration_s === undefined || sent.state === 'start' || sent.state === 'rejected') return undefined
  if (sent.duration_s < MIN_PARROT_CALL_S) return undefined
  const { network } = route
  const reports = s?.dmr_networks ?? {}
  const link = Object.hasOwn(reports, network) ? reports[network] : undefined
  const started = ms(sent.started)
  const since = link && ms(link.since)
  // Logged out, or logged in again since the call: the check is void.
  if (!link || networkState(link) !== 'logged_in' || started === undefined || since === undefined || since > started) return undefined
  const answered = calls.some((c) => c.mode === 'DMR' && c.source !== 'rf' && (ms(c.started) ?? -Infinity) >= started)
  if (answered) return undefined
  return { network, due: started + sent.duration_s * 1000 + REPLY_WINDOW_MS }
}

const select = (f: Feed) => parrotWait(f.snapshot)
const same = (a: ParrotWait | undefined, b: ParrotWait | undefined) => a?.network === b?.network && a?.due === b?.due

/** The DMR network whose parrot call got nothing back, once its window has
 * closed. Re-renders only when that changes; a timer runs only while a call
 * waits for its answer. */
export function useNoReply(): string | undefined {
  const wait = useStore(feedSource, select, same)
  const [, recheck] = useReducer((n: number) => n + 1, 0)
  const left = wait ? wait.due - hotspotNow() : 0
  const late = wait !== undefined && left <= 0
  useEffect(() => {
    if (!wait || late) return
    const timer = setTimeout(recheck, left)
    return () => clearTimeout(timer)
  }, [wait, late, left])
  return late ? wait.network : undefined
}

/** The rows with `network`'s (a DMR network whose parrot call got nothing
 * back) saying so: one line while it stands, however many calls went out. */
export function withNoReply(rows: NetworkRow[], network: string | undefined): NetworkRow[] {
  if (network === undefined) return rows
  return rows.map((r) =>
    r.id === `dmr-${network}` ? { ...r, status: { tone: 'warn', text: t('dashboard.dmr.noReply'), detail: t('dashboard.dmr.noReplyDetail') } } : r,
  )
}
