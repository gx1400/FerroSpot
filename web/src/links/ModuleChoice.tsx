// The module choice (#844 part B, docs/ux.md → Link control): a
// reflector's module, chosen among those its list offers. One to eight are
// wrapping segments (native radios), nine or more a native select, one is
// chosen already; encrypted ones are never offered. Where the list names
// none, or for one of your own entries, it is the one-letter field. A URF's
// list may be incomplete, so it also offers *Other module*, the same field.
// The M17 link panel uses it; the picker's module step (#603), Settings'
// default link (#841) and starring a module (#640) reuse it.
import { useEffect, useImperativeHandle, useRef, useState, type FocusEvent, type ReactNode, type Ref } from 'react'
import Icon from '../icons.tsx'
import { t } from '../i18n/index.ts'
import { tRich } from '../i18n/rich.tsx'
import Toggletip from '../Toggletip.tsx'
import ToneIcon from '../ToneIcon.tsx'
import { isListed, offerFor, shortName, type ModuleEntry } from './modules.ts'
import './module-choice.css'

/** Moves focus into the choice: its checked option, else its first; the
 * select; or the field. `typing`: the one-letter field is shown. */
export interface ModuleChoiceHandle {
  focus: () => void
  typing: () => boolean
}

export interface ModuleChoiceProps {
  /** The control's id (the select's or field's); `${id}-error` is the
   * error's, `${id}-warn` the warning's. */
  id: string
  reflector: string
  entry: ModuleEntry | undefined
  own?: boolean
  value: string
  onChange: (letter: string) => void
  disabled?: boolean
  /** Why it can't be linked, under the choice and tied to it. */
  error?: ReactNode
  ref?: Ref<ModuleChoiceHandle>
}

/** A reflector name in a sentence: never translated, one piece in RTL. */
const bdi = (text: string) => (
  <bdi translate="no" className="link-name">
    {text}
  </bdi>
)

export default function ModuleChoice({ id, reflector, entry, own = false, value, onChange, disabled, error, ref }: ModuleChoiceProps) {
  const offer = offerFor(entry, own)
  const urf = !own && entry?.type === 'urf'
  // *Other module* (URF only): the field in place of the choice; so is a
  // letter typed with the name that the list doesn't have.
  const [other, setOther] = useState(false)
  // Another reflector starts with its own choice (state adjusted while
  // rendering, as in the link panels).
  const [shownFor, setShownFor] = useState(reflector)
  if (shownFor !== reflector) {
    setShownFor(reflector)
    setOther(false)
  }
  if (urf && !other && /^[A-Z]$/.test(value) && !isListed(entry, value)) setOther(true)
  const kind = offer === 'segments' || offer === 'select' ? (urf && other ? 'field' : offer) : offer
  const box = useRef<HTMLDivElement>(null)
  // Swapped by a key or a press: focus follows to the new control.
  const [refocus, setRefocus] = useState(0)

  const focus = () => {
    const el = box.current
    if (!el) return
    const radios = [...el.querySelectorAll<HTMLInputElement>('input[type=radio]')]
    ;(radios.find((r) => r.checked) ?? radios[0] ?? el.querySelector<HTMLElement>('select, input'))?.focus()
  }
  useImperativeHandle(ref, () => ({ focus, typing: () => kind === 'field' }))
  useEffect(() => {
    if (refocus > 0) focus()
  }, [refocus])
  // What the list offers changed under the user (it loaded, or was asked
  // for again): focus that was in the choice stays in it, though the
  // control it was on may be gone (state adjusted while rendering).
  const [inside, setInside] = useState(false)
  const track = {
    onFocus: () => setInside(true),
    onBlur: (e: FocusEvent<HTMLDivElement>) => setInside(e.currentTarget.contains(e.relatedTarget)),
  }
  const offered = `${kind} ${entry?.modules.map((m) => m.letter).join('') ?? ''}`
  const [offeredWas, setOfferedWas] = useState(offered)
  if (offeredWas !== offered) {
    setOfferedWas(offered)
    if (inside) setRefocus((n) => n + 1)
  }

  const errorId = error ? `${id}-error` : undefined
  const warn = kind === 'field' && !own && entry !== undefined && /^[A-Z]$/.test(value) && !isListed(entry, value)
  const describedBy = [warn && `${id}-warn`, errorId].filter(Boolean).join(' ') || undefined
  const tip = urf && <Toggletip label={t('links.m17.urfType')} text={t('links.m17.urfHelp')} />
  const errorLine = error && (
    <p className="link-error" id={errorId} data-testid="link-error-m17-module">
      {error}
    </p>
  )
  const swap = (to: boolean) => {
    setOther(to)
    // *Other module* opens empty, so a letter can be typed and Esc goes back.
    if (to) onChange('')
    setRefocus((n) => n + 1)
  }

  if (kind === 'encrypted') {
    return (
      <div className="module-choice" ref={box} {...track}>
        <p className="detail module-encrypted" id={`${id}-encrypted`}>
          {tRich('links.m17.onlyEncrypted', { reflector: bdi(reflector) })}
        </p>
      </div>
    )
  }

  if (kind === 'field') {
    return (
      <div className="module-choice m17-field" ref={box} {...track}>
        <span className="module-label">
          <label htmlFor={id}>{t('links.m17.module')}</label>
          {tip}
        </span>
        <input
          id={id}
          type="text"
          className="mono module-letter"
          maxLength={1}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          translate="no"
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          disabled={disabled}
          value={value}
          onChange={(e) => {
            const letter = e.target.value.toUpperCase()
            onChange(letter)
            // A listed one chosen again: back to the choice.
            if (other && isListed(entry, letter)) swap(false)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && value === '' && other) {
              e.preventDefault()
              swap(false)
            }
          }}
        />
        {warn && (
          <p className="link-warning module-warning" id={`${id}-warn`} data-testid="link-warning-m17-module">
            <ToneIcon tone="warn" />
            <span>{tRich('links.m17.unlistedWarn', { reflector: bdi(reflector), module: bdi(value) })}</span>
          </p>
        )}
        {errorLine}
      </div>
    )
  }

  const modules = entry!.modules
  const otherButton = urf && (
    <button type="button" className="button module-other" disabled={disabled} onClick={() => swap(true)}>
      {t('links.m17.otherModule')}
    </button>
  )

  if (kind === 'select') {
    const chosen = isListed(entry, value)
    return (
      <div className="module-choice m17-field" ref={box} {...track}>
        <span className="module-label">
          <label htmlFor={id}>{tRich('links.m17.moduleOf', { reflector: bdi(reflector) })}</label>
          {tip}
        </span>
        {/* An option is plain text in one face: the letter can't be mono
            alone, so none of it is. */}
        <select
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          disabled={disabled}
          value={chosen ? value : ''}
          onChange={(e) => {
            if (e.target.value === '-other') swap(true)
            else onChange(e.target.value)
          }}
        >
          {!chosen && <option value="">{t('links.m17.chooseModule')}</option>}
          {modules.map((m) => (
            <option key={m.letter} value={m.letter} aria-label={m.name ? t('links.m17.moduleSaid', { letter: m.letter, name: m.name }) : undefined}>
              {m.name ? t('links.m17.moduleOption', { letter: m.letter, name: shortName(m.name) }) : m.letter}
            </option>
          ))}
          {urf && <option value="-other">{t('links.m17.otherModuleOption')}</option>}
        </select>
        {errorLine}
      </div>
    )
  }

  return (
    <div className="module-choice" ref={box} {...track}>
      {/* Named by the legend's words alone, not the (i) beside them. */}
      <fieldset className="module-segments-set" aria-labelledby={`${id}-legend`} aria-describedby={describedBy} disabled={disabled}>
        <legend className="module-label">
          <span id={`${id}-legend`}>{tRich('links.m17.moduleOf', { reflector: bdi(reflector) })}</span>
          {tip}
        </legend>
        <div className="module-segments">
          {modules.map((m) => (
            <label key={m.letter} className="module-segment">
              <input
                type="radio"
                className="visually-hidden"
                name={`${id}-radios`}
                value={m.letter}
                checked={value === m.letter}
                aria-label={m.name ? t('links.m17.moduleSaid', { letter: m.letter, name: m.name }) : undefined}
                onChange={() => onChange(m.letter)}
              />
              {value === m.letter && <Icon name="check" />}
              <span className="mono module-segment-letter" translate="no">
                {m.letter}
              </span>
              {m.name && (
                <bdi className="module-segment-name" translate="no">
                  {shortName(m.name)}
                </bdi>
              )}
            </label>
          ))}
          {otherButton}
        </div>
      </fieldset>
      {errorLine}
    </div>
  )
}
