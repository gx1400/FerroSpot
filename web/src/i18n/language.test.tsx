// Choosing the language and loading its catalogue (docs/i18n.md "Choosing
// the language", decision 75). The language list and loaders are fixtures,
// never the real catalogues.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RELOAD_KEY } from '../chunk.ts'
import { t } from './index.ts'
import { getLocale, getMessages, setLocale } from './locale.ts'

const DE = { 'auth.signIn.title': 'Anmelden', 'display.language.legend': 'Sprache', 'auth.setup.title': '' }

vi.mock('virtual:ferrospot/languages', () => ({
  LANGUAGES: [
    { code: 'en', name: 'English', coverage: 100 },
    { code: 'de', name: 'Deutsch', coverage: 12 },
    { code: 'fr', name: 'Français', coverage: 85 },
  ],
  LOADERS: {
    de: () => Promise.resolve({ default: DE }),
    fr: () => Promise.resolve({ default: { 'auth.signIn.title': 'Connexion' } }),
  },
}))

const { AUTO_COVERAGE, chooseLocale, createLanguagePref, languagePref, startLocale, switchLocale, LANGUAGES } =
  await import('./language.ts')
const { default: LocaleRoot } = await import('./LocaleRoot.tsx')
const { default: LanguageSetting } = await import('./LanguageSetting.tsx')

beforeEach(() => window.localStorage.clear())

afterEach(() => {
  act(() => languagePref.set('auto'))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.sessionStorage.clear()
  setLocale('en')
})

describe('chooseLocale', () => {
  const pick = (s: Partial<Parameters<typeof chooseLocale>[0]>) => chooseLocale({ saved: 'auto', browser: [], ...s })

  it('follows the order: account, this browser, the browser languages, the station, English', () => {
    expect(pick({ account: 'de', saved: 'fr', browser: ['fr'], station: 'fr' })).toBe('de')
    expect(pick({ saved: 'de', browser: ['fr'], station: 'fr' })).toBe('de')
    expect(pick({ browser: ['fr-CA', 'en'], station: 'de' })).toBe('fr-CA')
    expect(pick({ browser: ['ja'], station: 'de' })).toBe('de')
    expect(pick({ browser: ['ja'] })).toBe('en')
    expect(pick({})).toBe('en')
  })

  it(`picks a language from the browser only when it is at least ${AUTO_COVERAGE} % translated`, () => {
    // Deutsch is 12 %: a German browser stays English, keeping its region.
    expect(pick({ browser: ['de-DE'] })).toBe('en')
    expect(pick({ browser: ['de-DE', 'en-GB'] })).toBe('en-GB')
    expect(pick({ browser: ['de-DE', 'fr'] })).toBe('fr')
    expect(chooseLocale({ saved: 'auto', browser: ['de'] }, [...LANGUAGES.slice(0, 1), { code: 'de', name: 'Deutsch', coverage: 80 }])).toBe('de')
    expect(chooseLocale({ saved: 'auto', browser: ['de'] }, [...LANGUAGES.slice(0, 1), { code: 'de', name: 'Deutsch', coverage: 79 }])).toBe('en')
  })

  it("uses a picked language whatever its coverage, in the browser's region for it", () => {
    expect(pick({ saved: 'de', browser: ['de-AT', 'en'] })).toBe('de-AT')
    expect(pick({ saved: 'de', browser: ['en-GB'] })).toBe('de')
    expect(pick({ saved: 'en', browser: ['fr', 'en-GB'] })).toBe('en-GB')
    // A language that isn't in the build is skipped.
    expect(pick({ account: 'xx', saved: 'yy', station: 'zz', browser: ['de'] })).toBe('en')
  })
})

describe('the language pref', () => {
  it('keeps a code in the build, else Automatic', () => {
    const store = new Map<string, string>()
    const pref = createLanguagePref(LANGUAGES, () => ({
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    }))
    expect(pref.get()).toBe('auto')
    pref.set('de')
    expect(store.get('ferrospot.language')).toBe('de')
    store.set('ferrospot.language', 'tlh')
    expect(createLanguagePref(LANGUAGES, () => window.localStorage).get()).toBe('auto')
    pref.set('auto')
    expect(store.has('ferrospot.language')).toBe(false)
  })
})

describe('switchLocale', () => {
  it('shows English at once and the translation once its chunk loads: translated keys, English for the rest', async () => {
    let resolve!: (m: { default: Record<string, string> }) => void
    const pending = switchLocale('de-AT', { de: () => new Promise((r) => (resolve = r)) })
    expect(getLocale()).toBe('en')
    expect(t('auth.signIn.title')).toBe('Sign in')
    resolve({ default: DE })
    await pending
    expect(getLocale()).toBe('de-AT')
    expect(document.documentElement.lang).toBe('de-AT')
    expect(document.documentElement.dir).toBe('ltr')
    expect(t('auth.signIn.title')).toBe('Anmelden')
    // Untranslated (empty) and missing messages are English, never blank.
    expect(t('auth.setup.title')).toBe('Create the admin account')
    expect(t('status.problems', { count: 2 })).toBe('2 problems')
  })

  it('switches English regions without a load, and keeps the last choice when loads overlap', async () => {
    await switchLocale('en-GB', {})
    expect(getLocale()).toBe('en-GB')
    let slow!: (m: { default: Record<string, string> }) => void
    const first = switchLocale('de', { de: () => new Promise((r) => (slow = r)) })
    await switchLocale('fr', { fr: () => Promise.resolve({ default: { 'auth.signIn.title': 'Connexion' } }) })
    slow({ default: DE })
    await first
    expect(getLocale()).toBe('fr')
    expect(t('auth.signIn.title')).toBe('Connexion')
  })

  it('keeps the messages of the same language while another region loads', async () => {
    setLocale('de', DE)
    const next = switchLocale('de-CH', { de: () => Promise.resolve({ default: DE }) })
    expect(getMessages()).toBe(DE)
    await next
    expect(getLocale()).toBe('de-CH')
  })

  it('reloads the page once for a chunk a deploy removed', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    const reload = vi.fn()
    const gone = new TypeError('Failed to fetch dynamically imported module: /assets/i18n-de-old.js')
    void switchLocale('de', { de: () => Promise.reject(gone) }, reload)
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(getLocale()).toBe('en')
  })

  it('stays English when the chunk fails again right after that reload', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const reload = vi.fn()
    window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
    await switchLocale('de', { de: () => Promise.reject(new Error('offline')) }, reload)
    expect(reload).not.toHaveBeenCalled()
    expect(getLocale()).toBe('en')
    expect(t('auth.signIn.title')).toBe('Sign in')
    expect(debug).toHaveBeenCalledWith(expect.stringContaining('de catalogue failed'), expect.any(Error))
  })
})

describe('start-up and LocaleRoot', () => {
  it('starts in English, or the English region the browser asks for', () => {
    vi.stubGlobal('navigator', { languages: ['fr-FR', 'en-AU'], language: 'fr-FR' })
    startLocale()
    // French is 85 %: it loads after the first render, English until then.
    expect(getLocale()).toBe('en')
    vi.stubGlobal('navigator', { language: 'en-NZ' })
    startLocale()
    expect(getLocale()).toBe('en-NZ')
  })

  it('loads the picked language after the first render and draws the app again', async () => {
    vi.stubGlobal('navigator', { languages: ['de-DE'], language: 'de-DE' })
    const mounts = vi.fn()
    function Page() {
      mounts()
      return <h1>{t('auth.signIn.title')}</h1>
    }
    render(<LocaleRoot>{(locale) => <Page key={locale} />}</LocaleRoot>)
    // Deutsch is 12 %: a German browser alone stays English.
    expect(screen.getByRole('heading')).toHaveTextContent('Sign in')
    act(() => languagePref.set('de'))
    await waitFor(() => expect(screen.getByRole('heading')).toHaveTextContent('Anmelden'))
    expect(document.documentElement.lang).toBe('de-DE')
    act(() => languagePref.set('auto'))
    await waitFor(() => expect(screen.getByRole('heading')).toHaveTextContent('Sign in'))
    expect(document.documentElement.lang).toBe('en')
  })
})

describe('the language picker', () => {
  it('lists Automatic and every language in its own name with its coverage', () => {
    render(<LanguageSetting />)
    expect(screen.getByRole('group', { name: 'Language' })).toBeInTheDocument()
    // Why Automatic may stay English is behind the (i) (#572).
    fireEvent.click(screen.getByRole('button', { name: 'About Language' }))
    expect(screen.getByText(/at least 80% translated/)).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Automatic' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'English' })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'Deutsch (12% translated)' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Français (85% translated)' })).toBeInTheDocument()
    // The name is marked as its own language for screen readers.
    expect(screen.getByText('Deutsch')).toHaveAttribute('lang', 'de')
  })

  /** The app as LocaleRoot draws it: remounted per locale, with a sheet
   * that takes focus on mounting (dialog.ts). */
  function App() {
    return (
      <LocaleRoot>
        {(locale) => <Sheet key={locale} />}
      </LocaleRoot>
    )
  }
  function Sheet() {
    useEffect(() => document.getElementById('close')?.focus(), [])
    return (
      <>
        <button type="button" id="close">
          Close
        </button>
        <LanguageSetting />
      </>
    )
  }

  it('saves the pick in this browser and gives focus back to it once the language is on screen', async () => {
    vi.stubGlobal('navigator', { languages: ['en-US'], language: 'en-US' })
    setLocale('en-US')
    render(<App />)
    // en-US → English meanwhile → Deutsch: two remounts, focus after the last.
    fireEvent.click(screen.getByRole('radio', { name: 'Deutsch (12% translated)' }))
    expect(window.localStorage.getItem('ferrospot.language')).toBe('de')
    await waitFor(() => expect(screen.getByRole('group', { name: 'Sprache' })).toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('radio', { name: /Deutsch/ })).toHaveFocus())
    expect(screen.getByRole('radio', { name: /Deutsch/ })).toBeChecked()
  })

  it("doesn't take focus on a later switch it didn't ask for", async () => {
    render(<App />)
    fireEvent.click(screen.getByRole('radio', { name: 'English' }))
    await waitFor(() => expect(screen.getByRole('radio', { name: 'English' })).toHaveFocus())
    // Changed elsewhere (another tab): the sheet's own first focus stands.
    act(() => languagePref.set('fr'))
    await waitFor(() => expect(screen.getByRole('radio', { name: /Français/ })).toBeChecked())
    await act(() => new Promise((done) => requestAnimationFrame(done)))
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus()
  })
})
