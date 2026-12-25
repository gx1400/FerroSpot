// The DMR ID fix (#490, decision 97; fs-ux's UI criteria on #490): a
// station ID that is a BrandMeister login ID (`123456701`, a Pi-Star habit)
// can be split into the DMR ID (`1234567`) and that network's suffix (`01`).
// The hotspot proposes it with a refused draft; the block shows it as a
// before/after table and a choice, *Keep my current IDs* checked first, and
// the fix is sent (`?fix=dmr_id`) only once *Use the suggested IDs* is chosen
// and the changes applied. Settings → Station shows it under the DMR ID; an
// import preview (#501) uses the `backup` wording.
import { useId } from 'react'
import { t } from '../i18n/index.ts'
import ToneIcon from '../ToneIcon.tsx'
import type { DmrFix } from './api.ts'
import { getIn } from './model.ts'
import { chooseFix, type Editor } from './store.ts'

export interface DmrFixProps {
  fix: DmrFix
  /** Where the value comes from: a draft in Settings, or a backup. */
  source: 'settings' | 'backup'
  /** The network's login ID before the fix; `undefined`: not set. */
  login?: number
  /** For a backup: the DMR ID and that network's login ID on the hotspot. */
  current?: number
  currentLogin?: number
  use: boolean
  onChoose: (use: boolean) => void
}

/** An ID exactly as stored: no separators, never translated or cut. */
const Id = ({ n }: { n: number | undefined }) =>
  n === undefined ? (
    <>{t('settings.dmrFix.notSet')}</>
  ) : (
    <span className="cfg-dmrfix-id" translate="no">
      {n}
    </span>
  )

export function DmrFixBlock({ fix, source, login, current, currentLogin, use, onChoose }: DmrFixProps) {
  const id = useId()
  const network = fix.network_name
  const newLogin = fix.station_id * 100 + fix.essid
  const suffix = String(fix.essid).padStart(2, '0')
  const before = t(source === 'backup' ? 'settings.dmrFix.colBackup' : 'settings.dmrFix.colDraft')
  const suggested = t('settings.dmrFix.colSuggested')
  const keepHelp =
    source === 'settings'
      ? t('settings.dmrFix.keepDraft', { value: String(fix.old) })
      : current === undefined
        ? t('settings.dmrFix.keepBackupEmpty')
        : t('settings.dmrFix.keepBackup', { current: String(current), currentLogin: currentLogin === undefined ? t('settings.dmrFix.notSet') : String(currentLogin), value: String(fix.old) })
  const rows: [string, number | undefined, number][] = [
    [t('settings.dmrFix.rowStation'), fix.old, fix.station_id],
    [t('settings.dmrFix.rowLogin', { network }), login, newLogin],
  ]
  return (
    <fieldset className="cfg-choices cfg-dmrfix" aria-describedby={`${id}-air ${id}-note`} data-testid="dmr-fix">
      <legend>{t(source === 'backup' ? 'settings.dmrFix.legendBackup' : 'settings.dmrFix.legendDraft', { value: String(fix.old) })}</legend>
      <p className="cfg-warn" id={`${id}-air`}>
        <ToneIcon tone="warn" />
        <span>{t('settings.dmrFix.onAir', { network })}</span>
      </p>
      <table className="cfg-dmrfix-table">
        <caption>{t('settings.dmrFix.caption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('settings.dmrFix.colSetting')}</th>
            <th scope="col">{before}</th>
            <th scope="col">{suggested}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, from, to]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td data-label={before}>
                <Id n={from} />
              </td>
              <td data-label={suggested}>
                <Id n={to} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="detail" id={`${id}-note`}>
        {t('settings.dmrFix.note', { station: String(fix.station_id), suffix })}
      </p>
      {(
        [
          [false, t('settings.dmrFix.keep'), keepHelp],
          [true, t('settings.dmrFix.use'), t('settings.dmrFix.useHelp', { station: String(fix.station_id), login: String(newLogin) })],
        ] as const
      ).map(([value, label, help]) => (
        <div className="cfg-choice" key={label}>
          <label className="cfg-check">
            <input type="radio" name={`${id}-choice`} checked={use === value} onChange={() => onChoose(value)} aria-describedby={`${id}-${value}`} />
            {label}
          </label>
          <span className="detail cfg-help" id={`${id}-${value}`}>
            {help}
          </span>
        </div>
      ))}
    </fieldset>
  )
}

/** Under Settings → Station's DMR ID, while the hotspot proposes the fix
 * for the draft (`after` in pages.ts). */
export function StationDmrFix({ editor }: { editor: Editor }) {
  const fix = editor.dmrFix
  if (!fix) return null
  const login = getIn(editor.draft, ['dmr', 'networks', fix.network, 'id'])
  return <DmrFixBlock fix={fix} source="settings" login={typeof login === 'number' ? login : undefined} use={editor.useFix === true} onChoose={chooseFix} />
}
