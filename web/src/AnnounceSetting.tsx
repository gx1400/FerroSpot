// The display setting for announcing new calls (#313, announce.ts): one
// checkbox in its own fieldset of the display settings sheet. One static
// line; the rate limit is behind its (i) (#572).
import { useId } from 'react'
import { ANNOUNCE_INTERVAL_MS, announcePref } from './announce.ts'
import { t } from './i18n/index.ts'
import { usePref } from './prefs/store.ts'
import { describedBy, useSettingTip } from './settingTip.tsx'

export default function AnnounceSetting() {
  const [on, setOn] = usePref(announcePref)
  const hint = useId()
  const label = t('display.announce.label')
  const help = useSettingTip(label, t('display.announce.tip', { seconds: ANNOUNCE_INTERVAL_MS / 1000 }))
  return (
    <fieldset className="setting" data-testid="set-announce">
      <legend>{t('display.announce.legend')}</legend>
      <span className="setting-label-row">
        <label className="choice">
          <input
            type="checkbox"
            checked={on}
            onChange={(e) => setOn(e.target.checked)}
            aria-describedby={describedBy(hint, help.lineId)}
            data-testid="announce-calls"
          />
          {label}
        </label>
        {help.button}
      </span>
      <p className="detail" id={hint}>
        {t('display.announce.line')}
      </p>
      {help.line}
    </fieldset>
  )
}
