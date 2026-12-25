// The words of the review bar and sheet (#40): pure, unit-tested.
import { t } from '../i18n/index.ts'
import { getLocale } from '../i18n/locale.ts'
import type { Change } from './api.ts'
import { LISTED_SETTINGS } from '../routes.ts'
import { interrupted } from '../serviceModes.ts'
import { changedPaths, deepEqual, getIn, shownNumber, shownOn } from './model.ts'
import { loginOf, stationBase } from './dmr/loginId.ts'
import { carriedSlots, slotChoice, type SlotChoice } from './dmr/talkgroups.ts'
import { HOSTFILE_ROWS } from './hostfiles/rows.ts'
import { PAGE_WORDS, PAGES, pagePaths, type FieldSpec, type Key } from './pages.ts'
import { parsePath, pathText, type Setting } from './schema.ts'
import { changeCount, type ApplyState, type Editor } from './store.ts'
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
    case 'dstargateway':
      return 'DStarGateway'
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
      }
    }
  }
  const field = fieldAt(path, draft)
  return field ? t(field.label) : path
}

/** The page field (outside lists) at `path`. Where a page has two for one
 * setting (`display.brightness`, OLED and Nextion), the one whose `when`
 * holds for `draft`, else the first. */
export function fieldAt(path: string, draft: Doc): FieldSpec | undefined {
  const all = PAGES.flatMap((p) => p.sections.flatMap((s) => ('list' in s ? [] : s.fields.filter((f) => f.path === path))))
  return all.find((f) => !f.when || f.when(draft)) ?? all[0]
}

/** A value as the field shows it, in words: *On*, a choice's words,
 * `438.8 MHz`, *Not set*. */
export function valueWords(value: unknown, setting: Setting, spec: FieldSpec): string {
  if (value === undefined || value === null || value === '') return t('settings.field.notSet')
  if (typeof value === 'boolean') return t(value ? 'settings.field.on' : 'settings.field.off')
  if (Array.isArray(value)) return value.length ? list(value.map(String)) : t('settings.field.none')
  // A choice's words, numbers too (the OLED model is 3 or 6).
  const words = typeof value === 'string' || typeof value === 'number' ? spec.options?.[String(value)] : undefined
  if (words) return t(words)
  if (typeof value === 'string' && setting.kind === 'choice') return value
  const text = typeof value === 'number' ? shownNumber(value, spec.scale) : String(value)
  return spec.unit ? `${text} ${t(spec.unit)}` : text
}

/** What a field says under its help: the saved value while it is changed
 * (with *Undo*), and the default while the value differs from it (with
 * *Reset to default*). Neither for secrets, nor for an entry not saved
 * yet; no default for switches (the switch is the reset), and none where
 * the default is empty or the page says it means nothing (`noDefault`).
 * A field whose empty box means the default (`emptyDefault`, #571) says it
 * while empty too, with nothing to reset (`empty`). */
export function fieldMeta(f: {
  spec: FieldSpec
  setting: Setting
  kind: string
  value: unknown
  saved: unknown
  fresh: boolean
}): { was?: string; default?: string; empty?: boolean } {
  if (f.kind === 'secret') return {}
  const out: { was?: string; default?: string; empty?: boolean } = {}
  if (!f.fresh && !deepEqual(f.value ?? f.setting.default, f.saved ?? f.setting.default)) out.was = valueWords(f.saved ?? f.setting.default, f.setting, f.spec)
  const d = f.setting.default
  const meaningful = d !== undefined && d !== null && d !== '' && !(Array.isArray(d) && d.length === 0)
  const own = f.spec.emptyDefault
  const empty = f.value === undefined || f.value === ''
  if (own && empty) {
    const words = own === true ? (meaningful ? valueWords(d, f.setting, f.spec) : undefined) : t(own)
    if (words !== undefined) return { ...out, default: words, empty: true }
  }
  if (meaningful && !f.spec.noDefault && !f.setting.tag && f.kind !== 'boolean' && f.kind !== 'slots' && f.value !== undefined && !deepEqual(f.value, d)) {
    out.default = valueWords(d, f.setting, f.spec)
  } else if (typeof own === 'string' && !meaningful && !empty) {
    out.default = t(own)
  }
  return out
}

/** A review row's change; with the field, its choices in words
 * (*0.96″ SSD1306 → 1.3″ SH1106*, never the type numbers). */
export function changeText(c: Change, spec?: FieldSpec): string {
  if (c.secret) return t('settings.review.secretChanged')
  const words = (v: string | undefined) => {
    const key = v === undefined ? undefined : spec?.options?.[v]
    return key ? t(key) : v
  }
  const now = words(c.new)
  if (c.kind === 'added') return now === undefined ? t('settings.review.set') : t('settings.review.added', { value: now })
  if (c.kind === 'removed') return t('settings.review.removed')
  return t('settings.review.changed', { from: words(c.old) ?? '', to: now ?? '' })
}

const CHOICE_WORDS: Readonly<Record<SlotChoice, Key>> = {
  radio: 'settings.networks.tgRadio',
  web: 'settings.networks.tgWeb',
  custom: 'settings.networks.tgCustom',
}

/** A change to a network's `tg_dyn_rewrite` as the slots' choices (#510):
 * one row per carried slot whose choice changed (*BM: Slot 2 talkgroups*,
 * *Radio only → Radio and web*), or `undefined` for any other change. */
export function talkgroupRows(c: Change, saved: Doc, draft: Doc): { name: string; value: string }[] | undefined {
  const m = /^dmr\.networks\[(\d+)\]\.tg_dyn_rewrite$/.exec(c.path)
  if (!m) return undefined
  const at = ['dmr', 'networks', Number(m[1])]
  const before = getIn(saved, at)
  const after = getIn(draft, at)
  if (!isTable(after)) return undefined
  const name = typeof after.name === 'string' ? after.name : String(Number(m[1]) + 1)
  const rows = carriedSlots(draft).flatMap((slot) => {
    const from = isTable(before) ? slotChoice(before, slot) : 'radio'
    const to = slotChoice(after, slot)
    if (from === to) return []
    return [
      {
        name: t('settings.review.inList', { entry: name, setting: t('settings.networks.tgSlot', { n: slot }) }),
        value: t('settings.review.changed', { from: t(CHOICE_WORDS[from]), to: t(CHOICE_WORDS[to]) }),
      },
    ]
  })
  // A change no slot's choice shows (a slot the hotspot doesn't carry, a
  // custom rule edited elsewhere): the plain row.
  return rows.length ? rows : undefined
}

/** A change to a network's `id` or `essid` as the login it gives (#622):
 * one row, *BM: Login ID 765432101 → 123456703*, on the `id` change when
 * both changed; `undefined` for any other change. */
export function loginRows(c: Change, saved: Doc, draft: Doc): { name: string; value: string }[] | undefined {
  const m = /^dmr\.networks\[(\d+)\]\.(id|essid)$/.exec(c.path)
  if (!m) return undefined
  const at = ['dmr', 'networks', Number(m[1])]
  const before = getIn(saved, at)
  const after = getIn(draft, at)
  if (!isTable(after)) return undefined
  if (m[2] === 'essid' && !deepEqual(isTable(before) ? before.id : undefined, after.id)) return []
  const name = typeof after.name === 'string' ? after.name : String(Number(m[1]) + 1)
  const text = (n: number | undefined) => (n === undefined ? t('settings.field.notSet') : String(n))
  const from = text(isTable(before) ? loginOf(before, stationBase(saved)) : undefined)
  return [
    {
      name: t('settings.review.inList', { entry: name, setting: t('settings.networks.id') }),
      value: t('settings.review.changed', { from, to: text(loginOf(after, stationBase(draft))) }),
    },
  ]
}

/** Most lines of a box the review lists; the rest are counted. */
export const SHOWN_OWN_LINES = 10

/** A line of a list's box of entries of your own that an apply adds or
 * takes away. */
export interface OwnLine {
  kind: 'added' | 'removed'
  text: string
}

/** The lines of `all` that `other` doesn't hold, a line as often as it is
 * there more. */
function without(all: readonly string[], other: readonly string[]): string[] {
  const left = new Map<string, number>()
  for (const l of other) left.set(l, (left.get(l) ?? 0) + 1)
  return all.filter((l) => {
    const n = left.get(l) ?? 0
    if (n > 0) left.set(l, n - 1)
    return n === 0
  })
}

/** A change to a list's box of entries of your own (#740, UI criterion 14)
 * as its lines: those added, then those removed, notes included, read from
 * the two documents (the preview cuts a value short). Empty lines and the
 * spaces at a line's ends don't count; `more` is how many lines are over
 * `SHOWN_OWN_LINES`. `undefined` for any other change. */
export function ownLines(c: { path: string }, saved: Doc, draft: Doc): { name: string; lines: OwnLine[]; more: number } | undefined {
  const row = HOSTFILE_ROWS.find((r) => r.own?.path === c.path)
  if (!row) return undefined
  const at = (doc: Doc) => {
    const v = getIn(doc, parsePath(c.path))
    return Array.isArray(v) ? v.map((l) => String(l).trim()).filter(Boolean) : []
  }
  const before = at(saved)
  const after = at(draft)
  const lines: OwnLine[] = [
    ...without(after, before).map((text) => ({ kind: 'added' as const, text })),
    ...without(before, after).map((text) => ({ kind: 'removed' as const, text })),
  ]
  return {
    name: t('settings.review.inList', { entry: t(row.name), setting: t('settings.hostfiles.own') }),
    lines: lines.slice(0, SHOWN_OWN_LINES),
    more: Math.max(0, lines.length - SHOWN_OWN_LINES),
  }
}

/** The settings page that shows the setting at `path`, if any. */
export function pageOf(path: string): string | undefined {
  return PAGES.find((p) => {
    const here = pagePaths(p)
    return shownOn(path, here.fields, here.tables)
  })?.page
}

/** The changes grouped by the page that shows them, in the Settings list's
 * order; those no page shows come last, under no page. */
export function changesByPage<C extends { path: string }>(changes: readonly C[]): { page?: string; changes: C[] }[] {
  const groups = new Map<string | undefined, C[]>()
  for (const c of changes) {
    const page = pageOf(c.path)
    groups.set(page, [...(groups.get(page) ?? []), c])
  }
  const order = (page?: string) => {
    const i = LISTED_SETTINGS.findIndex((p) => p.page === page)
    return i < 0 ? LISTED_SETTINGS.length : i
  }
  return [...groups].map(([page, list]) => ({ page, changes: list })).sort((a, b) => order(a.page) - order(b.page))
}

/** The modes that go off the air while `restarts` restart: those that are
 * on in the running config and carried by one of them (serviceModes.ts). */
export function offAir(restarts: readonly string[], saved: Doc): string[] {
  return interrupted(restarts, (m) => {
    const table = saved[m.key]
    return isTable(table) && table.enabled === true
  })
}

/** A sentence that starts with a name said in words (*the message bus*). */
const sentence = (text: string) => text.charAt(0).toLocaleUpperCase(getLocale()) + text.slice(1)

/** The sheet's words on the restarts: the modes they cut first. */
export function restartText(restarts: readonly string[], saved: Doc): string {
  if (restarts.length === 0) return t('settings.review.noRestarts')
  const services = list(restarts.map(serviceName))
  const modes = offAir(restarts, saved)
  return sentence(
    modes.length
      ? t('settings.review.restartsModes', { modes: list(modes), modeCount: modes.length, services, count: restarts.length })
      : t('settings.review.restartsNoModes', { services, count: restarts.length }),
  )
}

/** The bar's one line: how many changes and what they do to the air.
 * `full` from 600 px up; a phone gets the count alone, the effect is in
 * the sheet (#337). */
export function summary(e: Editor, full = true): string {
  // A value the browser has checked whole counts its own findings, not the
  // hotspot's on the same path as well (those are about an earlier draft).
  const counted = e.localCount ?? {}
  const theirs = e.errors.filter((d) => counted[pathText(parsePath(d.path))] === undefined).length
  const ours = Object.keys(e.local).reduce((n, key) => n + (counted[key] ?? 1), 0)
  const problems = theirs + e.more + ours
  if (problems > 0) return t('settings.review.problems', { count: problems })
  if (e.previewError) return e.previewError
  const p = e.preview
  if (!p) return t('settings.review.checking')
  const count = p.changes.length + p.more
  if (count === 0) return t('settings.review.none')
  if (!full) return t('settings.review.count', { count })
  const modes = offAir(p.restarts, e.saved)
  if (modes.length) return t('settings.review.summaryModes', { count, modes: list(modes), modeCount: modes.length })
  return p.restarts.length
    ? t('settings.review.summaryRestarts', { count, services: list(p.restarts.map(serviceName)) })
    : t('settings.review.summary', { count })
}

/** How many unsaved changes each settings page has, in the list's order
 * (#337): the hotspot's changes once it has checked this draft, the
 * browser's own before (as `changeCount`). */
export function unsavedByPage(e: Editor): { page?: string; count: number }[] {
  return changesByPage(unsavedPaths(e).map((path) => ({ path }))).map(({ page, changes }) => ({ page, count: changes.length }))
}

/** The settings with unsaved changes, from the same source as
 * `unsavedByPage`, so a page's markers agree with the list's. */
export function unsavedPaths(e: Editor): string[] {
  return e.preview && !e.checking ? e.preview.changes.map((c) => c.path) : changedPaths(e.saved, e.draft)
}

/** The leave dialog's line: how many changes, on which pages. */
export function leaveText(e: Editor): string {
  const pages = unsavedByPage(e).map(({ page }) => (page ? t(PAGE_WORDS[page]!.title) : t('settings.review.otherPage')))
  return t('settings.leave.body', { count: changeCount(e), pages: list(pages) })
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
    case 'done': {
      // A confirmed DMR ID fix is named first (#490, UI criteria line 10).
      const f = a.fixed
      const fixed = f ? `${t('settings.dmrFix.done', { station: String(f.station_id), network: f.network_name, login: String(f.station_id * 100 + f.essid) })} ` : ''
      if (a.restartFailed > 0) return fixed + t('settings.apply.doneRestartFailed', { count: a.restartFailed })
      return fixed + (a.restarted.length ? t('settings.apply.doneRestarted', { services: list(a.restarted.map(serviceName)) }) : t('settings.apply.done'))
    }
    case 'busy':
      return t('settings.apply.stillBusy', { modes: list(a.busy) })
    case 'error':
      return a.message
    default:
      return undefined
  }
}
