// The YSF startup reflector as a searchable list (#353): an ARIA 1.2
// combobox with a listbox, filled from the host files the hotspot parses
// (`GET /api/v1/hostfiles/ysf-reflectors`): YSF reflectors, then FCS rooms,
// plus *None*. Typing filters by name, ID and description; arrows move,
// Enter picks, Escape closes. Free text stays possible: what is typed is
// kept on Enter or when the field is left, and a value the list doesn't
// have (a private reflector, a host file not downloaded yet) is kept and
// marked *Not in the host file*. Loaded on its own (StartupSection.tsx), so
// Settings' first paint doesn't wait for it.
import { useEffect, useId, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { age } from '../../format.ts'
import Icon from '../../icons.tsx'
import { t } from '../../i18n/index.ts'
import Link from '../../Link.tsx'
import ToneIcon from '../../ToneIcon.tsx'
import { SectionHeading, type SectionProps } from '../Fields.tsx'
import { deepEqual, diagnosticText, getIn } from '../model.ts'
import { pathText } from '../schema.ts'
import { setLocalError, setValue } from '../store.ts'
import './picker.css'
import { ageDays, arrivedReflectors, filterEntries, findEntry, loadReflectors, STALE_DAYS, type Entry, type Reflectors } from './reflectors.ts'

const PATH = ['ysf', 'startup']
const HOSTFILES = '/settings/hostfiles'

type Option = { kind: 'none' } | { kind: 'typed'; value: string } | { kind: 'entry'; entry: Entry }

/** The reflector list, loaded once for the page. */
function useReflectors(): { list?: Reflectors; now: number; error?: string; retry: () => void } {
  // A list that has already arrived is drawn at once, not a frame later.
  const [first] = useState(arrivedReflectors)
  const [list, setList] = useState<Reflectors | undefined>(first?.list)
  // When it arrived: the list's age is told from then.
  const [now, setNow] = useState(first?.at ?? 0)
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (attempt === 0 && first) return
    let live = true
    loadReflectors(attempt > 0).then(
      (r) => live && (setList(r), setNow(Date.now()), setError(undefined)),
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
    )
    return () => {
      live = false
    }
  }, [attempt, first])
  return { list, now, error, retry: () => setAttempt((n) => n + 1) }
}

/** What an entry shows under its name: its ID or server, and its words. */
function entryMeta(e: Entry): string {
  return e.detail ? `${e.id} · ${e.detail}` : e.id
}

export default function StartupPicker({ section, editor, errors }: SectionProps) {
  const spec = section.fields[0]!
  const id = useId()
  const listId = `${id}-list`
  const { list, now, error: loadError, retry } = useReflectors()
  const stored = getIn(editor.draft, PATH)
  const current = typeof stored === 'string' ? stored : ''
  // What is typed while the field is being edited; `null` shows the value.
  const [text, setText] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [left, setLeft] = useState(false)
  const query = text ?? ''

  const matches = useMemo(() => (list ? filterEntries(list, query) : undefined), [list, query])
  const options = useMemo(() => {
    const out: Option[] = []
    const typed = query.trim()
    if (typed === '') out.push({ kind: 'none' })
    else if (!findEntry(list, typed)) out.push({ kind: 'typed', value: typed })
    for (const entry of matches?.ysf ?? []) out.push({ kind: 'entry', entry })
    for (const entry of matches?.fcs ?? []) out.push({ kind: 'entry', entry })
    return out
  }, [list, matches, query])
  const at = Math.min(active, options.length - 1)
  const optId = (i: number) => `${id}-opt-${i}`

  useEffect(() => {
    if (open && at >= 0) document.getElementById(optId(at))?.scrollIntoView?.({ block: 'nearest' })
  })

  const commit = (value: string) => {
    const v = value.trim()
    setLocalError(PATH, undefined)
    setValue(PATH, v === '' ? undefined : v)
    setText(null)
    setOpen(false)
    setActive(-1)
  }
  const choose = (o: Option) => commit(o.kind === 'none' ? '' : o.kind === 'typed' ? o.value : o.entry.value)

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const down = e.key === 'ArrowDown'
      if (!open) {
        setOpen(true)
        setActive(e.altKey ? -1 : down ? 0 : options.length - 1)
        return
      }
      setActive(down ? Math.min(at + 1, options.length - 1) : Math.max(at - 1, 0))
    } else if (e.key === 'Enter') {
      // Never submits the form.
      e.preventDefault()
      if (open && at >= 0) choose(options[at]!)
      else if (text !== null) commit(text)
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault()
        setOpen(false)
        setActive(-1)
      } else if (text !== null) {
        e.preventDefault()
        setText(null)
      }
    }
  }

  // The field's mistakes, as the generic fields show them.
  const key = pathText(PATH)
  const unchanged = deepEqual(stored, getIn(editor.saved, PATH))
  const problems = [...(editor.local[key] ? [editor.local[key]!] : []), ...(errors.get(key) ?? []).map(diagnosticText)]
  const shown = left || unchanged ? problems : []
  const entry = findEntry(list, current)
  const unknown = list !== undefined && current !== '' && !entry
  const ids = {
    current: `${id}-current`,
    help: `${id}-help`,
    error: `${id}-error`,
    file: `${id}-file`,
    status: `${id}-status`,
  }
  const describedBy = [current !== '' && (entry || unknown) ? ids.current : '', ids.help, shown.length ? ids.error : '', ids.file]
    .filter(Boolean)
    .join(' ')

  const groupIds = { ysf: `${id}-g-ysf`, fcs: `${id}-g-fcs` }
  let n = 0
  const renderOption = (o: Option): ReactNode => {
    const i = n++
    const selected = i === at
    const props = {
      id: optId(i),
      role: 'option' as const,
      'aria-selected': selected,
      className: 'ysf-option',
      onMouseDown: (ev: MouseEvent) => ev.preventDefault(),
      onClick: () => choose(o),
      onMouseMove: () => at !== i && setActive(i),
    }
    if (o.kind === 'none')
      return (
        <div key={i} {...props}>
          {t('settings.ysfPick.none')}
        </div>
      )
    if (o.kind === 'typed')
      return (
        <div key={i} {...props}>
          {t('settings.ysfPick.useTyped', { value: o.value })}
        </div>
      )
    return (
      <div key={i} {...props}>
        <span className="ysf-name" translate="no">
          {o.entry.value}
        </span>{' '}
        <span className="ysf-meta">{entryMeta(o.entry)}</span>
      </div>
    )
  }
  const head = options.filter((o) => o.kind !== 'entry').map(renderOption)
  const ysfOpts = (matches?.ysf ?? []).map((entry) => renderOption({ kind: 'entry', entry }))
  const fcsOpts = (matches?.fcs ?? []).map((entry) => renderOption({ kind: 'entry', entry }))

  const status = !open || !matches
    ? ''
    : matches.total === 0
      ? t('settings.ysfPick.noMatch')
      : matches.capped
        ? t('settings.ysfPick.capped', { shown: matches.ysf.length + matches.fcs.length, total: matches.total })
        : t('settings.ysfPick.count', { count: matches.total })

  return (
    <section className="cfg-section" aria-labelledby={`${id}-title`}>
      {section.title && <SectionHeading id={`${id}-title`}>{t(section.title)}</SectionHeading>}
      <div className="cfg-field ysf-pick" data-kind="reflector" data-path={key}>
        <label htmlFor={id}>{t(spec.label)}</label>
        <span className="cfg-control">
          <input
            id={id}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && at >= 0 ? optId(at) : undefined}
            aria-describedby={describedBy}
            aria-invalid={shown.length > 0 || undefined}
            autoComplete="off"
            spellCheck={false}
            translate="no"
            className="mono"
            placeholder={t('settings.ysfPick.placeholder')}
            value={text ?? current}
            onChange={(e) => {
              setText(e.target.value)
              setOpen(true)
              setActive(-1)
            }}
            onKeyDown={onKeyDown}
            onBlur={() => {
              setLeft(true)
              if (text !== null && text.trim() !== current) commit(text)
              else {
                setText(null)
                setOpen(false)
                setActive(-1)
              }
            }}
          />
          <button
            type="button"
            className="icon-button ysf-toggle"
            tabIndex={-1}
            aria-label={t('settings.ysfPick.showList')}
            aria-expanded={open}
            aria-controls={listId}
            onMouseDown={(ev) => ev.preventDefault()}
            onClick={() => {
              document.getElementById(id)?.focus()
              if (open) {
                setOpen(false)
                setActive(-1)
              } else {
                setOpen(true)
              }
            }}
          >
            <Icon name={open ? 'up' : 'down'} />
          </button>
        </span>
        {open && (
          <div className="ysf-popup">
            <div role="listbox" id={listId} aria-label={t('settings.ysfPick.listLabel')}>
              {head}
              {ysfOpts.length > 0 && (
                <div role="group" aria-labelledby={groupIds.ysf}>
                  <div role="presentation" id={groupIds.ysf} className="ysf-group">
                    {t('settings.ysfPick.ysfGroup')}
                  </div>
                  {ysfOpts}
                </div>
              )}
              {fcsOpts.length > 0 && (
                <div role="group" aria-labelledby={groupIds.fcs}>
                  <div role="presentation" id={groupIds.fcs} className="ysf-group">
                    {t('settings.ysfPick.fcsGroup')}
                  </div>
                  {fcsOpts}
                </div>
              )}
            </div>
            {status && (
              <p className="detail ysf-count" aria-hidden="true">
                {status}
              </p>
            )}
          </div>
        )}
        <span className="visually-hidden" role="status" id={ids.status}>
          {status}
        </span>
        {entry && current !== '' && (
          <span className="detail cfg-help" id={ids.current}>
            {t(entry.group === 'ysf' ? 'settings.ysfPick.currentYsf' : 'settings.ysfPick.currentFcs', { meta: entryMeta(entry) })}
          </span>
        )}
        {unknown && (
          <span className="cfg-warn" id={ids.current}>
            <ToneIcon tone="warn" />
            <span>{t('settings.ysfPick.notListed')}</span>
          </span>
        )}
        {spec.help && (
          <span className="detail cfg-help" id={ids.help}>
            {t(spec.help)}
          </span>
        )}
        {shown.length > 0 && (
          <span className="cfg-error" id={ids.error}>
            <ToneIcon tone="error" />
            <span>{shown.join(' ')}</span>
          </span>
        )}
        <FileLine id={ids.file} list={list} now={now} error={loadError} retry={retry} />
      </div>
    </section>
  )
}

/** How old the list is, or why it is missing, with a way to fix it. */
function FileLine({ id, list, now, error, retry }: { id: string; list?: Reflectors; now: number; error?: string; retry: () => void }) {
  if (error) {
    return (
      <span className="cfg-warn ysf-file" id={id}>
        <ToneIcon tone="warn" />
        <span>
          {t('settings.ysfPick.loadFailed', { error })}{' '}
          <button type="button" className="button ghost" onClick={retry}>
            {t('settings.ysfPick.retry')}
          </button>
        </span>
      </span>
    )
  }
  if (!list) return <span className="detail ysf-file" id={id}>{t('settings.ysfPick.loading')}</span>
  const link = <Link to={HOSTFILES}>{t('settings.ysfPick.openHostfiles')}</Link>
  if (list.ysfState !== 'ok') {
    return (
      <span className="cfg-warn ysf-file" id={id}>
        <ToneIcon tone="warn" />
        <span>
          {t(list.ysfState === 'missing' ? 'settings.ysfPick.ysfMissing' : 'settings.ysfPick.ysfUnreadable')} {link}
        </span>
      </span>
    )
  }
  const days = ageDays(list, now)
  if (days !== undefined && days > STALE_DAYS) {
    return (
      <span className="cfg-warn ysf-file" id={id}>
        <ToneIcon tone="warn" />
        <span>
          {t('settings.ysfPick.stale', { count: days })} {link}
        </span>
      </span>
    )
  }
  return (
    <span className="detail ysf-file" id={id}>
      {list.updated === undefined
        ? t('settings.ysfPick.countsOnly', { ysf: list.ysf.length, fcs: list.fcs.length })
        : t('settings.ysfPick.fresh', { ysf: list.ysf.length, fcs: list.fcs.length, age: age(new Date(list.updated).toISOString(), now) })}
    </span>
  )
}
