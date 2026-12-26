import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyTileBounds,
  clearTileBounds,
  fitHeight,
  foldedHeight,
  markCellOverflow,
  measureSlot,
  onTileScroll,
  pagerBounds,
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

describe('pagerBounds (#713)', () => {
  it('bounds as tileBounds does, and nothing in the short class', () => {
    const pages = [['a', 'b']]
    const natural = of({ a: 900, b: 200 })
    expect(pagerBounds(false, pages, of({ a: 300, b: 200 }), natural, 500, 10)).toEqual(
      tileBounds(pages, of({ a: 300, b: 200 }), natural, 500, 10),
    )
    expect(pagerBounds(true, pages, of({ a: 300, b: 200 }), natural, 500, 10).size).toBe(0)
  })
})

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

  it('marks a grid card taller than its cell as the scroll region, and unmarks it when it fits (#426)', () => {
    const a = slot('Radio', { h: 300, client: 250, scroll: 600 })
    markCellOverflow([a.el])
    expect(a.el.style.maxHeight).toBe('')
    expect(a.body).toHaveAttribute('role', 'region')
    expect(a.body).toHaveAttribute('aria-label', 'Radio, more to scroll')
    expect(a.body).toHaveAttribute('tabindex', '0')
    expect(a.body).toHaveAttribute('data-more')
    expect(a.body.style.getPropertyValue('--tile-room')).toBe('250px')
    // Again, unchanged: still marked.
    markCellOverflow([a.el])
    expect(a.body).toHaveAttribute('data-overflow')
    const fits = slot('Modes', { h: 80, client: 40, scroll: 40 })
    markCellOverflow([fits.el])
    expect(fits.body).not.toHaveAttribute('role')
    // Folded, a body shows nothing: no region. A slot with no tile is left alone.
    const folded = slot('Radio', { h: 48, client: 0, scroll: 600, folded: true })
    folded.body.setAttribute('data-overflow', '')
    markCellOverflow([folded.el])
    expect(folded.body).not.toHaveAttribute('data-overflow')
    expect(() => markCellOverflow([document.createElement('div')])).not.toThrow()
  })

  it('measures what a folded card needs: its header, padding and border, and the edit bar (#426)', () => {
    const el = document.createElement('div')
    el.innerHTML = '<div class="edit-bar"></div><section class="card tile"><div class="tile-header"></div></section>'
    document.body.append(el)
    const card = el.querySelector<HTMLElement>('.tile')!
    card.style.padding = '12px'
    card.style.border = '1px solid'
    el.querySelector<HTMLElement>('.edit-bar')!.style.marginBottom = '8px'
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('tile-header') ? 52 : this.classList.contains('edit-bar') ? 36 : 0
    })
    expect(foldedHeight(el)).toBe(36 + 8 + 52 + 24 + 2)
    el.querySelector('.edit-bar')!.remove()
    expect(foldedHeight(el)).toBe(52 + 24 + 2)
    expect(foldedHeight(document.createElement('div'))).toBe(0)
    el.remove()
  })

  it('measures what a card needs to show its content whole (#426, Fit to content)', () => {
    const el = document.createElement('div')
    el.innerHTML =
      '<div class="edit-bar"></div><section class="card tile"><div class="tile-header"></div>' +
      '<div class="tile-body"><div class="tile-body-inner"><p></p><ul></ul></div></div></section>'
    document.body.append(el)
    const body = el.querySelector<HTMLElement>('.tile-body-inner')!
    body.style.paddingBottom = '4px'
    el.querySelector('ul')!.style.marginBottom = '6px'
    // A 300 px card, its body showing 200 px from 80 px down, scrolled by 50.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    body.scrollTop = 50
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: 80, bottom: this.tagName === 'UL' ? 420.2 : 280 } as DOMRect
    })
    // The last part ends 340.2 px under the body's top: 50 scrolled, 6 margin, 4 padding.
    expect(fitHeight(el)).toBe(300 - 200 + Math.ceil(340.2 + 50 + 6 + 4))
    // Shorter than its cell, it measures less than the card takes now.
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      return { top: 80, bottom: this.tagName === 'UL' ? 170 : 280 } as DOMRect
    })
    body.scrollTop = 0
    expect(fitHeight(el)).toBe(100 + 90 + 6 + 4)
    // Folded, empty or no card: nothing to measure.
    el.querySelector('.tile')!.setAttribute('data-collapsed', '')
    expect(fitHeight(el)).toBe(0)
    el.querySelector('.tile')!.removeAttribute('data-collapsed')
    body.replaceChildren()
    expect(fitHeight(el)).toBe(0)
    expect(fitHeight(document.createElement('div'))).toBe(0)
    el.remove()
  })

  it('caps no card in the short class (#713): no bound, no region, no fade', () => {
    const a = slot('Satellites', { h: 300, client: 250, scroll: 600 })
    const sizes = new Map<string, SlotSize>([['Satellites', { natural: 650, chrome: 50 }]])
    applyTileBounds([a.el], new Map([['Satellites', 300]]), sizes)
    expect(a.body).toHaveAttribute('role', 'region')
    applyTileBounds([a.el], pagerBounds(true, [['Satellites']], () => 300, () => 650, 300, 10), sizes)
    expect(a.el.style.maxHeight).toBe('')
    for (const attr of ['role', 'aria-label', 'tabindex', 'data-overflow', 'data-more']) expect(a.body).not.toHaveAttribute(attr)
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
