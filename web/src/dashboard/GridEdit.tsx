// Editing the desktop grid without dragging (#426, docs/ux.md "Dashboard"):
// a card's edit bar with its move handle, *Fit to content* and *Position
// and size*, and the resize handle in its end corner. Every control is a
// button that works from the keyboard and by a single click (WCAG 2.5.7);
// dragging the handles is added on top of this.
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react'
import { t } from '../i18n/index.ts'
import Icon from '../icons.tsx'
import type { Item } from './grid/geometry.ts'
import { type Delta, keyDelta } from './grid/pointer.ts'

/** The element that describes both handles (`aria-describedby`). */
export const KEYS_HINT_ID = 'grid-keys-hint'

/** One card while the grid is edited. */
export interface CardEditing {
  title: string
  /** Where the card is, among the cards that are drawn. */
  item: Item
  /** One step by a cell; says what happened. */
  step: (d: Delta) => void
  /** Whether that step would change anything. */
  can: (d: Delta) => boolean
}

/** A card's move or resize handle. On the move handle the arrow keys move
 * the card one cell and Shift with an arrow key resizes it; on the resize
 * handle the arrow keys resize. Left and Right are as seen, also in RTL. */
export function GridHandle({ kind, edit }: { kind: 'move' | 'resize'; edit: CardEditing }) {
  const label = t(kind === 'move' ? 'dashboard.grid.move' : 'dashboard.grid.resize', { title: edit.title })
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const d = keyDelta(e.key, e.shiftKey, kind, getComputedStyle(e.currentTarget).direction === 'rtl')
    if (!d) return
    e.preventDefault()
    edit.step(d)
  }
  return (
    <button
      type="button"
      className={`icon-button grid-handle grid-${kind}`}
      aria-label={label}
      title={label}
      aria-describedby={KEYS_HINT_ID}
      onKeyDown={onKeyDown}
    >
      <Icon name={kind === 'move' ? 'grip' : 'resize'} />
    </button>
  )
}

const FIELDS = [
  { label: 'dashboard.grid.column', value: (i: Item) => i.x + 1, less: { dx: -1 }, more: { dx: 1 } },
  { label: 'dashboard.grid.row', value: (i: Item) => i.y + 1, less: { dy: -1 }, more: { dy: 1 } },
  { label: 'dashboard.grid.width', value: (i: Item) => i.w, less: { dw: -1 }, more: { dw: 1 } },
  { label: 'dashboard.grid.height', value: (i: Item) => i.h, less: { dh: -1 }, more: { dh: 1 } },
] as const

/** *Position and size*: a value with − and + for the card's column, row,
 * width and height, each the same step as an arrow key on a handle. A
 * button at its limit is marked disabled and keeps the focus; using it says
 * which limit it is. Escape or *Done* closes it. */
function PlaceBox({ edit, onClose }: { edit: CardEditing; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => box.current?.querySelector('button')?.focus(), [])
  const stepper = (name: string, sign: string, d: Delta) => (
    <button type="button" className="icon-button" aria-label={name} title={name} aria-disabled={!edit.can(d) || undefined} onClick={() => edit.step(d)}>
      <span aria-hidden="true">{sign}</span>
    </button>
  )
  return (
    <div
      ref={box}
      className="grid-place"
      role="dialog"
      aria-label={t('dashboard.grid.place', { title: edit.title })}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
    >
      {FIELDS.map((f) => {
        const field = t(f.label)
        return (
          <div className="grid-place-row" key={f.label}>
            <span>{field}</span>
            {stepper(t('dashboard.grid.less', { field }), '−', f.less)}
            <span className="grid-place-value">{f.value(edit.item)}</span>
            {stepper(t('dashboard.grid.more', { field }), '+', f.more)}
          </div>
        )
      })}
      <button type="button" className="button" onClick={onClose}>
        {t('dashboard.editDone')}
      </button>
    </div>
  )
}

/** A card's edit bar on the desktop grid, in Tab order: the move handle,
 * *Fit to content*, *Position and size* and, as `children`, *Hide*. */
export function GridEditBar({
  edit,
  folded,
  placing,
  setPlacing,
  onFit,
  children,
}: {
  edit: CardEditing
  /** A folded card shows no content to fit to. */
  folded: boolean
  /** Whether this card's *Position and size* is open. */
  placing: boolean
  setPlacing: (open: boolean) => void
  /** With the button, which is in the card's slot. */
  onFit: (button: HTMLElement) => void
  children: ReactNode
}) {
  const place = useRef<HTMLButtonElement>(null)
  const fit = t('dashboard.grid.fit', { title: edit.title })
  const placeName = t('dashboard.grid.place', { title: edit.title })
  return (
    <div className="edit-bar">
      <GridHandle kind="move" edit={edit} />
      <span className="edit-title">{edit.title}</span>
      <button type="button" className="icon-button" aria-label={fit} title={fit} aria-disabled={folded || undefined} onClick={(e) => folded || onFit(e.currentTarget)}>
        <Icon name="fit" />
      </button>
      <button
        ref={place}
        type="button"
        className="icon-button"
        aria-label={placeName}
        title={placeName}
        aria-expanded={placing}
        onClick={() => setPlacing(!placing)}
      >
        <Icon name="sliders" />
      </button>
      {placing && (
        <PlaceBox
          edit={edit}
          onClose={() => {
            setPlacing(false)
            place.current?.focus()
          }}
        />
      )}
      {children}
    </div>
  )
}
