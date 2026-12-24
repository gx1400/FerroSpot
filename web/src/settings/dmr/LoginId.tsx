// Settings → Network logins, each DMR network (#622, fs-ux's UI criteria
// 4-24): the *Hotspot suffix (ESSID)* select, the login it gives ("Logs in
// as 123456703") with the way to the DMR ID on Station, or a *Login ID* of
// its own. The choice logic is loginId.ts; nothing here asks for the DMR ID
// a second time.
import { useId, useState } from 'react'
import type { ConfigDiagnostic } from '../../api.ts'
import { t } from '../../i18n/index.ts'
import { tRich } from '../../i18n/rich.tsx'
import Link from '../../Link.tsx'
import { useDisplayPrefs } from '../../prefs/display.ts'
import Toggletip from '../../Toggletip.tsx'
import ToneIcon from '../../ToneIcon.tsx'
import { fieldFocusPath } from '../loginLink.ts'
import { deepEqual, diagnosticText, getIn, readNumber } from '../model.ts'
import { pathText, settingAt, type Path } from '../schema.ts'
import StationIdWarning from '../StationIdWarning.tsx'
import { setLocalError, setValue, type Editor } from '../store.ts'
import { isTable } from '../toml.ts'
import { customWarning, loginChoice, loginOf, stationBase, suffixText, withLogin, type LoginChoice } from './loginId.ts'

const SUFFIXES = Array.from({ length: 99 }, (_, i) => i + 1)
const STATION_ID = fieldFocusPath('station', 'station.dmr_id')

const encode = (c: LoginChoice) => (typeof c === 'number' ? suffixText(c) : c)
const decode = (v: string): LoginChoice => (v === 'none' || v === 'custom' ? v : Number(v))

interface Props {
  /** The network's `essid`; the control writes the whole entry. */
  path: Path
  editor: Editor
  errors: Map<string, ConfigDiagnostic[]>
}

export default function LoginId({ path, editor, errors }: Props) {
  const id = useId()
  const [{ help }] = useDisplayPrefs()
  // *Other login ID…* chosen (or typed in): the field stays until another
  // choice, even while it is empty or holds the station ID plus 01–99
  // (which opens as that suffix next time).
  const [picked, setPicked] = useState(false)
  const [typed, setTyped] = useState('')
  const [left, setLeft] = useState(false)
  const entryPath = path.slice(0, -1)
  const entry = getIn(editor.draft, entryPath)
  if (!isTable(entry)) return null
  const idPath = [...entryPath, 'id']
  const idKey = pathText(idPath)
  // A DMR ID field emptied or mistyped on Station keeps the old value in
  // the draft with a mistake beside it: no ID to build on either.
  const base = editor.local['station.dmr_id'] ? undefined : stationBase(editor.draft)
  const stored = loginChoice(entry, base)
  // The draft decides: a suffix in the entry, or the draft back to the saved
  // config (Discard, Apply), ends the pick; a mistake typed in the field
  // keeps it open, also on a page opened again, so the mistake is never
  // hidden while it holds Apply.
  const reset = picked && (typeof entry.essid === 'number' || editor.draft === editor.saved)
  if (reset) setPicked(false)
  const choice: LoginChoice = (picked && !reset) || editor.local[idKey] !== undefined ? 'custom' : stored
  const custom = choice === 'custom'
  // A 6-digit ID takes no suffix; one already set still shows, and the
  // server says why it is refused. So does a hand-edited one outside 1–99.
  const suffixes = !base
    ? []
    : !base.repeater
      ? typeof choice === 'number' && !SUFFIXES.includes(choice)
        ? [...SUFFIXES, choice].sort((a, b) => a - b)
        : SUFFIXES
      : typeof choice === 'number'
        ? [choice]
        : []
  const inline = help === 'detailed'

  const choose = (v: string) => {
    const c = decode(v)
    setPicked(c === 'custom')
    setLocalError(idPath, undefined)
    setValue(entryPath, withLogin(entry, getIn(editor.saved, entryPath), base, c))
  }

  const unchanged = deepEqual(entry.id, getIn(editor.saved, idPath))
  const idProblems = [...(editor.local[idKey] ? [editor.local[idKey]] : []), ...(errors.get(idKey) ?? []).map(diagnosticText)]
  const suffixProblems = [...(errors.get(pathText(path)) ?? []), ...(custom ? [] : (errors.get(idKey) ?? []))].map(diagnosticText)
  const shownIdProblems = custom && (left || unchanged) ? idProblems : []
  const warning = custom ? customWarning(entry, base) : undefined
  const login = loginOf(entry, base)

  const ids = {
    tip: inline ? `${id}-tip` : undefined,
    result: !custom ? `${id}-result` : undefined,
    repeater: base?.repeater ? `${id}-repeater` : undefined,
    error: suffixProblems.length ? `${id}-error` : undefined,
    idTip: inline ? `${id}-idtip` : undefined,
    warn: `${id}-warn`,
    idError: shownIdProblems.length ? `${id}-iderror` : undefined,
  }
  const by = (...list: (string | undefined)[]) => list.filter(Boolean).join(' ') || undefined
  const label = t('settings.networks.essid')
  const idLabel = t('settings.networks.id')
  const shownId = editor.local[idKey] ? typed : typeof entry.id === 'number' ? String(entry.id) : ''

  return (
    <div className="cfg-field cfg-login" data-kind="login" data-path={pathText(path)}>
      <span className="cfg-label-row">
        <label htmlFor={id}>{label}</label>
        {!inline && <Toggletip label={label} text={t('settings.networks.essidTip')} />}
      </span>
      <select
        id={id}
        value={encode(choice)}
        disabled={!base}
        aria-describedby={by(ids.tip, ids.result, ids.repeater, ids.error)}
        aria-invalid={suffixProblems.length > 0 || undefined}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="none">{t('settings.networks.essidNone')}</option>
        {suffixes.map((n) => (
          <option key={n} value={suffixText(n)} translate="no">
            {suffixText(n)}
          </option>
        ))}
        <option value="custom">{t('settings.networks.essidCustom')}</option>
      </select>
      {ids.tip && (
        <span className="detail cfg-help" id={ids.tip}>
          {t('settings.networks.essidTip')}
        </span>
      )}
      {custom && (
        <div className="cfg-login-own" data-path={idKey}>
          <span className="cfg-label-row">
            <label htmlFor={`${id}-id`}>{idLabel}</label>
            {!inline && <Toggletip label={idLabel} text={t('settings.networks.idTip')} />}
          </span>
          <input
            id={`${id}-id`}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            translate="no"
            className="mono"
            value={shownId}
            aria-describedby={by(ids.idTip, warning ? ids.warn : `${id}-radioid`, ids.idError)}
            aria-invalid={shownIdProblems.length > 0 || undefined}
            onBlur={() => setLeft(true)}
            onChange={(e) => {
              const setting = settingAt(editor.schema!, idPath, editor.draft)!
              const r = readNumber(e.target.value, setting)
              setPicked(true)
              setTyped(e.target.value)
              if (r.error) setLocalError(idPath, r.error)
              else setValue(idPath, r.value)
            }}
          />
          {ids.idTip && (
            <span className="detail cfg-help" id={ids.idTip}>
              {t('settings.networks.idTip')}
            </span>
          )}
          {warning ? (
            <span className="cfg-warn" id={ids.warn}>
              <ToneIcon tone="warn" />
              <span>{warning}</span>
            </span>
          ) : (
            // RadioID's word on this login (#441), only without line 11's.
            <StationIdWarning id={`${id}-radioid`} path={idPath} editor={editor} />
          )}
          {ids.idError && (
            <span className="cfg-error" id={ids.idError}>
              <ToneIcon tone="error" />
              <span>{shownIdProblems.join(' ')}</span>
            </span>
          )}
        </div>
      )}
      <span className="detail cfg-login-result">
        {ids.result && (
          <output id={ids.result} aria-live="polite">
            {login === undefined
              ? t('settings.networks.noDmrId')
              : tRich('settings.networks.loginAs', { id: <bdi translate="no" className="cfg-login-id">{String(login)}</bdi> })}
          </output>
        )}
        <Link to={STATION_ID} className="cfg-link" aria-label={t(base ? 'settings.networks.editDmrIdName' : 'settings.networks.setDmrIdName')}>
          {t(base ? 'settings.networks.editDmrId' : 'settings.networks.setDmrId')}
        </Link>
      </span>
      {ids.repeater && (
        <span className="detail cfg-help" id={ids.repeater}>
          {t('settings.networks.repeaterNoSuffix')}
        </span>
      )}
      {ids.error && (
        <span className="cfg-error" id={ids.error}>
          <ToneIcon tone="error" />
          <span>{suffixProblems.join(' ')}</span>
        </span>
      )}
    </div>
  )
}
