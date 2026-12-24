// The language picker in Display settings (docs/i18n.md, decision 75): this
// browser's choice, or Automatic (the browser's languages, when FerroSpot is
// well translated into one). Every catalogue in the build is listed in its
// own language with how much of it is translated, so translators can preview
// partial work.
import { useId } from 'react'
import { usePref } from '../prefs/store.ts'
import { useSettingTip } from '../settingTip.tsx'
import { t } from './index.ts'
import { tRich } from './rich.tsx'
import { AUTO_COVERAGE, LANGUAGES, languagePref, type LanguageChoice, type LanguageInfo } from './language.ts'
import { getLocale } from './locale.ts'
import { keepFocus } from './keepFocus.ts'

/** The id of `code`'s radio button: stable across remounts, so focus can
 * come back to it after the app draws again in the new language. */
const choiceId = (code: LanguageChoice) => `language-choice-${code}`

const percent = (coverage: number) =>
  new Intl.NumberFormat(getLocale(), { style: 'percent', maximumFractionDigits: 0 }).format(coverage / 100)

export default function LanguageSetting({ languages = LANGUAGES }: { languages?: readonly LanguageInfo[] }) {
  const [choice, setChoice] = usePref(languagePref)
  const name = useId()
  const legend = useId()
  const label = t('display.language.legend')
  const help = useSettingTip(label, t('display.language.hint', { threshold: percent(AUTO_COVERAGE) }))
  const pick = (code: LanguageChoice) => {
    // Picking remounts the app (LocaleRoot), this sheet included.
    keepFocus(choiceId(code))
    setChoice(code)
  }
  const options: [LanguageChoice, LanguageInfo | undefined][] = [
    ['auto', undefined],
    ...languages.map((l) => [l.code, l] as [string, LanguageInfo]),
  ]
  return (
    <fieldset
      className="setting"
      data-testid="set-language"
      aria-labelledby={help.button ? legend : undefined}
      aria-describedby={help.lineId}
    >
      <legend>
        {help.button ? (
          <span className="setting-label-row">
            <span id={legend}>{label}</span>
            {help.button}
          </span>
        ) : (
          label
        )}
      </legend>
      <div className="setting-choices">
        {options.map(([code, lang]) => (
          <label key={code} className="choice">
            <input
              type="radio"
              id={choiceId(code)}
              name={name}
              value={code}
              checked={choice === code}
              onChange={() => pick(code)}
              data-testid={`language-${code}`}
            />
            {lang ? (
              lang.code === 'en' ? (
                <span lang="en">{lang.name}</span>
              ) : (
                tRich('display.language.option', {
                  name: <span lang={lang.code}>{lang.name}</span>,
                  percent: percent(lang.coverage),
                })
              )
            ) : (
              t('display.language.auto')
            )}
          </label>
        ))}
      </div>
      {help.line}
    </fieldset>
  )
}
