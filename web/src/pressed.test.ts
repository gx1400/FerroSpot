// What is pressed looks pressed, on touch too (#130, UI criteria lines 32 to
// 38): call rows and pressable pills take the hover background while held
// down, a static pill stays still, and the phone tab bar marks the current
// tab with a bar as well as with colour. Vitest stubs CSS imports, so the
// rules are read from the files (tests run from web/).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (file: string) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

interface Rule {
  selectors: string[]
  body: string
  /** The at-rules around it, outermost first. */
  media: string[]
}

/** Every style rule in `css`, with the at-rules it sits in. */
function rules(css: string): Rule[] {
  const found: Rule[] = []
  const stack: string[] = []
  let prelude = ''
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!
    if (ch === '{') {
      const head = prelude.trim()
      prelude = ''
      if (head.startsWith('@')) {
        stack.push(head)
        continue
      }
      const end = css.indexOf('}', i)
      // A comma inside `:is(a, b)` doesn't end a selector.
      found.push({ selectors: head.split(/,(?![^(]*\))/).map((s) => s.trim()), body: css.slice(i + 1, end), media: [...stack] })
      i = end
    } else if (ch === '}') {
      stack.pop()
      prelude = ''
    } else {
      prelude += ch
    }
  }
  return found
}

const shell = rules(read('src/shell.css'))
const all = [shell, rules(read('src/index.css')), rules(read('src/pages/activity.css')), rules(read('src/tiles/tiles.css'))].flat()
const withSelector = (list: Rule[], selector: string) => list.filter((r) => r.selectors.includes(selector))

describe('rules()', () => {
  it('reads selectors, bodies and the at-rules around them', () => {
    expect(rules(':is(a, b) .c, .d { x: y; }')[0]!.selectors).toEqual([':is(a, b) .c', '.d'])
    const got = rules('.a, .b { x: y; } @media (hover: hover) { @media (min-width: 1px) { .c:hover { z: 0; } } } .d { q: r; }')
    expect(got).toEqual([
      { selectors: ['.a', '.b'], body: ' x: y; ', media: [] },
      { selectors: ['.c:hover'], body: ' z: 0; ', media: ['@media (hover: hover)', '@media (min-width: 1px)'] },
      { selectors: ['.d'], body: ' q: r; ', media: [] },
    ])
  })
})

describe('pressed states (#130)', () => {
  const PRESSED = [
    // Call rows: the dashboard's Activity card and the Activity page.
    '.call-row:active',
    '.arow:active',
    // Pressable pills: the status bar's pills, its chip, the Live and health
    // pills, and a folded card's summary pills.
    '.sb-pill-button:active .pill',
    '.sb-live:active .pill',
    '.sb-health:active .pill',
    '.tile-summary:active .pill',
  ]

  it.each(PRESSED)('%s takes the hover background, on touch too', (selector) => {
    const found = withSelector(all, selector)
    expect(found, selector).toHaveLength(1)
    expect(found[0]!.body).toMatch(/background: var\(--hover\);/)
    // Not behind `@media (hover: hover)`: a finger presses too.
    expect(found[0]!.media).toEqual([])
  })

  it('outlines a pressed pill in its text colour: a neutral pill\'s fill is nearly the hover colour', () => {
    for (const selector of PRESSED.filter((s) => s.endsWith(' .pill'))) {
      expect(withSelector(all, selector)[0]!.body, selector).toMatch(/border-color: currentColor;/)
    }
  })

  it('adds no chevron to a call row', () => {
    const marks = all.filter((r) => r.selectors.some((s) => /^\.(call-row|arow)(:[a-z-]+)*::(before|after)$/.test(s)))
    expect(marks).toEqual([])
  })

  it('keeps the tint of the call on air while it is pressed', () => {
    // More specific than the pressed rule, so it still wins.
    expect(withSelector(all, '.calls li[data-active] .call-row')[0]!.body).toMatch(/background: var\(--accent-bg\);/)
  })
})

describe('static pills (#130)', () => {
  it('have the default cursor, not the text cursor of their words', () => {
    // `.pill` in the status bar and folded cards, `.badge` in card rows
    // (Modes, Networks, Services).
    for (const selector of ['.pill', '.badge']) {
      const rule = withSelector(all, selector).filter((r) => r.media.length === 0)
      expect(rule, selector).toHaveLength(1)
      expect(rule[0]!.body, selector).toMatch(/cursor: default;/)
    }
  })

  it('take the cursor of the control around them', () => {
    const inside = shell.find((r) => r.selectors.includes(':is(button, a, .tile-summary) :is(.pill, .badge)'))
    expect(inside?.body).toMatch(/cursor: inherit;/)
    // A folded card's summary opens the card on a tap.
    expect(withSelector(all, '.tile-summary').some((r) => /cursor: pointer;/.test(r.body))).toBe(true)
  })

  it('never change on hover', () => {
    const hovers = all.filter((r) => r.selectors.some((s) => /(^|\s)\.(pill|badge)[^\s]*:hover/.test(s)))
    expect(hovers).toEqual([])
  })
})

describe('the phone tab bar (#130)', () => {
  const MARKER = ".site-nav a[aria-current='page']::before"
  const marker = withSelector(shell, MARKER)

  it('marks the current tab with a 2 px accent bar on its top edge, at least 1.5rem wide', () => {
    const phone = marker.filter((r) => r.media.length === 0)
    expect(phone).toHaveLength(1)
    expect(phone[0]!.selectors).toContain(".nav-button[aria-current='page']::before")
    const body = phone[0]!.body
    expect(body).toMatch(/border-block-start: 2px solid var\(--accent\);/)
    expect(body).toMatch(/inline-size: 1\.5rem;/)
    expect(body).toMatch(/inset-block-start: 0;/)
    // A real border, so it survives forced colours; nothing moves.
    expect(body).not.toMatch(/transition|animation|background/)
  })

  it('positions the bar against its own tab', () => {
    const tab = shell.find((r) => r.media.length === 0 && r.selectors.includes('.site-nav a') && r.selectors.includes('.nav-button'))
    expect(tab?.body).toMatch(/position: relative;/)
  })

  it('only on the phone: the rail and the sidebar keep their tint', () => {
    const wide = marker.filter((r) => r.media.includes('@media (min-width: 600px)'))
    expect(wide).toHaveLength(1)
    expect(wide[0]!.body).toMatch(/content: none;/)
  })

  it('is drawn over the selection colour in forced colours', () => {
    const forced = rules(read('src/forced-colors.css'))
    expect(withSelector(forced, MARKER)[0]?.body).toMatch(/border-color: HighlightText;/)
  })
})
