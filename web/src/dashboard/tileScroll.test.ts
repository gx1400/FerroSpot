import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyTileBounds,
  clearTileBounds,
  measureSlot,
  onTileScroll,
  tileBounds,
  TILE_FLOOR,
  updateMore,
  type SlotSize,
} from './tileScroll.ts'

const of = (m: Record<string, number>) => (k: string) => m[k] ?? 0

describe('tileBounds (decision 90)', () => {
  it('bounds each card to its own height when nothing has grown', () => {
    const h = of({ a: 200, b: 150, c: 300 })
    const b = tileBounds([['a', 'b'], ['c']], h, h, 500, 10)
    expect(Object.fromEntries(b)).toEqual({ a: 200, b: 150, c: 300 })
  })

  it('lets a grown card take the room free at the foot of its column, no more', () => {
    const packed = of({ a: 200, b: 150 })
    // a grew to 600: the column has 500 - 10 - 150 = 340 for it.
    const b = tileBounds([['a', 'b']], packed, of({ a: 600, b: 150 }), 500, 10)
    expect(Object.fromEntries(b)).toEqual({ a: 340, b: 150 })
    // b, the last, grew: it takes what a leaves.
    const c = tileBounds([['a', 'b']], packed, of({ a: 200, b: 900 }), 500, 10)
    expect(Object.fromEntries(c)).toEqual({ a: 200, b: 290 })
  })

  it('gives the room a shrunk card leaves to the cards that grew', () => {
    const b = tileBounds([['a', 'b']], of({ a: 200, b: 290 }), of({ a: 600, b: 100 }), 500, 10)
    expect(Object.fromEntries(b)).toEqual({ a: 390, b: 100 })
  })

  it('bounds a card alone in its column to the page, never past it', () => {
    const b = tileBounds([['a']], of({ a: 900 }), of({ a: 900 }), 500.6, 10)
    expect(b.get('a')).toBe(500)
  })

  it('splits a page into columns as it was packed (a tablet page)', () => {
    const packed = of({ a: 300, b: 150, c: 400, d: 50 })
    // Columns: [a, b] (460 of 500) and [c, d] (460).
    const b = tileBounds([['a', 'b', 'c', 'd']], packed, of({ a: 300, b: 400, c: 400, d: 50 }), 500, 10)
    expect(Object.fromEntries(b)).toEqual({ a: 300, b: 190, c: 400, d: 50 })
  })

  it('opens a card in a full column to the floor, taking room from the tallest other card', () => {
    // b, folded at 40, opens to 400; a and c leave it 50.
    const packed = of({ a: 300, b: 40, c: 100 })
    const b = tileBounds([['a', 'b', 'c']], packed, of({ a: 300, b: 400, c: 100 }), 470, 10)
    expect(b.get('b')).toBe(TILE_FLOOR)
    expect(b.get('a')).toBe(300 - (TILE_FLOOR - 50))
    expect(b.get('c')).toBe(100)
    // Nothing above the floor to take from: it keeps what it has.
    const d = tileBounds([['a', 'b']], of({ a: 100, b: 40 }), of({ a: 100, b: 400 }), 160, 10, 100)
    expect(Object.fromEntries(d)).toEqual({ a: 100, b: 50 })
    // A card with less to show than the floor takes only that.
    const e = tileBounds([['a', 'b']], of({ a: 400, b: 40 }), of({ a: 400, b: 60 }), 460, 10)
    expect(Object.fromEntries(e)).toEqual({ a: 390, b: 60 })
    const f = tileBounds([['a', 'b']], of({ a: 400, b: 40 }), of({ a: 400, b: 90 }), 450, 10)
    expect(Object.fromEntries(f)).toEqual({ a: 350, b: 90 })
  })
})

/** A slot with a tile: its height, and its body's client and scroll heights. */
function slot(card: string, { h, client, scroll, folded = false }: { h: number; client: number; scroll: number; folded?: boolean }) {
  const el = document.createElement('div')
  el.dataset.card = card
  el.innerHTML = `<section class="tile"${folded ? ' data-collapsed="true"' : ''}><div class="tile-header"><h2>${card}</h2></div><div class="tile-body"><div class="tile-body-inner"></div></div></section>`
  const body = el.querySelector<HTMLElement>('.tile-body-inner')!
  vi.spyOn(el, 'offsetHeight', 'get').mockReturnValue(h)
  vi.spyOn(body, 'clientHeight', 'get').mockReturnValue(client)
  vi.spyOn(body, 'scrollHeight', 'get').mockReturnValue(scroll)
  return { el, body }
}

describe('the DOM side', () => {
  afterEach(() => vi.restoreAllMocks())

  it('measures what a bounded body hides, and a folded tile as it shows', () => {
    expect(measureSlot(slot('a', { h: 300, client: 250, scroll: 600 }).el)).toEqual({ natural: 650, chrome: 50 })
    expect(measureSlot(slot('a', { h: 300, client: 250, scroll: 250 }).el)).toEqual({ natural: 300, chrome: 50 })
    expect(measureSlot(slot('a', { h: 48, client: 0, scroll: 600, folded: true }).el)).toEqual({ natural: 48, chrome: 48 })
    const bare = document.createElement('div')
    vi.spyOn(bare, 'offsetHeight', 'get').mockReturnValue(70)
    expect(measureSlot(bare)).toEqual({ natural: 70, chrome: 70 })
  })

  it('bounds the slots and makes an overflowing body a named, focusable region with a fade', () => {
    const a = slot('Satellites', { h: 300, client: 250, scroll: 600 })
    const b = slot('Modes', { h: 80, client: 40, scroll: 40 })
    const bare = document.createElement('div')
    bare.dataset.card = 'bare'
    const sizes = new Map<string, SlotSize>([
      ['Satellites', { natural: 650, chrome: 50 }],
      ['Modes', { natural: 80, chrome: 40 }],
    ])
    const bounds = new Map([
      ['Satellites', 300],
      ['Modes', 80],
      ['bare', 20],
    ])
    applyTileBounds([a.el, b.el, bare], bounds, sizes)
    expect(a.el.style.maxHeight).toBe('300px')
    expect(b.el.style.maxHeight).toBe('80px')
    expect(bare.style.maxHeight).toBe('20px')
    expect(a.body).toHaveAttribute('role', 'region')
    expect(a.body).toHaveAttribute('aria-label', 'Satellites, more to scroll')
    expect(a.body).toHaveAttribute('tabindex', '0')
    expect(a.body).toHaveAttribute('data-more')
    expect(a.body.style.getPropertyValue('--tile-room')).toBe('250px')
    expect(b.body).not.toHaveAttribute('role')
    expect(b.body).not.toHaveAttribute('tabindex')

    // Scrolled to the end: no fade; the scroll event keeps it in step.
    a.body.scrollTop = 350
    a.body.dispatchEvent(new Event('scroll'))
    onTileScroll({ target: a.body } as unknown as Event)
    expect(a.body).not.toHaveAttribute('data-more')
    onTileScroll({ target: b.body } as unknown as Event)
    onTileScroll({ target: null } as unknown as Event)
    expect(b.body).not.toHaveAttribute('data-more')

    // Applied again unchanged: the fade follows, nothing else moves.
    a.body.scrollTop = 0
    applyTileBounds([a.el], bounds, sizes)
    expect(a.body).toHaveAttribute('data-more')
    expect(a.body).toHaveAttribute('role', 'region')

    // Fits again: no region, no fade, no room; unknown cards unbounded.
    applyTileBounds([a.el, b.el], new Map([['Satellites', 700]]), sizes)
    expect(a.el.style.maxHeight).toBe('700px')
    expect(b.el.style.maxHeight).toBe('')
    for (const attr of ['role', 'aria-label', 'tabindex', 'data-overflow', 'data-more']) expect(a.body).not.toHaveAttribute(attr)
    expect(a.body.style.getPropertyValue('--tile-room')).toBe('')
  })

  it('clears every bound and region', () => {
    const a = slot('Activity', { h: 300, client: 250, scroll: 600 })
    const b = slot('Modes', { h: 80, client: 40, scroll: 40 })
    const bare = document.createElement('div')
    applyTileBounds([a.el, b.el], new Map([['Activity', 300], ['Modes', 80]]), new Map([['Activity', { natural: 650, chrome: 50 }]]))
    bare.style.maxHeight = '10px'
    clearTileBounds([a.el, b.el, bare])
    for (const el of [a.el, b.el, bare]) expect(el.style.maxHeight).toBe('')
    expect(a.body).not.toHaveAttribute('role')
    expect(a.body).not.toHaveAttribute('tabindex')
  })

  it('sees more below while the body is not scrolled to its end', () => {
    const { body } = slot('a', { h: 300, client: 250, scroll: 600 })
    updateMore(body)
    expect(body).toHaveAttribute('data-more')
    body.scrollTop = 349
    updateMore(body)
    expect(body).not.toHaveAttribute('data-more')
  })
})
