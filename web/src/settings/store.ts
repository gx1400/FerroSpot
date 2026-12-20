// The draft being edited, shared by every settings page (#40): one document
// for all of them, so a change on Station and one on Networks are reviewed
// and applied together, and nothing is lost when moving between pages. The
// hotspot checks the draft as it changes (`/validate`) and says what an
// apply would do (`/preview`), each a moment after the last keystroke, one
// request at a time.
import type { ConfigDiagnostic, ConfigWarning } from '../api.ts'
import { t } from '../i18n/index.ts'
import { invalidate } from '../query.ts'
import { CONFIG_STATUS_KEY, SERVICES_KEY } from '../queries.ts'
import { createStore } from '../store.ts'
import { apply as applyDraft, ApiError, getConfig, getSchema, preview, validate, type Preview } from './api.ts'
import { deepEqual, setIn } from './model.ts'
import { floatPaths, pathText, type Path, type Schema } from './schema.ts'
import { parseToml, stringifyToml, type Doc, type Value } from './toml.ts'

export type ApplyState =
  | { state: 'idle' }
  | { state: 'applying' }
  | { state: 'waiting'; busy: string[] }
  | { state: 'done'; restarted: string[]; restartFailed: number }
  | { state: 'busy'; busy: string[] }
  | { state: 'error'; message: string }

export interface Editor {
  load: 'idle' | 'loading' | 'ready' | 'error'
  loadError?: string
  base?: string
  schema?: Schema
  /** The config on the hotspot; `{}` when it has none yet. */
  saved: Doc
  /** No config file yet. */
  missing: boolean
  draft: Doc
  /** Fields whose typed text can't be a value (`12a` in a number), by path. */
  local: Readonly<Record<string, string>>
  /** The hotspot's verdict on the draft. */
  errors: ConfigDiagnostic[]
  more: number
  warnings: ConfigWarning[]
  checking: boolean
  /** What applying the draft would do; `undefined` while unknown. */
  preview?: Preview
  previewError?: string
  apply: ApplyState
}

const EMPTY: Editor = {
  load: 'idle',
  saved: {},
  missing: false,
  draft: {},
  local: {},
  errors: [],
  more: 0,
  warnings: [],
  checking: false,
  apply: { state: 'idle' },
}

export const editor = createStore<Editor>(EMPTY)

const update = (patch: Partial<Editor>) => editor.set({ ...editor.get(), ...patch })

/** How long after the last change the hotspot is asked. */
export const CHECK_DELAY_MS = 400

let timer: ReturnType<typeof setTimeout> | undefined
let inFlight: AbortController | undefined
let applying: AbortController | undefined

export const isDirty = (e: Editor) => !deepEqual(e.saved, e.draft)

/** The draft as TOML, the way the API takes it. */
export function draftToml(e: Editor = editor.get()): string {
  return stringifyToml(e.draft, e.schema ? floatPaths(e.schema) : undefined)
}

/** Read the config and its schema from the hotspot (once; `force` again). */
export async function loadEditor(base: string, force = false): Promise<void> {
  const e = editor.get()
  if (!force && e.base === base && (e.load === 'loading' || e.load === 'ready')) return
  update({ load: 'loading', base, loadError: undefined })
  try {
    const [text, schema] = await Promise.all([getConfig(base), e.schema && e.base === base ? e.schema : getSchema(base)])
    const saved = text === undefined ? {} : parseToml(text)
    editor.set({ ...EMPTY, load: 'ready', base, schema, saved, draft: saved, missing: text === undefined })
  } catch (err) {
    update({ load: 'error', loadError: err instanceof ApiError ? err.message : t('settings.api.unreadable') })
  }
}

/** Set one setting of the draft (`undefined` leaves it out). */
export function setValue(path: Path, value: Value | undefined): void {
  const e = editor.get()
  const local = { ...e.local }
  delete local[pathText(path)]
  editor.set({ ...e, draft: setIn(e.draft, path, value), local, apply: idleAfterDone(e.apply) })
  scheduleCheck()
}

/** A field's typed text that isn't a value yet: kept out of the draft, and
 * applying waits until it is fixed. `undefined` clears it. */
export function setLocalError(path: Path, message: string | undefined): void {
  const e = editor.get()
  const key = pathText(path)
  if (e.local[key] === message) return
  const local = { ...e.local }
  if (message === undefined) delete local[key]
  else local[key] = message
  update({ local })
}

/** Back to the config on the hotspot. */
export function discard(): void {
  const e = editor.get()
  clearTimeout(timer)
  inFlight?.abort()
  editor.set({ ...e, draft: e.saved, local: {}, errors: [], more: 0, warnings: [], checking: false, preview: undefined, previewError: undefined, apply: { state: 'idle' } })
}

const idleAfterDone = (a: ApplyState): ApplyState => (a.state === 'done' || a.state === 'error' || a.state === 'busy' ? { state: 'idle' } : a)

function scheduleCheck() {
  clearTimeout(timer)
  update({ checking: true })
  timer = setTimeout(() => void check(), CHECK_DELAY_MS)
}

/** Ask the hotspot about the draft now: its mistakes, then, for a valid
 * draft that differs from the saved config, what an apply would do. */
export async function check(): Promise<void> {
  const e = editor.get()
  if (!e.base) return
  inFlight?.abort()
  const ctrl = (inFlight = new AbortController())
  const toml = draftToml(e)
  const stale = () => ctrl.signal.aborted || editor.get().draft !== e.draft
  try {
    const verdict = await validate(e.base, toml, ctrl.signal)
    if (stale()) return
    update({ errors: verdict.errors, more: verdict.more, warnings: verdict.warnings })
    if (verdict.errors.length > 0 || !isDirty(e)) {
      update({ checking: false, preview: undefined, previewError: undefined })
      return
    }
    const p = await preview(e.base, toml, ctrl.signal)
    if (stale()) return
    if ('changes' in p) update({ checking: false, preview: p, previewError: undefined })
    else update({ checking: false, errors: p.errors, more: p.more, preview: undefined })
  } catch (err) {
    if (stale()) return
    update({ checking: false, preview: undefined, previewError: err instanceof Error ? err.message : String(err) })
  }
}

/** Apply the draft. `idle`: once no call is on air on a mode the restarts
 * would interrupt; `cancelApply` stops the wait, and nothing changes. */
export async function applyEditor(when: 'now' | 'idle'): Promise<void> {
  const e = editor.get()
  if (!e.base) return
  applying?.abort()
  const ctrl = (applying = new AbortController())
  update({ apply: when === 'idle' ? { state: 'waiting', busy: e.preview?.busy ?? [] } : { state: 'applying' } })
  try {
    const r = await applyDraft(e.base, draftToml(e), when, ctrl.signal)
    if (ctrl.signal.aborted) return
    if (r.applied) {
      invalidate(CONFIG_STATUS_KEY)
      invalidate(SERVICES_KEY)
      // What was sent is what is saved now: a field edited while the apply
      // waited for a call stays a change against it.
      const applied = e.draft
      update({ saved: applied, missing: false, preview: undefined, apply: { state: 'done', restarted: r.restarted, restartFailed: r.restartFailed } })
      // The hotspot's own copy (secrets as placeholders again), quietly.
      void getConfig(e.base).then(
        (text) => {
          if (text === undefined || editor.get().draft !== applied) return
          const saved = parseToml(text)
          update({ saved, draft: saved })
        },
        () => {},
      )
    } else if ('busy' in r) {
      update({ apply: { state: 'busy', busy: r.busy } })
    } else {
      update({ errors: r.errors, more: r.more, apply: { state: 'error', message: t('settings.apply.refused') } })
    }
  } catch (err) {
    if (ctrl.signal.aborted) return
    update({ apply: { state: 'error', message: err instanceof Error ? err.message : String(err) } })
  } finally {
    if (applying === ctrl) applying = undefined
  }
}

/** Whether an apply is under way or waiting for a call to end. */
export const isWorking = (e: Editor) => e.apply.state === 'applying' || e.apply.state === 'waiting'

/** Stop waiting for the call to end; nothing is applied. */
export function cancelApply(): void {
  applying?.abort()
  applying = undefined
  update({ apply: { state: 'idle' } })
}

/** For tests: forget everything. */
export function resetEditor(): void {
  clearTimeout(timer)
  inFlight?.abort()
  applying?.abort()
  editor.set(EMPTY)
}
