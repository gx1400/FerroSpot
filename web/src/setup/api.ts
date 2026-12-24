// The first-run setup's draft (#127 part B): the step the user is on and the
// settings so far, kept on the hotspot so a reload or a restart doesn't lose
// them. `GET`/`PUT`/`DELETE /api/v1/setup/draft`, signed in only, the writes
// with the CSRF token (setup_draft.rs). The hotspot takes every password out
// before it stores a draft (decision 96), so the setup keeps a typed one in
// the page only.
import { getJson, REQUEST_TIMEOUT_MS, SIGNED_OUT_MESSAGE, TIMEOUT_MESSAGE } from '../api.ts'
import { CSRF_HEADER, csrfToken, sessionEnded } from '../auth/session.ts'
import { withBase } from '../base.ts'
import { isGatewayError, reportContact } from '../contact.ts'
import type { CurrentRadio } from '../currentRadio.ts'
import { DecodeError, object, type Decoder } from '../decode.ts'
import { noAnswer, requestFailed } from '../httpError.ts'
import { isTable, type Doc } from '../settings/toml.ts'

/** Where a radio's setup draft is (decision 32, docs/fleet.md): today every
 * radio is the local one, as for its config (`configBase`). */
export const setupDraftPath = (_radio: CurrentRadio): string => '/api/v1/setup/draft'

/** The only draft format so far (`VERSION` in setup_draft.rs). */
export const SETUP_DRAFT_VERSION = 1

/** Longest step id (`MAX_STEP_LEN` in setup_draft.rs). */
export const MAX_STEP_LEN = 32

export interface SetupDraft {
  version: typeof SETUP_DRAFT_VERSION
  /** The step the user is on. */
  step: string
  /** The settings so far, as the settings editor holds them. */
  config: Doc
}

const doc = (v: unknown, path: string): Doc => {
  if (!isTable(v)) throw new DecodeError(path, 'an object')
  return v
}

const version: Decoder<typeof SETUP_DRAFT_VERSION> = (v, path) => {
  if (v !== SETUP_DRAFT_VERSION) throw new DecodeError(path, String(SETUP_DRAFT_VERSION))
  return SETUP_DRAFT_VERSION
}

/** A step id: 1 to `MAX_STEP_LEN` of `a-z`, `0-9` and `-`, as the hotspot
 * checks it. */
export const isStepId = (s: string) => s.length <= MAX_STEP_LEN && /^[a-z0-9-]+$/.test(s)

const step: Decoder<string> = (v, path) => {
  if (typeof v !== 'string' || !isStepId(v)) throw new DecodeError(path, 'a step id')
  return v
}

const draftDecoder = object<SetupDraft>({ version, step, config: doc })

/** A reply of `GET`: `null` while there is no draft. */
export function decodeSetupDraft(v: unknown): SetupDraft | null {
  if (v === null) return null
  return draftDecoder(v, 'draft')
}

/** The saved draft, or `null` when there is none. */
export const getSetupDraft = (radio: CurrentRadio, signal?: AbortSignal) =>
  getJson(setupDraftPath(radio), decodeSetupDraft, signal)

/** `PUT` or `DELETE` the draft. Resolves to `true` once the hotspot has it,
 * or to a message to show, worded as every request helper words it
 * (httpError.ts). Never waits longer than `REQUEST_TIMEOUT_MS`, so the
 * setup's queue of writes (progress.ts) can't stall behind one. */
async function write(radio: CurrentRadio, method: 'PUT' | 'DELETE', body?: string): Promise<true | string> {
  const path = setupDraftPath(radio)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const csrf = csrfToken()
  if (csrf) headers[CSRF_HEADER] = csrf
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(withBase(path), { method, headers, body, signal: ctrl.signal })
  } catch {
    reportContact(false)
    return ctrl.signal.aborted ? TIMEOUT_MESSAGE : noAnswer()
  } finally {
    clearTimeout(timer)
  }
  reportContact(!isGatewayError(res.status))
  if (res.status === 401) {
    sessionEnded()
    return SIGNED_OUT_MESSAGE
  }
  if (res.ok) return true
  const reply: unknown = await res.json().catch(() => undefined)
  return requestFailed(path, res.status, { reply, logs: true })
}

/** Save `draft` as the setup's progress. */
export const saveSetupDraft = (radio: CurrentRadio, draft: SetupDraft) => write(radio, 'PUT', JSON.stringify(draft))

/** Drop the setup's progress: after its apply succeeds, or when setup is
 * started again from System. */
export const clearSetupDraft = (radio: CurrentRadio) => write(radio, 'DELETE')
