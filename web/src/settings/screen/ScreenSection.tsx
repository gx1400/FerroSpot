// Settings → Screen (#348, docs/ux.md "Screen"): the generic fields of
// `[display]` in pages.ts, plus what they can't draw: the line for *No
// screen*, the host-preparation note for an OLED, and *Connected to* for a
// Nextion, two radio buttons instead of a text box holding `modem`. Which
// fields show follows the variant: the OLED's are left out of a Nextion's
// table and the other way round, so the generic Field draws nothing for
// them.
import { Fragment, useId } from 'react'
import Icon from '../../icons.tsx'
import { t } from '../../i18n/index.ts'
import { tRich } from '../../i18n/rich.tsx'
import { Field, SectionFrame, type SectionProps } from '../Fields.tsx'
import { getIn } from '../model.ts'
import { displayType, NEXTION_MODEM } from './display.ts'
import { setValue, type Editor } from '../store.ts'

/** Host preparation step 10 (I2C bus, the `i2c` group, `/dev/i2c-1`). */
export const HOST_PREP_I2C = 'https://github.com/gx1400/FerroSpot/blob/main/docs/host-prep.md#raspberry-pi-34-with-a-gpio-mmdvm-hat-phase-1'

const PORT = ['display', 'port']

/** What an OLED needs from the host, under *OLED model*. */
function I2cNote() {
  return (
    <p className="cfg-info" data-testid="screen-i2c-note">
      <Icon name="info" />
      <span>
        {tRich('settings.screen.i2cNote', {
          device: (
            <code className="mono" translate="no">
              /dev/i2c-1
            </code>
          ),
          link: (
            <a href={HOST_PREP_I2C} target="_blank" rel="noopener noreferrer">
              {t('settings.screen.i2cLink')}
              <span className="visually-hidden"> {t('lookup.newTab')}</span>
            </a>
          ),
        })}
      </span>
    </p>
  )
}

/** Where a Nextion is wired: the modem's header (`port = "modem"`) or a
 * serial device of its own, whose path the *Serial device* field holds.
 * One Tab stop, arrow keys between the two (native radios). */
function ConnectedTo({ editor }: { editor: Editor }) {
  const id = useId()
  const port = getIn(editor.draft, PORT)
  const saved = getIn(editor.saved, PORT)
  const own = typeof port === 'string' && port !== NEXTION_MODEM
  const savedOwn = typeof saved === 'string' && saved !== NEXTION_MODEM
  // Back to what was saved where it fits; a new own port starts empty.
  const pick = (toOwn: boolean) => setValue(PORT, toOwn ? (savedOwn ? saved : '') : savedOwn ? NEXTION_MODEM : saved)
  const name = (s: string) => <span translate="no">{s}</span>
  return (
    <div className="cfg-field" data-path="display.port.connection">
      <span className="cfg-label" id={`${id}-label`}>
        {t('settings.screen.connectedTo')}
      </span>
      <div className="cfg-radios" role="radiogroup" aria-labelledby={`${id}-label`}>
        <label className="cfg-check">
          <input type="radio" name={id} checked={!own} onChange={() => pick(false)} />
          <span>{tRich('settings.screen.toModem', { nextion: name('Nextion'), board: name('MMDVM_HS') })}</span>
        </label>
        <label className="cfg-check">
          <input type="radio" name={id} checked={own} onChange={() => pick(true)} />
          <span>{t('settings.screen.toOwnPort')}</span>
        </label>
      </div>
    </div>
  )
}

/** The Screen page's one section (`render` in pages.ts). */
export default function ScreenSection({ section, editor, errors }: SectionProps) {
  const type = displayType(editor.draft)
  return (
    <SectionFrame title={section.title} intro={section.intro}>
      {section.fields.map((f, i) => (
        // Two fields share `display.brightness` (OLED and Nextion): keyed by place.
        <Fragment key={i}>
          {f.path === 'display.port' && type === 'nextion' && <ConnectedTo editor={editor} />}
          <Field spec={f} path={f.path.split('.')} editor={editor} errors={errors} />
          {f.path === 'display.type' && type === 'none' && <p className="detail cfg-note">{t('settings.screen.noneHint')}</p>}
          {f.path === 'display.oled_type' && type === 'oled' && <I2cNote />}
        </Fragment>
      ))}
    </SectionFrame>
  )
}
