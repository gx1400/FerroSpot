// The config API the editor uses (docs/architecture.md "API"): read the
// config and its schema, check a draft, preview it, apply it now or when the
// calls end. Signed in only; every write carries the CSRF token (docs/
// auth.md). Replies pass the decoders before the editor sees them.
import { REQUEST_TIMEOUT_MS, SIGNED_OUT_MESSAGE, type ConfigDiagnostic, type ConfigWarning } from '../api.ts'
import { CSRF_HEADER, csrfToken, sessionEnded } from '../auth/session.ts'
import { isGatewayError, reportContact } from '../contact.ts'
import type { CurrentRadio } from '../currentRadio.ts'
import {
  bool,
  boundedArray,
  cleanText,
  count,
  diagnosticDecoder,
  MAX_DIAGNOSTICS,
  object,
  oneOf,
  optional,
  text,
  warningDecoder,
} from '../decode.ts'
import { requestFailed } from '../httpError.ts'
import { t } from '../i18n/index.ts'
import type { Schema } from './schema.ts'
import { withBase } from '../base.ts'

/** Where a radio's config API is (decision 32, docs/fleet.md): the pages
 * read the radio from the current-radio context and ask here, so a hub
 * (#181) changes this one function. Today every radio is the local one. */
export const configBase = (_radio: CurrentRadio): string => '/api/v1/config'

export const MAX_CHANGES = 500

export interface Change {
  path: string
  kind: 'added' | 'removed' | 'changed'
  /** The values as short text; absent for a secret or a missing value. */
  old?: string
  new?: string
  secret: boolean
}

/** What applying a draft would do (`POST /config/preview`). */
export interface Preview {
  changes: Change[]
  more: number
  /** Services the apply restarts, broker first. */
  restarts: string[]
  /** Modes with a call on air that those restarts would cut off (#179). */
  busy: string[]
}

/** The fix the hotspot proposes for a station ID that is a BrandMeister
 * login ID (#490, decision 97): the station ID becomes `station_id`, and
 * network `network` logs in with the suffix `essid` instead (its `id`, when
 * it is `old`, goes). Made only when the draft is sent with `?fix=dmr_id`. */
export interface DmrFix {
  old: number
  station_id: number
  essid: number
  network: number
  network_name: string
}

const fixDecoder = object<DmrFix>({ old: count, station_id: count, essid: count, network: count, network_name: text(64) })

/** A draft the hotspot refused: its mistakes, and how many more; `fix`
 * when it proposes one. */
export interface Refusal {
  errors: ConfigDiagnostic[]
  more: number
  fix?: DmrFix
}

/** `?fix=dmr_id`, or `&` after a query: the user chose the fix (#490). */
const fixQuery = (fix: boolean | undefined, after = '?') => (fix ? `${after}fix=dmr_id` : '')

/** One value of a change as short text: JSON is close enough to how the
 * settings read (`true`, `438800000`, `[1, 2]`); strings without quotes. */
function valueText(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined
  return cleanText(typeof v === 'string' ? v : JSON.stringify(v).replaceAll(',', ', '), 80)
}

const changeDecoder = (v: unknown, path: string): Change => {
  const c = object<{ path: string; kind: Change['kind']; secret?: boolean }>({
    path: text(),
    kind: oneOf(['added', 'removed', 'changed'] as const),
    secret: optional(bool),
  })(v, path)
  const raw = v as { old?: unknown; new?: unknown }
  const secret = c.secret === true
  const old = secret ? undefined : valueText(raw.old)
  const now = secret ? undefined : valueText(raw.new)
  return {
    path: c.path,
    kind: c.kind,
    secret,
    ...(old !== undefined && { old }),
    ...(now !== undefined && { new: now }),
  }
}

interface PreviewWire {
  changes: Change[]
  more: number
  restarts: string[]
  busy?: string[]
}
const previewDecoder = object<PreviewWire>({
  changes: boundedArray(changeDecoder, MAX_CHANGES),
  more: count,
  restarts: boundedArray(text(), 16),
  busy: optional(boundedArray(text(), 16)),
})

interface RefusalWire {
  errors: ConfigDiagnostic[]
  more?: number
}
const refusalDecoder = object<RefusalWire>({
  errors: boundedArray(diagnosticDecoder, MAX_DIAGNOSTICS),
  more: optional(count),
})

/** The hotspot's verdict on a draft: mistakes (none: valid) and warnings. */
export interface Verdict extends Refusal {
  warnings: ConfigWarning[]
}
const verdictDecoder = object<{ warnings?: ConfigWarning[] }>({
  warnings: optional(boundedArray(warningDecoder, MAX_DIAGNOSTICS)),
})

/** A failed request, in words for the page. */
export class ApiError extends Error {}

const UNREACHABLE = () => t('settings.api.unreachable')

/** A reply that isn't a success, in words (httpError.ts): the settings pages
 * are signed in, so a server fault points at System → Logs. */
const failed = (url: string, res: Response, reply?: unknown) =>
  new ApiError(requestFailed(url, res.status, { reply, logs: true }))

async function send(
  url: string,
  init: RequestInit & { timeoutMs?: number },
): Promise<Response> {
  const ctrl = new AbortController()
  const outer = init.signal
  const abort = () => ctrl.abort()
  if (outer?.aborted) abort()
  outer?.addEventListener('abort', abort, { once: true })
  let timedOut = false
  const timer =
    init.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true
          abort()
        }, init.timeoutMs)
  const headers: Record<string, string> = { Accept: 'application/json', ...(init.headers as Record<string, string>) }
  const csrf = csrfToken()
  if (csrf && init.method && init.method !== 'GET') headers[CSRF_HEADER] = csrf
  try {
    const res = await fetch(withBase(url), { ...init, headers, signal: ctrl.signal })
    reportContact(!isGatewayError(res.status))
    if (res.status === 401) {
      sessionEnded()
      throw new ApiError(SIGNED_OUT_MESSAGE)
    }
    return res
  } catch (err) {
    if (err instanceof ApiError) throw err
    if (outer?.aborted) throw err
    reportContact(false)
    throw new ApiError(timedOut ? t('settings.api.timeout') : UNREACHABLE())
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', abort)
  }
}

async function body(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return undefined
  }
}

/** The config as TOML with its secrets as placeholders; `undefined` when
 * there is no config file yet. */
export async function getConfig(base: string, signal?: AbortSignal): Promise<string | undefined> {
  const res = await send(base, { signal, timeoutMs: REQUEST_TIMEOUT_MS, headers: { Accept: 'application/toml' } })
  if (res.status === 404) return undefined
  if (res.status === 409) throw new ApiError(t('settings.api.fileBroken'))
  if (!res.ok) throw failed(base, res, await body(res))
  return res.text()
}

export async function getSchema(base: string, signal?: AbortSignal): Promise<Schema> {
  const res = await send(`${base}/schema`, { signal, timeoutMs: REQUEST_TIMEOUT_MS })
  const v = res.ok ? await body(res) : undefined
  if (typeof v !== 'object' || v === null || typeof (v as Schema).properties !== 'object') {
    throw res.ok ? new ApiError(t('settings.api.unreadable')) : failed(`${base}/schema`, res)
  }
  return v as Schema
}

const TOML = { 'Content-Type': 'application/toml' }

function refusal(v: unknown): Refusal {
  let r: RefusalWire
  try {
    r = refusalDecoder(v, 'refusal')
  } catch {
    throw new ApiError(t('settings.api.unreadable'))
  }
  let fix: DmrFix | undefined
  try {
    fix = fixDecoder((v as { fix?: unknown }).fix, 'fix')
  } catch {
    // No fix, or one the page can't read: the mistakes still stand.
  }
  return { errors: r.errors, more: r.more ?? 0, ...(fix && { fix }) }
}

/** The draft's mistakes (none: `[]`) and warnings; `fix`: with the DMR ID
 * fix made (#490). */
export async function validate(base: string, toml: string, signal?: AbortSignal, fix?: boolean): Promise<Verdict> {
  const res = await send(`${base}/validate${fixQuery(fix)}`, { method: 'POST', body: toml, headers: TOML, signal, timeoutMs: REQUEST_TIMEOUT_MS })
  if (res.ok) {
    let warnings: ConfigWarning[] = []
    try {
      warnings = verdictDecoder(await body(res), 'verdict').warnings ?? []
    } catch {
      // Warnings are advice: a reply without readable ones is still valid.
    }
    return { errors: [], more: 0, warnings }
  }
  const v = await body(res)
  if (res.status === 422) return { ...refusal(v), warnings: [] }
  throw failed(`${base}/validate`, res, v)
}

/** What applying the draft would do, or its mistakes. */
export async function preview(base: string, toml: string, signal?: AbortSignal, fix?: boolean): Promise<Preview | Refusal> {
  const res = await send(`${base}/preview${fixQuery(fix)}`, { method: 'POST', body: toml, headers: TOML, signal, timeoutMs: REQUEST_TIMEOUT_MS })
  const v = await body(res)
  if (res.status === 422) return refusal(v)
  if (!res.ok) throw failed(`${base}/preview`, res, v)
  try {
    const p = previewDecoder(v, 'preview')
    return { ...p, busy: p.busy ?? [] }
  } catch {
    throw new ApiError(t('settings.api.unreadable'))
  }
}

export type Applied =
  | { applied: true; restarted: string[]; restartFailed: number; waited: boolean }
  | ({ applied: false } & Refusal)
  | { applied: false; busy: string[] }

const reportDecoder = object<{ restarted: string[]; restart_errors: string[] }>({
  restarted: boundedArray(text(), 16),
  restart_errors: boundedArray(text(300), 16),
})

/** How long an apply that doesn't wait may take: up to five restarts of
 * 10 s each on the server. */
export const APPLY_TIMEOUT_MS = 60_000

/** Apply the draft, now or once no call is on air on a mode it interrupts
 * (`?when=idle`, held by the server for up to 10 minutes; `signal` drops
 * the wait). `fix`: with the DMR ID fix made (#490). */
export async function apply(base: string, toml: string, when: 'now' | 'idle', signal?: AbortSignal, fix?: boolean): Promise<Applied> {
  const res = await send(`${base}?when=${when}${fixQuery(fix, '&')}`, {
    method: 'PUT',
    body: toml,
    headers: TOML,
    signal,
    timeoutMs: when === 'now' ? APPLY_TIMEOUT_MS : undefined,
  })
  const v = (await body(res)) as { report?: unknown; waited?: unknown; busy?: unknown; error?: unknown } | undefined
  if (res.ok) {
    try {
      const r = reportDecoder(v?.report, 'report')
      return { applied: true, restarted: r.restarted, restartFailed: r.restart_errors.length, waited: v?.waited === true }
    } catch {
      throw new ApiError(t('settings.api.unreadable'))
    }
  }
  if (res.status === 422) return { applied: false, ...refusal(v) }
  if (res.status === 409 && Array.isArray(v?.busy)) {
    return { applied: false, busy: v.busy.filter((m): m is string => typeof m === 'string').map((m) => cleanText(m, 16)) }
  }
  if (res.status === 403) throw new ApiError(t('settings.api.forbidden'))
  throw failed(base, res, v)
}
