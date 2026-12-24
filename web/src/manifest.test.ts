/// <reference types="node" />
// The web app manifest (#713 part D): Add to Home Screen opens FerroSpot
// without the browser bar. Its colours are literals (a manifest can't read
// CSS), so this test holds them to the tokens (decision 103), and checks that
// it works under a base path and that every icon it names is there.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const PUBLIC = 'public/'
const manifest = JSON.parse(readFileSync(`${PUBLIC}manifest.webmanifest`, 'utf8')) as Record<string, unknown>
const tokens = readFileSync('src/tokens.css', 'utf8')
const indexHtml = readFileSync('index.html', 'utf8')

/** A `light-dark(light, dark)` colour token as `{ light, dark }`. */
function token(name: string): { light: string; dark: string } {
  const m = new RegExp(`${name}:\\s*light-dark\\((#[0-9a-f]{6}),\\s*(#[0-9a-f]{6})\\)`, 'i').exec(tokens)
  if (!m?.[1] || !m[2]) throw new Error(`${name} not found in tokens.css`)
  return { light: m[1].toLowerCase(), dark: m[2].toLowerCase() }
}

/** A PNG's width and height, from its IHDR chunk. */
function pngSize(path: string): string {
  const b = readFileSync(path)
  expect(b.subarray(1, 4).toString('latin1'), path).toBe('PNG')
  expect(b.subarray(12, 16).toString('latin1'), path).toBe('IHDR')
  return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`
}

describe('the web app manifest', () => {
  it('names the app and opens standalone, in either orientation', () => {
    expect(manifest.name).toBe('FerroSpot')
    expect(manifest.short_name).toBe('FerroSpot')
    expect(manifest.display).toBe('standalone')
    // WCAG 1.3.4: no orientation lock.
    expect(manifest).not.toHaveProperty('orientation')
  })

  it('resolves against its own URL, so it works under a base path', () => {
    expect(manifest.start_url).toBe('./')
    expect(manifest.scope).toBe('./')
    const icons = manifest.icons as { src: string }[]
    for (const icon of icons) expect(icon.src, icon.src).not.toMatch(/^(\/|[a-z]+:)/i)
    // Under a base, the manifest is at <base>/manifest.webmanifest.
    const at = 'http://hotspot.local/ferrospot/manifest.webmanifest'
    expect(new URL(manifest.start_url as string, at).href).toBe('http://hotspot.local/ferrospot/')
  })

  it('takes both colours from the dark --page token, never the brand rust', () => {
    expect(manifest.theme_color).toBe(token('--page').dark)
    expect(manifest.background_color).toBe(token('--page').dark)
    expect([manifest.theme_color, manifest.background_color]).not.toContain('#c8501e')
  })

  it('lists icons that exist at their stated size, one of them maskable', () => {
    const icons = manifest.icons as { src: string; sizes: string; type: string; purpose?: string }[]
    expect(icons.map((i) => i.sizes).sort()).toEqual(['192x192', '512x512', '512x512'])
    expect(icons.filter((i) => i.purpose === 'maskable')).toHaveLength(1)
    for (const icon of icons) {
      expect(icon.type).toBe('image/png')
      expect(existsSync(PUBLIC + icon.src), icon.src).toBe(true)
      expect(pngSize(PUBLIC + icon.src), icon.src).toBe(icon.sizes)
    }
  })
})

describe('index.html', () => {
  it('links the manifest with a root path, which the server rebases', () => {
    expect(indexHtml).toContain('<link rel="manifest" href="/manifest.webmanifest" />')
  })

  it('colours the system bar with --page, in each scheme', () => {
    const metas = [...indexHtml.matchAll(/<meta name="theme-color" content="([^"]+)" media="([^"]+)" \/>/g)]
    const byScheme = Object.fromEntries(metas.map((m) => [m[2], m[1]]))
    expect(byScheme).toEqual({
      '(prefers-color-scheme: dark)': token('--page').dark,
      '(prefers-color-scheme: light)': token('--page').light,
    })
  })
})

describe('caching', () => {
  it('has no service worker, so the manifest caches nothing new', () => {
    const sources = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .concat('../index.html')
      .filter((f) => readFileSync(`src/${f}`, 'utf8').includes('serviceWorker'))
    expect(sources).toEqual([])
  })
})
