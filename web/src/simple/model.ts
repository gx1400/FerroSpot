// What the simple view shows (#36, docs/ux.md "Simple view"): which call is
// in the hero, the stats that were measured, and the Recent rows. Pure, so
// the page and a later `/screen` (#240) agree and the rules are unit-tested.
import { isKerchunk } from '../activity/noise.ts'
import type { Call } from '../feed.ts'
import { callBer, callDuration, callLoss, callRssi, isActive, list } from '../format.ts'
import { t } from '../i18n/index.ts'

/** Most Recent rows drawn; the page shows as many whole ones as fit. */
export const MAX_RECENT = 12

/** The hero: a call on air, the last caller while idle, nothing heard since
 * the hotspot started, or no first snapshot yet. */
export type Hero =
  | { state: 'active' | 'idle'; call: Call }
  | { state: 'empty' | 'loading'; call?: undefined }

export interface SimpleView {
  hero: Hero
  /** Newest first, without the hero's call and without short key-ups. */
  recent: Call[]
}

/**
 * `calls` is the snapshot's last-heard list, newest first, or `undefined`
 * before the first snapshot. `kerchunkS` is the display setting the Activity
 * card uses (0 shows every call), so the kiosk and the dashboard agree.
 */
export function simpleView(calls: readonly Call[] | undefined, kerchunkS: number, max = MAX_RECENT): SimpleView {
  if (calls === undefined) return { hero: { state: 'loading' }, recent: [] }
  const active = calls.find(isActive)
  const call = active ?? calls[0]
  if (call === undefined) return { hero: { state: 'empty' }, recent: [] }
  const recent = calls.filter((c) => c !== call && !isKerchunk(c, kerchunkS)).slice(0, max)
  return { hero: { state: active ? 'active' : 'idle', call }, recent }
}

export interface HeroStat {
  id: 'on-air' | 'rssi' | 'ber' | 'loss'
  label: string
  value: string
}

/**
 * The stats under an active call: only what was measured (#178), so a stat
 * without a reading is left out, never a dash. RF: on air, RSSI, BER.
 * Network: on air, packet loss. `live` is whether the stream is open: when
 * it isn't, nobody knows if the call is still on air, so the timer stops.
 */
export function heroStats(call: Call, now: number, live: boolean): HeroStat[] {
  const stats: HeroStat[] = [
    { id: 'on-air', label: t('simple.onAir'), value: live ? callDuration(call, now) : t('simple.wasOnAir') },
  ]
  if (call.source === 'rf') {
    if (call.rssi_dbm !== undefined) stats.push({ id: 'rssi', label: t('simple.rssi'), value: callRssi(call) })
    if (call.ber_pct !== undefined) stats.push({ id: 'ber', label: t('simple.ber'), value: callBer(call) })
  } else if (call.loss_pct !== undefined) {
    stats.push({ id: 'loss', label: t('simple.loss'), value: callLoss(call) })
  }
  return stats
}

/** `DMR slot 2`, `YSF`: the mode as a screen reader says it. */
export const modeWords = (call: Call): string =>
  call.slot ? t('simple.modeSlot', { mode: call.mode, slot: call.slot }) : call.mode

type AgeUnit = 'seconds' | 'minutes' | 'hours' | 'days'

function ageParts(iso: string, now: number): { unit: AgeUnit; n: number } | undefined {
  const when = Date.parse(iso)
  if (Number.isNaN(when)) return undefined
  const s = Math.max(0, Math.round((now - when) / 1000))
  if (s < 60) return { unit: 'seconds', n: s }
  if (s < 3600) return { unit: 'minutes', n: Math.floor(s / 60) }
  if (s < 86400) return { unit: 'hours', n: Math.floor(s / 3600) }
  return { unit: 'days', n: Math.floor(s / 86400) }
}

/** A Recent row's age as shown, `46 s` or `2 min`; empty when the start
 * time can't be read. */
export function rowAge(iso: string, now: number): string {
  const age = ageParts(iso, now)
  return age ? t(`simple.age.${age.unit}`, { n: age.n }) : ''
}

/** A Recent row as one phrase: `N0CALL, DMR slot 2, TG 312752, 46 seconds
 * ago`. The age is left out when the start time can't be read. */
export function rowName(call: Call, now: number): string {
  const age = ageParts(call.started, now)
  const parts = [call.from, modeWords(call), call.to.trim(), age ? t(`simple.ago.${age.unit}`, { n: age.n }) : '']
  return list(parts.filter((p) => p !== ''))
}
