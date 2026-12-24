/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import initScript from '../public/theme-init.js?raw'
import {
  applyTheme,
  isDark,
  loadThemePref,
  nextThemePref,
  parseThemePref,
  saveThemePref,
  THEME_KEY,
  themeLabel,
} from './theme.ts'

/** In-memory Storage; `broken` makes every call throw, like disabled storage. */
function fakeStorage(initial: Record<string, string> = {}, broken = false) {
  const data = new Map(Object.entries(initial))
  const guard = () => {
    if (broken) {
      throw new DOMException('denied', 'SecurityError')
    }
  }
  return {
    data,
    getItem: (k: string) => (guard(), data.get(k) ?? null),
    setItem: (k: string, v: string) => (guard(), void data.set(k, v)),
    removeItem: (k: string) => (guard(), void data.delete(k)),
  }
}

afterEach(() => {
  document.documentElement.removeAttribute('data-theme')
})

describe('dark artwork (#259)', () => {
  it('follows the pick, or the system when there is none', () => {
    expect(isDark('dark', false)).toBe(true)
    expect(isDark('light', true)).toBe(false)
    expect(isDark('system', true)).toBe(true)
    expect(isDark('system', false)).toBe(false)
  })
})

describe('theme preference', () => {
  it('parses stored values, defaulting to the system theme', () => {
    expect(parseThemePref('light')).toBe('light')
    expect(parseThemePref('dark')).toBe('dark')
    expect(parseThemePref('system')).toBe('system')
    expect(parseThemePref(null)).toBe('system')
    expect(parseThemePref(undefined)).toBe('system')
    expect(parseThemePref('DARK')).toBe('system')
    expect(parseThemePref('<script>')).toBe('system')
  })

  it('cycles system → light → dark → system, with labels', () => {
    expect(nextThemePref('system')).toBe('light')
    expect(nextThemePref('light')).toBe('dark')
    expect(nextThemePref('dark')).toBe('system')
    expect(['system', 'light', 'dark'].map((p) => themeLabel(parseThemePref(p)))).toEqual([
      // Not "System": the app has a System section (#130).
      'Auto',
      'Light',
      'Dark',
    ])
  })

  it('sets data-theme for a manual choice and clears it for the system theme', () => {
    const root = document.documentElement
    applyTheme(root, 'dark')
    expect(root.dataset.theme).toBe('dark')
    applyTheme(root, 'light')
    expect(root.dataset.theme).toBe('light')
    applyTheme(root, 'system')
    expect(root.hasAttribute('data-theme')).toBe(false)
  })

  it('loads and saves through storage; system forgets the choice', () => {
    const s = fakeStorage()
    expect(loadThemePref(s)).toBe('system')
    saveThemePref(s, 'dark')
    expect(s.data.get(THEME_KEY)).toBe('dark')
    expect(loadThemePref(s)).toBe('dark')
    saveThemePref(s, 'system')
    expect(s.data.has(THEME_KEY)).toBe(false)
    expect(loadThemePref(fakeStorage({ [THEME_KEY]: 'junk' }))).toBe('system')
  })

  it('survives storage that throws', () => {
    const s = fakeStorage({}, true)
    expect(loadThemePref(s)).toBe('system')
    expect(() => saveThemePref(s, 'dark')).not.toThrow()
    expect(() => saveThemePref(s, 'system')).not.toThrow()
  })
})

describe('theme-init.js (before first paint)', () => {
  /** Run the classic script against a fake window and the real <html>. */
  function runInit(storage: ReturnType<typeof fakeStorage>) {
    // The script is a public file, not a module; run it as the browser would.
    new Function('window', 'document', initScript)({ localStorage: storage }, document)
  }

  it('applies a stored light or dark choice', () => {
    runInit(fakeStorage({ [THEME_KEY]: 'dark' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    runInit(fakeStorage({ [THEME_KEY]: 'light' }))
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('leaves the system theme alone for missing, unknown or unreadable values', () => {
    runInit(fakeStorage())
    runInit(fakeStorage({ [THEME_KEY]: 'blue' }))
    expect(() => runInit(fakeStorage({}, true))).not.toThrow()
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('uses the same storage key as theme.ts', () => {
    expect(initScript).toContain(`'${THEME_KEY}'`)
  })
})

describe('tokens.css', () => {
  // Vitest stubs CSS imports (even `?raw`), so read the file (tests run from web/).
  const tokensCss = readFileSync('src/tokens.css', 'utf8')

  it('follows prefers-color-scheme by default and data-theme when set', () => {
    // light-dark() resolves from color-scheme: both schemes by default (the
    // browser picks from prefers-color-scheme), one when the user chose.
    expect(tokensCss).toMatch(/:root\s*\{[^}]*color-scheme:\s*light dark;/)
    expect(tokensCss).toMatch(/:root\[data-theme='light'\]\s*\{\s*color-scheme:\s*light;/)
    expect(tokensCss).toMatch(/:root\[data-theme='dark'\]\s*\{\s*color-scheme:\s*dark;/)
  })

  it('defines tones, spacing and type tokens', () => {
    const tokens = ['--ok-fg', '--warn-bg', '--accent', '--space-4', '--font-mono', '--text-xl']
    for (const token of tokens) {
      expect(tokensCss, token).toContain(`${token}:`)
    }
  })
})
