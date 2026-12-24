// Display settings → "Show the duck" (docs/ux.md "Easter eggs"); what it
// does is behind its (i) (#572).
import { t } from '../i18n/index.ts'
import { usePref } from '../prefs/store.ts'
import { useSettingTip } from '../settingTip.tsx'
import { duckPref } from './pref.ts'

export default function DuckSetting() {
  const [on, setOn] = usePref(duckPref)
  const label = t('display.duck.label')
  const help = useSettingTip(label, t('display.duck.hint'))
  return (
    <div className="setting">
      <span className="setting-label-row">
        <label className="choice">
          <input
            type="checkbox"
            checked={on}
            onChange={(e) => setOn(e.target.checked)}
            aria-describedby={help.lineId}
            data-testid="set-duck"
          />
          {label}
        </label>
        {help.button}
      </span>
      {help.line}
    </div>
  )
}
