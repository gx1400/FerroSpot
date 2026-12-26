// About page helpers (#259): version text, issue link, check summaries, and
// the API decoders.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkForUpdates, decodeAbout, decodeCheck, decodeNotices, getAbout, getNotices, type Build, type Check } from './api.ts'
import { COMPONENTS } from './components.ts'
import { checkSummary, imageName, issueUrl, REPO_URL, versionLabel, versionText, versionWithCommit, when } from './info.ts'
import { resetAuth } from '../auth/session.ts'

const SHA = '0123456789abcdef0123456789abcdef01234567'
const NEWER = 'fedcba9876543210fedcba9876543210fedcba98'

export const BUILD: Build = {
  version: '0.1.0-dev.42+g0123456',
  channel: 'dev',
  commit: SHA,
  ref: 'main',
  built: '2026-12-19T18:00:00Z',
  image_tag: 'main',
  arch: 'arm64',
  upstream: [
    { name: 'MMDVM-Host', repo: 'https://github.com/g4klx/MMDVMHost', commit: SHA },
    { name: 'DMRGateway', repo: 'https://github.com/g4klx/DMRGateway' },
  ],
}

const check = (over: Partial<Check>): Check => ({
  checked_at: 1_766_167_200,
  automatic: false,
  status: 'up_to_date',
  ...over,
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetAuth()
})

describe('version text', () => {
  it('has everything a bug report needs', () => {
    expect(versionText(BUILD, 'MMDVM_HS_Hat-v1.6.1')).toBe(
      [
        'FerroSpot 0.1.0-dev.42 (0123456)',
        `Commit: ${SHA} (main)`,
        'Built: 2026-12-19T18:00:00Z',
        'Image: ghcr.io/gx1400/ferrospot:main',
        'Architecture: arm64',
        `MMDVM-Host: ${SHA}`,
        'DMRGateway: unknown',
        'Modem firmware: MMDVM_HS_Hat-v1.6.1',
      ].join('\n'),
    )
  })

  it('says what is missing', () => {
    const bare: Build = { version: '0.1.0', channel: 'release', arch: 'amd64', upstream: [], ref: 'feature' }
    expect(versionText(bare)).toBe(
      'FerroSpot 0.1.0\nRef: feature\nArchitecture: amd64\nModem firmware: not reported yet',
    )
    expect(versionText({ ...bare, ref: undefined, commit: SHA })).toContain(`Commit: ${SHA}\n`)
    expect(imageName(bare)).toBeUndefined()
  })

  it('shows the version first, then the short commit (#420)', () => {
    expect(versionWithCommit('0.1.0-dev.42+gfbe8c29', 'fbe8c29d0a1b')).toBe('0.1.0-dev.42 (fbe8c29)')
    expect(versionLabel('0.1.0-dev.42+gfbe8c29', 'fbe8c29d0a1b')).toBe('FerroSpot 0.1.0-dev.42 (fbe8c29)')
    expect(versionLabel('0.1.0-rc.1', SHA)).toBe('FerroSpot 0.1.0-rc.1 (0123456)')
    // Without a commit: the version alone, the build metadata still dropped.
    expect(versionLabel('0.1.0-dev+unknown')).toBe('FerroSpot 0.1.0-dev')
    expect(versionWithCommit('0.1.0')).toBe('0.1.0')
    expect(versionWithCommit('+odd')).toBe('+odd')
  })

  it('opens a new issue with the version filled in', () => {
    const url = new URL(issueUrl('FerroSpot 0.1.0'))
    expect(`${url.origin}${url.pathname}`).toBe(`${REPO_URL}/issues/new`)
    expect(url.searchParams.get('body')).toContain('```\nFerroSpot 0.1.0\n```')
  })

  it('formats a time', () => {
    expect(when(0)).toMatch(/1970|1969/)
  })
})

describe('check summary', () => {
  it('names a newer release with its notes', () => {
    const s = checkSummary(
      check({ status: 'update_available', release: { tag: 'v0.2.0', url: 'https://r', newer: true } }),
    )
    expect(s).toEqual({ tone: 'warn', text: 'Update available: v0.2.0.', link: { href: 'https://r', label: 'Release notes' } })
    expect(checkSummary(check({ release: { tag: 'v0.2.0', newer: true } })).link).toBeUndefined()
  })

  it('names a newer commit of the branch', () => {
    const s = checkSummary(check({ branch: { name: 'main', commit: NEWER, newer: true, url: 'https://c' } }))
    expect(s).toEqual({ tone: 'warn', text: 'Update available: main is at fedcba9.', link: { href: 'https://c', label: 'What changed' } })
    expect(checkSummary(check({ branch: { name: 'main', commit: NEWER, newer: true } })).link).toBeUndefined()
  })

  it('says up to date, with or without a release', () => {
    expect(checkSummary(check({})).text).toBe('Up to date; no release has been published yet.')
    expect(
      checkSummary(check({ release: { tag: 'v0.1.0', newer: false }, branch: { name: 'main', commit: SHA, newer: false } }))
        .text,
    ).toBe('Up to date with main; the latest release is v0.1.0.')
  })

  it('reports a failure', () => {
    expect(checkSummary(check({ status: 'error', error: 'the server answered HTTP 403' }))).toEqual({
      tone: 'error',
      text: "The update check didn't get an answer from GitHub. Check the hotspot's internet connection, then try again; System → Logs says why.",
    })
    expect(checkSummary(check({ status: 'error' })).text).toMatch(/^The update check didn't get an answer/)
  })
})

describe('decoders', () => {
  it('accept the server answer and refuse unsafe links', () => {
    const about = decodeAbout({ build: BUILD, updates: { check_daily: false, url: 'https://api', last: null } })
    expect(about.build).toEqual(BUILD)
    expect(about.updates?.last).toBeUndefined()
    // An anonymous viewer gets the build alone (decision 53).
    expect(decodeAbout({ build: BUILD })).toEqual({ build: BUILD })
    expect(() => decodeCheck(check({ release: { tag: 'x', url: 'javascript:alert(1)', newer: true } }))).toThrow(
      /web link/,
    )
    expect(() => decodeAbout({ build: { ...BUILD, commit: 'zz' }, updates: {} })).toThrow(/commit id/)
  })

  it('keep licence texts whole and reject the wrong shapes', () => {
    const n = decodeNotices({
      source: 'cargo-about 0.9.3',
      packages: [{ name: 'a', version: '1', license: 'MIT', url: 'https://a' }],
      texts: [{ license: 'MIT', text: 'line 1\n\nline 2', packages: [0] }],
    })
    expect(n.texts[0]?.text).toBe('line 1\n\nline 2')
    expect(() => decodeNotices({ source: 'x', packages: [], texts: [{ license: 'MIT', text: 5, packages: [] }] })).toThrow(
      /text/,
    )
  })
})

describe('requests', () => {
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  it('gets the build facts', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({ build: BUILD, updates: { check_daily: true, url: 'https://x' } })))
    expect((await getAbout()).updates?.check_daily).toBe(true)
  })

  it('runs the check with the CSRF token', async () => {
    resetAuth({ status: 'signed-in', user: { username: 'admin', role: 'admin' }, csrf: 'tok' })
    const fetchMock = vi.fn(async () => reply(check({})))
    vi.stubGlobal('fetch', fetchMock)
    expect((await checkForUpdates()).status).toBe('up_to_date')
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/v1/about/check-update')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['X-CSRF-Token']).toBe('tok')
  })

  it('reports why the check could not run', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({}, 500)))
    await expect(checkForUpdates()).rejects.toThrow('ran into a problem')
    vi.stubGlobal('fetch', vi.fn(async () => reply({}, 401)))
    await expect(checkForUpdates()).rejects.toThrow('Sign in again')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline')
      }),
    )
    await expect(checkForUpdates()).rejects.toThrow('did not answer')
  })

  it('reads notices, with a missing file as none', async () => {
    const notices = { source: 'package-lock.json', packages: [], texts: [] }
    vi.stubGlobal('fetch', vi.fn(async () => reply(notices)))
    expect(await getNotices('/n.json')).toEqual(notices)
    vi.stubGlobal('fetch', vi.fn(async () => reply({}, 404)))
    expect(await getNotices('/n.json')).toBeUndefined()
    // A static host answers with its app page instead of a 404.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } })))
    expect(await getNotices('/n.json')).toBeUndefined()
    vi.stubGlobal('fetch', vi.fn(async () => reply({}, 500)))
    await expect(getNotices('/n.json')).rejects.toThrow('ran into a problem')
  })
})

describe('components', () => {
  it('names a licence and a web link for each', () => {
    for (const c of COMPONENTS) {
      expect(c.license, c.name).not.toBe('')
      expect(c.url ?? 'https://', c.name).toMatch(/^https:\/\//)
    }
    const names = COMPONENTS.map((c) => c.name)
    for (const must of ['MMDVM-Host', 'WPSD Nextion screens', 'Space Grotesk', 'DVRef reflector data', 'RadioID.net callsign data', 'Mallard quack recording']) {
      expect(names).toContain(must)
    }
    // The duck's recording must stay public domain (#369): no attribution or share-alike terms.
    expect(COMPONENTS.find((c) => c.name === 'Mallard quack recording')!.license).toBe('CC0-1.0')
  })
})
