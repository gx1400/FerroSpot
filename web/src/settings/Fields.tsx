// The generic form controls of the settings pages (#40), drawn from the
// JSON Schema (schema.ts) and the page lists (pages.ts). Label above the
// field (with its (i) when it has a `tip`), help below it, the error below
// that (docs/ux.md "Forms"); errors show once the field has been left, then
// live while it is fixed. Help text: Detailed shows a tip's text under the
// field instead of the (i) (#569).
import { useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { ConfigDiagnostic } from '../api.ts'
import HelpDetails from '../HelpDetails.tsx'
import Icon from '../icons.tsx'
import { t } from '../i18n/index.ts'
import { useDisplayPrefs } from '../prefs/display.ts'
import Toggletip from '../Toggletip.tsx'
import LoginId from './dmr/LoginId.tsx'
import Talkgroups from './dmr/Talkgroups.tsx'
import ToneIcon from '../ToneIcon.tsx'
import { deepEqual, diagnosticText, getIn, PLACEHOLDER, readNumber, shownNumber, checkText, switchKeep } from './model.ts'
import type { FieldSpec, ListSpec, SectionSpec } from './pages.ts'
import { newTable, pathText, resolve, schemaAt, settingAt, tagOf, variant, type Path, type Setting } from './schema.ts'
import { setLocalError, setValue, type Editor } from './store.ts'
import { isTable, type Doc, type Value } from './toml.ts'
import { fieldMeta } from './words.ts'
import { HeadingLevel, RevealMistakes } from './headingLevel.ts'

/** What a section (generic or a page's own, see pages.ts) is drawn from. */
export interface SectionProps {
  section: SectionSpec
  editor: Editor
  /** The diagnostics for each field, by path text. */
  errors: Map<string, ConfigDiagnostic[]>
}

/** What a field's own warning (`warning` in pages.ts) is drawn from; `id`
 * is already in the control's description. */
export interface WarningProps {
  id: string
  path: Path
  editor: Editor
}

interface FieldProps {
  spec: FieldSpec
  path: Path
  editor: Editor
  errors: Map<string, ConfigDiagnostic[]>
  entry?: Doc
  /** In a list entry that isn't in the saved config yet: no "was". */
  fresh?: boolean
}

/** Back to the saved value. The field that picks a variant (`modem.kind`)
 * brings the whole saved table back, as choosing it again would. */
function undo(path: Path, editor: Editor) {
  const parent = path.slice(0, -1)
  const root = editor.schema!
  const ps = resolve(schemaAt(root, parent, editor.draft).schema, root)
  if (ps?.oneOf && tagOf(ps, root) === path[path.length - 1]) setValue(parent, getIn(editor.saved, parent))
  else setValue(path, getIn(editor.saved, path))
}

/** One setting: label, control, unit, help, what it was and its default,
 * and the error. */
export function Field({ spec, path, editor, errors, entry, fresh }: FieldProps) {
  const id = useId()
  const [left, setLeft] = useState(false)
  const reveal = useContext(RevealMistakes)
  const [{ help: helpPref }] = useDisplayPrefs()
  const schema = editor.schema!
  const setting = settingAt(schema, path, editor.draft)
  if (!setting || setting.kind === 'table' || (spec.when && !spec.when(editor.draft, entry))) return null
  // Groups of its own per slot, with their own hints (#510).
  if (spec.control === 'talkgroups') return <Talkgroups path={path} editor={editor} />
  if (spec.control === 'login') return <LoginId path={path} editor={editor} errors={errors} />
  const value = getIn(editor.draft, path)
  const key = pathText(path)
  const unchanged = deepEqual(value, getIn(editor.saved, path))
  const problems = [
    ...(editor.local[key] ? [editor.local[key]] : []),
    ...(errors.get(key) ?? []).map(diagnosticText),
  ]
  // Mistakes already in the saved config show at once; new ones once the
  // field is left, or at once where the page asks.
  const shown = left || unchanged || reveal ? problems : []
  const kind = setting.secret ? 'secret' : spec.control ?? setting.kind
  const label = t(spec.label)
  const m = fieldMeta({ spec, setting, kind, value, saved: getIn(editor.saved, path), fresh: !!fresh })
  const help = spec.helpFor?.(entry) ?? spec.help
  const hint = help && `${id}-help`
  // Detailed: the tip's text is one more line of help; Brief: the (i).
  // Neither on slot fields, which have no label line; a secret draws its own.
  const tipKey = kind === 'slots' ? undefined : spec.tip
  const tipLine = tipKey && helpPref === 'detailed' ? `${id}-tip` : undefined
  const tip = tipKey && !tipLine ? <Toggletip label={label} text={t(tipKey)} /> : null
  const advice = spec.advice?.(value, entry) ?? []
  const warned = advice.length ? `${id}-advice` : undefined
  const unit = spec.unit && `${id}-unit`
  const err = shown.length ? `${id}-error` : undefined
  const was = m.was !== undefined ? `${id}-was` : undefined
  const dflt = m.default !== undefined ? `${id}-default` : undefined
  const Warning = spec.warning
  const warn = Warning && `${id}-warn`
  const describedBy = [unit, hint, tipLine, warned, warn, was, dflt, err].filter(Boolean).join(' ') || undefined
  const props: ControlProps = { id, spec, path, setting, value, describedBy, invalid: shown.length > 0, onLeave: () => setLeft(true), editor }
  let control: ReactNode
  if (kind === 'boolean') control = <Switch {...props} />
  else if (kind === 'choice') control = <Choice {...props} />
  else if (kind === 'integer' || kind === 'number') control = <NumberInput {...props} />
  else if (kind === 'secret') control = <Secret {...props} label={label} tip={tip} />
  else if (kind === 'slots') control = <Slots {...props} label={label} />
  else if (kind === 'string') control = <TextInput {...props} />
  else return null // coverage: ignore no page lists a value list without a control; such a setting is kept as it is
  return (
    <div className="cfg-field" data-kind={kind} data-path={key}>
      {kind === 'slots' || kind === 'secret' ? null : tip ? (
        <span className="cfg-label-row">
          <label htmlFor={id}>{label}</label>
          {tip}
        </span>
      ) : (
        <label htmlFor={id}>{label}</label>
      )}
      {kind === 'boolean' || kind === 'secret' || kind === 'slots' ? (
        control
      ) : (
        <span className="cfg-control">
          {control}
          {spec.unit && (
            <span className="cfg-unit" id={unit} translate="no">
              {t(spec.unit)}
            </span>
          )}
        </span>
      )}
      {help && (
        <span className="detail cfg-help" id={hint}>
          {t(help)}
        </span>
      )}
      {tipLine && (
        <span className="detail cfg-help" id={tipLine}>
          {t(tipKey!)}
        </span>
      )}
      {warned && (
        <span className="cfg-warn" id={warned}>
          <ToneIcon tone="warn" />
          <span>{advice.map((k) => t(k)).join(' ')}</span>
        </span>
      )}
      {Warning && <Warning id={warn!} path={path} editor={editor} />}
      {(was || dflt) && (
        <span className="cfg-meta">
          {was && (
            <span className="cfg-was">
              <span id={was}>{t('settings.field.was', { value: m.was! })}</span>
              <button type="button" className="cfg-link" onClick={() => undo(path, editor)}>
                {t('settings.field.undo')}{' '}
                <span className="visually-hidden">{label}</span>
              </button>
            </span>
          )}
          {dflt && (
            <span className="cfg-default">
              <span id={dflt}>{t('settings.field.default', { value: m.default! })}</span>
              <button type="button" className="cfg-link" onClick={() => setValue(path, setting.default as Value)}>
                {t('settings.field.reset')}{' '}
                <span className="visually-hidden">{label}</span>
              </button>
            </span>
          )}
        </span>
      )}
      {err && (
        <span className="cfg-error" id={err}>
          <ToneIcon tone="error" />
          <span>{shown.join(' ')}</span>
        </span>
      )}
    </div>
  )
}

interface ControlProps {
  id: string
  spec: FieldSpec
  path: Path
  setting: Setting
  value: Value | undefined
  describedBy?: string
  invalid: boolean
  onLeave: () => void
  editor: Editor
}

const common = (p: ControlProps) => ({
  id: p.id,
  'aria-describedby': p.describedBy,
  'aria-invalid': p.invalid || undefined,
  onBlur: p.onLeave,
})

function Switch(p: ControlProps) {
  const on = typeof p.value === 'boolean' ? p.value : p.setting.default === true
  return (
    <input
      {...common(p)}
      type="checkbox"
      role="switch"
      className="cfg-switch"
      checked={on}
      onChange={(e) => setValue(p.path, e.target.checked)}
    />
  )
}

/** A drop-down: a string enum's choices, or the numbers a page names in
 * `options` (`control: 'choice'`, e.g. the OLED model). A value outside the
 * choices shows *Not set*; the hotspot's error says why. */
function Choice(p: ControlProps) {
  const numeric = p.setting.kind === 'integer'
  const choices = numeric ? Object.keys(p.spec.options ?? {}) : (p.setting.choices ?? [])
  const raw = p.value ?? p.setting.default
  const text = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : ''
  const current = choices.includes(text) ? text : ''
  const change = (v: string) => {
    const parent = p.path.slice(0, -1)
    const field = String(p.path[p.path.length - 1])
    const root = p.editor.schema!
    const ps = resolve(schemaAt(root, parent, p.editor.draft).schema, root)
    // The field that picks a variant (`modem.kind`): the table becomes that
    // variant, keeping the settings both have.
    if (ps?.oneOf && tagOf(ps, root) === field) {
      const next = variant(ps, root, { [field]: v })
      // Back to the saved variant: its saved settings come back too.
      const keep = switchKeep(getIn(p.editor.saved, parent), getIn(p.editor.draft, parent), field, v, p.spec.perVariant)
      setValue(parent, newTable(next, root, keep))
    } else if (v === '') {
      setValue(p.path, undefined)
    } else {
      setValue(p.path, numeric ? Number(v) : v)
    }
  }
  return (
    <select {...common(p)} value={current} onChange={(e) => change(e.target.value)} className={p.spec.mono ? 'mono' : undefined}>
      {(p.setting.optional && p.setting.default == null) || current === '' ? <option value="">{t('settings.field.notSet')}</option> : null}
      {choices.map((c) => {
        const words = p.spec.options?.[c]
        return (
          <option key={c} value={c} translate={words && !p.spec.names ? undefined : 'no'}>
            {words ? t(words) : c}
          </option>
        )
      })}
    </select>
  )
}

/** The on-screen keyboard for a number field. Phone number pads have no
 * minus key, so a setting that can be negative (a calibration offset,
 * a longitude) gets the full keyboard. */
function inputMode(p: ControlProps): 'numeric' | 'decimal' | 'text' {
  if (p.setting.min === undefined || p.setting.min < 0) return 'text'
  return p.setting.kind === 'integer' && !p.spec.scale ? 'numeric' : 'decimal'
}

/** The text a number field shows: what was typed while it can't be read
 * yet, else the value. */
function NumberInput(p: ControlProps) {
  const shown = shownNumber(p.value, p.spec.scale)
  // What was typed, while it differs from how the value is shown (`438.`,
  // `12a`); a value set from elsewhere (discard) replaces it.
  const [typed, setTyped] = useState<string>()
  const [seen, setSeen] = useState(shown)
  if (seen !== shown) {
    setSeen(shown)
    if (typed !== undefined && readNumber(typed, p.setting, p.spec.scale).value !== p.value) setTyped(undefined)
  }
  // Discarded while it held a mistake: the saved value shows again.
  if (typed !== undefined && !p.editor.local[pathText(p.path)] && readNumber(typed, p.setting, p.spec.scale).error) {
    setTyped(undefined)
  }
  return (
    <input
      {...common(p)}
      type="text"
      inputMode={inputMode(p)}
      autoComplete="off"
      spellCheck={false}
      className={p.spec.mono ? 'mono' : undefined}
      value={typed ?? shown}
      onChange={(e) => {
        setTyped(e.target.value)
        const r = readNumber(e.target.value, p.setting, p.spec.scale)
        if (r.error) setLocalError(p.path, r.error)
        else setValue(p.path, r.value)
      }}
    />
  )
}

function TextInput(p: ControlProps) {
  const value = typeof p.value === 'string' ? p.value : ''
  return (
    <input
      {...common(p)}
      type="text"
      value={value}
      autoComplete={p.spec.autoComplete}
      spellCheck={p.spec.mono ? false : undefined}
      translate={p.spec.mono ? 'no' : undefined}
      className={p.spec.mono ? 'mono' : undefined}
      onChange={(e) => {
        const v = e.target.value
        const missing = checkText(v, p.setting)
        setLocalError(p.path, missing)
        if (!missing) setValue(p.path, v === '' && p.setting.optional && !p.spec.keepEmpty ? undefined : v)
      }}
    />
  )
}

/** Write-only (docs/ux.md "Forms"): a stored secret shows "Saved (hidden)"
 * and *Change*, never the value; the API keeps it while the placeholder is
 * sent back (decision 36). With `secret.remove` in its spec, *Remove* leaves
 * it out of the draft, which clears it on apply. */
function Secret(p: ControlProps & { label: string; tip: ReactNode }) {
  const stored = p.value === PLACEHOLDER
  const [editing, setEditing] = useState(false)
  const [visible, setVisible] = useState(false)
  // An apply (a new saved config) ends a change.
  const [seen, setSeen] = useState(p.editor.saved)
  if (seen !== p.editor.saved) {
    setSeen(p.editor.saved)
    setEditing(false)
  }
  // The button that takes focus when the one clicked goes away.
  const next = useRef<HTMLButtonElement>(null)
  const swap = (change: () => void) => {
    flushSync(change)
    next.current?.focus()
  }
  const value = typeof p.value === 'string' && p.value !== PLACEHOLDER ? p.value : ''
  // Typed text is set on the box, never as its `value` attribute, so a
  // secret is never in the page's markup.
  const box = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (box.current && box.current.value !== value) box.current.value = value
  })
  const labelId = `${p.id}-label`
  const described = [labelId, p.describedBy].filter(Boolean).join(' ')
  const keep = (
    <button
      type="button"
      className="button ghost"
      ref={next}
      onClick={() =>
        swap(() => {
          setEditing(false)
          setValue(p.path, PLACEHOLDER)
        })
      }
    >
      {t('settings.secret.keep')}
    </button>
  )
  const name = (
    <span className="cfg-label-row">
      <span className="cfg-label" id={labelId}>
        {p.label}
      </span>
      {p.tip}
    </span>
  )
  // Removed with *Remove*: only a secret that offers it says so.
  const remove = p.spec.secret?.remove
  if (remove && p.value === undefined && getIn(p.editor.saved, p.path) === PLACEHOLDER) {
    return (
      <>
        <span className="cfg-secret-head">
          {name}
          <span className="cfg-secret-state">{t('settings.secret.removing')}</span>
        </span>
        <span className="cfg-secret">{keep}</span>
      </>
    )
  }
  if (stored && !editing) {
    const change = (
      <button type="button" className="button" ref={next} aria-describedby={described} onClick={() => setEditing(true)}>
        {t('settings.secret.change')}
      </button>
    )
    return (
      <>
        {name}
        <span className="cfg-secret">
          <span className="cfg-saved">
            <Icon name="lock" />
            {t('settings.secret.saved')}
          </span>
          {remove ? (
            // Wraps as one under "Saved (hidden)" on a phone.
            <span className="cfg-secret-actions">
              {change}
              <button type="button" className="button ghost" aria-describedby={described} onClick={() => swap(() => setValue(p.path, undefined))}>
                {t(remove)}
              </button>
            </span>
          ) : (
            change
          )}
        </span>
      </>
    )
  }
  const stateId = `${p.id}-state`
  // Said beside the label, so an empty box is never mistaken for a saved
  // password: none yet, or the new one waiting for *Apply*.
  const state = value ? t('settings.secret.pending') : editing ? t('settings.secret.replacing') : t('settings.secret.notSet')
  return (
    <>
      <span className="cfg-secret-head">
        <span className="cfg-label-row">
          <label htmlFor={p.id}>{p.label}</label>
          {p.tip}
        </span>
        <span className="cfg-secret-state" id={stateId}>
          {state}
        </span>
      </span>
      <span className="cfg-secret">
        <input
          {...common(p)}
          ref={box}
          aria-describedby={[stateId, p.describedBy].filter(Boolean).join(' ')}
          type={visible ? 'text' : 'password'}
          autoComplete={p.spec.autoComplete ?? 'new-password'}
          spellCheck={false}
          translate={p.spec.mono ? 'no' : undefined}
          className={p.spec.mono ? 'mono' : undefined}
          // The saved one is replaced only once something is typed.
          autoFocus={editing}
          onChange={(e) => setValue(p.path, e.target.value === '' ? (editing ? PLACEHOLDER : undefined) : e.target.value)}
        />
        <button
          type="button"
          className="icon-button"
          aria-pressed={visible}
          aria-label={t(p.spec.secret?.show ?? 'settings.secret.show')}
          onClick={() => setVisible(!visible)}
        >
          <Icon name={visible ? 'hide' : 'show'} />
        </button>
        {editing && keep}
      </span>
    </>
  )
}

/** DMR slots 1 and 2 as two boxes (`pass_all_tg = [1, 2]`). */
function Slots(p: ControlProps & { label: string }) {
  const slots = Array.isArray(p.value) ? p.value.filter((v): v is number => typeof v === 'number') : []
  return (
    <fieldset className="cfg-slots" aria-describedby={p.describedBy}>
      <legend>{p.label}</legend>
      {[1, 2].map((n) => (
        <label key={n} className="cfg-check">
          <input
            type="checkbox"
            checked={slots.includes(n)}
            onChange={(e) => {
              const next = e.target.checked ? [...slots, n].sort() : slots.filter((s) => s !== n)
              setValue(p.path, next)
            }}
          />
          {t('settings.field.slot', { n })}
        </label>
      ))}
    </fieldset>
  )
}

/** A section's heading, `h2` unless the page says otherwise
 * (`HeadingLevel`); `sub` for a list entry's, one deeper. */
export function SectionHeading({ id, sub, children }: { id?: string; sub?: boolean; children: ReactNode }) {
  const H = `h${useContext(HeadingLevel) + (sub ? 1 : 0)}` as 'h2'
  return <H id={id}>{children}</H>
}

/** The generic section: its fields, in order. */
export function Section({ section, editor, errors }: SectionProps) {
  const Own = section.render
  if (Own) return <Own section={section} editor={editor} errors={errors} />
  const fields = section.fields.map((f) => (
    <Field key={f.path} spec={f} path={f.path.split('.')} editor={editor} errors={errors} />
  ))
  return (
    <SectionFrame title={section.title} intro={section.intro} tip={section.tip} details={section.details}>
      {fields}
    </SectionFrame>
  )
}

type FrameProps = Pick<SectionSpec, 'title' | 'intro' | 'tip' | 'details'> & { children: ReactNode }

export function SectionFrame({ title, intro, tip, details, children }: FrameProps) {
  const id = useId()
  const [{ help }] = useDisplayPrefs()
  const more = details && (
    <HelpDetails summary={t(details.summary)}>
      {details.paragraphs.map((k) => (
        <p key={k} className="detail">
          {t(k)}
        </p>
      ))}
    </HelpDetails>
  )
  if (!title) {
    // An untitled section still says its intro (GPS, #570).
    return (
      <div className="cfg-section">
        {intro && <p className="detail">{t(intro)}</p>}
        {more}
        {children}
      </div>
    )
  }
  const inline = tip && help === 'detailed'
  return (
    <section className="cfg-section" aria-labelledby={id}>
      {tip && !inline ? (
        <div className="cfg-label-row">
          <SectionHeading id={id}>{t(title)}</SectionHeading>
          <Toggletip label={t(title)} text={t(tip)} />
        </div>
      ) : (
        <SectionHeading id={id}>{t(title)}</SectionHeading>
      )}
      {intro && <p className="detail">{t(intro)}</p>}
      {inline && <p className="detail">{t(tip)}</p>}
      {more}
      {children}
    </section>
  )
}

/** An editable list of tables: one block per entry, *Add* and *Remove*. */
export function List({ list, editor, errors }: { list: ListSpec; editor: Editor; errors: Map<string, ConfigDiagnostic[]> }) {
  const id = useId()
  const path = list.path.split('.')
  const entries = getIn(editor.draft, path)
  const items = Array.isArray(entries) ? entries.filter(isTable) : []
  const root = editor.schema!
  const add = () => {
    const entrySchema = resolve(schemaAt(root, [...path, items.length], editor.draft).schema, root)
    setValue(path, [...items, newTable(entrySchema, root)])
  }
  return (
    <section className="cfg-section" aria-labelledby={id}>
      <SectionHeading id={id}>{t(list.title)}</SectionHeading>
      {list.intro && <p className="detail">{t(list.intro)}</p>}
      {items.length === 0 && <p className="empty">{t('settings.list.empty')}</p>}
      {items.map((entry, i) => {
        const name = typeof entry[list.name] === 'string' && entry[list.name] !== '' ? (entry[list.name] as string) : t('settings.list.unnamed', { n: i + 1 })
        const own = errors.get(pathText([...path, i])) ?? []
        const fresh = getIn(editor.saved, [...path, i]) === undefined
        return (
          <ListEntry key={i} name={name} onRemove={() => setValue(path, items.filter((_, j) => j !== i))} removeLabel={t('settings.list.remove', { name })}>
            {own.length > 0 && (
              <p className="cfg-error">
                <ToneIcon tone="error" />
                <span>{own.map(diagnosticText).join(' ')}</span>
              </p>
            )}
            {list.fields.map((f) => (
              <Field key={f.path} spec={f} path={[...path, i, ...f.path.split('.')]} editor={editor} errors={errors} entry={entry} fresh={fresh} />
            ))}
          </ListEntry>
        )
      })}
      <div className="cfg-actions">
        <button type="button" className="button" onClick={add}>
          {t(list.add)}
        </button>
      </div>
    </section>
  )
}

function ListEntry({ name, onRemove, removeLabel, children }: { name: string; onRemove: () => void; removeLabel: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className="cfg-entry" aria-labelledby={id}>
      <div className="cfg-entry-head">
        <SectionHeading id={id} sub>
          <bdi translate="no">{name}</bdi>
        </SectionHeading>
        <button type="button" className="button cfg-danger" onClick={onRemove}>
          {removeLabel}
        </button>
      </div>
      {children}
    </section>
  )
}
