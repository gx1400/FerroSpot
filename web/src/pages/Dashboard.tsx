import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { LiveCard } from '../dashboard/live.tsx'
import SatellitesSlot from '../gps/SatellitesSlot.tsx'
import { useSatellitesShown } from '../gps/shown.ts'
import { t } from '../i18n/index.ts'
import { useMasonry } from '../dashboard/masonry.ts'
import { applyTileBounds, clearTileBounds, measureSlot, onTileScroll, tileBounds, type SlotSize } from '../dashboard/tileScroll.ts'
import {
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
import { reducedMotion, useDeviceClass, useTallWide } from '../deviceClass.ts'
import Icon, { type IconName } from '../icons.tsx'

/** Draws one card, each inside its own error boundary (TileBoundary): a fault
 * in one card leaves the others up; the page's ErrorBoundary (App.tsx) is the
 * fallback above them. */
type RenderCard = (id: CardId, variant: Variant) => React.ReactNode

function IconButton({ icon, label, onClick, disabled }: { icon: IconName; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="icon-button" aria-label={label} title={label} onClick={onClick} disabled={disabled}>
      <Icon name={icon} />
    </button>
  )
}

/** Edit layout, Reset and the hidden cards to restore. */
function Toolbar({
  editing,
  setEditing,
  hidden,
  onShow,
  onReset,
}: {
  editing: boolean
  setEditing: (on: boolean) => void
  hidden: CardId[]
  onShow: (id: CardId) => void
  onReset: () => void
}) {
  return (
    <div className="dash-toolbar">
      <h1 tabIndex={-1}>Dashboard</h1>
      {editing && hidden.length > 0 && (
        <div className="chips" role="group" aria-label="Hidden cards">
          {hidden.map((id) => (
            <button key={id} type="button" className="chip" onClick={() => onShow(id)}>
              <Icon name="show" />
              Show {CARDS[id].title}
            </button>
          ))}
        </div>
      )}
      <div className="dash-actions">
        {editing && (
          <button type="button" className="button ghost" onClick={onReset}>
            <Icon name="reset" />
            Reset layout
          </button>
        )}
        <button type="button" className="button" aria-pressed={editing} onClick={() => setEditing(!editing)}>
          <Icon name="layout" />
          {editing ? 'Done' : 'Edit layout'}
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
  useMasonry(grid)
  const setLayout = (next: Layout) => {
    saveLayout(window.localStorage, next)
    setLayoutState(next)
    layoutChanged()
  }
  const visible = layout.order.filter((id) => !layout.hidden.includes(id))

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
        editing={editing}
        setEditing={setEditing}
        hidden={layout.hidden}
        onShow={(id) => setLayout({ ...layout, hidden: layout.hidden.filter((c) => c !== id) })}
        onReset={() => setLayout(defaultLayout())}
      />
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
                <IconButton icon="up" label={`Move ${CARDS[id].title} up`} disabled={i === 0} onClick={() => setLayout({ ...layout, order: moveBy(layout, id, -1) })} />
                <IconButton
                  icon="down"
                  label={`Move ${CARDS[id].title} down`}
                  disabled={i === visible.length - 1}
                  onClick={() => setLayout({ ...layout, order: moveBy(layout, id, 1) })}
                />
                <IconButton icon="hide" label={`Hide ${CARDS[id].title}`} onClick={() => setLayout({ ...layout, hidden: [...layout.hidden, id] })} />
              </div>
            )}
            {render(id, 'full')}
          </div>
        ))}
        {/* Not a layout card until the card catalogue (#296): shown last,
            while the hotspot offers it and the display settings keep it. */}
        {!editing && <SatellitesSlot />}
      </div>
    </>
  )
}

// --- Phone and tablet: swipeable pages ----------------------------------------

/** A pager item: a layout card, or the Satellites card (not a layout card
 * until the card catalogue, #296), which goes last. */
type Item = CardId | 'satellites'

const itemTitle = (item: Item) => (item === 'satellites' ? t('gps.card.title') : CARDS[item].title)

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
  items: readonly Item[],
  columns: number,
  enabled: boolean,
): Item[][] | null {
  const [packed, setPacked] = useState<Item[][] | null>(null)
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
      const height = (item: Item) => heights.get(item) ?? 0
      const all = packPages(items, height, room - 3, columns, gap)
      const fits = all.length === 1 ? room - 3 : room - nav.current - 3
      const next = all.length === 1 ? all : packPages(items, height, fits, columns, gap)
      if (frozen.current) frozen.current.heights = heights
      else latest = { room, columns, heights }
      const natural = (item: Item) => sizes.get(item)?.natural ?? 0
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
    // so is what a tile's body holds, which grows past a bounded card.
    const watch = () => {
      slots().forEach((slot) => sizes.observe(slot))
      el.querySelectorAll('.pager-page > [data-card] .tile-body-inner > *').forEach((part) => sizes.observe(part))
    }
    const arrivals = new MutationObserver(() => {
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
  editing,
  render,
  edit,
}: {
  device: PagedDevice
  layout: PagedLayout
  editing: boolean
  render: RenderCard
  edit: (next: PagedLayout) => void
}) {
  const sky = useSatellitesShown() && !editing
  const stored: Item[][] = sky ? [...layout.pages, ['satellites']] : layout.pages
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
  const go = (i: number, focusTab = false) => {
    const to = Math.max(0, Math.min(pages.length - 1, i))
    show(to)
    const el = track.current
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
    if (i !== cur) show(i)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      go(cur + (e.key === 'ArrowRight' ? 1 : -1), true)
    }
  }
  const label = (page: readonly Item[]) => page.map(itemTitle).join(' & ')

  return (
    <div className="pager" data-device={device} data-packed={packed ? '' : undefined} ref={pagerEl}>
      <div className="pager-track" ref={track} onScroll={onScroll} data-testid="pager">
        {pages.map((page, p) => (
          <div
            key={page.join('-')}
            id={`dash-page-${p}`}
            className="pager-page"
            role={pages.length > 1 ? 'tabpanel' : undefined}
            aria-labelledby={pages.length > 1 ? `dash-tab-${p}` : undefined}
            inert={p !== cur}
          >
            {page.map((id, i) =>
              id === 'satellites' ? (
                // Brings its own card slot once its chunk has loaded.
                <SatellitesSlot key={id} />
              ) : (
                <div key={id} className={`card-slot slot-${id}`} data-card={id}>
                  {editing && (
                    <div className="edit-bar">
                      <span className="edit-title">{CARDS[id].title}</span>
                      <IconButton icon="left" label={`Move ${CARDS[id].title} to the previous page`} disabled={p === 0} onClick={() => edit(moveToPage(layout, id, -1, device))} />
                      <IconButton icon="up" label={`Move ${CARDS[id].title} up`} disabled={i === 0} onClick={() => edit(moveInPage(layout, id, -1))} />
                      <IconButton icon="down" label={`Move ${CARDS[id].title} down`} disabled={i === page.length - 1} onClick={() => edit(moveInPage(layout, id, 1))} />
                      <IconButton icon="right" label={`Move ${CARDS[id].title} to the next page`} onClick={() => edit(moveToPage(layout, id, 1, device))} />
                      <IconButton icon="hide" label={`Hide ${CARDS[id].title}`} onClick={() => edit(hidePaged(layout, id, device))} />
                    </div>
                  )}
                  {render(id, variantOf(id, device) ?? 'compact')}
                </div>
              ),
            )}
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
                aria-label={`Page ${p + 1} of ${pages.length}: ${label(page)}`}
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
  const edit = (next: PagedLayout) => {
    savePaged(window.localStorage, device, next)
    setLayoutState(next)
    layoutChanged()
  }
  return (
    <>
      <Toolbar
        editing={editing}
        setEditing={setEditing}
        hidden={layout.hidden}
        onShow={(id) => edit(showPaged(layout, id, device))}
        onReset={() => edit(defaultPaged(device))}
      />
      <Pager device={device} layout={layout} editing={editing} render={render} edit={edit} />
    </>
  )
}

/** Draws a card with its data (dashboard/live.tsx). */
const render: RenderCard = (id, variant) => <LiveCard id={id} variant={variant} />

/** The `/` page: curated per device class (docs/ux.md). It reads no live
 * data itself: each card subscribes to its own slice (#35), so a feed frame
 * never re-renders the page or the layout around the cards. */
export default function Dashboard() {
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
      {device === 'desktop' ? (
        <DesktopGrid render={render} revision={revision} />
      ) : (
        <PagedDashboard key={device} device={device} render={render} revision={revision} />
      )}
    </div>
  )
}
