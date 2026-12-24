import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { useAvailableCards } from '../dashboard/availability.ts'
import FirstStart from '../dashboard/FirstStart.tsx'
import { LiveCard } from '../dashboard/live.tsx'
import { migrateSatellitesPref } from '../dashboard/migrate.ts'
import { t } from '../i18n/index.ts'
import { focusAfterHide, focusAfterShow } from '../dashboard/editFocus.ts'
import { useMasonry } from '../dashboard/masonry.ts'
import { applyTileBounds, clearTileBounds, measureSlot, onTileScroll, tileBounds, type SlotSize } from '../dashboard/tileScroll.ts'
import {
  CARD_IDS,
  CARDS,
  defaultLayout,
  defaultPaged,
  hidePaged,
  loadLayout,
  loadPage,
  loadPaged,
  moveBy,
  moveInPage,
  moveTo,
  moveToPage,
  packHeight,
  packPages,
  pageLabel,
  saveLayout,
  savePage,
  savePaged,
  showPaged,
  variantOf,
  type CardId,
  type Layout,
  type PagedDevice,
  type PagedLayout,
  type Variant,
} from '../dashboard/layout.ts'
import { layoutChanged, useLayoutSync } from '../dashboard/layoutSync.ts'
import { reducedMotion, useDeviceClass, useTallWide, type DeviceClass } from '../deviceClass.ts'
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
 * what happened, until edit mode ends. `toolbar` is the Toolbar's root. */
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
  const counts = useRef({ hid: 0, shown: 0 })
  const say = (kind: 'hid' | 'shown', text: string) => setSaid({ n: ++counts.current[kind], text })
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
  return { said, hid, shown }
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
            Reset layout
          </button>
        )}
        {/* One button, so focus stays on it: an icon while browsing, Done while editing. */}
        <button
          type="button"
          className={editing ? 'button' : 'icon-button'}
          aria-pressed={editing}
          aria-label={editing ? undefined : t('dashboard.editLayout')}
          title={editing ? undefined : t('dashboard.editLayout')}
          onClick={() => setEditing(!editing)}
          data-testid="edit-layout"
          data-done
        >
          {editing ? 'Done' : <Icon name="edit" />}
        </button>
      </div>
    </div>
  )
}

// --- Desktop: the rearrangeable grid ------------------------------------------

function DesktopGrid({ render, revision }: { render: RenderCard; revision: number }) {
  const [layout, setLayoutState] = useState<Layout>(() => loadLayout(window.localStorage))
  const [seen, setSeen] = useState(revision)
  if (seen !== revision) {
    // A layout from the hotspot replaced this browser's (set during render,
    // so the old order is never painted).
    setSeen(revision)
    setLayoutState(loadLayout(window.localStorage))
  }
  const [editing, setEditing] = useState(false)
  const [dragging, setDragging] = useState<CardId | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const { said, hid, shown } = useEditFocus(toolbar, editing)
  const available = useAvailableCards()
  useMasonry(grid)
  const setLayout = (next: Layout) => {
    saveLayout(window.localStorage, next)
    setLayoutState(next)
    layoutChanged()
  }
  // A card the hotspot can't show now keeps its slot, drawn nowhere.
  const visible = layout.order.filter((id) => !layout.hidden.includes(id) && available.includes(id))
  const showable = layout.hidden.filter((id) => available.includes(id))

  const onPointerDown = (id: CardId) => (e: PointerEvent<HTMLElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId)
    setDragging(id)
  }
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    if (!dragging) return
    const over = document.elementFromPoint?.(e.clientX, e.clientY)?.closest<HTMLElement>('[data-card]')
    const target = over?.dataset.card as CardId | undefined
    if (target && target !== dragging) {
      setLayout({ ...layout, order: moveTo(layout.order, dragging, layout.order.indexOf(target)) })
    }
  }
  const endDrag = () => setDragging(null)

  return (
    <>
      <Toolbar
        root={toolbar}
        editing={editing}
        setEditing={setEditing}
        hidden={showable}
        unavailable={unavailableOn('desktop', available)}
        said={said}
        onShow={(id) => {
          setLayout({ ...layout, hidden: layout.hidden.filter((c) => c !== id) })
          shown(id, showable)
        }}
        onReset={() => setLayout(defaultLayout())}
      />
      <FirstStart />
      <div className="grid" ref={grid} data-editing={editing || undefined}>
        {visible.map((id, i) => (
          <div
            key={id}
            className={`card-slot slot-${id}`}
            data-card={id}
            data-span={id === 'activity' ? 2 : undefined}
            data-dragging={dragging === id || undefined}
          >
            {editing && (
              <div className="edit-bar">
                <button
                  type="button"
                  className="icon-button drag-handle"
                  aria-label={`Drag ${CARDS[id].title}`}
                  title="Drag to move"
                  onPointerDown={onPointerDown(id)}
                  onPointerMove={onPointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                >
                  <Icon name="grip" />
                </button>
                <span className="edit-title">{CARDS[id].title}</span>
                <IconButton icon="up" label={`Move ${CARDS[id].title} up`} disabled={i === 0} onClick={() => setLayout({ ...layout, order: moveBy(layout, id, -1, available) })} />
                <IconButton
                  icon="down"
                  label={`Move ${CARDS[id].title} down`}
                  disabled={i === visible.length - 1}
                  onClick={() => setLayout({ ...layout, order: moveBy(layout, id, 1, available) })}
                />
                <IconButton
                  icon="hide"
                  label={`Hide ${CARDS[id].title}`}
                  hides={id}
                  onClick={() => {
                    setLayout({ ...layout, hidden: [...layout.hidden, id] })
                    hid(id, visible)
                  }}
                />
              </div>
            )}
            {render(id, 'full')}
          </div>
        ))}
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

/** The pages by height (decision 81): the cards in their layout order, one
 * column on a phone and two on a tablet, as many rows to a page as fit in the
 * pager. Everything on one page when it all fits, nav and all. `null` until
 * the pager has a size (or without ResizeObserver: tests, old browsers),
 * which keeps the stored pages. */
function usePackedPages(
  pager: RefObject<HTMLDivElement | null>,
  items: readonly CardId[],
  columns: number,
  enabled: boolean,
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
      const room = el.clientHeight
      if (room === 0) return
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
      applyTileBounds(slots(), tileBounds(next, height, natural, fits, gap), sizes)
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
    measure()
    return () => {
      sizes.disconnect()
      arrivals.disconnect()
      folds.disconnect()
      el.removeEventListener('pointerdown', freeze, true)
      el.removeEventListener('keydown', freeze, true)
      el.removeEventListener('scroll', onTileScroll, true)
    }
    // `key` stands for `items`; `packed` changes re-run it to watch new pages.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pager, key, columns, enabled, packed])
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
  layout,
  available,
  editing,
  render,
  edit,
  hid,
}: {
  device: PagedDevice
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
  const packed = usePackedPages(pagerEl, stored.flat(), device === 'tablet' ? 2 : 1, !editing)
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

function PagedDashboard({ device, render, revision }: { device: PagedDevice; render: RenderCard; revision: number }) {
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
      <Pager device={device} layout={layout} available={available} editing={editing} render={render} edit={edit} hid={hid} />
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
  // Signed in, the layout follows the account; viewers start from the
  // station default (#296).
  const revision = useLayoutSync()
  return (
    <div className="dashboard" data-device={device}>
      <SetupEntry />
      {device === 'desktop' ? (
        <DesktopGrid render={render} revision={revision} />
      ) : (
        <PagedDashboard key={device} device={device} render={render} revision={revision} />
      )}
    </div>
  )
}
