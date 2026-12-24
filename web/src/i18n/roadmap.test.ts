// No roadmap filler (#575, UI criterion 7): no string a release build shows
// promises a feature with "soon", "later" or "not built yet". What isn't
// built is left out of a release, not announced; the demo marks its
// prototypes instead.
import { describe, expect, it } from 'vitest'
import en from './en.json'

/** Keys only the demo build shows, excluded by name (none today). */
const DEMO_ONLY: ReadonlySet<string> = new Set<string>([])

const FILLER = /\b(soon|later)\b|not built yet/i

/** The keys of the messages a release shows (no `@` notes, no demo-only
 * keys) that contain filler. */
const filler = (catalogue: Record<string, unknown>, demoOnly = DEMO_ONLY) =>
  Object.entries(catalogue)
    .filter(([key, text]) => !key.startsWith('@') && !demoOnly.has(key) && typeof text === 'string' && FILLER.test(text))
    .map(([key]) => key)

describe('roadmap filler (#575)', () => {
  it('has no "soon", "later" or "not built yet" in a string release builds show', () => {
    expect(filler(en)).toEqual([])
  })

  it('catches each word in any case, not inside other words, and skips demo-only keys by name', () => {
    const catalogue = {
      a: 'Coming soon',
      b: 'Try again later.',
      c: 'Not built yet.',
      d: 'Laterally, the soonest',
      e: 'Translated LATER',
      '@e': { description: 'later' },
      'demo.x': 'Soon in the demo',
    }
    expect(filler(catalogue)).toEqual(['a', 'b', 'c', 'e', 'demo.x'])
    expect(filler(catalogue, new Set(['demo.x']))).toEqual(['a', 'b', 'c', 'e'])
  })
})
