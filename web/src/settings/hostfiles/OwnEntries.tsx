// The *Your own entries* box of a Host files row (#740, fs-ux's UI criteria
// sections B and C): the lines you add to a downloaded list, in the host
// file's own format, as one text box in the settings draft. Under it sit the
// one help line with its example and the hotspot's findings by line, each a
// button that selects its line in the box (in place of a line-number
// gutter). A screen reader hears the count once per check, politely.
import { useEffect, useId, useRef, useState } from 'react'
import { t } from '../../i18n/index.ts'
import { tRich } from '../../i18n/rich.tsx'
import { useDisplayPrefs } from '../../prefs/display.ts'
import Toggletip from '../../Toggletip.tsx'
import ToneIcon from '../../ToneIcon.tsx'
import { deepEqual, getIn, setIn } from '../model.ts'
import { setValue, type Editor } from '../store.ts'
import { isTable } from '../toml.ts'
import { SHOWN_ERRORS, toLines, type OwnErrors } from './own.ts'
import type { OwnSpec } from './rows.ts'

/** The box shows 3 lines when empty and grows to 12 (4 on a short screen,
 * settings.css), then scrolls inside. */
const MIN_ROWS = 3
const MAX_ROWS = 12

/** How long after the last keystroke the line being typed in is checked. */
export const TYPING_PAUSE_MS = 500

/** A table with nothing in it but empty tables. */
const bare = (v: unknown): boolean => isTable(v) && Object.values(v).every(bare)

interface Props {
  own: OwnSpec
  /** The element that names the list (*M17 reflectors*). */
  listId: string
  editor: Editor
  found: OwnErrors
  /** The line being typed in, from 1; none once the typing has paused or
   * the box is left. */
  onTyping: (line: number | undefined) => void
}

export default function OwnEntries({ own, listId, editor, found, onTyping }: Props) {
  const id = useId()
  const box = useRef<HTMLTextAreaElement>(null)
  // The line being typed in isn't called wrong while it is still being
  // written: it is checked after a pause, or when the box is left.
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined)
  const typingOn = (line?: number) => {
    clearTimeout(pause.current)
    onTyping(line)
    if (line !== undefined) pause.current = setTimeout(() => onTyping(undefined), TYPING_PAUSE_MS)
  }
  useEffect(() => () => clearTimeout(pause.current), [])
  const [{ help }] = useDisplayPrefs()
  const path = own.path.split('.')
  const value = getIn(editor.draft, path)
  const lines = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  // The text as typed, while it says the same as the draft (empty lines at
  // its end aren't kept); a draft set from elsewhere (discard) replaces it.
  const [typed, setTyped] = useState<string>()
  if (typed !== undefined && !deepEqual(toLines(typed), lines)) setTyped(undefined)
  const text = typed ?? lines.join('\n')
  // Said once per check: the count, or that it is fine now, never while the
  // hotspot is still looking at a keystroke. When the check itself failed,
  // only the browser's own count of mistakes is said, and nothing once it
  // finds none, never that all is fine: nobody checked that.
  const count =
    found.total > 0 ? t('settings.hostfiles.ownInvalid', { n: found.total }) : typed === undefined || editor.previewError ? '' : t('settings.hostfiles.ownFine')
  const [said, setSaid] = useState('')
  if (!editor.checking && said !== count) setSaid(count)

  const change = (next: string) => {
    setTyped(next)
    const now = toLines(next)
    if (deepEqual(now, lines)) return
    // An emptied box is the saved config's empty list, or no list at all,
    // and then no tables around it that the saved config doesn't have
    // either, so the draft is the saved config again.
    if (now.length > 0 || getIn(editor.saved, path) !== undefined) return setValue(path, now)
    const after = setIn(editor.draft, path, undefined)
    const created = (n: number) => getIn(editor.saved, path.slice(0, n)) === undefined && bare(getIn(after, path.slice(0, n)))
    let n = 1
    while (n < path.length && !created(n)) n++
    setValue(path.slice(0, n), undefined)
  }
  /** Into the box, with line `n` selected and in view. */
  const select = (n: number) => {
    const el = box.current!
    const all = el.value.split('\n')
    const start = all.slice(0, n - 1).reduce((sum, l) => sum + l.length + 1, 0)
    el.focus()
    el.setSelectionRange(start, start + (all[n - 1]?.length ?? 0))
    const height = parseFloat(getComputedStyle(el).lineHeight)
    if (height) el.scrollTop = Math.max(0, (n - 2) * height)
    el.scrollLeft = 0
  }

  // A box that grows while it is typed in stays clear of the status bar and
  // the review bar (its scroll margin, settings.css; WCAG 2.4.11).
  const rows = Math.min(MAX_ROWS, Math.max(MIN_ROWS, text.split('\n').length))
  useEffect(() => {
    if (document.activeElement === box.current) box.current?.scrollIntoView?.({ block: 'nearest' })
  }, [rows])

  const label = t('settings.hostfiles.own')
  const tip = t('settings.hostfiles.ownTip')
  const detailed = help === 'detailed'
  const invalid = found.total > 0
  const describedBy = [`${id}-help`, detailed && `${id}-tip`, invalid && `${id}-errors`].filter(Boolean).join(' ')
  const example = (
    <code translate="no" dir="ltr">
      {own.example}
    </code>
  )
  const mark = <ToneIcon key="mark" tone="error" />
  return (
    <div className="cfg-field hf-own" data-path={own.path}>
      <span className="cfg-label-row">
        <label id={`${id}-label`} htmlFor={id}>
          {label}
        </label>
        {!detailed && <Toggletip label={label} text={tip} />}
      </span>
      <textarea
        id={id}
        ref={box}
        className="mono"
        aria-labelledby={`${id}-label ${listId}`}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        rows={rows}
        wrap="off"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        dir="ltr"
        translate="no"
        value={text}
        onChange={(e) => {
          change(e.target.value)
          typingOn(e.target.value.slice(0, e.target.selectionStart).split('\n').length)
        }}
        onBlur={() => typingOn()}
      />
      <span className="detail cfg-help" id={`${id}-help`}>
        {tRich('settings.hostfiles.ownFormat', { fields: t(own.fields), example })}
      </span>
      {detailed && (
        <span className="detail cfg-help" id={`${id}-tip`}>
          {tip}
        </span>
      )}
      {invalid && (
        <ul className="hf-own-errors" id={`${id}-errors`}>
          {found.items.slice(0, SHOWN_ERRORS).map((e, i) => (
            <li key={i} className="cfg-error">
              {e.line ? (
                <button type="button" className="cfg-link" onClick={() => select(e.line!)}>
                  {mark}
                  <span>{e.text}</span>
                </button>
              ) : (
                [mark, <span key="text">{e.text}</span>]
              )}
            </li>
          ))}
          {found.total > SHOWN_ERRORS && <li className="detail">{t('settings.hostfiles.ownMore', { n: found.total - SHOWN_ERRORS })}</li>}
        </ul>
      )}
      <span className="visually-hidden" role="status">
        {said}
      </span>
    </div>
  )
}
