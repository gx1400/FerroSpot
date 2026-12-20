// The words of the review bar and sheet (#40): pure, unit-tested.
import { t } from '../i18n/index.ts'
import { getLocale } from '../i18n/locale.ts'
import type { Change } from './api.ts'
import { changedPaths, deepEqual, getIn, shownNumber, shownOn } from './model.ts'
import { ENGINE_PAGES, PAGES, pagePaths, type FieldSpec, type PageSpec } from './pages.ts'
import { parsePath, type Setting } from './schema.ts'
import type { ApplyState, Editor } from './store.ts'
import { isTable, type Doc } from './toml.ts'

/** `DMRGateway and YSFGateway`: names joined as a sentence does, in the
 * active language. */
export const list = (items: string[]) => new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(items)

/** The services the UI names: the G4KLX programs keep their own names
 * (never translated); the broker is said in words. */
export function serviceName(service: string): string {
  switch (service) {
    case 'mosquitto':
      return t('settings.service.broker')
    case 'mmdvm-host':
      return 'MMDVM-Host'
    case 'dmrgateway':
      return 'DMRGateway'
    case 'ysfgateway':
      return 'YSFGateway'
    case 'mmdvm-display':
      return 'MMDVM-Display'
    default:
      return service
  }
}

/** The name of the setting at `path` as its page labels it, or the path. */
export function settingName(path: string, draft: Doc): string {
  const p = parsePath(path)
  for (const page of PAGES) {
    for (const s of page.sections) {
      if ('list' in s) {
        const base = s.list.path.split('.')
        if (base.every((seg, i) => p[i] === seg) && typeof p[base.length] === 'number') {
          const rest = p.slice(base.length + 1).join('.')
          const field = s.list.fields.find((f) => f.path === rest)
          const entry = getIn(draft, p.slice(0, base.length + 1))
          const name = isTable(entry) && typeof entry[s.list.name] === 'string' ? (entry[s.list.name] as string) : String((p[base.length] as number) + 1)
          return t('settings.review.inList', { entry: name, setting: field ? t(field.label) : rest || t('settings.review.wholeEntry') })
        }
      } else {
        const field = s.fields.find((f) => f.path === path)
        if (field) return t(field.label)
      }
    }
  }
  return path
}

/** A value as the field shows it, in words: *On*, a choice's words,
 * `438.8 MHz`, *Not set*. */
export function valueWords(value: unknown, setting: Setting, spec: FieldSpec): string {
  if (value === undefined || value === null || value === '') return t('settings.field.notSet')
  if (typeof value === 'boolean') return t(value ? 'settings.field.on' : 'settings.field.off')
  if (Array.isArray(value)) return value.length ? list(value.map(String)) : t('settings.field.none')
  if (typeof value === 'string' && setting.kind === 'choice') {
    const words = spec.options?.[value]
    return words ? t(words) : value
  }
  const text = typeof value === 'number' ? shownNumber(value, spec.scale) : String(value)
  return spec.unit ? `${text} ${t(spec.unit)}` : text
}

/** What a field says under its help: the saved value while it is changed
 * (with *Undo*), and the default while the value differs from it (with
 * *Reset to default*). Neither for secrets, nor for an entry not saved
 * yet; no default for switches (the switch is the reset), and none where
 * the default is empty or the page says it means nothing (`noDefault`). */
export function fieldMeta(f: {
  spec: FieldSpec
  setting: Setting
  kind: string
  value: unknown
  saved: unknown
  fresh: boolean
}): { was?: string; default?: string } {
  if (f.kind === 'secret') return {}
  const out: { was?: string; default?: string } = {}
  if (!f.fresh && !deepEqual(f.value ?? f.setting.default, f.saved ?? f.setting.default)) out.was = valueWords(f.saved ?? f.setting.default, f.setting, f.spec)
  const d = f.setting.default
  const meaningful = d !== undefined && d !== null && d !== '' && !(Array.isArray(d) && d.length === 0)
  if (meaningful && !f.spec.noDefault && f.kind !== 'boolean' && f.kind !== 'slots' && f.value !== undefined && !deepEqual(f.value, d)) {
    out.default = valueWords(d, f.setting, f.spec)
  }
  return out
}

export function changeText(c: Change): string {
  if (c.secret) return t('settings.review.secretChanged')
  if (c.kind === 'added') return c.new === undefined ? t('settings.review.set') : t('settings.review.added', { value: c.new })
  if (c.kind === 'removed') return t('settings.review.removed')
  return t('settings.review.changed', { from: c.old ?? '', to: c.new ?? '' })
}

/** The page that shows the setting at `path`, if any. */
export function pageOf(path: string): PageSpec | undefined {
  return PAGES.find((p) => {
    const here = pagePaths(p)
    return shownOn(path, here.fields, here.tables)
  })
}

/** The settings pages with unsaved changes, in page order, with how many
 * settings each has changed. */
export function changedPages(e: Pick<Editor, 'saved' | 'draft'>): { page: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const path of changedPaths(e.saved, e.draft)) {
    const page = pageOf(path)?.page
    if (page) counts.set(page, (counts.get(page) ?? 0) + 1)
  }
  return PAGES.filter((p) => counts.has(p.page)).map((p) => ({ page: p.page, count: counts.get(p.page)! }))
}

/** The modes each service carries; MMDVM-Host carries every mode. */
const MODES: readonly { key: string; name: string; service: string }[] = [
  { key: 'dmr', name: 'DMR', service: 'dmrgateway' },
  { key: 'ysf', name: 'YSF', service: 'ysfgateway' },
]

/** The modes that go off the air while `restarts` restart: those that are
 * on in the running config and carried by one of them. */
export function offAir(restarts: readonly string[], saved: Doc): string[] {
  const all = restarts.includes('mmdvm-host')
  return MODES.filter((m) => {
    const table = saved[m.key]
    return isTable(table) && table.enabled === true && (all || restarts.includes(m.service))
  }).map((m) => m.name)
}

/** The sheet's sentence about the restarts and the modes they cut. */
export function restartText(restarts: readonly string[], saved: Doc): string {
  if (restarts.length === 0) return t('settings.review.noRestarts')
  const services = list(restarts.map(serviceName))
  const modes = offAir(restarts, saved)
  return modes.length
    ? t('settings.review.restartsModes', { services, modes: list(modes), count: modes.length })
    : t('settings.review.restartsNoModes', { services })
}

/** The bar's one line: how many changes and what goes off the air. */
export function summary(e: Editor): string {
  const problems = e.errors.length + e.more + Object.keys(e.local).length
  if (problems > 0) return t('settings.review.problems', { count: problems })
  if (e.previewError) return e.previewError
  const p = e.preview
  if (!p) return t('settings.review.checking')
  const count = p.changes.length + p.more
  if (count === 0) return t('settings.review.none')
  const modes = offAir(p.restarts, e.saved)
  if (modes.length) return t('settings.review.summaryModes', { count, modes: list(modes) })
  return p.restarts.length
    ? t('settings.review.summaryRestarts', { count, services: list(p.restarts.map(serviceName)) })
    : t('settings.review.summary', { count })
}

export const canApply = (e: Editor) =>
  e.errors.length === 0 && Object.keys(e.local).length === 0 && !!e.preview && e.preview.changes.length + e.preview.more > 0

/** What the apply is doing, in words: for the status line. */
export function applyText(a: ApplyState): string | undefined {
  switch (a.state) {
    case 'applying':
      return t('settings.apply.applying')
    case 'waiting':
      return a.busy.length ? t('settings.apply.waitingFor', { modes: list(a.busy) }) : t('settings.apply.waiting')
    case 'done':
      if (a.restartFailed > 0) return t('settings.apply.doneRestartFailed', { count: a.restartFailed })
      return a.restarted.length ? t('settings.apply.doneRestarted', { services: list(a.restarted.map(serviceName)) }) : t('settings.apply.done')
    case 'busy':
      return t('settings.apply.stillBusy', { modes: list(a.busy) })
    case 'error':
      return a.message
    default:
      return undefined
  }
}

/** Whether `to` stays on the editor's pages, which share the draft. */
export function staysInEditor(to: string): boolean {
  const path = new URL(to, 'http://x').pathname.replace(/\/$/, '')
  if (path === '/settings') return true
  const m = /^\/settings\/([^/]+)$/.exec(path)
  return !!m && ENGINE_PAGES.includes(m[1]!)
}
