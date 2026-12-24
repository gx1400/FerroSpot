// What Settings → Security's HTTPS section says (#100 part C1, fs-ux's UI
// criteria lines 4 to 7). Pure functions, unit-tested.
import { t, type MessageKey } from '../i18n/index.ts'
import en from '../i18n/en.json'
import type { HttpsProblem, HttpsStatus } from './api.ts'

/** The state line's tone: neutral for off, starting and on. */
export type HttpsTone = 'off' | 'pending' | 'ok' | 'warn' | 'error'

export interface StateLine {
  tone: HttpsTone
  /** The state, in bold. */
  state: string
  /** The words after it. */
  detail?: string
}

/** Line 4: one line per state. Serving with `last_error` is degraded: the
 * hotspot kept the pair it had (#227) and says so. */
export function stateLine(s: HttpsStatus): StateLine {
  switch (s.state) {
    case 'off':
      return { tone: 'off', state: t('settings.https.stateOff'), detail: t('settings.https.stateOffDetail') }
    case 'starting':
      return { tone: 'pending', state: t('settings.https.stateStarting') }
    case 'error':
      return { tone: 'error', state: t('settings.https.stateError') }
    case 'serving':
      if (s.last_error) {
        return { tone: 'warn', state: t('settings.https.stateDegraded'), detail: t('settings.https.stateDegradedDetail') }
      }
      return {
        tone: 'ok',
        state: s.port === undefined ? t('settings.https.stateOnNoPort') : t('settings.https.stateOn', { port: s.port }),
        detail:
          s.source === 'self_signed'
            ? t('settings.https.sourceSelfSigned')
            : s.source === 'files'
              ? t('settings.https.sourceFiles')
              : undefined,
      }
  }
}

const EN = en as unknown as Readonly<Record<string, string>>

/** Line 6: the problem and its next step in the reader's language, from the
 * problem's `code` (decision 55). A code this UI doesn't know, or a message
 * that can't be built from the params sent, falls back to the server's
 * English. */
export function problemWords(p: HttpsProblem): { message: string; next: string } {
  const key = `settings.https.problem.${p.code}`
  const nextKey = `${key}Next`
  const fallback = { message: p.message, next: p.next_step }
  if (!Object.hasOwn(EN, key) || !Object.hasOwn(EN, nextKey)) return fallback
  const wanted = [...`${EN[key]} ${EN[nextKey]}`.matchAll(/\{(\w+)/g)].map((m) => m[1]!)
  if (!wanted.every((name) => Object.hasOwn(p.params, name))) return fallback
  const say = t as (k: MessageKey, params: object) => string
  return { message: say(key as MessageKey, p.params), next: say(nextKey as MessageKey, p.params) }
}

const isIp = (name: string) => /^[0-9.]+$/.test(name) || name.includes(':')

/** `name` (from the certificate) covers `host`: the same name, or a `*.`
 * wildcard for exactly one more label. */
function covers(name: string, host: string): boolean {
  const n = name.toLowerCase()
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (n === h) return true
  if (!n.startsWith('*.') || isIp(h)) return false
  const dot = h.indexOf('.')
  return dot > 0 && h.slice(dot + 1) === n.slice(2)
}

/** Line 7: where *Open over HTTPS* goes, or `undefined` when it isn't shown:
 * HTTPS is on, this page came over plain HTTP, and a certificate name fits
 * (the page's own host, else the first DNS name). By IP with a certificate
 * that names no host, there is no link: it would only warn. */
export function openOverHttps(s: HttpsStatus, page: Pick<Location, 'protocol' | 'hostname' | 'pathname' | 'search' | 'hash'>): string | undefined {
  if (s.state !== 'serving' || s.last_error || s.port === undefined || !s.certificate) return undefined
  if (page.protocol !== 'http:') return undefined
  const names = s.certificate.names
  const host = names.some((n) => covers(n, page.hostname))
    ? page.hostname
    : names.find((n) => !isIp(n) && !n.startsWith('*.'))
  if (!host) return undefined
  const hostPart = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  const portPart = s.port === 443 ? '' : `:${s.port}`
  return `https://${hostPart}${portPart}${page.pathname}${page.search}${page.hash}`
}
