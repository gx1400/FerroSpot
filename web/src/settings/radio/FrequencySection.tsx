// Settings → Radio → Frequencies (#172, decision 40): the section's own
// component (pages.ts `render`). Simplex or duplex, the transmit and receive
// frequencies in MHz, the offset (the band plan's standard one or custom),
// the ITU region, and the band check with its override.
//
// Safe defaults (decision 40): nothing here writes to the draft until the
// operator changes something, so an untouched page reviews as no change;
// `offset` stays `custom` and `band_check` `enforce` unless chosen. The band
// plan comes from the hotspot (bandPlan.ts); the hotspot's own check on
// `/validate` is what blocks an apply, and this page words the same check
// at the field while the reply is on its way.
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react'
import { t } from '../../i18n/index.ts'
import { useDisplayPrefs } from '../../prefs/display.ts'
import Sheet from '../../Sheet.tsx'
import Toggletip from '../../Toggletip.tsx'
import ToneIcon from '../../ToneIcon.tsx'
import { SectionHeading, type SectionProps } from '../Fields.tsx'
import { deepEqual, diagnosticText, getIn, readNumber } from '../model.ts'
import { pathText, settingAt, type Path } from '../schema.ts'
import { setLocalError, setValue, type Editor } from '../store.ts'
import type { Value } from '../toml.ts'
import {
  bandProblems,
  bandsText,
  bandText,
  isRegion,
  loadBandPlan,
  mhzInput,
  mhzText,
  offsetText,
  REGIONS,
  standardRx,
  type BandPlan,
  type BandProblem,
  type Pair,
  type Region,
} from './bandPlan.ts'
import './radio.css'

const DUPLEX: Path = ['station', 'duplex']
const TX: Path = ['rf', 'tx_frequency_hz']
const RX: Path = ['rf', 'rx_frequency_hz']
const REGION: Path = ['rf', 'region']
const OFFSET: Path = ['rf', 'offset']
const CHECK: Path = ['rf', 'band_check']

const REGION_WORDS = { itu1: 'settings.radio.itu1', itu2: 'settings.radio.itu2', itu3: 'settings.radio.itu3' } as const

/** `ITU Region 2`, in the catalogue's words. */
const regionName = (r: Region) => t('settings.freq.itu', { n: r.slice(3) })

/** The band plan, loaded once for the page. */
function useBandPlan(base: string | undefined): { plan?: BandPlan; error?: string; retry: () => void } {
  const [plan, setPlan] = useState<BandPlan>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (base === undefined) return
    let live = true
    loadBandPlan(base, attempt > 0).then(
      (p) => live && (setPlan(p), setError(undefined)),
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
    )
    return () => {
      live = false
    }
  }, [base, attempt])
  return { plan, error, retry: () => setAttempt((n) => n + 1) }
}

const num = (v: Value | undefined) => (typeof v === 'number' ? v : undefined)

/** Set `path` back to what the saved file says when that is the same
 * meaning as `value` (a key left out is its default), so choosing the
 * default again leaves no change to review. */
function setOrDefault(editor: Editor, path: Path, value: string, dflt: string) {
  const saved = getIn(editor.saved, path)
  setValue(path, value === dflt && saved === undefined ? undefined : value)
}

/** The band-check problem at a field, in words. */
function problemText(p: BandProblem, hz: number, plan: BandPlan, region: Region): string {
  if (p.problem === 'other_band') return t('settings.freq.otherBand', { freq: mhzText(hz), band: bandText(p.band) })
  return t('settings.freq.outside', { freq: mhzText(hz), region: regionName(region), bands: bandsText(plan, region) })
}

/** Why the standard offset can't be used for `tx`, or `undefined`. */
function noStandardText(pair: Pair | undefined, region: Region | undefined, tx: number | undefined, plan: BandPlan | undefined): string | undefined {
  if (!plan) return undefined
  if (!region) return t('settings.freq.standardNeedsRegion')
  if (tx === undefined || !pair) return t('settings.freq.standardNeedsTx')
  if (pair.ok) return undefined
  if (pair.error === 'outside') return t('settings.freq.standardOutside', { freq: mhzText(tx), region: regionName(region) })
  if (pair.error === 'no_offset') return t('settings.freq.standardNone', { freq: mhzText(tx), band: pair.band.name, region: regionName(region) })
  return t('settings.freq.standardNoFit', { offset: offsetText(pair.offset_hz), band: bandText(pair.band) })
}

/** A signed offset: `+5 MHz`, `−600 kHz`. */
const signed = (d: number) => (d === 0 ? t('settings.freq.noOffset') : `${d < 0 ? '\u2212' : '+'}${offsetText(Math.abs(d))}`)

export default function FrequencySection({ section, editor, errors }: SectionProps) {
  const heading = useId()
  const { plan, error: planError, retry } = useBandPlan(editor.base)
  const draft = editor.draft
  const duplex = getIn(draft, DUPLEX) === true
  const tx = num(getIn(draft, TX))
  const rx = num(getIn(draft, RX))
  const regionValue = getIn(draft, REGION)
  const region = isRegion(regionValue) ? regionValue : undefined
  const standard = getIn(draft, OFFSET) === 'standard'
  const override = getIn(draft, CHECK) === 'override'
  const [confirming, setConfirming] = useState(false)
  const closeConfirm = useCallback(() => setConfirming(false), [setConfirming])

  const pair = plan && region && tx !== undefined ? standardRx(plan, region, tx) : undefined
  const noStandard = noStandardText(pair, region, tx, plan)
  const problems = plan && region && !override ? bandProblems(plan, region, duplex, tx, duplex ? rx : undefined) : []
  const problemAt = (field: 'tx' | 'rx') => {
    const p = problems.find((x) => x.field === field)
    const hz = field === 'tx' ? tx : rx
    return p && plan && region && hz !== undefined ? problemText(p, hz, plan, region) : undefined
  }

  /** A new transmit frequency; on simplex the receive one follows, and with
   * the standard offset it is the standard pair. */
  const setTx = (hz: number) => {
    setValue(TX, hz)
    if (!duplex) setValue(RX, hz)
    else if (standard && plan && region) {
      const p = standardRx(plan, region, hz)
      if (p.ok) setValue(RX, p.rx_hz)
    }
  }
  const setDuplex = (on: boolean) => {
    setValue(DUPLEX, on)
    if (!on) {
      // Simplex listens where it transmits (the server's rule).
      if (tx !== undefined) setValue(RX, tx)
      return
    }
    // Back on: the saved receive frequency comes back if it was a duplex
    // pair for this transmit frequency; otherwise the standard pair when
    // that is chosen. Nothing is made up.
    const savedRx = num(getIn(editor.saved, RX))
    if (getIn(editor.saved, DUPLEX) === true && savedRx !== undefined && num(getIn(editor.saved, TX)) === tx) setValue(RX, savedRx)
    else if (standard && pair?.ok) setValue(RX, pair.rx_hz)
  }
  const setOffset = (mode: 'standard' | 'custom') => {
    setOrDefault(editor, OFFSET, mode, 'custom')
    if (mode === 'standard' && pair?.ok) setValue(RX, pair.rx_hz)
  }
  const setRegion = (r: string) => {
    setValue(REGION, r === '' ? undefined : r)
    if (standard && duplex && plan && isRegion(r) && tx !== undefined) {
      const p = standardRx(plan, r, tx)
      if (p.ok) setValue(RX, p.rx_hz)
    }
  }

  const fieldErrors = (path: Path, own?: string) => {
    const server = (errors.get(pathText(path)) ?? []).map(diagnosticText)
    // The page's own band words replace the server's for the same check.
    return own ? [own] : server
  }

  return (
    <section className="cfg-section cfg-freq" aria-labelledby={heading}>
      <SectionHeading id={heading}>{section.title ? t(section.title) : t('settings.radio.frequencyTitle')}</SectionHeading>
      <DuplexSwitch on={duplex} onChange={setDuplex} editor={editor} errors={fieldErrors(DUPLEX)} />
      <FreqField
        path={TX}
        label={duplex ? t('settings.freq.tx') : t('settings.freq.simplex')}
        help={duplex ? t('settings.freq.txHelp') : t('settings.freq.simplexHelp')}
        editor={editor}
        onValue={setTx}
        errors={fieldErrors(TX, problemAt('tx'))}
      />
      {duplex && (
        <OffsetChoice
          standard={standard}
          onChange={setOffset}
          pair={pair}
          disabledWhy={standard ? undefined : noStandard}
          keptWhy={standard ? noStandard : undefined}
          errors={fieldErrors(OFFSET)}
        />
      )}
      {duplex &&
        (standard ? (
          <StandardRx rx={rx} pair={pair} errors={fieldErrors(RX, problemAt('rx'))} />
        ) : (
          <FreqField path={RX} label={t('settings.freq.rx')} help={t('settings.freq.rxHelp')} editor={editor} errors={fieldErrors(RX, problemAt('rx'))} />
        ))}
      {tx !== undefined && <Readout duplex={duplex} tx={tx} rx={duplex ? rx : tx} />}
      <RegionField value={region} onChange={setRegion} editor={editor} errors={fieldErrors(REGION)} />
      {planError && (
        <p className="cfg-warn" role="status">
          <ToneIcon tone="warn" />
          <span>
            {t('settings.freq.planFailed', { why: planError })}{' '}
            <button type="button" className="cfg-link" onClick={retry}>
              {t('settings.freq.retry')}
            </button>
          </span>
        </p>
      )}
      <BandCheck
        region={region}
        plan={plan}
        override={override}
        onOverride={() => setConfirming(true)}
        onEnforce={() => setOrDefault(editor, CHECK, 'enforce', 'enforce')}
        errors={fieldErrors(CHECK)}
      />
      {confirming && (
        <OverrideDialog
          onClose={closeConfirm}
          onConfirm={() => {
            setValue(CHECK, 'override')
            setConfirming(false)
          }}
        />
      )}
    </section>
  )
}

function Problems({ id, items, tone = 'error' }: { id: string; items: string[]; tone?: 'error' | 'warn' }) {
  if (items.length === 0) return null
  return (
    <span className={tone === 'error' ? 'cfg-error' : 'cfg-warn'} id={id}>
      <ToneIcon tone={tone} />
      <span>{items.join(' ')}</span>
    </span>
  )
}

function Was({ id, editor, path, text }: { id: string; editor: Editor; path: Path; text: (v: Value) => string }) {
  const saved = getIn(editor.saved, path)
  if (saved === undefined || deepEqual(saved, getIn(editor.draft, path))) return null
  return (
    <span className="cfg-meta">
      <span className="cfg-was">
        <span id={id}>{t('settings.field.was', { value: text(saved) })}</span>
      </span>
    </span>
  )
}

function DuplexSwitch({ on, onChange, editor, errors }: { on: boolean; onChange: (on: boolean) => void; editor: Editor; errors: string[] }) {
  const id = useId()
  const was = `${id}-was`
  const changed = getIn(editor.saved, DUPLEX) !== undefined && getIn(editor.saved, DUPLEX) !== getIn(editor.draft, DUPLEX)
  const describedBy = [`${id}-help`, changed ? was : '', errors.length ? `${id}-error` : ''].filter(Boolean).join(' ')
  return (
    <div className="cfg-field" data-kind="boolean" data-path="station.duplex">
      <label htmlFor={id}>{t('settings.freq.duplex')}</label>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="cfg-switch"
        checked={on}
        aria-describedby={describedBy}
        aria-invalid={errors.length > 0 || undefined}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="detail cfg-help" id={`${id}-help`}>
        {on ? t('settings.freq.duplexOn') : t('settings.freq.duplexOff')}
      </span>
      <Was id={was} editor={editor} path={DUPLEX} text={(v) => (v === true ? t('settings.freq.duplexWas') : t('settings.freq.simplexWas'))} />
      <Problems id={`${id}-error`} items={errors} />
    </div>
  )
}

/** A frequency typed in MHz and stored in hertz, shown with at least three
 * decimals (#344). Mistakes show once the field is left, or at once for a
 * value already in the saved file. */
function FreqField({
  path,
  label,
  help,
  editor,
  errors,
  onValue,
}: {
  path: Path
  label: string
  help: string
  editor: Editor
  errors: string[]
  onValue?: (hz: number) => void
}) {
  const id = useId()
  const [left, setLeft] = useState(false)
  const value = num(getIn(editor.draft, path))
  const shown = value === undefined ? '' : mhzInput(value)
  const [typed, setTyped] = useState<string>()
  const [seen, setSeen] = useState(shown)
  const setting = editor.schema ? settingAt(editor.schema, path, editor.draft) : undefined
  // A value set from elsewhere (the standard pair, *Discard*) replaces what
  // was typed, unless it is what was typed.
  if (seen !== shown) {
    setSeen(shown)
    if (typed !== undefined && setting && readNumber(typed, setting, 'MHz').value !== value) setTyped(undefined)
  }
  const key = pathText(path)
  const local = editor.local[key]
  if (typed !== undefined && !local && setting && readNumber(typed, setting, 'MHz').error) setTyped(undefined)
  const unchanged = deepEqual(value, getIn(editor.saved, path))
  const shownErrors = left || unchanged ? [...(local ? [local] : []), ...errors] : []
  const describedBy = [`${id}-unit`, `${id}-help`, `${id}-was`, shownErrors.length ? `${id}-error` : ''].filter(Boolean).join(' ')
  return (
    <div className="cfg-field" data-kind="number" data-path={key}>
      <label htmlFor={id}>{label}</label>
      <span className="cfg-control">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          className="mono"
          value={typed ?? shown}
          aria-describedby={describedBy}
          aria-invalid={shownErrors.length > 0 || undefined}
          onBlur={() => setLeft(true)}
          onChange={(e) => {
            setTyped(e.target.value)
            if (!setting) return
            const r = readNumber(e.target.value, setting, 'MHz')
            if (r.error || r.value === undefined) setLocalError(path, r.error ?? t('settings.check.required'))
            else if (onValue) onValue(r.value)
            else setValue(path, r.value)
          }}
        />
        <span className="cfg-unit" id={`${id}-unit`} translate="no">
          {t('settings.unit.mhz')}
        </span>
      </span>
      <span className="detail cfg-help" id={`${id}-help`}>
        {help}
      </span>
      <Was id={`${id}-was`} editor={editor} path={path} text={(v) => (typeof v === 'number' ? t('settings.unit.mhzValue', { value: mhzText(v) }) : String(v))} />
      <Problems id={`${id}-error`} items={shownErrors} />
    </div>
  )
}

function OffsetChoice({
  standard,
  onChange,
  pair,
  disabledWhy,
  keptWhy,
  errors,
}: {
  standard: boolean
  onChange: (mode: 'standard' | 'custom') => void
  pair?: Pair
  disabledWhy?: string
  keptWhy?: string
  errors: string[]
}) {
  const id = useId()
  const stdDetail = pair?.ok
    ? t('settings.freq.standardDetail', { offset: signed(pair.direction === 'up' ? pair.offset_hz : -pair.offset_hz), rx: mhzText(pair.rx_hz), band: pair.band.name })
    : disabledWhy ?? keptWhy
  return (
    <fieldset className="cfg-field cfg-offset" data-path="rf.offset" aria-describedby={errors.length ? `${id}-error` : undefined}>
      <legend>{t('settings.freq.offset')}</legend>
      <label className="cfg-radio">
        <input
          type="radio"
          name={`${id}-offset`}
          checked={standard}
          disabled={!standard && disabledWhy !== undefined}
          aria-describedby={stdDetail ? `${id}-std` : undefined}
          onChange={() => onChange('standard')}
        />
        <span>{t('settings.freq.offsetStandard')}</span>
      </label>
      {stdDetail && (
        <span className="detail cfg-radio-detail" id={`${id}-std`}>
          {stdDetail}
        </span>
      )}
      <label className="cfg-radio">
        <input type="radio" name={`${id}-offset`} checked={!standard} aria-describedby={`${id}-custom`} onChange={() => onChange('custom')} />
        <span>{t('settings.freq.offsetCustom')}</span>
      </label>
      <span className="detail cfg-radio-detail" id={`${id}-custom`}>
        {t('settings.freq.offsetCustomDetail')}
      </span>
      <Problems id={`${id}-error`} items={errors} />
    </fieldset>
  )
}

/** With the standard offset the receive frequency follows the transmit
 * one, so it is shown, not typed. */
function StandardRx({ rx, pair, errors }: { rx?: number; pair?: Pair; errors: string[] }) {
  const id = useId()
  const pending = pair?.ok && rx !== pair.rx_hz
  return (
    <div className="cfg-field" data-kind="readout" data-path="rf.rx_frequency_hz">
      <label htmlFor={id}>{t('settings.freq.rx')}</label>
      <span className="cfg-control">
        <input
          id={id}
          type="text"
          readOnly
          className="mono"
          value={rx === undefined ? '' : mhzInput(rx)}
          aria-describedby={[`${id}-unit`, `${id}-help`, errors.length ? `${id}-error` : ''].filter(Boolean).join(' ')}
          aria-invalid={errors.length > 0 || undefined}
        />
        <span className="cfg-unit" id={`${id}-unit`} translate="no">
          {t('settings.unit.mhz')}
        </span>
      </span>
      <span className="detail cfg-help" id={`${id}-help`}>
        {pending ? t('settings.freq.rxStandardPending') : t('settings.freq.rxStandardHelp')}
      </span>
      <Problems id={`${id}-error`} items={errors} />
    </div>
  )
}

/** Both sides in words: what the hotspot does, and what a radio is set to. */
function Readout({ duplex, tx, rx }: { duplex: boolean; tx: number; rx?: number }) {
  if (!duplex || rx === undefined) {
    return <p className="detail cfg-readout-line">{t('settings.freq.readoutSimplex', { freq: mhzText(tx) })}</p>
  }
  return (
    <p className="detail cfg-readout-line">
      {t('settings.freq.readoutDuplex', { tx: mhzText(tx), rx: mhzText(rx), offset: signed(rx - tx) })}
    </p>
  )
}

/** Background behind the label's (i), or with Help text: Detailed a line
 * under the field, as in the field engine (Fields.tsx, #569/#570). */
function useTip(id: string, label: string, text: string | undefined) {
  const [{ help }] = useDisplayPrefs()
  const inline = text !== undefined && help === 'detailed'
  return {
    button: text !== undefined && !inline ? <Toggletip label={label} text={text} /> : null,
    line: inline ? (
      <span className="detail cfg-help" id={`${id}-tip`}>
        {text}
      </span>
    ) : null,
    describedBy: inline ? `${id}-tip` : '',
  }
}

function RegionField({ value, onChange, editor, errors }: { value?: Region; onChange: (r: string) => void; editor: Editor; errors: string[] }) {
  const id = useId()
  const label = t('settings.radio.region')
  const tip = useTip(id, label, t('settings.freq.regionTip'))
  const describedBy = [tip.describedBy, `${id}-was`, errors.length ? `${id}-error` : ''].filter(Boolean).join(' ')
  return (
    <div className="cfg-field" data-kind="choice" data-path="rf.region">
      {tip.button ? (
        <span className="cfg-label-row">
          <label htmlFor={id}>{label}</label>
          {tip.button}
        </span>
      ) : (
        <label htmlFor={id}>{label}</label>
      )}
      <span className="cfg-control">
        <select id={id} value={value ?? ''} aria-describedby={describedBy} aria-invalid={errors.length > 0 || undefined} onChange={(e) => onChange(e.target.value)}>
          {value === undefined && <option value="">{t('settings.freq.regionNotSet')}</option>}
          {REGIONS.map((r) => (
            <option key={r} value={r}>
              {t(REGION_WORDS[r])}
            </option>
          ))}
        </select>
      </span>
      {tip.line}
      <Was id={`${id}-was`} editor={editor} path={REGION} text={(v) => (isRegion(v) ? t(REGION_WORDS[v]) : String(v))} />
      <Problems id={`${id}-error`} items={errors} />
    </div>
  )
}

function BandCheck({
  region,
  plan,
  override,
  onOverride,
  onEnforce,
  errors,
}: {
  region?: Region
  plan?: BandPlan
  override: boolean
  onOverride: () => void
  onEnforce: () => void
  errors: string[]
}) {
  const id = useId()
  const title = t('settings.freq.checkTitle')
  // The region's bands behind the (i) (#570), once the plan is in.
  const tip = useTip(id, title, region && plan ? t('settings.freq.checkBands', { region: regionName(region), bands: bandsText(plan, region) }) : undefined)
  let body: ReactNode
  if (override) {
    body = (
      <>
        <p className="cfg-warn cfg-override" id={`${id}-state`}>
          <ToneIcon tone="warn" />
          <span>
            <strong>{t('settings.freq.overrideBadge')}</strong> {t('settings.freq.overrideOn')}
          </span>
        </p>
        <div className="cfg-actions">
          <button type="button" className="button" onClick={onEnforce}>
            {t('settings.freq.enforce')}
          </button>
        </div>
      </>
    )
  } else if (!region) {
    body = (
      <p className="cfg-warn" id={`${id}-state`}>
        <ToneIcon tone="warn" />
        <span>{t('settings.freq.checkNoRegion')}</span>
      </p>
    )
  } else {
    body = (
      <>
        <p className="detail" id={`${id}-state`}>
          {t('settings.freq.checkOn', { region: regionName(region) })}
        </p>
        <div className="cfg-actions">
          <button type="button" className="button ghost" onClick={onOverride} aria-describedby={`${id}-state`}>
            {t('settings.freq.overrideAction')}
          </button>
        </div>
      </>
    )
  }
  return (
    <div className="cfg-field cfg-band-check" data-path="rf.band_check" role="group" aria-labelledby={`${id}-title`}>
      <span className="cfg-label-row">
        <span className="cfg-label" id={`${id}-title`}>
          {title}
        </span>
        {tip.button}
      </span>
      {body}
      {tip.line}
      <Problems id={`${id}-error`} items={errors} tone="warn" />
    </div>
  )
}

/** The override needs the licensee's explicit word (decision 40). */
function OverrideDialog({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  const id = useId()
  const [sure, setSure] = useState(false)
  return (
    <Sheet title={t('settings.freq.overrideTitle')} onClose={onClose} testId="band-override">
      <p>{t('settings.freq.overrideWhat')}</p>
      <p className="cfg-warn">
        <ToneIcon tone="warn" />
        <span>{t('settings.freq.overrideResponsible')}</span>
      </p>
      <label className="cfg-check cfg-confirm" htmlFor={id}>
        <input id={id} type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
        {t('settings.freq.overrideConfirm')}
      </label>
      <div className="cfg-actions">
        <button type="button" className="button cfg-danger" disabled={!sure} onClick={onConfirm}>
          {t('settings.freq.overrideButton')}
        </button>
        <button type="button" className="button ghost" onClick={onClose}>
          {t('settings.freq.cancel')}
        </button>
      </div>
      <p className="detail">{t('settings.freq.overrideApply')}</p>
    </Sheet>
  )
}
