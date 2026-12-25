// The browse view's list (#424, docs/ux.md → Link control → Browse): the
// rows a search and filters leave (`targets.ts`), windowed in a scroll box of
// their own so thousands of targets cost a screenful of rows (NFR-1).
// TargetBrowser.tsx puts the search and filters above it.
//
// Accessibility (decision 54): a grid, one Tab stop (roving tabindex), each
// row a *pick* button and a *star* toggle in cells of their own, so the star
// is a real button without nesting controls in an option. Arrow keys, Page
// Up/Down, Home and End move between rows, Left and Right between the two
// buttons, and typing a name's first letters jumps to it. When the last row
// goes (unstarred in *Favourites*), focus waits in the scroll box, so it is
// never lost to the page.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { moveFocus, rowWindow } from '../activity/virtual.ts'
import { t } from '../i18n/index.ts'
import Icon from '../icons.tsx'
import './browse-grid.css'
import { regionName, typeAhead, type Row, type Target } from './targets.ts'

/** A row's height until the first one is measured (CSS sets the real one). */
export const DEFAULT_ROW_PX = 56
/** The view's height until it is measured (jsdom never measures). */
export const DEFAULT_VIEW_PX = 384
/** Type-ahead forgets what was typed after this long without a key. */
export const TYPE_AHEAD_MS = 700

export interface BrowseGridProps {
  rows: readonly Row[]
  /** The grid's accessible name. */
  label: string
  /** How the keys work, in one sentence or two, ending with what Enter on
   * a row does; read with the grid, not shown. */
  keys: string
  /** The tag on the current target's row ("Linked now"). */
  current: string
  locale: string
  onPick: (target: Target) => void
  /** Star or unstar a row's target. */
  onStar: (row: Row) => void
  /** Picking does nothing while set (a request is running). */
  disabled?: boolean
  /** Unstarring takes the row out of the list (*Favourites*): focus goes to
   * the star that takes its place. */
  starRemoves?: boolean
  /** The list goes back to its top when this changes (the filters). */
  resetKey?: unknown
}

/** The focused cell: its row by `rowIds`, or none and the place it had. */
type Focus = { row?: string; i: number; col: 0 | 1 }
/** No cell focused yet: the Tab stop is the first row's pick button. */
const NO_FOCUS: Focus = { i: 0, col: 0 }

/** Each row's identity, unique in the list: its target's group, key and ID
 * (the host files repeat a name under different numbers), and a count on a
 * repeat of all three. */
function rowIds(rows: readonly Row[]): string[] {
  const seen = new Map<string, number>()
  return rows.map(({ target }) => {
    const id = `${target.group}\n${target.key}\n${target.id}`
    const n = seen.get(id) ?? 0
    seen.set(id, n + 1)
    return n === 0 ? id : `${id}\n${n}`
  })
}

/** The scroll box's view: where it is scrolled to and how tall it is.
 * Measured again when rows first appear, as nothing scrolls then. */
function useScrollView(box: RefObject<HTMLDivElement | null>, hasRows: boolean) {
  const [view, setView] = useState({ top: 0, height: DEFAULT_VIEW_PX })
  const [rowH, setRowH] = useState(DEFAULT_ROW_PX)
  useEffect(() => {
    const el = box.current!
    let frame = 0
    const measure = () => {
      frame = 0
      const h = el.querySelector<HTMLElement>('[role="row"]')?.offsetHeight
      if (h) setRowH(h)
      const next = { top: el.scrollTop, height: el.clientHeight || DEFAULT_VIEW_PX }
      setView((v) => (v.top === next.top && v.height === next.height ? v : next))
    }
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure)
    }
    schedule()
    el.addEventListener('scroll', schedule, { passive: true })
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : undefined
    resize?.observe(el)
    return () => {
      resize?.disconnect()
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', schedule)
    }
  }, [box, hasRows])
  return { view, rowH }
}

export default function BrowseGrid(props: BrowseGridProps) {
  const { rows, label, keys, current, locale, onPick, onStar, disabled, starRemoves, resetKey } = props
  const hint = `${useId()}-hint`
  const box = useRef<HTMLDivElement>(null)
  const { view, rowH } = useScrollView(box, rows.length > 0)
  const ids = useMemo(() => rowIds(rows), [rows])
  /** Focus is in the scroll box. */
  const [inside, setInside] = useState(false)

  // The focused cell, by its row's identity, so rows coming and going don't
  // move it to another target.
  const [focus, setFocus] = useState<Focus>(NO_FOCUS)
  const at = focus.row === undefined ? -1 : ids.indexOf(focus.row)
  // Its target filtered out while focus is elsewhere: the Tab stop goes back
  // to the top with the list. A row the star takes away keeps its place.
  const lost = at < 0 && focus.row !== undefined && !inside
  const cur = rows.length === 0 ? -1 : at >= 0 ? at : lost ? 0 : Math.min(focus.i, rows.length - 1)
  const col = lost ? 0 : focus.col
  /** Focus the cell at `cur` after the next render (it is drawn then). */
  const moveTo = useRef(false)
  const typed = useRef({ text: '', at: 0 })

  // Back to the top when the filters change: the Tab stop too, unless focus
  // is on a row (then it stays with that row's target).
  const [reset, setReset] = useState(resetKey)
  if (reset !== resetKey) {
    setReset(resetKey)
    if (!inside) setFocus(NO_FOCUS)
  }
  // No rows: forget the place, so the Tab stop is the first row's pick
  // button when rows return (not the star of the last row unstarred).
  if (rows.length === 0 && focus !== NO_FOCUS) setFocus(NO_FOCUS)
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0
  }, [resetKey])

  useLayoutEffect(() => {
    // The focused row was replaced under focus (a host-list refresh): the
    // browser drops focus to the page, so take it to the row in its place.
    const dropped = inside && document.activeElement === document.body
    if (!moveTo.current && !dropped) return
    moveTo.current = false
    // The last row went: the box holds focus until the page moves it.
    if (cur < 0) {
      box.current?.focus()
      return
    }
    const row = box.current?.querySelector<HTMLElement>(`[aria-rowindex="${cur + 1}"]`)
    row?.scrollIntoView?.({ block: 'nearest' })
    row?.querySelectorAll<HTMLElement>('button')[col]?.focus()
  })

  const go = (i: number, to: 0 | 1) => {
    moveTo.current = true
    setFocus({ row: ids[i], i, col: to })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The browser's and the system's shortcuts (Alt+Left is Back).
    if (e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      typed.current = { text: '', at: 0 }
      go(cur, e.key === 'ArrowLeft' ? 0 : 1)
      return
    }
    const next = moveFocus(e.key, cur, rows.length, Math.max(1, Math.floor(view.height / rowH) - 1))
    if (next !== undefined) {
      e.preventDefault()
      // Moving ends a typed name: a space after it presses the button.
      typed.current = { text: '', at: 0 }
      go(next, col)
      return
    }
    // Type-ahead: letters, digits and the like (shortcuts returned above); a
    // space only while a name is being typed and a name goes on with it
    // (otherwise it presses the button: picks the row or toggles its star).
    if (e.key.length !== 1) return
    const now = Date.now()
    const fresh = now - typed.current.at > TYPE_AHEAD_MS
    if (e.key === ' ' && (fresh || typeAhead(rows, cur, typed.current.text + ' ') < 0)) {
      typed.current = { text: '', at: 0 }
      return
    }
    const text = (fresh ? '' : typed.current.text) + e.key
    typed.current = { text, at: now }
    // A repeated first letter steps through the names that start with it.
    const repeat = text.length > 1 && [...text].every((ch) => ch === text[0])
    const found = repeat ? typeAhead(rows, cur + 1, e.key) : typeAhead(rows, text.length === 1 ? cur + 1 : cur, text)
    e.preventDefault()
    if (found >= 0) go(found, 0)
  }

  const pick = (row: Row) => {
    if (!disabled) onPick(row.target)
  }
  const star = (row: Row, i: number) => {
    const was = document.activeElement
    onStar(row)
    // The row goes: focus the star that takes its place (or the box, for the
    // last row), unless `onStar` has put focus somewhere already.
    if (starRemoves && row.favourite) {
      moveTo.current = document.activeElement === was
      setFocus({ row: undefined, i: Math.max(0, Math.min(i, rows.length - 2)), col: 1 })
    }
  }

  const win = rowWindow(rows.length, rowH, view.top, view.height, cur)

  return (
    <>
      <p id={hint} className="visually-hidden">
        {keys}
      </p>
      <div
        ref={box}
        className="browse-scroll"
        data-testid="browse-scroll"
        tabIndex={-1}
        onFocus={() => setInside(true)}
        onBlur={(e) => setInside(e.currentTarget.contains(e.relatedTarget))}
      >
        {rows.length > 0 && (
          <div
            role="grid"
            className="browse-grid"
            aria-label={label}
            aria-describedby={hint}
            aria-rowcount={rows.length}
            aria-colcount={2}
            style={{ height: win.height }}
            onKeyDown={onKeyDown}
          >
            {win.indices.map((i) => (
              <BrowseRow
                key={ids[i]}
                id={ids[i]!}
                row={rows[i]!}
                index={i}
                top={i * rowH}
                tabCol={i === cur ? col : -1}
                locale={locale}
                current={current}
                disabled={disabled}
                onPick={pick}
                onStar={star}
                onFocusCell={setFocus}
              />
            ))}
          </div>
        )}
      </div>
    </>
  )
}

interface BrowseRowProps {
  /** The row's identity (`rowIds`). */
  id: string
  row: Row
  index: number
  top: number
  /** Which cell is the grid's Tab stop, or -1 for none in this row. */
  tabCol: number
  locale: string
  current: string
  disabled?: boolean
  onPick: (row: Row) => void
  onStar: (row: Row, i: number) => void
  onFocusCell: (f: Focus) => void
}

/** One target: its name, number and words, region and tags as the pick
 * button's name (its visible text, WCAG 2.5.3), and its star. */
function BrowseRow(props: BrowseRowProps) {
  const { id, row, index, top, tabCol, locale, current, disabled, onPick, onStar, onFocusCell } = props
  const { target } = row
  const region = target.region ? regionName(target.region, locale) : undefined
  const meta = target.detail ? `${target.id} · ${target.detail}` : target.id
  const focusCell = useCallback(
    (col: 0 | 1) => onFocusCell({ row: id, i: index, col }),
    [onFocusCell, id, index],
  )
  return (
    <div
      role="row"
      aria-rowindex={index + 1}
      className="browse-row"
      data-current={row.current || undefined}
      style={{ transform: `translateY(${top}px)` }}
    >
      <div role="gridcell" className="browse-cell">
        <button
          type="button"
          className="browse-pick"
          tabIndex={tabCol === 0 ? 0 : -1}
          aria-disabled={disabled || undefined}
          onClick={() => onPick(row)}
          onFocus={() => focusCell(0)}
        >
          <span className="browse-line">
            <span className="browse-name" translate="no">
              {target.value}
            </span>
            {row.current && <> <span className="browse-tag">{current}</span></>}
            {row.recent && !row.current && (
              <>
                {' '}
                <span className="browse-tag browse-tag-muted">{t('links.browse.recentTag')}</span>
              </>
            )}
          </span>{' '}
          <span className="browse-meta">
            <span translate="no">{meta}</span>
            {region && <>{` · ${region}`}</>}
          </span>
        </button>
      </div>
      <div role="gridcell" className="browse-cell browse-star-cell">
        <button
          type="button"
          className="icon-button browse-star"
          tabIndex={tabCol === 1 ? 0 : -1}
          aria-pressed={row.favourite}
          aria-label={t('links.browse.star', { name: target.value })}
          onClick={() => onStar(row, index)}
          onFocus={() => focusCell(1)}
        >
          <Icon name="star" />
        </button>
      </div>
    </div>
  )
}
