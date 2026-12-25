// Leaving Settings with unsaved changes (#337 part 2, docs/ux.md): a small
// modal that names the pages with changes and offers three ways on.
import { useId, useRef } from 'react'
import { useModal } from '../dialog.ts'
import { t } from '../i18n/index.ts'
import type { Editor } from './store.ts'
import { leaveText } from './words.ts'

/** `onStay` must be stable (useCallback): Escape and the backdrop call it. */
export default function LeaveDialog({
  editor: e,
  onStay,
  onLeave,
  onDiscard,
}: {
  editor: Editor
  onStay: () => void
  onLeave: () => void
  onDiscard: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const stay = useRef<HTMLButtonElement>(null)
  const title = useId()
  const body = useId()
  useModal(box, onStay, stay)
  return (
    <div className="overlay cfg-leave-overlay" onClick={onStay}>
      <div
        ref={box}
        className="cfg-leave"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={title}
        aria-describedby={body}
        data-testid="settings-leave"
        onClick={(ev) => ev.stopPropagation()}
      >
        <h2 id={title}>{t('settings.leave.title')}</h2>
        <p id={body}>{leaveText(e)}</p>
        <div className="cfg-leave-actions">
          <button ref={stay} type="button" className="button primary" onClick={onStay}>
            {t('settings.leave.stay')}
          </button>
          <button type="button" className="button" onClick={onLeave}>
            {t('settings.leave.keep')}
          </button>
          <button type="button" className="button" onClick={onDiscard}>
            {t('settings.leave.discard')}
          </button>
        </div>
      </div>
    </div>
  )
}
