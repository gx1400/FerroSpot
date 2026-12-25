// Settings → Host files as rows (#740, fs-ux's UI criteria section A): each
// host file is one closed line, its name and what the hotspot has of it
// (*312,407 entries · checked 3 h ago*, from the System report), which opens
// on what can be set for that list. Rows open and close at once, with no
// animation. A link that names a row (`/settings/hostfiles#talkgroups`)
// opens it and puts the focus on its header.
import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { age } from '../../format.ts'
import Icon from '../../icons.tsx'
import { t } from '../../i18n/index.ts'
import { useHash } from '../../location.ts'
import { useQuery } from '../../query.ts'
import { getSystem, SYSTEM_KEY, type HostFileRow, type SystemReport } from '../../system/api.ts'
import { useNow } from '../../ticker.ts'
import ToneIcon from '../../ToneIcon.tsx'
import { Field, type SectionProps } from '../Fields.tsx'
import { HeadingLevel } from '../headingLevel.ts'
import { getIn } from '../model.ts'
import { setLocalError } from '../store.ts'
import { unsavedPaths } from '../words.ts'
import { entryCount, localErrors, ownErrors } from './own.ts'
import OwnEntries from './OwnEntries.tsx'
import { HOSTFILE_ROWS, linkedRow, type HostfileRow } from './rows.ts'

/** What the hotspot has of a list, as quiet text: plain words with ` · `
 * between them, each part only when known. */
function metaText(file: HostFileRow | undefined, own: number, now: number): string {
  const when = file?.checked ?? file?.fetched
  return [
    file?.entries !== undefined ? t('system.hostfiles.entries', { n: file.entries }) : undefined,
    own > 0 ? t('settings.hostfiles.ownCount', { n: own }) : undefined,
    file && when !== undefined
      ? t(file.source === 'image' ? 'system.hostfiles.dated' : 'system.hostfiles.checked', {
          ago: age(new Date(when * 1000).toISOString(), now),
        })
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
}

interface RowProps extends Pick<SectionProps, 'editor' | 'errors'> {
  row: HostfileRow
  report?: SystemReport
  now: number
  /** Unapplied changes to the row's settings. */
  changed: number
  /** A link named this row. */
  linked: boolean
}

function Row({ row, report, now, changed, linked, editor, errors }: RowProps) {
  const id = useId()
  const H = `h${useContext(HeadingLevel)}` as 'h2'
  // Closed until opened by hand, by a link, or by a mistake the hotspot
  // found in one of its fields. A mistake is never left hidden: one that
  // newly appears opens the row, even after it was closed by hand (as does
  // a link that newly names it), and a row closed with a mistake in it says
  // so on its header. A row closes only by hand, so it never shuts under
  // someone who has just fixed the field in it.
  // The hotspot's findings and the browser's own (text that isn't a value), as the
  // review bar counts them.
  const mistakes = row.fields.filter((f) => errors.has(f.path) || editor.local[f.path] !== undefined).length
  // The box of your own entries: what the draft holds, and the findings on
  // its lines, which the header counts whether open or closed. They are the
  // hotspot's once it has answered about this draft (its list is cut short
  // only when it has none for the box): its word is the truth. Until then,
  // and when it can't be asked, they are the browser's own, on the text as
  // it is now, so no finding names a line that has since moved; the line
  // being typed in waits for a pause (OwnEntries.tsx).
  const { own } = row
  const ownLines = own && getIn(editor.draft, own.path.split('.'))
  const lines = useMemo(() => (Array.isArray(ownLines) ? ownLines.map(String) : []), [ownLines])
  const [typing, setTyping] = useState<number>()
  const theirs = own && errors.get(own.path)
  const answered = !editor.checking && !editor.previewError && (!!theirs?.length || editor.more === 0)
  const found = useMemo(
    () => own && (answered ? ownErrors(theirs ?? [], own, lines) : localErrors(lines, own, typing)),
    [own, answered, theirs, lines, typing],
  )
  // A mistake the browser found holds *Review and apply* back like any text
  // that isn't a value, while this page shows it; the review bar counts its
  // lines, as the header does, in place of the hotspot's earlier answer.
  const held = own && !answered && found?.total ? t('settings.hostfiles.ownInvalid', { n: found.total }) : undefined
  const holding = own && editor.local[own.path]
  useEffect(() => {
    if (own) setLocalError(own.path.split('.'), held, held ? found?.total : undefined)
  }, [own, held, holding, found?.total])
  useEffect(() => () => void (own && setLocalError(own.path.split('.'), undefined)), [own])
  const mistaken = mistakes > 0 || !!found?.total
  const [state, setState] = useState({ open: linked || mistaken, linked, mistaken })
  if (state.linked !== linked || state.mistaken !== mistaken) {
    setState({ open: state.open || (linked && !state.linked) || (mistaken && !state.mistaken), linked, mistaken })
  }
  const opens = row.fields.length > 0 || !!own
  const open = opens && state.open
  // Once opened, the fields stay on the page (hidden while the row is
  // closed), so a field that was left still shows its mistake when the row
  // opens again (Fields.tsx shows a new mistake once the field is left).
  const [kept, setKept] = useState(open)
  if (open && !kept) setKept(true)
  const file = report?.hostfiles.find((h) => h.file === row.file)
  const meta = metaText(file, entryCount(lines), now)
  const sep = <span className="cfg-sep">{t('settings.list.changedSep')}</span>
  const line = (
    <>
      <span className="hf-text">
        <span className="hf-name" id={`${id}-name`}>
          {t(row.name)}
        </span>
        {!!found?.total && (
          <>
            {sep}{' '}
            <span className="hf-flag hf-flag-warn">
              <ToneIcon tone="warn" />
              {t('settings.hostfiles.ownInvalid', { n: found.total })}
            </span>
          </>
        )}
        {meta && (
          <>
            {sep} <span className="detail hf-meta">{meta}</span>
          </>
        )}
        {changed > 0 && (
          <>
            {sep} <span className="cfg-unsaved">{t('settings.list.changed', { count: changed })}</span>
          </>
        )}
        {mistakes > 0 && !open && (
          <>
            {sep}{' '}
            <span className="hf-flag">
              <ToneIcon tone="error" />
              {t('settings.hostfiles.mistakes', { count: mistakes })}
            </span>
          </>
        )}
      </span>
    </>
  )
  return (
    <div className="hf-row" id={`hostfiles-${row.id}`} data-testid={`hostfiles-row-${row.id}`}>
      <H className="hf-head" tabIndex={opens ? undefined : -1}>
        {opens ? (
          <button type="button" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setState({ ...state, open: !open })}>
            {line}
            <Icon name={open ? 'up' : 'down'} />
          </button>
        ) : (
          line
        )}
      </H>
      {opens && (
        <div className="hf-body" id={`${id}-body`} role="group" aria-labelledby={`${id}-name`} hidden={!open}>
          {kept && row.fields.map((f) => <Field key={f.path} spec={f} path={f.path.split('.')} editor={editor} errors={errors} />)}
          {kept && own && <OwnEntries own={own} listId={`${id}-name`} editor={editor} found={found!} onTyping={setTyping} />}
        </div>
      )}
    </div>
  )
}

/** The page's rows (HostfileSection.tsx loads them). */
export default function HostfileRows({ editor, errors }: SectionProps) {
  const load = useQuery(SYSTEM_KEY, getSystem)
  const report = load.state === 'ok' ? load.data : undefined
  const now = useNow()
  const linked = linkedRow(useHash())?.id
  // The same count the settings list shows for the page (words.ts).
  const changes = unsavedPaths(editor)
  // A link's row comes under the status bar with the focus on its header
  // (the button, or the heading of a row with nothing to open), once per
  // link, after the shell has moved focus to the page heading (App.tsx).
  const done = useRef<string>(undefined)
  useEffect(() => {
    if (linked === undefined) done.current = undefined
    if (linked === undefined || done.current === linked) return
    const timer = setTimeout(() => {
      done.current = linked
      const head = document.querySelector<HTMLElement>(`#hostfiles-${linked} .hf-head`)
      // The control itself: it carries the scroll margin that clears the
      // status bar (shell.css).
      const target = head?.querySelector('button') ?? head
      target?.scrollIntoView?.({ block: 'start' })
      target?.focus({ preventScroll: true })
    })
    return () => clearTimeout(timer)
  }, [linked])
  return (
    <div className="hf-rows" data-testid="hostfiles-rows">
      {HOSTFILE_ROWS.map((row) => (
        <Row
          key={row.id}
          row={row}
          report={report}
          now={now}
          changed={changes.filter((p) => p === row.own?.path || row.fields.some((f) => f.path === p)).length}
          linked={row.id === linked}
          editor={editor}
          errors={errors}
        />
      ))}
    </div>
  )
}
