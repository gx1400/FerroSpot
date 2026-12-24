// The Now card's notice when MMDVM-Host ignores a D-Star header (#633 UI
// criteria, sections A–D and F): what the radio sent, what the hotspot needs.
import { useState } from 'react'
import type { DstarIgnored } from '../feed.ts'
import { t } from '../i18n/index.ts'
import { tRich } from '../i18n/rich.tsx'
import Icon from '../icons.tsx'
import ToneIcon from '../ToneIcon.tsx'
import { useClock } from '../prefs/display.ts'
import CallField, { CallValue } from '../dstar/CallField.tsx'
import { spelled } from '../dstar/callField.ts'
import { duplexFact, neededRpt1, noticeHeadline, noticeKey, type NoticeSnapshot } from './dstarNotice.ts'
import './dstarNotice.css'

/** The needs / RPT1 fact: the call field with Copy RPT1, or line 16's
 * words while the hotspot hasn't reported its module. Its 8th character is
 * the module letter, so a 7-character call reads `KD0ABCD + B` (#637 line 3). */
function Needed({ value }: { value: string | undefined }) {
  return value ? <CallField value={value} copy="RPT1" letter /> : <span className="detail">{t('dashboard.dstar.noModule')}</span>
}

/** The notice block. `onDismiss` hides it and moves focus (line 13). */
export default function DstarNotice({
  notice,
  snapshot,
  onDismiss,
}: {
  notice: DstarIgnored
  snapshot: NoticeSnapshot | undefined
  onDismiss: () => void
}) {
  const clock = useClock()
  const needs = neededRpt1(snapshot)
  const wrong = notice.kind === 'wrong_repeater'
  const duplex = duplexFact(snapshot?.radio)
  return (
    <div className="dstar-notice" data-tone="warn" data-testid="dstar-notice">
      <div className="dstar-notice-head">
        <ToneIcon tone="warn" />
        <p>
          <strong>
            {tRich('dashboard.dstar.ignored', {
              call: (
                <bdi translate="no" key="call">
                  {notice.call}
                </bdi>
              ),
            })}
          </strong>
          <span className="detail"> · {clock(notice.at)}</span>
          <br />
          {wrong ? t('dashboard.dstar.wrongRpt1') : t('dashboard.dstar.notRepeater')}
        </p>
      </div>
      <dl className="dstar-facts">
        {wrong ? (
          <>
            <div>
              <dt>{t('dashboard.dstar.sent')}</dt>
              <dd>
                {notice.rpt1 !== undefined && (
                  <>
                    <span className="dsf-row">
                      <CallValue value={notice.rpt1} />
                    </span>
                    <span className="detail call-spelled" translate="no">
                      {spelled(notice.rpt1)}
                    </span>
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt>{t('dashboard.dstar.needs')}</dt>
              <dd>
                <Needed value={needs} />
              </dd>
            </div>
          </>
        ) : (
          <>
            <div>
              <dt>{t('dashboard.dstar.rpt1')}</dt>
              <dd>
                <Needed value={needs} />
              </dd>
            </div>
            {duplex && (
              <div>
                <dt>{t('dashboard.dstar.duplex')}</dt>
                <dd>
                  <span translate="no">{duplex.value}</span>
                  <span className="detail call-spelled">{duplex.detail}</span>
                </dd>
              </div>
            )}
          </>
        )}
      </dl>
      {wrong && <p className="detail">{t('dashboard.dstar.rpt1Rule')}</p>}
      {/* Last in the tab order (line 21), drawn in the top corner. */}
      <button
        type="button"
        className="icon-button dstar-dismiss"
        aria-label={t('dashboard.dstar.dismiss')}
        onClick={onDismiss}
        data-testid="dstar-dismiss"
      >
        <Icon name="close" />
      </button>
    </div>
  )
}

/** Says lines 1 and 2 once when a notice appears or changes kind, call or
 * sent value; never for a time-only repeat (line 22). */
export function DstarAnnouncer({ notice }: { notice: DstarIgnored | undefined }) {
  const key = notice && noticeKey(notice)
  // The notice already there when the page opens is the baseline: silent.
  const [said, setSaid] = useState(key)
  const [message, setMessage] = useState('')
  if (key !== said) {
    setSaid(key)
    // Emptied when the notice goes, so the same notice coming back changes
    // the region again.
    setMessage(notice ? noticeHeadline(notice) : '')
  }
  return (
    <div className="visually-hidden" aria-live="polite" data-testid="dstar-announce">
      {message}
    </div>
  )
}
