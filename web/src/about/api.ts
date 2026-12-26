// The About page's API (#259): build facts, the update check and the
// third-party notices, each checked by a decoder before the page sees it.
import { CSRF_HEADER, csrfToken, sessionEnded } from '../auth/session.ts'
import { reportContact } from '../contact.ts'
import {
  array,
  bool,
  boundedArray,
  count,
  DecodeError,
  object,
  oneOf,
  optional,
  text,
  type Decoder,
} from '../decode.ts'
import { getJson, SIGNED_OUT_MESSAGE } from '../api.ts'
import { withBase } from '../base.ts'
import { requestFailed } from '../httpError.ts'

/** One pinned upstream program (`Upstream` in about.rs). */
export interface Upstream {
  name: string
  repo: string
  commit?: string
}

/** What kind of build: `Channel` in about.rs (#420). */
export type Channel = 'dev' | 'rc' | 'release'

/** What this build is (`Build` in about.rs). */
export interface Build {
  /** SemVer: `0.1.0`, `0.1.0-rc.1` or `0.1.0-dev.42+gfbe8c29`. */
  version: string
  channel: Channel
  commit?: string
  ref?: string
  built?: string
  image_tag?: string
  arch: string
  upstream: Upstream[]
}

export interface Release {
  tag: string
  url?: string
  published?: string
  newer: boolean
}

export interface Branch {
  name: string
  commit: string
  newer: boolean
  url?: string
}

export type CheckStatus = 'up_to_date' | 'update_available' | 'error'

/** One update check (`Check` in about.rs). */
export interface Check {
  checked_at: number
  automatic: boolean
  status: CheckStatus
  release?: Release
  branch?: Branch
  error?: string
}

export interface UpdateSettings {
  check_daily: boolean
  url: string
  last?: Check
}

/** `GET /api/v1/about`. `updates` is for signed-in users (decision 53):
 * an anonymous viewer gets the build alone. */
export interface About {
  build: Build
  updates?: UpdateSettings
}

/** A link from the server: only `http(s)://`, so a `javascript:` URL can
 * never reach an `href`. */
const webLink: Decoder<string> = (v, path) => {
  const s = text(512)(v, path)
  if (!/^https?:\/\//.test(s)) throw new DecodeError(path, 'a web link')
  return s
}

const commit: Decoder<string> = (v, path) => {
  const s = text(40)(v, path)
  if (!/^[0-9a-f]{7,40}$/.test(s)) throw new DecodeError(path, 'a commit id')
  return s
}

const upstream = object<Upstream>({ name: text(), repo: webLink, commit: optional(commit) })

const build = object<Build>({
  version: text(64),
  channel: oneOf<Channel>(['dev', 'rc', 'release']),
  commit: optional(commit),
  ref: optional(text(100)),
  built: optional(text(40)),
  image_tag: optional(text(100)),
  arch: text(20),
  upstream: boundedArray(upstream, 16),
})

const checkDecoder = object<Check>({
  checked_at: count,
  automatic: bool,
  status: oneOf<CheckStatus>(['up_to_date', 'update_available', 'error']),
  release: optional(
    object<Release>({ tag: text(100), url: optional(webLink), published: optional(text(40)), newer: bool }),
  ),
  branch: optional(object<Branch>({ name: text(100), commit, newer: bool, url: optional(webLink) })),
  error: optional(text(300)),
})

const aboutDecoder = object<About>({
  build,
  updates: optional(object<UpdateSettings>({ check_daily: bool, url: text(512), last: optional(checkDecoder) })),
})

export const decodeAbout = (v: unknown): About => aboutDecoder(v, 'about')
export const decodeCheck = (v: unknown): Check => checkDecoder(v, 'check')

export const ABOUT_PATH = '/api/v1/about'
export const CHECK_PATH = '/api/v1/about/check-update'

export const getAbout = (signal?: AbortSignal) => getJson(ABOUT_PATH, decodeAbout, signal)

/** Run the update check now (`POST /api/v1/about/check-update`). */
export async function checkForUpdates(): Promise<Check> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const csrf = csrfToken()
  if (csrf) headers[CSRF_HEADER] = csrf
  let res: Response
  try {
    res = await fetch(withBase(CHECK_PATH), { method: 'POST', headers })
  } catch {
    reportContact(false)
    throw new Error('The hotspot did not answer. Check it is powered and on the network.')
  }
  reportContact(true)
  if (res.status === 401) {
    sessionEnded()
    throw new Error(SIGNED_OUT_MESSAGE)
  }
  if (!res.ok) {
    const reply: unknown = await res.json().catch(() => undefined)
    throw new Error(requestFailed(CHECK_PATH, res.status, { reply, logs: true }))
  }
  return decodeCheck(await res.json())
}

// --- Third-party notices (scripts/third-party-notices.mjs) ----------------

export interface NoticePackage {
  name: string
  version: string
  license: string
  url?: string
}

export interface NoticeText {
  license: string
  text: string
  /** Indexes into `packages`. */
  packages: number[]
}

export interface Notices {
  source: string
  packages: NoticePackage[]
  texts: NoticeText[]
}

/** More than the image has (about 170 crates); a bigger file is cut. */
export const MAX_NOTICE_PACKAGES = 2000

const noticesDecoder = object<Notices>({
  source: text(),
  packages: array(
    object<NoticePackage>({ name: text(), version: text(), license: text(300), url: optional(webLink) }),
    MAX_NOTICE_PACKAGES,
  ),
  texts: array(
    object<NoticeText>({
      license: text(300),
      // Licence texts keep their line breaks: not `text()`, which folds them.
      text: (v, path) => {
        if (typeof v !== 'string') throw new DecodeError(path, 'text')
        return v.slice(0, 100_000)
      },
      packages: array(count, MAX_NOTICE_PACKAGES),
    }),
    MAX_NOTICE_PACKAGES,
  ),
})

export const decodeNotices = (v: unknown): Notices => noticesDecoder(v, 'notices')

/** The npm notices ship with the web UI; the Rust ones come from the image. */
export const NPM_NOTICES = '/third-party/npm.json'
export const RUST_NOTICES = '/third-party/rust.json'

/** A notices file, or `undefined` when this build has none: a 404, or a
 * static host's app page in its place (the public demo). */
export async function getNotices(url: string, signal?: AbortSignal): Promise<Notices | undefined> {
  const res = await fetch(withBase(url), { signal, headers: { Accept: 'application/json' } })
  if (res.status === 404) return undefined
  if (!res.ok) throw new Error(requestFailed(url, res.status))
  if (!res.headers.get('Content-Type')?.includes('json')) return undefined
  return decodeNotices(await res.json())
}
