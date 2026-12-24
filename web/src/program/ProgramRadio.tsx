// The *Program your radio* sheet (#439): its own chunk, loaded when it opens
// (ProgramRadioButton.tsx), so the dashboard's first paint doesn't carry it.
import { useId, useState } from 'react'
import { copyText } from '../about/copy.ts'
import { feedSlice, useFeedSlice } from '../connection.ts'
import { radioName, useCurrentRadio } from '../currentRadio.ts'
import { t } from '../i18n/index.ts'
import { useLinks } from '../links/store.ts'
import Sheet from '../Sheet.tsx'
import ToneIcon from '../ToneIcon.tsx'
import { linksGap, PROGRAM_FIELDS, programSections, programText, type ProgramSection } from './program.ts'

const SLICE = feedSlice(...PROGRAM_FIELDS, 'host')

function Section({ section }: { section: ProgramSection }) {
  const heading = useId()
  return (
    <section aria-labelledby={heading} data-testid={`program-${section.id}`}>
      <h3 id={heading}>{section.title}</h3>
      {section.facts.length > 0 && (
        <dl className="facts">
          {section.facts.map((f) => (
            <div key={f.id} className="fact" data-fact={f.id} data-wide={f.wide || undefined}>
              <dt>{f.label}</dt>
              <dd data-testid={`program-fact-${f.id}`}>
                <bdi className={f.mono ? 'mono' : undefined} translate={f.mono ? 'no' : undefined}>
                  {f.value}
                </bdi>
                {f.detail && <bdi className="detail">{f.detail}</bdi>}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {section.notice && (
        <p className="detail" data-testid={`program-notice-${section.id}`}>
          {section.notice.warn && <ToneIcon tone="warn" />}
          {section.notice.warn && ' '}
          {section.notice.text}
        </p>
      )}
      {section.hints?.map((h) => (
        <p key={h} className="detail" data-testid={`program-hint-${section.id}`}>
          {h}
        </p>
      ))}
      {section.note && <p className="detail">{section.note}</p>}
    </section>
  )
}

/** *Copy as text*, with a polite word on how it went (the About page's way). */
function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <>
      <button
        type="button"
        className="button"
        onClick={() => void copyText(text).then((ok) => setState(ok ? 'copied' : 'failed'))}
        data-testid="program-copy"
      >
        {t('program.copy')}
      </button>
      <span role="status" className="detail">
        {state === 'copied' && t('program.copied')}
        {state === 'failed' && t('program.copyFailed')}
      </span>
    </>
  )
}

/** Everything a radio needs for this hotspot. `onClose` must be stable. */
export default function ProgramRadio({ onClose }: { onClose: () => void }) {
  const feed = useFeedSlice(SLICE)
  const links = useLinks()
  const sections = programSections(feed.snapshot, links.providers, linksGap(links))
  const hotspot = radioName(useCurrentRadio(), feed.snapshot?.host)
  return (
    <Sheet title={t('program.title')} onClose={onClose} testId="program-sheet">
      {sections.length === 0 ? (
        <p className="empty">{t('program.empty')}</p>
      ) : (
        <>
          {sections.map((s) => (
            <Section key={s.id} section={s} />
          ))}
          <div className="sheet-actions program-actions">
            <CopyButton text={programText(sections, hotspot)} />
          </div>
        </>
      )}
    </Sheet>
  )
}
