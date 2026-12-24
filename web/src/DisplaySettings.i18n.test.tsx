// Every string of the display settings sheet comes from the catalogue (#572,
// UI criterion 4). The sheet is drawn in a marked catalogue: en.json with
// every message prefixed by ⟦. A literal that comes back (a legend, an
// option, a hint, a tip, a button name) shows without the mark and fails
// here, which the lint rule can't see in props such as `legend=` or in the
// option lists built in plain TypeScript.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeEventSource } from './activity/test-feed.ts'
import App from './App.tsx'
import { CARD_IDS, CARDS } from './dashboard/layout.ts'
import { displaySheet } from './displaySheet.ts'
import en from './i18n/en.json'
import { t, type MessageKey } from './i18n/index.ts'
import { LANGUAGES } from './i18n/language.ts'
import { setLocale } from './i18n/locale.ts'
import { DISPLAY_DEFAULTS, displayPref, WINDOWS } from './prefs/display.ts'
import { themePref } from './theme.ts'

const MARK = '⟦'
const MARKED = Object.fromEntries(
  Object.entries(en)
    .filter(([key, value]) => !key.startsWith('@') && typeof value === 'string')
    .map(([key, value]) => [key, `${MARK}${value as string}`]),
)
/** Never translated: site names, the row counts, and the English language
 * name (each language is named in its own language; the others sit inside
 * the marked "{name} ({percent} translated)"). Nothing else. */
const EXEMPT = new Set(['QRZ.com', 'HamQTH', 'RadioID.net', '5', '8', '12', '20', LANGUAGES.find((l) => l.code === 'en')!.name])
/** Elements that sit inside one message (a rich message's parts), so their
 * text is checked as part of the block around them. */
const INLINE = new Set(['A', 'ABBR', 'B', 'CODE', 'EM', 'I', 'KBD', 'SAMP', 'SMALL', 'SPAN', 'STRONG', 'TIME'])

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  )
  window.localStorage.clear()
})

afterEach(() => {
  act(() => {
    displayPref.set(DISPLAY_DEFAULTS)
    themePref.set('system')
    setLocale('en')
    displaySheet.set(false)
  })
  vi.unstubAllGlobals()
  FakeEventSource.last = undefined
  window.localStorage.clear()
})

/** Every piece of text in `root` a person sees or hears: the text of each
 * block (legends, labels, options, lines, tips, the title; inline parts
 * joined), and each accessible-name attribute. */
function strings(root: HTMLElement): string[] {
  const blocks = new Map<Element, string>()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    let block = n.parentElement!
    while (block !== root && INLINE.has(block.tagName)) block = block.parentElement!
    blocks.set(block, (blocks.get(block) ?? '') + n.textContent)
  }
  const out = [...blocks.values()].map((s) => s.trim()).filter(Boolean)
  for (const el of root.querySelectorAll('[aria-label], [title], [placeholder], [alt]')) {
    for (const name of ['aria-label', 'title', 'placeholder', 'alt']) {
      const value = el.getAttribute(name)?.trim()
      if (value) out.push(value)
    }
  }
  return out
}

const unmarked = (root: HTMLElement) => strings(root).filter((s) => !s.startsWith(MARK) && !EXEMPT.has(s))

function openSheet() {
  render(<App />)
  act(() => setLocale('de', MARKED))
  fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: /Display settings$/ }))
  return screen.getByRole('dialog', { name: `${MARK}Display settings` })
}

describe('display settings in a marked catalogue (#572)', () => {
  it('takes every string from the catalogue, tips open (Help text Brief)', () => {
    const sheet = openSheet()
    const tips = within(sheet).getAllByRole('button', { name: new RegExp(`^${MARK}`) })
    expect(within(sheet).getByRole('button', { name: `${MARK}Close` })).toBeInTheDocument()
    expect(unmarked(sheet)).toEqual([])
    // Open each (i) in turn (opening one closes the last), so each tip's
    // text is in the sheet too.
    const about = tips.filter((b) => b.getAttribute('aria-expanded') !== null)
    expect(about.length).toBeGreaterThan(5)
    for (const button of about) {
      fireEvent.click(button)
      expect(button).toHaveAttribute('aria-expanded', 'true')
      expect(unmarked(sheet), button.getAttribute('aria-label')!).toEqual([])
    }
    fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' })
    // Each select's options, including the language list.
    for (const select of sheet.querySelectorAll('select')) {
      const texts = [...select.options].map((o) => o.text)
      expect(texts.filter((s) => !s.startsWith(MARK) && !EXEMPT.has(s)), select.name || select.id).toEqual([])
    }
  })

  it('takes every string from the catalogue with Help text Detailed', () => {
    act(() => displayPref.set({ ...DISPLAY_DEFAULTS, help: 'detailed' }))
    const sheet = openSheet()
    expect(within(sheet).queryAllByRole('button', { name: new RegExp(`^${MARK}About`) })).toEqual([])
    expect(unmarked(sheet)).toEqual([])
  })

  it('names the cards and history windows as the English literals still do', () => {
    // CARDS' titles and WINDOWS' labels stay literals until phase B (#308);
    // the sheet words the same things from the catalogue, so the two must
    // not drift apart meanwhile.
    for (const id of CARD_IDS) expect(t(`dashboard.card.${id}` as MessageKey), id).toBe(CARDS[id].title)
    for (const [w, label] of WINDOWS) expect(t(`display.window.${w}` as MessageKey), w).toBe(label)
  })

  it('marks the strings a literal would leave out', () => {
    // The check itself: unmarked text and names are caught.
    const div = document.createElement('div')
    div.innerHTML = `<span>${MARK}Theme</span><legend>Theme</legend><button aria-label="Close"></button><option>QRZ.com</option>`
    expect(unmarked(div)).toEqual(['Theme', 'Close'])
  })
})
