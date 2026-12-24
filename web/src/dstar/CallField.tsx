// The visible-space call field (#637 lines 1–7), shared by the Now card's
// D-Star notice (#633) and Program your radio's D-Star section (#637).
import { useState } from 'react'
import { copyText } from '../about/copy.ts'
import { t } from '../i18n/index.ts'
import { spelled } from './callField.ts'
import './callField.css'

/** The value in mono cells, each space drawn as `·` by CSS over a real
 * space, so a hand copy gets spaces (line 5). Hidden from screen readers,
 * which read the spelled line under it instead (line 4). */
export function CallValue({ value }: { value: string }) {
  return (
    <bdi dir="ltr" translate="no" className="call-field" aria-hidden="true" data-testid="call-field">
      {[...value].map((c, i) =>
        c === ' ' ? (
          <span key={i} className="call-space">
            {' '}
          </span>
        ) : (
          <span key={i}>{c}</span>
        ),
      )}
    </bdi>
  )
}

/** Copy `value` with real spaces (line 6). `field` names it for the
 * accessible name: visible "Copy", hidden " RPT1". */
export function CopyField({ value, field }: { value: string; field: string }) {
  const [said, setSaid] = useState('')
  const copy = async () => {
    setSaid('')
    setSaid((await copyText(value)) ? t('dstar.copied') : t('dstar.copyFailed'))
  }
  return (
    <>
      <button type="button" className="button call-copy" onClick={() => void copy()}>
        {t('dstar.copy')}{' '}
        <span className="visually-hidden" translate="no">
          {field}
        </span>
      </button>
      <span role="status" className="detail call-copied">
        {said}
      </span>
    </>
  )
}

/** One fact: the value (with Copy when `copy` names the field) and the
 * spelled line under it. Goes in a `dd`. Set `letter` where the 8th
 * character is known to be the letter (RPT1, RPT2, a UR command), not on a
 * value shown as received (see `spelled`). */
export default function CallField({ value, copy, letter }: { value: string; copy?: string; letter?: boolean }) {
  return (
    <>
      <span className="dsf-row">
        <CallValue value={value} />
        {copy && <CopyField value={value} field={copy} />}
      </span>
      <span className="detail call-spelled" translate="no">
        {spelled(value, { letter })}
      </span>
    </>
  )
}
