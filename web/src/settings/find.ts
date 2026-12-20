// Find a setting (#337): every field on the editor's pages, searched by its
// name, its help and its page, in the active language. Pure and tested; the
// box is Find.tsx; `useFindFocus` takes a page opened from it to the field.
import { useEffect } from 'react'
import { t } from '../i18n/index.ts'
import { useSearch } from '../location.ts'
import { PAGE_WORDS, PAGES, pagePaths, type FieldSpec, type PageSpec } from './pages.ts'

export interface Found {
  page: string
  /** The field's path: a list's fields as `dmr.networks.password`. */
  path: string
  label: string
  /** Its section's or list's heading, if it has one. */
  group?: string
}

/** Lower case, without accents, so `colour` finds *Colour code* and `reseau`
 * finds *réseau*. */
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()

/** The words of `s`, folded, for matching at the start of a word (`port`
 * finds *Port* and *ports*, not *report*). */
const wordsOf = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const has = (words: string[], w: string) => words.some((x) => x.startsWith(w))

/** The settings whose name, help, heading or page has a word starting with
 * each word of `query`, names first, in page order. At most `limit`. */
export function findSettings(query: string, limit = 12): Found[] {
  const words = wordsOf(query)
  if (words.length === 0) return []
  const byName: Found[] = []
  const byText: Found[] = []
  const add = (page: string, f: FieldSpec, path: string, group?: string) => {
    const label = t(f.label)
    const name = wordsOf(label)
    const text = wordsOf([label, f.help ? t(f.help) : '', group ?? '', t(PAGE_WORDS[page]!.title), path].join(' '))
    if (!words.every((w) => has(text, w))) return
    const found = { page, path, label, group }
    if (words.every((w) => has(name, w))) byName.push(found)
    else byText.push(found)
  }
  for (const p of PAGES) {
    for (const s of p.sections) {
      if ('list' in s) for (const f of s.list.fields) add(p.page, f, `${s.list.path}.${f.path}`, t(s.list.title))
      else for (const f of s.fields) add(p.page, f, f.path, s.title ? t(s.title) : undefined)
    }
  }
  return [...byName, ...byText].slice(0, limit)
}

/** The link that opens a found setting's page at the field. */
export const findHref = (f: Found) => `/settings/${f.page}?find=${encodeURIComponent(f.path)}`

/** The field a `?find=` path names on the page: a list's field is found
 * in its first entry (`dmr.networks[0].password`). */
export function fieldSelector(path: string, listPaths: readonly string[]): string {
  const list = listPaths.find((l) => path.startsWith(`${l}.`))
  const at = list ? `${list}[0].${path.slice(list.length + 1)}` : path
  return `.cfg-field[data-path="${at.replace(/["\\]/g, "\\$&")}"]`
}

/** On a page opened from *Find a setting*: once the form is there, scroll
 * to the field and focus its control (after the page heading took focus). */
export function useFindFocus(spec: PageSpec | undefined, ready: boolean): void {
  const search = useSearch()
  const find = new URLSearchParams(search).get('find')
  useEffect(() => {
    if (!spec || !ready || !find) return
    const timer = setTimeout(() => {
      const field = document.querySelector<HTMLElement>(fieldSelector(find, pagePaths(spec).tables))
      if (!field) return
      field.scrollIntoView?.({ block: 'center' })
      field.querySelector<HTMLElement>('input, select, button')?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(timer)
  }, [spec, ready, find])
}
