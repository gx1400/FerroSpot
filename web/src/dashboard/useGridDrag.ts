// Dragging a card's move or resize handle on the desktop grid (#426,
// docs/ux.md "The desktop grid"). Pointer events, so a mouse, a pen and a
// finger work alike; the handle captures the pointer, and its
// `touch-action: none` keeps a finger on it from scrolling the page. While
// the pointer moves, the other cards take their places in the layout the
// drop would store (`dragTo`); the layout itself is stored only on the drop.
// Escape, a lost pointer, a change of breakpoint or leaving edit mode puts
// everything back as it was when the drag began.
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { type Drag, dragTo, resizeBox } from './grid/drag.ts'
import type { Edit } from './grid/edit.ts'
import type { Item } from './grid/geometry.ts'
import type { Metrics } from './grid/pointer.ts'
import type { GridLayout, Specs } from './grid/store.ts'

/** The grid's row height and gap as drawn, in px (the CSS tokens). */
export function rowMetrics(el: HTMLElement): Pick<Metrics, 'rowHeight' | 'gap'> {
  const style = getComputedStyle(el)
  return { rowHeight: Number.parseFloat(style.gridAutoRows) || 0, gap: Number.parseFloat(style.rowGap) || 0 }
}

export interface Dragging {
  drag: Drag
  /** What dropping it here would store. */
  edit: Edit
  /** The pointer's travel in px: towards the inline end, and down. */
  dx: number
  dy: number
  rtl: boolean
  metrics: Metrics
  /** The card's drawn size when the drag began, in px. */
  from: { width: number; height: number }
  /** The drawn cards' ids in their order then: kept until the drop, so the
   * handle holding the pointer is never moved in the page. */
  order: string[]
}

export interface DragOptions {
  grid: RefObject<HTMLElement | null>
  /** The layout being edited, and its columns. */
  wide: GridLayout
  cols: number
  absent: readonly string[]
  specs: Specs
  /** The cards as drawn, in reading order, and their stored cells. */
  drawn: readonly Item[]
  cells: readonly Item[]
  /** The pointer came up: the card lands where `edit` says. */
  onDrop: (id: string, edit: Edit) => void
  /** Called back: the card is where it began (`item`). */
  onCancel: (id: string, item: Item) => void
}

/** How the dragged card is drawn over its starting cell: moved with the
 * pointer, or at the size the pointer gives it within its limits. The cells
 * it will land in are the placeholder's. */
export function draggedStyle(d: Dragging, specs: Specs): CSSProperties {
  if (d.drag.kind === 'move') return { transform: `translate(${d.rtl ? -d.dx : d.dx}px, ${d.dy}px)` }
  return { ...resizeBox(d.drag, d.from, d.dx, d.dy, d.metrics, specs), justifySelf: 'start', alignSelf: 'start' }
}

/** What scrolls the grid up and down: its nearest ancestor that scrolls
 * (`<main>` on a desktop, decision 76), else the page (#956). */
export function scrollerOf(el: HTMLElement): { top: () => number; target: EventTarget } {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const node = p
    if (/^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) return { top: () => node.scrollTop, target: node }
  }
  return { top: () => window.scrollY, target: window }
}

/** The drawn cards in the order they had when the drag began. */
export const inOrder = (items: readonly Item[], order: readonly string[]): Item[] =>
  [...items].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))

export function useGridDrag(o: DragOptions) {
  const [now, setNow] = useState<Dragging | null>(null)
  const stop = useRef<(() => void) | null>(null)
  const begin = (kind: Drag['kind'], id: string, e: ReactPointerEvent<HTMLElement>) => {
    const el = o.grid.current
    const item = o.cells.find((c) => c.id === id)
    const slot = e.currentTarget.closest('[data-card]')
    if (!el || !item || !slot || !e.isPrimary || e.button !== 0 || stop.current) return
    e.preventDefault()
    const handle = e.currentTarget
    const pointer = e.pointerId
    const rtl = getComputedStyle(el).direction === 'rtl'
    const metrics: Metrics = { width: el.clientWidth, cols: o.cols, ...rowMetrics(el) }
    const drag: Drag = { kind, id, start: o.wide, item }
    const { width, height } = slot.getBoundingClientRect()
    // The pointer's travel counts what the grid scrolled under it meanwhile
    // (a wheel or touchpad with the card held, #956).
    const scroller = scrollerOf(el)
    const x0 = e.clientX
    const y0 = e.clientY + scroller.top()
    let at = { x: e.clientX, y: e.clientY }
    const { absent, specs, onDrop, onCancel } = o
    let last: Dragging = {
      drag,
      edit: dragTo(drag, 0, 0, metrics, absent, specs),
      dx: 0,
      dy: 0,
      rtl,
      metrics,
      from: { width, height },
      order: o.drawn.map((i) => i.id),
    }
    const follow = () => {
      const dx = (rtl ? -1 : 1) * (at.x - x0)
      const dy = at.y + scroller.top() - y0
      last = { ...last, dx, dy, edit: dragTo(drag, dx, dy, metrics, absent, specs) }
      setNow(last)
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return
      at = { x: ev.clientX, y: ev.clientY }
      follow()
    }
    const end = (drop: boolean) => {
      stop.current = null
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', lost)
      scroller.target.removeEventListener('scroll', follow)
      window.removeEventListener('keydown', key, true)
      if (handle.hasPointerCapture?.(pointer)) handle.releasePointerCapture(pointer)
      setNow(null)
      if (drop) onDrop(id, last.edit)
      else onCancel(id, item)
    }
    const up = (ev: PointerEvent) => ev.pointerId === pointer && end(true)
    const lost = (ev: PointerEvent) => ev.pointerId === pointer && end(false)
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      end(false)
    }
    handle.setPointerCapture?.(pointer)
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', lost)
    scroller.target.addEventListener('scroll', follow, { passive: true })
    window.addEventListener('keydown', key, true)
    stop.current = () => end(false)
    setNow(last)
  }
  const cancel = useCallback(() => stop.current?.(), [])
  // A drag never outlives the page it began on.
  useEffect(() => cancel, [cancel])
  return { now, begin, cancel }
}
