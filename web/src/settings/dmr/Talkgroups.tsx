// Settings → Networks, on a BrandMeister DMR network: one radio group per
// slot the hotspot carries, *Radio only* / *Radio and web*, or a read-only
// *Custom rule* (#510, fs-ux's UI criteria 1-4 and 9). The words of a pending
// change in the review are in words.ts (`talkgroupRows`).
import { useId } from 'react'
import { t } from '../../i18n/index.ts'
import { useDisplayPrefs } from '../../prefs/display.ts'
import Toggletip from '../../Toggletip.tsx'
import { getIn } from '../model.ts'
import { pathText, type Path } from '../schema.ts'
import { setValue, type Editor } from '../store.ts'
import { isTable } from '../toml.ts'
import { carriedSlots, slotChoice, withSlotChoice, type SlotChoice } from './talkgroups.ts'

const CHOICES: {
  value: Exclude<SlotChoice, 'custom'>
  label: 'settings.networks.tgRadio' | 'settings.networks.tgWeb'
  hint: 'settings.networks.tgRadioHint' | 'settings.networks.tgWebHint'
  tip?: 'settings.networks.tgWebTip'
}[] = [
  { value: 'radio', label: 'settings.networks.tgRadio', hint: 'settings.networks.tgRadioHint' },
  // The TG 9 downlink (fs-ux's #510 addendum, lines 2-2d; decision 107).
  { value: 'web', label: 'settings.networks.tgWeb', hint: 'settings.networks.tgWebHint', tip: 'settings.networks.tgWebTip' },
]

/** `path` is the network's `tg_dyn_rewrite`; the groups write the whole
 * network entry, since *Radio and web* sets `pass_all_tg` too. */
export default function Talkgroups({ path, editor }: { path: Path; editor: Editor }) {
  const id = useId()
  const [{ help }] = useDisplayPrefs()
  const inline = help === 'detailed'
  const entryPath = path.slice(0, -1)
  const entry = getIn(editor.draft, entryPath)
  if (!isTable(entry)) return null
  const note = `${id}-note`
  return (
    <div className="cfg-field cfg-talkgroups" data-kind="talkgroups" data-path={pathText(path)}>
      {carriedSlots(editor.draft).map((slot) => {
        const choice = slotChoice(entry, slot)
        const custom = choice === 'custom'
        const name = `${id}-slot${slot}`
        const customHint = `${name}-custom`
        return (
          <fieldset key={slot} className="cfg-choices" data-slot={slot} aria-describedby={note}>
            <legend>{t('settings.networks.tgSlot', { n: slot })}</legend>
            {CHOICES.map((c) => (
              <div key={c.value} className="cfg-choice">
                <span className="cfg-label-row">
                  <label className="cfg-check">
                    <input
                      type="radio"
                      name={name}
                      value={c.value}
                      checked={choice === c.value}
                      disabled={custom}
                      aria-describedby={custom ? `${name}-${c.value} ${customHint}` : `${name}-${c.value}`}
                      onChange={() => setValue(entryPath, withSlotChoice(entry, slot, c.value))}
                    />
                    {t(c.label)}
                  </label>
                  {/* Outside the label, so pressing it never checks the radio. */}
                  {c.tip && !inline && <Toggletip label={t(c.label)} text={t(c.tip)} />}
                </span>
                <span className="detail cfg-help" id={`${name}-${c.value}`}>
                  {t(c.hint)}
                </span>
                {c.tip && inline && <span className="detail cfg-help">{t(c.tip)}</span>}
              </div>
            ))}
            {custom && (
              <div className="cfg-choice">
                <label className="cfg-check">
                  {/* Checked and focusable, so it is announced with its
                      hint; choosing it changes nothing. */}
                  <input type="radio" name={name} value="custom" checked readOnly aria-describedby={customHint} />
                  {t('settings.networks.tgCustom')}
                </label>
                <span className="detail cfg-help" id={customHint}>
                  {t('settings.networks.tgCustomHint')}
                </span>
              </div>
            )}
          </fieldset>
        )
      })}
      <p className="detail cfg-help" id={note}>
        {t('settings.networks.tgNote')}
      </p>
    </div>
  )
}
