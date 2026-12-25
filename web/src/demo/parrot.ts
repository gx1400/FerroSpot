// `?demo-parrot=good|usable|poor` (#447, docs/ux.md → Link control): the demo
// adds a finished RF call to BrandMeister's parrot (private call 9990 on slot
// 2) with a BER for that verdict, so link control and the call sheet show it.
// Good and poor have their echo already; usable's arrives ECHO_AFTER_MS after
// the page loads, so it shows *Waiting for the echo.* first, as a real parrot
// call does, and never long enough for the Networks card's *No reply*.
import type { Call, Snapshot } from '../feed.ts'
import { DMR_NETWORK } from './scenario.ts'

export type DemoParrot = 'good' | 'usable' | 'poor'

/** Each verdict's BER, in percent. */
export const DEMO_PARROT_BER: Record<DemoParrot, number> = { good: 0.4, usable: 1.8, poor: 4.2 }
/** BrandMeister's parrot. */
const PARROT = 9990
const SLOT = 2
/** How long the call lasted. */
const CALL_S = 4
/** Usable: when its echo arrives, after the page loaded. Under the Networks
 * card's 15 s reply window (dashboard/parrotReply.ts). */
export const ECHO_AFTER_MS = 10_000

let parrot: { verdict: DemoParrot; loaded: number } | undefined

/** Turn the switch on with the query's value (anything else turns it off). */
export function setDemoParrot(value: string | null, now = Date.now()): void {
  parrot = value !== null && Object.hasOwn(DEMO_PARROT_BER, value) ? { verdict: value as DemoParrot, loaded: now } : undefined
}

const iso = (ms: number) => new Date(ms).toISOString()

/** `s` with the parrot call and, once it is back, its echo in the list, and
 * the route the server reports for slot 2's parrot calls. */
export function withDemoParrot(s: Snapshot, now: number): Snapshot {
  if (!parrot) return s
  const { verdict, loaded } = parrot
  // Usable ended a second before the page loaded; the others 16 s before.
  const started = loaded - (verdict === 'usable' ? CALL_S + 1 : 20) * 1000
  const sent: Call = {
    mode: 'DMR',
    source: 'rf',
    slot: SLOT,
    from: 'N0CALL',
    from_id: 1234567,
    to: String(PARROT),
    started: iso(started),
    duration_s: CALL_S,
    state: 'end',
    ber_pct: DEMO_PARROT_BER[verdict],
    rssi_dbm: -71,
  }
  const echoAt = verdict === 'usable' ? loaded + ECHO_AFTER_MS : started + (CALL_S + 2) * 1000
  const echo: Call = {
    mode: 'DMR',
    source: 'network',
    slot: SLOT,
    from: String(PARROT),
    from_id: PARROT,
    to: 'N0CALL',
    started: iso(echoAt),
    duration_s: CALL_S,
    state: 'end',
    ber_pct: 0,
    loss_pct: 0,
  }
  const added = now >= echoAt ? [echo, sent] : [sent]
  const last_heard = [...added, ...s.last_heard].sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
  const dmr = s.station?.dmr
  return {
    ...s,
    last_heard,
    ...(s.station &&
      dmr && { station: { ...s.station, dmr: { ...dmr, parrot: [{ slot: SLOT, private_call: PARROT, network: DMR_NETWORK }] } } }),
  }
}
