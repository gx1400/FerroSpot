import { describe, expect, it } from 'vitest'
import {
  BUILT_SETTINGS,
  documentTitle,
  isPlainLeftClick,
  LISTED_SETTINGS,
  matchRoute,
  normalisePath,
  redirectFor,
  routeTable,
  ROUTES,
  SECTIONS,
  SETTINGS_PAGES,
  settingsList,
} from './routes.ts'

const click = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
}

describe('routes (docs/ux.md page map)', () => {
  it('has five sections in the main navigation, Settings last', () => {
    expect(SECTIONS.map((s) => s.path)).toEqual(['/', '/activity', '/networks', '/system', '/settings'])
  })

  it('has every page in the demo: sections, settings sub-pages, kiosk, about and setup', () => {
    expect(routeTable(true).map((r) => r.path)).toEqual([
      '/',
      '/activity',
      '/networks',
      '/system',
      '/system/logs',
      '/settings',
      ...SETTINGS_PAGES.map((p) => `/settings/${p.page}`),
      '/simple',
      '/about',
      '/about/attributions',
      '/setup',
    ])
    expect(SETTINGS_PAGES.map((p) => p.page)).toEqual([
      'station',
      'radio',
      'modes',
      'networks',
      'mqtt',
      'hostfiles',
      'screen',
      'profiles',
      'advanced',
      'security',
      'gps',
      'aprs',
    ])
    const demo = routeTable(true)
    expect(new Set(demo.map((r) => r.id)).size).toBe(demo.length)
    expect(settingsList(true)).toEqual(SETTINGS_PAGES)
  })

  it('has only the built settings pages in a release build (#575)', () => {
    // This suite runs as a release build (MODE is "test").
    expect(ROUTES).toEqual(routeTable(false))
    expect(ROUTES.map((r) => r.path)).toEqual([
      '/',
      '/activity',
      '/networks',
      '/system',
      '/system/logs',
      '/settings',
      ...[...BUILT_SETTINGS].map((p) => `/settings/${p}`),
      '/simple',
      '/about',
      '/about/attributions',
      '/setup',
    ])
    // The setup is built (#127): no prototype is left in a release build.
    expect(ROUTES.filter((r) => r.prototype)).toEqual([])
    expect(LISTED_SETTINGS.map((p) => p.title)).not.toContain('Profiles')
    expect(LISTED_SETTINGS.map((p) => p.title)).not.toContain('Advanced')
    expect(LISTED_SETTINGS).toEqual(settingsList(false))
  })

  it('puts settings sub-pages in the Settings section and only the kiosk view outside chrome', () => {
    const demo = routeTable(true)
    expect(matchRoute('/settings/mqtt')?.section).toBe('settings')
    expect(matchRoute('/system/logs')?.section).toBe('system')
    expect(demo.filter((r) => r.kiosk).map((r) => r.id)).toEqual(['simple'])
    expect(demo.filter((r) => r.prototype).map((r) => r.id)).toEqual([
      ...SETTINGS_PAGES.filter((p) => !BUILT_SETTINGS.has(p.page)).map((p) => `settings-${p.page}`),
    ])
    // Behind sign-in even while the anonymous view is on (decision 53).
    expect(demo.filter((r) => r.signIn).map((r) => r.id)).toEqual([
      'system',
      'system-logs',
      'settings',
      ...SETTINGS_PAGES.map((p) => `settings-${p.page}`),
      'setup',
    ])
  })

  it('drops trailing slashes', () => {
    expect(normalisePath('/')).toBe('/')
    expect(normalisePath('')).toBe('/')
    expect(normalisePath('//')).toBe('/')
    expect(normalisePath('/settings/')).toBe('/settings')
    expect(normalisePath('/settings//')).toBe('/settings')
  })

  it('matches every route, with or without a trailing slash', () => {
    for (const r of ROUTES) {
      expect(matchRoute(r.path)).toBe(r)
      expect(matchRoute(`${r.path}/`)).toBe(r)
    }
  })

  it('redirects the old paths to their new homes', () => {
    expect(redirectFor('/links')).toBe('/networks')
    expect(redirectFor('/config/')).toBe('/settings')
    // Profiles is demo-only, so a release has no redirect to it (#575).
    expect(redirectFor('/profiles')).toBeUndefined()
    expect(redirectFor('/settings')).toBeUndefined()
    expect(redirectFor('/toString')).toBeUndefined()
    expect(matchRoute('/links')?.id).toBe('networks')
    expect(matchRoute('/config')?.id).toBe('settings')
    expect(matchRoute('/profiles')).toBeUndefined()
  })

  it('matches nothing for unknown, nested or differently cased paths', () => {
    for (const p of ['/nope', '/settings/extra', '/Settings', '/index.html', '/api', '/links/x']) {
      expect(matchRoute(p), p).toBeUndefined()
    }
  })

  it('titles pages, the dashboard and the not-found page', () => {
    const dashboard = matchRoute('/')
    const station = matchRoute('/settings/station')
    expect(documentTitle(dashboard)).toBe('FerroSpot')
    expect(documentTitle(station)).toBe('Station · FerroSpot')
    expect(documentTitle(undefined)).toBe('Page not found · FerroSpot')
    expect(documentTitle(dashboard, 'N0CALL')).toBe('N0CALL · FerroSpot')
    expect(documentTitle(station, 'N0CALL')).toBe('Station · N0CALL · FerroSpot')
  })

  it('routes only plain primary-button clicks', () => {
    expect(isPlainLeftClick(click)).toBe(true)
    expect(isPlainLeftClick({ ...click, button: 1 })).toBe(false)
    expect(isPlainLeftClick({ ...click, metaKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...click, ctrlKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...click, shiftKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...click, altKey: true })).toBe(false)
    expect(isPlainLeftClick({ ...click, defaultPrevented: true })).toBe(false)
  })
})
