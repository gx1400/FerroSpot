// `GET /api/v1/https` (#227, #229, #681): where HTTPS is at, for Settings →
// Security (#100 part C1). Signed in only; it never holds a key or secret.
import { getJson } from '../api.ts'
import { array, bool, DecodeError, finite, object, oneOf, optional, record, text, type Decoder } from '../decode.ts'

export const HTTPS_PATH = '/api/v1/https'

export const HTTPS_STATES = ['off', 'starting', 'serving', 'error'] as const
export type HttpsState = (typeof HTTPS_STATES)[number]

export const HTTPS_SOURCES = ['files', 'self_signed'] as const
export type HttpsSource = (typeof HTTPS_SOURCES)[number]

/** A problem with a stable `code` and its `params` (decision 57): the UI
 * words it from `settings.https.problem.<code>`; `message` and `next_step`
 * are the server's English, the fallback for a code this UI doesn't know. */
export interface HttpsProblem {
  code: string
  params: Record<string, string>
  message: string
  next_step: string
}

export interface CertInfo {
  /** DNS names and IP addresses the certificate is valid for. */
  names: string[]
  /** Seconds since 1970 (UTC). */
  not_before: number
  not_after: number
  fingerprint_sha256: string
  spki_sha256: string
  issuer: string
  self_signed: boolean
}

export interface HttpsStatus {
  enabled: boolean
  source?: HttpsSource
  state: HttpsState
  port?: number
  redirect_http: boolean
  /** The `FSP_TLS_*` variables in effect. */
  overridden_by_env: string[]
  certificate?: CertInfo
  last_error?: HttpsProblem
  /** Seconds since 1970. */
  last_error_at?: number
}

/** Most names kept: the config allows 16 extra names, plus the host's own. */
export const MAX_CERT_NAMES = 64

const LONG_TEXT = 512

const problemDecoder = object<HttpsProblem>({
  code: text(),
  params: record(text(LONG_TEXT), 8),
  message: text(LONG_TEXT),
  next_step: text(LONG_TEXT),
})

const certDecoder = object<CertInfo>({
  names: array(text(253), MAX_CERT_NAMES),
  not_before: finite,
  not_after: finite,
  fingerprint_sha256: text(),
  spki_sha256: text(),
  issuer: text(LONG_TEXT),
  self_signed: bool,
})

const port: Decoder<number> = (v, path) => {
  const n = finite(v, path)
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new DecodeError(path, 'a port from 1 to 65535')
  return n
}

const decoder = object<HttpsStatus>({
  enabled: bool,
  source: optional(oneOf(HTTPS_SOURCES)),
  state: oneOf(HTTPS_STATES),
  port: optional(port),
  redirect_http: bool,
  overridden_by_env: array(text(), 8),
  certificate: optional(certDecoder),
  last_error: optional(problemDecoder),
  last_error_at: optional(finite),
})

export const decodeHttps = (v: unknown): HttpsStatus => decoder(v, 'https')

export const getHttps = (signal?: AbortSignal) => getJson(HTTPS_PATH, decodeHttps, signal)
