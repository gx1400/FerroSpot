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
import { apply as applyDraft, ApiError, getConfig, getSchema, preview, validate, type DmrFix, type Preview } from './api.ts'
import { changedPaths, deepEqual, setIn, withDmrFix } from './model.ts'
import { floatPaths, pathText, type Path, type Schema } from './schema.ts'
import { parseToml, stringifyToml, type Doc, type Value } from './toml.ts'

export type ApplyState =
  | { state: 'idle' }
  | { state: 'applying' }
  | { state: 'waiting'; busy: string[] }
  | { state: 'done'; restarted: string[]; restartFailed: number; fixed?: DmrFix }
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
  /** How many mistakes a hold in `local` stands for, where the browser has
   * checked the whole value itself (the lines of a host-file box): the
   * review bar counts these in place of the hotspot's findings on that
   * path, which are about an earlier draft while it checks. Others count 1. */
  localCount?: Readonly<Record<string, number>>
  /** The hotspot's verdict on the draft. */
  errors: ConfigDiagnostic[]
  more: number
  warnings: ConfigWarning[]
  checking: boolean
  /** What applying the draft would do; `undefined` while unknown. */
  preview?: Preview
  previewError?: string
  apply: ApplyState
  /** The DMR ID fix the hotspot proposes for the draft (#490), and whether
   * the user chose it: only then is the draft checked and applied with it. */
  dmrFix?: DmrFix
  useFix?: boolean
  /** The draft *Discard changes* dropped, for *Undo*, and how many changes
   * it had: kept until the next edit or until Settings is left (#337). */
  discarded?: { draft: Doc; count: number }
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
/** What the apply that waits for a call was sent. */
let pending: { draft: Doc; toml: string; fix?: DmrFix } | undefined

const sameFix = (a: DmrFix, b: DmrFix | undefined) => deepEqual(a, b)

/** Choose the hotspot's DMR ID fix (`true`) or keep the IDs as they are:
 * the draft is checked again, with the fix or without it. */
export function chooseFix(use: boolean): void {
  inFlight?.abort()
  update({ useFix: use })
  scheduleCheck()
}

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
  const localCount = { ...e.localCount }
  delete local[pathText(path)]
  delete localCount[pathText(path)]
  editor.set({ ...e, draft: setIn(e.draft, path, value), local, localCount, apply: idleAfterDone(e.apply), discarded: undefined })
  scheduleCheck()
}

/** Replace the whole draft (the setup's saved progress, #127), then ask
 * the hotspot about it. */
export function setDraft(draft: Doc): void {
  editor.set({ ...editor.get(), draft, local: {}, localCount: {}, apply: { state: 'idle' } })
  scheduleCheck()
}

/** A field's typed text that isn't a value yet: kept out of the draft, and
 * applying waits until it is fixed. `undefined` clears it. `count`: the
 * mistakes the browser found in the whole value, which the review bar then
 * counts in place of the hotspot's on this path (`Editor.localCount`). */
export function setLocalError(path: Path, message: string | undefined, count?: number): void {
  const e = editor.get()
  const key = pathText(path)
  if (e.local[key] === message && e.localCount?.[key] === (message === undefined ? undefined : count)) return
  const local = { ...e.local }
  const localCount = { ...e.localCount }
  if (message === undefined) delete local[key]
  else local[key] = message
  if (message === undefined || count === undefined) delete localCount[key]
  else localCount[key] = count
  update(message === undefined ? { local, localCount } : { local, localCount, discarded: undefined })
}

/** How many settings the draft changes: the hotspot's count once it has
 * answered about this draft, the browser's own while it is still checking
 * (the preview is then the previous draft's) or when there is no preview
 * (mistakes in the draft). */
export const changeCount = (e: Editor): number =>
  e.preview && !e.checking ? e.preview.changes.length + e.preview.more : changedPaths(e.saved, e.draft).length

/** Back to the config on the hotspot. The dropped draft is kept for
 * `undoDiscard`. Not while an apply runs or waits. */
export function discard(): void {
  const e = editor.get()
  if (isWorking(e)) return
  clearTimeout(timer)
  inFlight?.abort()
  const discarded = isDirty(e) ? { draft: e.draft, count: changeCount(e) } : undefined
  editor.set({ ...e, draft: e.saved, local: {}, localCount: {}, errors: [], more: 0, warnings: [], checking: false, preview: undefined, previewError: undefined, dmrFix: undefined, useFix: false, apply: { state: 'idle' }, discarded })
}

/** Bring the discarded draft back, whole. */
export function undoDiscard(): void {
  const e = editor.get()
  if (!e.discarded) return
  editor.set({ ...e, draft: e.discarded.draft, discarded: undefined })
  scheduleCheck()
}

/** Leaving Settings: the discarded draft can't come back any more. */
export function forgetDiscarded(): void {
  if (editor.get().discarded) update({ discarded: undefined })
}

/** Whether an apply is under way or waiting for a call to end. */
export const isWorking = (e: Editor) => e.apply.state === 'applying' || e.apply.state === 'waiting'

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
    let verdict = await validate(e.base, toml, ctrl.signal)
    if (stale()) return
    // The fix is proposed for the draft as it is; once chosen, the draft is
    // checked again with it, as long as the fix is still the one chosen.
    const dmrFix = verdict.fix
    const useFix = !!dmrFix && editor.get().useFix === true && (!e.dmrFix || sameFix(dmrFix, e.dmrFix))
    if (useFix) verdict = await validate(e.base, toml, ctrl.signal, true)
    if (stale()) return
    update({ errors: verdict.errors, more: verdict.more, warnings: verdict.warnings, dmrFix, useFix })
    if (verdict.errors.length > 0 || !isDirty(e)) {
      update({ checking: false, preview: undefined, previewError: undefined })
      return
    }
    const p = await preview(e.base, toml, ctrl.signal, useFix)
    if (stale()) return
    if ('changes' in p) update({ checking: false, preview: p, previewError: undefined })
    else update({ checking: false, errors: p.errors, more: p.more, preview: undefined })
  } catch (err) {
    if (stale()) return
    update({ checking: false, preview: undefined, previewError: err instanceof Error ? err.message : String(err) })
  }
}

/** Apply the draft. `idle`: once no call is on air on a mode the restarts
 * would interrupt; `cancelApply` stops the wait, and nothing changes. The
 * wait goes on whatever the page shows (#337): an edit made meanwhile is
 * not part of it, nor of an *Apply now instead*, and is a new change once
 * the apply has landed. */
export async function applyEditor(when: 'now' | 'idle'): Promise<void> {
  const e = editor.get()
  if (!e.base) return
  const sent = e.apply.state === 'waiting' && pending ? pending : { draft: e.draft, toml: draftToml(e), fix: e.useFix ? e.dmrFix : undefined }
  applying?.abort()
  const ctrl = (applying = new AbortController())
  pending = when === 'idle' ? sent : undefined
  update({ apply: when === 'idle' ? { state: 'waiting', busy: e.preview?.busy ?? [] } : { state: 'applying' } })
  try {
    const r = await applyDraft(e.base, sent.toml, when, ctrl.signal, !!sent.fix)
    if (ctrl.signal.aborted) return
    if (r.applied) {
      invalidate(CONFIG_STATUS_KEY)
      invalidate(SERVICES_KEY)
      // What was sent is what is saved now, with the fix if it was chosen.
      const applied = sent.fix ? withDmrFix(sent.draft, sent.fix) : sent.draft
      const edited = editor.get().draft !== sent.draft
      update({
        saved: applied,
        ...(!edited && { draft: applied }),
        missing: false,
        preview: undefined,
        dmrFix: undefined,
        useFix: false,
        apply: { state: 'done', restarted: r.restarted, restartFailed: r.restartFailed, ...(sent.fix && { fixed: sent.fix }) },
      })
      if (edited) scheduleCheck()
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
    if (applying === ctrl) {
      applying = undefined
      pending = undefined
    }
  }
}

/** Stop waiting for the call to end; nothing is applied. */
export function cancelApply(): void {
  applying?.abort()
  applying = undefined
  pending = undefined
  update({ apply: { state: 'idle' } })
}

/** For tests: forget everything. */
export function resetEditor(): void {
  clearTimeout(timer)
  inFlight?.abort()
  applying?.abort()
  pending = undefined
  editor.set(EMPTY)
}
