import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react'
import { useAvailableCards } from '../dashboard/availability.ts'
import { cardPref } from '../dashboard/collapse.ts'
import FirstStart from '../dashboard/FirstStart.tsx'
import { LiveCard } from '../dashboard/live.tsx'
import { migrateSatellitesPref } from '../dashboard/migrate.ts'
import { t } from '../i18n/index.ts'
import { focusAfterHide, focusAfterShow } from '../dashboard/editFocus.ts'
import { COLUMNS } from '../dashboard/grid/breakpoints.ts'
import { hideCard, serializeGrid, showCard, type GridLayout } from '../dashboard/grid/store.ts'
import { useGridBreakpoint } from '../dashboard/grid/useBreakpoint.ts'
import { editCard, editSaid, limitsOn, type EditOp } from '../dashboard/grid/edit.ts'
import { fitRows } from '../dashboard/grid/pointer.ts'
import { cellStyle, drawnItems, FOLDED_LIMITS, layoutAt, modeOff, storedGrid } from '../dashboard/grid/view.ts'
import { GridEditBar, GridHandle, KEYS_HINT_ID, type CardEditing } from '../dashboard/GridEdit.tsx'
import { draggedStyle, inOrder, rowMetrics, useGridDrag } from '../dashboard/useGridDrag.ts'
import {
  applyTileBounds,
  clearTileBounds,
  fitHeight,
  foldedHeight,
  markCellOverflow,
  measureSlot,
  onTileScroll,
  pagerBounds,
  scrollAtOnce,
  type SlotSize,
} from '../dashboard/tileScroll.ts'
import {
  CARD_IDS,
  CARDS,
  defaultPaged,
  DESKTOP_SPECS,
  hidePaged,
  loadPage,
  loadPaged,
  moveInPage,
  moveToPage,
  packHeight,
  pageLabel,
  pagesByHeight,
  pagerColumns,
  pagerOrder,
  readLayout,
  readNarrow,
  resized,
  savePage,
  savePaged,
  showPaged,
  sizeIn,
  sizePaged,
  sizesOf,
  variantOf,
  withPages,
  writeLayout,
  writeNarrow,
  type CardId,
  type CardSize,
  type CardSizes,
  type PagedDevice,
  type PagedLayout,
  type Variant,
} from '../dashboard/layout.ts'
import { layoutChanged, layoutEnforced, useLayoutSync } from '../dashboard/layoutSync.ts'
import { EnforcedNote } from '../dashboard/Enforced.tsx'
import { useAuth } from '../auth/session.ts'
import { useStore } from '../store.ts'
import { ImportResult, LayoutOptions } from '../dashboard/LayoutOptions.tsx'
import { useLayoutShare } from '../dashboard/layoutShare.ts'
import { reducedMotion, useDeviceClass, useShort, useTallWide, type DeviceClass } from '../deviceClass.ts'
import { list } from '../format.ts'
import Icon, { type IconName } from '../icons.tsx'
import SetupEntry from '../setup/entry.tsx'

/** Draws one card, each inside its own error boundary (TileBoundary): a fault
 * in one card leaves the others up; the page's ErrorBoundary (App.tsx) is the
 * fallback above them. */
type RenderCard = (id: CardId, variant: Variant, size?: CardSize) => React.ReactNode

function IconButton({
  icon,
  label,
  onClick,
  disabled,
  hides,
}: {
  icon: IconName
  label: string
  onClick: () => void
  disabled?: boolean
  /** The card this *Hide* button hides (where focus goes after a hide). */
  hides?: CardId
}) {
  return (
    <button type="button" className="icon-button" aria-label={label} title={label} onClick={onClick} disabled={disabled} data-hide={hides}>
      <Icon name={icon} />
    </button>
  )
}

/** A card's size on the pager (#811), the second row of its edit bar: a
 * native radio per size it offers, Compact · Normal · Tall, so Tab reaches
 * the checked one and the arrow keys choose. Only on cards that offer more
 * than Normal; nothing in view mode says which size a card is. */
function SizeControl({ id, size, onSize }: { id: CardId; size: CardSize; onSize: (size: CardSize) => void }) {
  const name = useId()
  const sizes = sizesOf(id)
  if (sizes.length < 2) return null
  return (
    <fieldset className="size-control" data-testid={`size-${id}`}>
      <legend className="visually-hidden">{t('dashboard.size.legend', { card: CARDS[id].title })}</legend>
      {sizes.map((s) => (
        <label key={s} className="size-segment">
          <input type="radio" className="visually-hidden" name={name} value={s} checked={s === size} onChange={() => onSize(s)} />
          {s === size && <Icon name="check" />}
          {t(`dashboard.size.${s}`)}
        </label>
      ))}
    </fieldset>
  )
}

/** What the toolbar's polite status line says; `n` counts the messages. */
interface Said {
  n: number
  text: string
}

/** Where the focus goes once the new layout is drawn. */
type Refocus = { hid: CardId; order: readonly CardId[] } | { shown: CardId; chips: readonly CardId[] }

/** Hiding a card in edit mode takes its *Hide* button with it, and showing one
 * takes its *Show* chip: once the new layout is drawn, the keyboard focus it
 * had moves on (`focusAfterHide`, `focusAfterShow`), and the status line says
 * what happened, until edit mode ends. The same line says each move and
 * resize on the desktop grid (`tell`). `toolbar` is the Toolbar's root. */
function useEditFocus(toolbar: RefObject<HTMLDivElement | null>, editing: boolean) {
  const [said, setSaid] = useState<Said>({ n: 0, text: '' })
  // Each edit session starts silent: the last one's message isn't new news.
  const [was, setWas] = useState(editing)
  if (was !== editing) {
    setWas(editing)
    if (!editing && said.text !== '') setSaid({ n: said.n, text: '' })
  }
  const refocus = useRef<Refocus | null>(null)
  useLayoutEffect(() => {
    const want = refocus.current
    refocus.current = null
    // Only focus that fell to the page: a click elsewhere keeps its place.
    if (!want || document.activeElement !== document.body) return
    const scope = toolbar.current?.parentElement
    if ('hid' in want) focusAfterHide(scope, want.hid, want.order)
    else focusAfterShow(scope, want.shown, want.chips)
  })
  // Hides and adds are counted apart, so every other one of each kind gets
  // the no-break space: the same words twice are a change either way.
  const counts = useRef({ hid: 0, shown: 0, grid: 0 })
  const say = (kind: 'hid' | 'shown' | 'grid', text: string) => setSaid({ n: ++counts.current[kind], text })
  /** `order`: the cards as drawn before `card` was hidden. */
  const hid = (card: CardId, order: readonly CardId[]) => {
    refocus.current = { hid: card, order }
    say('hid', t('dashboard.edit.hidden', { card: CARDS[card].title }))
  }
  /** `chips`: the *Show* chips as drawn before `card`'s was used. */
  const shown = (card: CardId, chips: readonly CardId[]) => {
    const i = chips.indexOf(card)
    refocus.current = { shown: card, chips: [chips[i + 1], chips[i - 1]].filter((c) => c !== undefined) }
    say('shown', t('dashboard.addCard.shown', { card: CARDS[card].title }))
  }
  return { said, hid, shown, tell: (text: string) => say('grid', text) }
}

/** Edit layout, Reset, and Add card: the hidden cards to restore, and the
 * optional cards this hotspot can't show yet, with what each needs. */
function Toolbar({
  root,
  editing,
  setEditing,
  hidden,
  unavailable,
  said,
  tell,
  after = '',
  onShow,
  onReset,
  grid,
}: {
  root: RefObject<HTMLDivElement | null>
  editing: boolean
  setEditing: (on: boolean) => void
  /** Says `text` in the status line (*Layout options*, #426 part B6). */
  tell: (text: string) => void
  /** Hidden cards that can be shown now. */
  hidden: CardId[]
  /** Optional cards this device class shows, but the hotspot can't now. */
  unavailable: CardId[]
  said: Said
  /** Said once editing is done (the pager's new page count, #811). */
  after?: string
  onShow: (id: CardId) => void
  onReset: () => void
  /** The desktop grid's state (#426): the narrow grid is being edited,
   * the cards that keep a slot while their mode is off, no card is drawn. */
  grid?: { narrow: boolean; modeOff: CardId[]; empty: boolean }
}) {
  const share = useLayoutShare(editing, tell)
  // The hotspot enforces its default (#426 part B6c): only an admin edits,
  // and an admin's edits are the default.
  const policy = useStore(layoutEnforced, (v) => v)
  const enforced = policy === true
  const auth = useAuth()
  const locked = enforced && !(auth.status === 'signed-in' && auth.user.role === 'admin')
  const editNote = enforced
    ? t(grid?.narrow ? 'dashboard.enforced.adminNoteNarrow' : 'dashboard.enforced.adminNote')
    : grid?.narrow && t('dashboard.grid.narrowNote')
  return (
    <div className="dash-toolbar" ref={root}>
      {/* The sidebar says where you are; the heading stays for screen readers (#130, decision 54). */}
      <h1 tabIndex={-1} className="visually-hidden">
        {t('dashboard.title')}
      </h1>
      {!editing && grid?.empty && <p className="dash-empty">{t('dashboard.grid.empty')}</p>}
      {editing && editNote && <p className="dash-note dash-narrow">{editNote}</p>}
      {editing && grid && grid.modeOff.length > 0 && (
        <p className="dash-note" data-testid="cards-mode-off">
          {t('dashboard.grid.modeOff', { cards: list(grid.modeOff.map((id) => CARDS[id].title)) })}
        </p>
      )}
      {editing && hidden.length > 0 && (
        <div className="chips" role="group" aria-label={t('dashboard.addCard.group')}>
          {hidden.map((id) => (
            <button key={id} type="button" className="chip" data-show={id} onClick={() => onShow(id)}>
              <Icon name="show" />
              {t('dashboard.addCard.show', { card: CARDS[id].title })}
            </button>
          ))}
        </div>
      )}
      {editing && unavailable.length > 0 && (
        <p className="cards-unavailable" data-testid="cards-unavailable">
          {t('dashboard.addCard.unavailable', {
            cards: list(
              unavailable.flatMap((id) => {
                const optional = CARDS[id].optional
                return optional ? [t('dashboard.addCard.unavailableCard', { card: CARDS[id].title, needs: t(optional.hint) })] : []
              }),
            ),
          })}
        </p>
      )}
      {/* One region, always there (one just inserted is often not read).
          Every other message ends in a no-break space, so the same words are
          a change and are said again. */}
      <p className="visually-hidden" role="status">
        {editing ? said.text + (said.n % 2 === 0 && said.text !== '' ? '\u00a0' : '') : after}
      </p>
      {editing && <ImportResult share={share} />}
      <div className="dash-actions">
        {editing && (
          <>
            {/* Enforced, Reset the default… does this (B6-36). */}
            {!enforced && (
              <button type="button" className="button ghost" onClick={onReset}>
                <Icon name="reset" />
                {t('dashboard.resetLayout')}
              </button>
            )}
            <LayoutOptions share={share} sheet={!grid} tell={tell} />
          </>
        )}
        {/* One button, so focus stays on it: an icon while browsing, Done
            while editing. Its name changes, so it carries no pressed state
            (a toggle keeps one name; #426). Enforced, a note in its place for
            anyone but an admin (B6-32). */}
        {policy === undefined && !editing ? (
          // Not known yet whether the owner sets the layout (#846): the
          // button's place is kept, empty, so neither it nor the note
          // flashes and nothing moves when the policy answers.
          <span className="icon-button dash-edit-pending" aria-hidden="true" data-testid="edit-layout-pending" />
        ) : locked && !editing ? (
          <EnforcedNote />
        ) : (
        <button
          type="button"
          className={editing ? 'button' : 'icon-button'}
          aria-label={editing ? undefined : t('dashboard.editLayout')}
          title={editing ? undefined : t('dashboard.editLayout')}
          onClick={() => setEditing(!editing)}
          data-testid="edit-layout"
          data-done
        >
          {editing ? t('dashboard.editDone') : <Icon name="edit" />}
        </button>
        )}
      </div>
    </div>
  )
}

// --- Desktop: the grid of placed cards (#426) -----------------------------------

const sameRows = (a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>) =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((id) => a[id] === b[id])

/** The cards that are folded now, with the rows each one's header takes,
 * read from what is drawn: each card keeps its own fold (some open for a
 * problem), and the page reads no live data (#35). Read before the first
 * paint, so the first frame is the final one. A header wraps to more lines
 * in a narrow card, so it is measured, and again when its size changes: in
 * a ResizeObserver's report, which comes once the browser has laid the page
 * out and before it paints, never in the effect itself, which would force a
 * layout of the whole page inside React's first render (#267). */
function useFolded(grid: RefObject<HTMLElement | null>, editing: boolean): Readonly<Record<string, number>> {
  // Starts from the remembered folds, which is what the cards draw unless
  // one is open for a problem: the first render is then already the right
  // one, and the dashboard isn't drawn twice on load (#267).
  const [folded, setFolded] = useState<Readonly<Record<string, number>>>(() =>
    Object.fromEntries(cardPref.get().collapsed.map((id) => [id, FOLDED_LIMITS.minH])),
  )
  useLayoutEffect(() => {
    const el = grid.current
    if (!el) return
    const slots = () => [...el.querySelectorAll<HTMLElement>(':scope > [data-card]')]
    // The rows each folded header was last measured at.
    const measured = new Map<string, number>()
    const read = () => {
      const next: Record<string, number> = {}
      for (const slot of slots()) {
        const id = slot.dataset.card!
        const header = slot.querySelector('.tile[data-collapsed] > .tile-header')
        if (header) {
          // Its first report measures it, before the frame is painted.
          headers?.observe(header)
          next[id] = measured.get(id) ?? FOLDED_LIMITS.minH
        } else measured.delete(id)
      }
      setFolded((prev) => (sameRows(prev, next) ? prev : next))
    }
    const measure = () => {
      const metrics = rowMetrics(el)
      if (metrics.rowHeight <= 0) return
      for (const slot of slots()) {
        if (slot.querySelector('.tile[data-collapsed]')) measured.set(slot.dataset.card!, fitRows(foldedHeight(slot), metrics, FOLDED_LIMITS))
      }
      read()
    }
    const headers = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined
    read()
    if (typeof MutationObserver !== 'function') return () => headers?.disconnect()
    // A fold, a card shown or hidden, and a card that arrives later (the
    // lazy Satellites card draws into a slot that is already there).
    // Two observers, so live data drawn inside a card never runs the read.
    const folds = new MutationObserver(read)
    folds.observe(el, { subtree: true, attributes: true, attributeFilter: ['data-collapsed'] })
    const arrivals = new MutationObserver(() => {
      slots().forEach((slot) => arrivals.observe(slot, { childList: true }))
      read()
    })
    arrivals.observe(el, { childList: true })
    slots().forEach((slot) => arrivals.observe(slot, { childList: true }))
    return () => {
      headers?.disconnect()
      folds.disconnect()
      arrivals.disconnect()
    }
    // Editing puts the edit bar over each card: measured again.
  }, [grid, editing])
  return folded
}

/** A card taller than its cell scrolls inside it (decision 90): its body is
 * marked as the scroll region while it overflows, with the fade at its foot.
 * Only reads sizes; no card is placed or moved by it. */
function useCellScroll(grid: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = grid.current
    if (!el || typeof ResizeObserver !== 'function') return
    const mark = () => markCellOverflow(el.querySelectorAll<HTMLElement>(':scope > [data-card]'))
    const sizes = new ResizeObserver(mark)
    const watch = () => {
      el.querySelectorAll('.tile-body-inner, .tile-body-inner > *').forEach((part) => sizes.observe(part))
      el.querySelectorAll(':scope > [data-card], .tile-body-inner').forEach((box) => arrivals.observe(box, { childList: true }))
    }
    // What a card draws changed (its data arrived, a lazy card loaded): the
    // new parts are watched, and their first size report marks the cards.
    // Parts that only went away are marked in the next frame, never here:
    // reading sizes now would lay the whole page out inside the render that
    // drew the data (#267).
    let frame = 0
    const arrivals = new MutationObserver(() => {
      watch()
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(mark)
    })
    arrivals.observe(el, { childList: true })
    watch()
    el.addEventListener('scroll', onTileScroll, true)
    return () => {
      cancelAnimationFrame(frame)
      sizes.disconnect()
      arrivals.disconnect()
      el.removeEventListener('scroll', onTileScroll, true)
    }
  }, [grid])
}

function DesktopGrid({ render, revision }: { render: RenderCard; revision: number }) {
  // Kept as stored: nothing is the station default grid (grid/view.ts).
  const [raw, setRaw] = useState(() => readLayout(window.localStorage))
  // The narrow grid's own layout, once it has been edited (#426).
  const [narrowRaw, setNarrowRaw] = useState(() => readNarrow(window.localStorage))
  const [seen, setSeen] = useState(revision)
  if (seen !== revision) {
    // A layout from the hotspot replaced this browser's (set during render,
    // so the old one is never painted).
    setSeen(revision)
    setRaw(readLayout(window.localStorage))
    setNarrowRaw(readNarrow(window.localStorage))
  }
  const [editing, setEditing] = useState(false)
  // The card whose *Position and size* is open.
  const [placing, setPlacing] = useState<CardId | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const { said, hid, shown, tell } = useEditFocus(toolbar, editing)
  const available = useAvailableCards()
  const breakpoint = useGridBreakpoint()
  const narrow = breakpoint !== 'desktop'
  const cols = COLUMNS[breakpoint]
  const gridEdit = editing
  // A step redraws the cards in their new reading order, which can take the
  // focus from the control that made it: it gets it back.
  const [kept, keep] = useState<{ el: Element | null }>({ el: null })
  useLayoutEffect(() => {
    if (kept.el instanceof HTMLElement && kept.el.isConnected && document.activeElement !== kept.el) kept.el.focus()
  }, [kept])
  const folded = useFolded(grid, editing)
  useCellScroll(grid)
  const wide = useMemo(() => storedGrid(raw, DESKTOP_SPECS), [raw])
  // What this breakpoint draws and edits, in its own columns: on the narrow
  // grid its own layout once edited there, else the wide one scaled. An
  // edit of either never changes the other.
  const layout = useMemo(() => layoutAt(wide, narrowRaw, breakpoint, DESKTOP_SPECS), [wide, narrowRaw, breakpoint])
  const setLayout = (next: GridLayout | null) => {
    // Each grid's layout is its own, and both go to the account (#426).
    const stored = next && serializeGrid(next)
    if (narrow) {
      writeNarrow(window.localStorage, stored)
      setNarrowRaw(stored)
    } else {
      writeLayout(window.localStorage, stored)
      setRaw(stored)
    }
    layoutChanged()
  }
  // A card the hotspot can't show now keeps its slot, drawn nowhere.
  const absent = layout.items.map((i) => i.id).filter((id) => !available.includes(id as CardId))
  const drawn = drawnItems(layout, { absent, folded })
  // The cards in their stored cells: a fold changes what is drawn, not these.
  const stored = gridEdit ? drawnItems(layout, { absent }) : []
  const titleOf = (id: string) => CARDS[id as CardId].title
  const dragging = useGridDrag({
    grid,
    wide: layout,
    cols,
    absent,
    specs: DESKTOP_SPECS,
    drawn,
    cells: stored,
    onDrop: (id, edit) => {
      if (!edit.changed) return
      setLayout(edit.layout)
      tell(editSaid(titleOf(id), edit))
    },
    onCancel: (id, item) => tell(t('dashboard.grid.cancelled', { title: titleOf(id), x: item.x + 1, y: item.y + 1 })),
  })
  const { now, cancel: cancelDrag } = dragging
  // A new breakpoint, the end of editing or a layout from the hotspot ends
  // a drag, as Escape does (#426).
  useEffect(() => cancelDrag(), [cancelDrag, breakpoint, gridEdit, layout])
  // While a card is dragged the others take the places a drop would give
  // them, in the page order they had (`useGridDrag`).
  const view = now?.edit.layout ?? layout
  const items = now ? inOrder(drawnItems(view, { absent, folded }), now.order) : drawn
  const cells = now ? drawnItems(view, { absent }) : stored
  const showable = (layout.hidden as CardId[]).filter((id) => available.includes(id))
  // A card that keeps its slot while its mode is off is named in edit mode
  // (#426); the unavailable line names the hidden ones, with what they need.
  const off = modeOff(layout, absent) as CardId[]
  /** One edit of `id`, stored when it changes anything. */
  const apply = (id: CardId, op: EditOp) => {
    const edit = editCard(layout, id, op, absent, DESKTOP_SPECS, cols)
    if (edit.changed) {
      keep({ el: document.activeElement })
      setLayout(edit.layout)
    }
    return edit
  }
  /** *Fit to content*: as tall as what the card shows now, once. */
  const fit = (id: CardId, button: HTMLElement) => {
    const slot = button.closest<HTMLElement>('[data-card]')
    if (!slot?.parentElement) return
    const metrics = rowMetrics(slot.parentElement)
    const height = fitHeight(slot)
    if (height <= 0 || metrics.rowHeight <= 0) return
    const { item } = apply(id, { rows: fitRows(height, metrics, limitsOn(DESKTOP_SPECS, id, cols)) })
    tell(t('dashboard.grid.fitted', { title: CARDS[id].title, h: item.h }))
  }
  const landing = now && items.find((i) => i.id === now.drag.id)

  return (
    <>
      <Toolbar
        root={toolbar}
        editing={editing}
        setEditing={(on) => {
          setEditing(on)
          setPlacing(null)
        }}
        hidden={showable}
        unavailable={unavailableOn('desktop', available).filter((id) => !off.includes(id))}
        said={said}
        tell={tell}
        onShow={(id) => {
          setLayout(showCard(layout, id, DESKTOP_SPECS, cols))
          shown(id, showable)
        }}
        // On the narrow grid only its own layout: the wide one stays.
        onReset={() => setLayout(null)}
        grid={{ narrow, modeOff: off, empty: layout.items.length === 0 }}
      />
      <FirstStart />
      {gridEdit && (
        <p id={KEYS_HINT_ID} hidden>
          {t('dashboard.grid.keysHint')}
        </p>
      )}
      <div
        className="grid"
        ref={grid}
        data-editing={editing || undefined}
        data-guides={gridEdit || undefined}
        data-dragging={now?.drag.kind}
        data-breakpoint={breakpoint}
        style={{ '--grid-columns': COLUMNS[breakpoint] } as CSSProperties}
      >
        {/* In reading order, so Tab and screen readers follow the grid
            (WCAG 1.3.2, 2.4.3). */}
        {items.map((item) => {
          const id = item.id as CardId
          const title = CARDS[id].title
          const hide = (
            <IconButton
              icon="hide"
              label={`Hide ${title}`}
              hides={id}
              onClick={() => {
                setLayout(hideCard(layout, id))
                setPlacing(null)
                // To the card's new *Show* chip, which undoes it (#426).
                hid(id, [])
              }}
            />
          )
          const cell = cells.find((c) => c.id === id)
          const edit: CardEditing | null = cell
            ? {
                title,
                item: cell,
                step: (d) => tell(editSaid(title, apply(id, d))),
                can: (d) => editCard(layout, id, d, absent, DESKTOP_SPECS, cols).changed,
                drag: (kind, e) => {
                  setPlacing(null)
                  dragging.begin(kind, id, e)
                },
              }
            : null
          // The dragged card stays over the cell it began in; its
          // placeholder shows where it lands.
          const held = now?.drag.id === id ? now : null
          const from = held && drawn.find((i) => i.id === id)
          return (
            <div
              key={id}
              className={`card-slot slot-${id}`}
              data-card={id}
              data-placing={(edit && placing === id) || undefined}
              data-held={held ? true : undefined}
              style={held && from ? { ...cellStyle(from), ...draggedStyle(held, DESKTOP_SPECS) } : cellStyle(item)}
            >
              {edit && (
                <GridEditBar
                  edit={edit}
                  folded={folded[id] !== undefined}
                  placing={placing === id}
                  setPlacing={(open) => setPlacing(open ? id : null)}
                  onFit={(button) => fit(id, button)}
                >
                  {hide}
                </GridEditBar>
              )}
              {render(id, 'full')}
              {/* Last in the card, at its end corner. */}
              {edit && <GridHandle kind="resize" edit={edit} />}
            </div>
          )
        })}
        {landing && <div className="grid-placeholder" aria-hidden="true" style={cellStyle(landing)} />}
      </div>
    </>
  )
}

// --- Phone and tablet: swipeable pages ----------------------------------------

/** The heights a pager's pages were packed by, and for which size. */
interface Packing {
  room: number
  columns: number
  heights: Map<string, number>
}

/** The room for a page in the short class (#713), where the pager takes the
 * height of the page shown: the screen below the pager's top (the document
 * scrolled to its top), less what is kept free under it (main's padding, a
 * phone's tab bar). The layout viewport, so a browser bar that comes and
 * goes while the page scrolls never packs it again. */
function shortRoom(el: HTMLElement): number {
  const below = (box: Element | null) => (box ? parseFloat(getComputedStyle(box).paddingBottom) || 0 : 0)
  const top = el.getBoundingClientRect().top + window.scrollY
  return document.documentElement.clientHeight - top - below(el.closest('main')) - below(el.closest('.app'))
}

/** The pages by height (decision 81): the cards in their layout order, one
 * column on a phone and two on a tablet, as many rows to a page as fit in the
 * pager. Everything on one page when it all fits, nav and all. `null` until
 * the pager has a size (or without ResizeObserver: tests, old browsers),
 * which keeps the stored pages. In the short class (#713) one column of cards
 * at their natural height, packed by the screen's room, unbounded. With
 * them, `preview`, the edit preview's packing (#842 part A). */
function usePackedPages(
  pager: RefObject<HTMLDivElement | null>,
  items: readonly CardId[],
  columns: number,
  enabled: boolean,
  short: boolean,
  cardSizes: CardSizes | undefined,
): { packed: CardId[][] | null; preview: (ids: readonly CardId[]) => CardId[][] | null } {
  const [packed, setPacked] = useState<CardId[][] | null>(null)
  // Back from editing, the pages packed before it are stale until measured
  // again: none until then, so the pager can tell when Done's are in.
  const [wasEnabled, setWasEnabled] = useState(enabled)
  if (wasEnabled !== enabled) {
    setWasEnabled(enabled)
    if (enabled) setPacked(null)
  }
  const nav = useRef(52)
  const open = useRef(new Map<string, number>())
  // Once the user touches the pager, growth no longer repacks the pages
  // (decision 90): the heights they were packed by stay until the pager's
  // size changes, and a card that grows scrolls within its bounds.
  const frozen = useRef<Packing | null>(null)
  const packedSizes = useRef(cardSizes)
  // What view mode last packed by, for the edit preview (#842 part A).
  const view = useRef<{ room: number; nav: number; columns: number; gap: number } | null>(null)
  const key = items.join(' ')
  const sizesKey = JSON.stringify(cardSizes ?? {})
  useLayoutEffect(() => {
    const el = pager.current
    // A card whose size changed packs at its new height, also when folded
    // (#811 criteria line 14): the open height it had is forgotten.
    resized(packedSizes.current, cardSizes).forEach((id) => open.current.delete(id))
    packedSizes.current = cardSizes
    // Done packs the pages once afresh, with the sizes chosen while editing,
    // even on a pager touched before (#811 line 13); decision 90 holds again
    // from the next touch.
    if (!enabled) frozen.current = null
    if (!enabled || !el || typeof ResizeObserver !== 'function') return
    const slots = () => el.querySelectorAll<HTMLElement>('.pager-page > [data-card]')
    const measure = () => {
      if (el.clientHeight === 0) return
      const room = short ? Math.max(0, Math.floor(shortRoom(el))) : el.clientHeight
      const navEl = el.querySelector<HTMLElement>('.pager-nav')
      if (navEl) nav.current = navEl.offsetHeight
      const page = el.querySelector<HTMLElement>('.pager-page')
      const gap = page ? parseFloat(getComputedStyle(page).rowGap) || 0 : 0
      if (frozen.current && (frozen.current.room !== room || frozen.current.columns !== columns)) frozen.current = null
      const sizes = new Map<string, SlotSize>()
      const heights = new Map<string, number>()
      slots().forEach((slot) => {
        const card = slot.dataset.card!
        const size = measureSlot(slot)
        sizes.set(card, size)
        heights.set(card, frozen.current?.heights.get(card) ?? packHeight(slot, open.current, size.natural))
      })
      const height = (id: CardId) => heights.get(id) ?? 0
      const next = pagesByHeight(items, height, room, nav.current, columns, gap)
      // The room `pagesByHeight` packed each page by.
      const fits = next.length === 1 ? room - 3 : room - nav.current - 3
      view.current = { room, nav: nav.current, columns, gap }
      if (frozen.current) frozen.current.heights = heights
      else latest = { room, columns, heights }
      const natural = (id: CardId) => sizes.get(id)?.natural ?? 0
      applyTileBounds(slots(), pagerBounds(short, next, height, natural, fits, gap), sizes)
      watch()
      setPacked((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }
    let latest: Packing | null = null
    const freeze = () => {
      if (!frozen.current && latest) frozen.current = latest
    }
    const sizes = new ResizeObserver(measure)
    // A card that arrives later (the lazy Satellites card) is watched too, and
    // so is what a tile's body holds, which grows past a bounded card. A lazy
    // card draws into a slot that is already there and already bounded to its
    // empty height, so the slot's size can't tell: its children arriving can.
    const watch = () => {
      slots().forEach((slot) => {
        sizes.observe(slot)
        arrivals.observe(slot, { childList: true })
      })
      el.querySelectorAll('.pager-page > [data-card] .tile-body-inner > *').forEach((part) => sizes.observe(part))
    }
    // A card whose content changed is measured afresh, also on a touched
    // pager: the height it was frozen with is its empty slot's (a lazy card
    // packed while its chunk loaded). Measured once with its content, it
    // stays frozen from then on, like every other card.
    const arrivals = new MutationObserver((records) => {
      records.forEach(({ target }) => {
        const card = target instanceof HTMLElement ? target.dataset.card : undefined
        if (card) frozen.current?.heights.delete(card)
      })
      watch()
      measure()
    })
    sizes.observe(el)
    watch()
    el.querySelectorAll('.pager-page').forEach((page) => arrivals.observe(page, { childList: true }))
    // Opening a folded card changes no size that a bounded card shows.
    const folds = new MutationObserver(measure)
    folds.observe(el, { subtree: true, attributes: true, attributeFilter: ['data-collapsed'] })
    el.addEventListener('pointerdown', freeze, true)
    el.addEventListener('keydown', freeze, true)
    el.addEventListener('scroll', onTileScroll, true)
    // Short, the pager's height follows its page, not the screen.
    if (short) window.addEventListener('resize', measure)
    measure()
    return () => {
      window.removeEventListener('resize', measure)
      sizes.disconnect()
      arrivals.disconnect()
      folds.disconnect()
      el.removeEventListener('pointerdown', freeze, true)
      el.removeEventListener('keydown', freeze, true)
      el.removeEventListener('scroll', onTileScroll, true)
    }
    // `key` stands for `items` and `sizesKey` for `cardSizes`; `packed`
    // changes re-run it to watch new pages.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pager, key, columns, enabled, short, packed, sizesKey])
  // Editing shows the stored pages, unbounded.
  useLayoutEffect(() => {
    const el = pager.current
    if (!enabled || !el) return
    return () => clearTileBounds(el.querySelectorAll<HTMLElement>('.pager-page > [data-card]'))
  }, [pager, enabled])
  // The pages *Done* will give `ids`, read from the cards drawn in edit mode
  // (#842 part A): each card's height without its edit bar, packed by the
  // room view mode last had. `null` before view mode has packed, or without
  // ResizeObserver, where *Done* keeps the stored pages too.
  const preview = (ids: readonly CardId[]): CardId[][] | null => {
    const el = pager.current
    const by = view.current
    if (!el || !by || typeof ResizeObserver !== 'function') return null
    const heights = new Map<string, number>()
    el.querySelectorAll<HTMLElement>('.pager-page > [data-card]').forEach((slot) => {
      const bar = slot.querySelector<HTMLElement>(':scope > .edit-bar')
      const barHeight = bar ? bar.offsetHeight + (parseFloat(getComputedStyle(bar).marginBottom) || 0) : 0
      heights.set(slot.dataset.card!, packHeight(slot, open.current, measureSlot(slot).natural - barHeight))
    })
    return pagesByHeight(ids, (id) => heights.get(id) ?? 0, by.room, by.nav, by.columns, by.gap)
  }
  return { packed: enabled ? packed : null, preview }
}

function Pager({
  device,
  short,
  layout,
  available,
  editing,
  render,
  edit,
  hid,
  onPages,
}: {
  device: PagedDevice
  /** The short class (#713): one column, natural heights, the document scrolls. */
  short: boolean
  layout: PagedLayout
  /** Cards the hotspot can show now: the others keep their place, unshown. */
  available: readonly CardId[]
  editing: boolean
  render: RenderCard
  edit: (next: PagedLayout) => void
  hid: (card: CardId, order: readonly CardId[]) => void
  /** Done changed how many pages there are: `count` now. */
  onPages: (count: number) => void
}) {
  const stored = layout.pages.map((page) => page.filter((id) => available.includes(id))).filter((page) => page.length > 0)
  const pagerEl = useRef<HTMLDivElement>(null)
  // While editing, the stored pages, which the edit controls move cards
  // between; a size change packs them as *Done* will (#842 part A).
  const { packed, preview } = usePackedPages(pagerEl, stored.flat(), pagerColumns(device, short), !editing, short, layout.sizes)
  const pages = packed ?? stored
  const track = useRef<HTMLDivElement>(null)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  const [current, setCurrent] = useState(() => loadPage(window.localStorage, device, pages.length))
  const cur = Math.max(0, Math.min(current, pages.length - 1))

  const show = (i: number) => {
    setCurrent(i)
    savePage(window.localStorage, device, i)
  }
  // The page the pager is scrolling to itself (buttons, tabs, arrow keys).
  // Its smooth scroll passes the pages between, which mustn't become the shown
  // page on the way: the page turned to would go inert under the keyboard
  // focus. A touch, wheel or pointer on the track hands the scroll back.
  const heading = useRef<number | null>(null)
  const go = (i: number, focusTab = false) => {
    const to = Math.max(0, Math.min(pages.length - 1, i))
    show(to)
    const el = track.current
    if (el?.scrollTo && el.clientWidth > 0 && Math.round(el.scrollLeft / el.clientWidth) !== to) heading.current = to
    el?.scrollTo?.({ left: to * el.clientWidth, behavior: reducedMotion() ? 'auto' : 'smooth' })
    if (focusTab) tabs.current[to]?.focus()
  }
  // Open on the remembered page, without animation.
  useEffect(() => {
    const el = track.current
    if (el) el.scrollLeft = cur * el.clientWidth
    // Only on mount: later moves come from swipes or `go`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Short (#713), the document scrolls: a page turned to while it is scrolled
  // down starts at its top, under the status bar.
  useEffect(() => {
    const el = pagerEl.current
    if (!short || !el) return
    const bar = document.querySelector('.status-bar')?.getBoundingClientRect().bottom ?? 0
    const top = el.getBoundingClientRect().top
    if (top < bar) window.scrollTo({ top: window.scrollY + top - bar, behavior: reducedMotion() ? 'auto' : 'smooth' })
  }, [cur, short])
  // At large text the dots scroll inside their row (#787): the shown page's
  // dot moves to the row's middle, so it never hides past an edge.
  useEffect(() => {
    const dot = tabs.current[cur]
    const row = dot?.parentElement
    if (!dot || !row || row.scrollWidth <= row.clientWidth) return
    const d = dot.getBoundingClientRect()
    const r = row.getBoundingClientRect()
    row.scrollLeft += d.left + d.width / 2 - (r.left + r.width / 2)
  }, [cur])
  const onScroll = () => {
    const el = track.current
    if (!el || el.clientWidth === 0) return
    const i = Math.round(el.scrollLeft / el.clientWidth)
    if (heading.current !== null) {
      if (i !== heading.current) return
      heading.current = null
    }
    if (i !== cur) show(i)
  }
  const handBack = () => {
    heading.current = null
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      go(cur + (e.key === 'ArrowRight' ? 1 : -1), true)
    }
  }
  // A new size redraws the card's page, which takes the focus with it: it
  // goes back to the chosen segment (#811 criteria line 19). A card that
  // now overflows its page (Tall after another card) moves on to the next,
  // so that page is shown first, at once, and the focus follows it there.
  // One page turn per size change: if the turn doesn't land, the focus
  // still goes back now, so no later render can take it. First, once the
  // card is drawn at its new size, the preview is packed by height as
  // *Done* will pack it (#842 part A), which can pull cards back onto
  // earlier pages; no other edit repacks it (decision 81).
  const refocus = useRef<{ id: CardId; size: CardSize; packed?: boolean; turned?: boolean } | null>(null)
  useLayoutEffect(() => {
    const want = refocus.current
    if (!want) return
    if (!want.packed) {
      want.packed = true
      const next = preview(pages.flat())
      if (next && JSON.stringify(next) !== JSON.stringify(pages)) {
        edit(withPages(layout, next))
        return
      }
    }
    const p = pages.findIndex((page) => page.includes(want.id))
    if (p >= 0 && p !== cur && !want.turned) {
      want.turned = true
      show(p)
      return
    }
    refocus.current = null
    const el = track.current
    if (el && el.clientWidth > 0) scrollAtOnce(el, cur * el.clientWidth)
    pagerEl.current?.querySelector<HTMLInputElement>(`[data-card="${want.id}"] input[value="${want.size}"]`)?.focus()
  })
  // Done packs the pages afresh (#811 line 13): when that changes how many
  // there are, the toolbar's status line says so, once.
  const viewed = useRef(pages.length)
  const before = useRef<number | null>(null)
  const settled = packed !== null || typeof ResizeObserver !== 'function'
  useEffect(() => {
    if (editing) {
      before.current ??= viewed.current
      return
    }
    if (!settled) return
    viewed.current = pages.length
    if (before.current !== null && before.current !== pages.length) onPages(pages.length)
    before.current = null
  }, [editing, settled, pages.length, onPages])

  return (
    <div className="pager" data-device={device} data-packed={packed ? '' : undefined} ref={pagerEl}>
      <div
        className="pager-track"
        ref={track}
        onScroll={onScroll}
        onTouchStart={handBack}
        onWheel={handBack}
        onPointerDown={handBack}
        data-testid="pager"
      >
        {pages.map((page, p) => (
          <div
            key={page.join('-')}
            id={`dash-page-${p}`}
            className="pager-page"
            role={pages.length > 1 ? 'tabpanel' : undefined}
            aria-labelledby={pages.length > 1 ? `dash-tab-${p}` : undefined}
            inert={p !== cur}
          >
            {page.map((id, i) => (
                <div key={id} className={`card-slot slot-${id}`} data-card={id} data-size={layout.sizes?.[id]}>
                  {editing && (
                    <div className="edit-bar">
                      <span className="edit-title">{CARDS[id].title}</span>
                      <IconButton icon="left" label={`Move ${CARDS[id].title} to the previous page`} disabled={p === 0} onClick={() => edit(moveToPage(layout, id, -1, device))} />
                      <IconButton icon="up" label={`Move ${CARDS[id].title} up`} disabled={i === 0} onClick={() => edit(moveInPage(layout, id, -1))} />
                      <IconButton icon="down" label={`Move ${CARDS[id].title} down`} disabled={i === page.length - 1} onClick={() => edit(moveInPage(layout, id, 1))} />
                      <IconButton icon="right" label={`Move ${CARDS[id].title} to the next page`} onClick={() => edit(moveToPage(layout, id, 1, device))} />
                      <IconButton
                        icon="hide"
                        label={`Hide ${CARDS[id].title}`}
                        hides={id}
                        onClick={() => {
                          edit(hidePaged(layout, id, device))
                          hid(id, layout.pages.flat())
                        }}
                      />
                      <SizeControl
                        id={id}
                        size={sizeIn(layout, id)}
                        onSize={(size) => {
                          refocus.current = { id, size }
                          edit(sizePaged(layout, id, size, device))
                        }}
                      />
                    </div>
                  )}
                  {render(id, variantOf(id, device) ?? 'compact', sizeIn(layout, id))}
                </div>
            ))}
          </div>
        ))}
      </div>
      {/* Everything fits on one screen: no pages to turn. */}
      {pages.length > 1 && (
        <div className="pager-nav">
          <IconButton icon="left" label="Previous page" disabled={cur === 0} onClick={() => go(cur - 1)} />
          <div role="tablist" aria-label="Dashboard pages" className="pager-dots" onKeyDown={onKeyDown}>
            {pages.map((page, p) => (
              <button
                key={page.join('-')}
                ref={(el) => {
                  tabs.current[p] = el
                }}
                id={`dash-tab-${p}`}
                type="button"
                role="tab"
                aria-selected={p === cur}
                aria-controls={`dash-page-${p}`}
                aria-label={`Page ${p + 1} of ${pages.length}: ${pageLabel(page)}`}
                tabIndex={p === cur ? 0 : -1}
                onClick={() => go(p)}
              />
            ))}
          </div>
          <IconButton icon="right" label="Next page" disabled={cur === pages.length - 1} onClick={() => go(cur + 1)} />
        </div>
      )}
    </div>
  )
}

function PagedDashboard({
  device,
  short,
  render,
  revision,
}: {
  device: PagedDevice
  short: boolean
  render: RenderCard
  revision: number
}) {
  const [layout, setLayoutState] = useState<PagedLayout>(() => loadPaged(window.localStorage, device))
  const [seen, setSeen] = useState(revision)
  if (seen !== revision) {
    setSeen(revision)
    setLayoutState(loadPaged(window.localStorage, device))
  }
  const [editing, setEditingState] = useState(false)
  // What the status line says once editing is done: the new page count.
  const [after, setAfter] = useState('')
  const setEditing = (on: boolean) => {
    setEditingState(on)
    setAfter('')
  }
  const onPages = useCallback((count: number) => setAfter(t('dashboard.size.pages', { count })), [])
  const toolbar = useRef<HTMLDivElement>(null)
  const { said, hid, shown, tell } = useEditFocus(toolbar, editing)
  const available = useAvailableCards()
  const edit = (next: PagedLayout) => {
    savePaged(window.localStorage, device, next)
    setLayoutState(next)
    layoutChanged()
  }
  const showable = layout.hidden.filter((id) => available.includes(id))
  return (
    <>
      <Toolbar
        root={toolbar}
        editing={editing}
        setEditing={setEditing}
        hidden={showable}
        unavailable={unavailableOn(device, available)}
        said={said}
        tell={tell}
        after={after}
        onShow={(id) => {
          edit(showPaged(layout, id, device))
          shown(id, showable)
        }}
        onReset={() => edit(defaultPaged(device, pagerOrder(window.localStorage)))}
      />
      <FirstStart />
      <Pager device={device} short={short} layout={layout} available={available} editing={editing} render={render} edit={edit} hid={hid} onPages={onPages} />
    </>
  )
}

/** Optional cards `device` shows that the hotspot can't show now. */
const unavailableOn = (device: DeviceClass, available: readonly CardId[]): CardId[] =>
  CARD_IDS.filter((id) => CARDS[id].optional !== undefined && variantOf(id, device) !== null && !available.includes(id))

/** Draws a card with its data (dashboard/live.tsx). */
const render: RenderCard = (id, variant, size) => <LiveCard id={id} variant={variant} size={size} />

/** The `/` page: curated per device class (docs/ux.md). It reads no live
 * data itself: each card subscribes to its own slice (#35), so a feed frame
 * never re-renders the page or the layout around the cards. */
export default function Dashboard() {
  // Before the layout is first read: the old Satellites display setting
  // becomes the card's place in the layout (#296 part B), once.
  useState(migrateSatellitesPref)
  // A tall, wide tablet viewport (a phone's desktop mode, a large portrait
  // tablet) has room for the grid: no pages to swipe (decision 81).
  const tallWide = useTallWide()
  const classed = useDeviceClass()
  const device = classed === 'tablet' && tallWide ? 'desktop' : classed
  // A short screen (#713): the pager in one column, the document scrolls.
  const short = useShort() && device !== 'desktop'
  // Signed in, the layout follows the account; viewers start from the
  // station default (#296).
  const revision = useLayoutSync()
  return (
    <div className="dashboard" data-device={device} data-short={short || undefined}>
      <SetupEntry />
      {device === 'desktop' ? (
        <DesktopGrid render={render} revision={revision} />
      ) : (
        <PagedDashboard key={device} device={device} short={short} render={render} revision={revision} />
      )}
    </div>
  )
}
