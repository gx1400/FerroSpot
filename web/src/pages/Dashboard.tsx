import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react'
import { useAvailableCards } from '../dashboard/availability.ts'
import { cardPref } from '../dashboard/collapse.ts'
import FirstStart from '../dashboard/FirstStart.tsx'
import { LiveCard } from '../dashboard/live.tsx'
import { migrateSatellitesPref } from '../dashboard/migrate.ts'
import { t } from '../i18n/index.ts'
import { focusAfterHide, focusAfterShow } from '../dashboard/editFocus.ts'
import { COLUMNS } from '../dashboard/grid/breakpoints.ts'
import { GRID_SPECS, hideCard, showCard, type GridLayout, type Specs } from '../dashboard/grid/store.ts'
import { useGridBreakpoint } from '../dashboard/grid/useBreakpoint.ts'
import { editCard, editSaid, type EditOp } from '../dashboard/grid/edit.ts'
import { fitRows, type Metrics } from '../dashboard/grid/pointer.ts'
import { cellStyle, drawnItems, FOLDED_LIMITS, serializeStored, storedGrid } from '../dashboard/grid/view.ts'
import { GridEditBar, GridHandle, KEYS_HINT_ID, type CardEditing } from '../dashboard/GridEdit.tsx'
import {
  applyTileBounds,
  clearTileBounds,
  fitHeight,
  foldedHeight,
  markCellOverflow,
  measureSlot,
  onTileScroll,
  pagerBounds,
  type SlotSize,
} from '../dashboard/tileScroll.ts'
import {
  CARD_IDS,
  CARDS,
  cardsFor,
  defaultPaged,
  hidePaged,
  loadPage,
  loadPaged,
  moveInPage,
  moveToPage,
  packHeight,
  packPages,
  pageLabel,
  pagerColumns,
  readLayout,
  savePage,
  savePaged,
  showPaged,
  variantOf,
  writeLayout,
  type CardId,
  type PagedDevice,
  type PagedLayout,
  type Variant,
} from '../dashboard/layout.ts'
import { layoutChanged, useLayoutSync } from '../dashboard/layoutSync.ts'
import { reducedMotion, useDeviceClass, useShort, useTallWide, type DeviceClass } from '../deviceClass.ts'
import { list } from '../format.ts'
import Icon, { type IconName } from '../icons.tsx'
import SetupEntry from '../setup/entry.tsx'

/** Draws one card, each inside its own error boundary (TileBoundary): a fault
 * in one card leaves the others up; the page's ErrorBoundary (App.tsx) is the
 * fallback above them. */
type RenderCard = (id: CardId, variant: Variant) => React.ReactNode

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
  onShow,
  onReset,
}: {
  root: RefObject<HTMLDivElement | null>
  editing: boolean
  setEditing: (on: boolean) => void
  /** Hidden cards that can be shown now. */
  hidden: CardId[]
  /** Optional cards this device class shows, but the hotspot can't now. */
  unavailable: CardId[]
  said: Said
  onShow: (id: CardId) => void
  onReset: () => void
}) {
  return (
    <div className="dash-toolbar" ref={root}>
      {/* The sidebar says where you are; the heading stays for screen readers (#130, decision 54). */}
      <h1 tabIndex={-1} className="visually-hidden">
        {t('dashboard.title')}
      </h1>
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
        {editing ? said.text + (said.n % 2 === 0 && said.text !== '' ? '\u00a0' : '') : ''}
      </p>
      <div className="dash-actions">
        {editing && (
          <button type="button" className="button ghost" onClick={onReset}>
            <Icon name="reset" />
            {t('dashboard.resetLayout')}
          </button>
        )}
        {/* One button, so focus stays on it: an icon while browsing, Done
            while editing. Its name changes, so it carries no pressed state
            (a toggle keeps one name; #426). */}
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
      </div>
    </div>
  )
}

// --- Desktop: the grid of placed cards (#426) -----------------------------------

/** The cards the desktop grid can show, with their sizes and limits. */
const DESKTOP_SPECS: Specs = Object.fromEntries(cardsFor('desktop').map((id) => [id, GRID_SPECS[id]!]))

/** The grid's row height and gap as drawn, in px (the CSS tokens). */
function rowMetrics(el: HTMLElement): Pick<Metrics, 'rowHeight' | 'gap'> {
  const style = getComputedStyle(el)
  return { rowHeight: Number.parseFloat(style.gridAutoRows) || 0, gap: Number.parseFloat(style.rowGap) || 0 }
}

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
  const [seen, setSeen] = useState(revision)
  if (seen !== revision) {
    // A layout from the hotspot replaced this browser's (set during render,
    // so the old one is never painted).
    setSeen(revision)
    setRaw(readLayout(window.localStorage))
  }
  const [editing, setEditing] = useState(false)
  // The card whose *Position and size* is open.
  const [placing, setPlacing] = useState<CardId | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const { said, hid, shown, tell } = useEditFocus(toolbar, editing)
  const available = useAvailableCards()
  const breakpoint = useGridBreakpoint()
  // The narrow grid is the wide one scaled: until it has a layout of its
  // own (#426, a later part) it keeps the step up and down.
  const gridEdit = editing && breakpoint === 'desktop'
  // A step redraws the cards in their new reading order, which can take the
  // focus from the control that made it: it gets it back.
  const [kept, keep] = useState<{ el: Element | null }>({ el: null })
  useLayoutEffect(() => {
    if (kept.el instanceof HTMLElement && kept.el.isConnected && document.activeElement !== kept.el) kept.el.focus()
  }, [kept])
  const folded = useFolded(grid, editing)
  useCellScroll(grid)
  const wide = useMemo(() => storedGrid(raw, DESKTOP_SPECS), [raw])
  const setLayout = (next: GridLayout | null) => {
    const stored = next && serializeStored(next)
    writeLayout(window.localStorage, stored)
    setRaw(stored)
    layoutChanged()
  }
  // A card the hotspot can't show now keeps its slot, drawn nowhere.
  const absent = wide.items.map((i) => i.id).filter((id) => !available.includes(id as CardId))
  const items = drawnItems(wide, breakpoint, DESKTOP_SPECS, {
    absent,
    folded,
  })
  const showable = (wide.hidden as CardId[]).filter((id) => available.includes(id))
  /** One edit of `id`, stored when it changes anything. */
  const apply = (id: CardId, op: EditOp) => {
    const edit = editCard(wide, id, op, absent, DESKTOP_SPECS)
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
    const { item } = apply(id, { rows: fitRows(height, metrics, DESKTOP_SPECS[id]!) })
    tell(t('dashboard.grid.fitted', { title: CARDS[id].title, h: item.h }))
  }
  // The cards in their stored cells: a fold changes what is drawn, not these.
  const cells = gridEdit ? drawnItems(wide, 'desktop', DESKTOP_SPECS, { absent }) : []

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
        unavailable={unavailableOn('desktop', available)}
        said={said}
        onShow={(id) => {
          setLayout(showCard(wide, id, DESKTOP_SPECS, COLUMNS.desktop))
          shown(id, showable)
        }}
        onReset={() => setLayout(null)}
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
                setLayout(hideCard(wide, id))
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
                can: (d) => editCard(wide, id, d, absent, DESKTOP_SPECS).changed,
              }
            : null
          const step = (dy: -1 | 1) => editCard(wide, id, { dy }, absent, DESKTOP_SPECS)
          return (
            <div
              key={id}
              className={`card-slot slot-${id}`}
              data-card={id}
              data-placing={(edit && placing === id) || undefined}
              style={cellStyle(item)}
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
              {editing && !edit && (
                <div className="edit-bar">
                  <span className="edit-title">{title}</span>
                  <IconButton icon="up" label={`Move ${title} up`} disabled={!step(-1).changed} onClick={() => setLayout(step(-1).layout)} />
                  <IconButton icon="down" label={`Move ${title} down`} disabled={!step(1).changed} onClick={() => setLayout(step(1).layout)} />
                  {hide}
                </div>
              )}
              {render(id, 'full')}
              {/* Last in the card, at its end corner. */}
              {edit && <GridHandle kind="resize" edit={edit} />}
            </div>
          )
        })}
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
 * at their natural height, packed by the screen's room, unbounded. */
function usePackedPages(
  pager: RefObject<HTMLDivElement | null>,
  items: readonly CardId[],
  columns: number,
  enabled: boolean,
  short: boolean,
): CardId[][] | null {
  const [packed, setPacked] = useState<CardId[][] | null>(null)
  const nav = useRef(52)
  const open = useRef(new Map<string, number>())
  // Once the user touches the pager, growth no longer repacks the pages
  // (decision 90): the heights they were packed by stay until the pager's
  // size changes, and a card that grows scrolls within its bounds.
  const frozen = useRef<Packing | null>(null)
  const key = items.join(' ')
  useLayoutEffect(() => {
    const el = pager.current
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
      // Three px: the page's 1 px padding, which keeps focus rings inside it,
      // and a pixel so rounding never wraps a card into a column off the page.
      const height = (id: CardId) => heights.get(id) ?? 0
      const all = packPages(items, height, room - 3, columns, gap)
      const fits = all.length === 1 ? room - 3 : room - nav.current - 3
      const next = all.length === 1 ? all : packPages(items, height, fits, columns, gap)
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
    // `key` stands for `items`; `packed` changes re-run it to watch new pages.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pager, key, columns, enabled, short, packed])
  // Editing shows the stored pages, unbounded.
  useLayoutEffect(() => {
    const el = pager.current
    if (!enabled || !el) return
    return () => clearTileBounds(el.querySelectorAll<HTMLElement>('.pager-page > [data-card]'))
  }, [pager, enabled])
  return enabled ? packed : null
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
}) {
  const stored = layout.pages.map((page) => page.filter((id) => available.includes(id))).filter((page) => page.length > 0)
  const pagerEl = useRef<HTMLDivElement>(null)
  // While editing, the stored pages, which the edit controls move cards between.
  const packed = usePackedPages(pagerEl, stored.flat(), pagerColumns(device, short), !editing, short)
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
                <div key={id} className={`card-slot slot-${id}`} data-card={id}>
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
                    </div>
                  )}
                  {render(id, variantOf(id, device) ?? 'compact')}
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
  const [editing, setEditing] = useState(false)
  const toolbar = useRef<HTMLDivElement>(null)
  const { said, hid, shown } = useEditFocus(toolbar, editing)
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
        onShow={(id) => {
          edit(showPaged(layout, id, device))
          shown(id, showable)
        }}
        onReset={() => edit(defaultPaged(device))}
      />
      <FirstStart />
      <Pager device={device} short={short} layout={layout} available={available} editing={editing} render={render} edit={edit} hid={hid} />
    </>
  )
}

/** Optional cards `device` shows that the hotspot can't show now. */
const unavailableOn = (device: DeviceClass, available: readonly CardId[]): CardId[] =>
  CARD_IDS.filter((id) => CARDS[id].optional !== undefined && variantOf(id, device) !== null && !available.includes(id))

/** Draws a card with its data (dashboard/live.tsx). */
const render: RenderCard = (id, variant) => <LiveCard id={id} variant={variant} />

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
