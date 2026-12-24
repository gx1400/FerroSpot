import { useId, useRef, type ReactNode } from 'react'
import { useModal } from './dialog.ts'
import { t } from './i18n/index.ts'
import Icon from './icons.tsx'

/** A modal detail view: slides up from the bottom on phones, a side panel on
 * wider screens (CSS). Escape, the close button or the backdrop close it.
 * `onClose` must be stable (useCallback). */
export default function Sheet({
  title,
  onClose,
  children,
  testId,
}: {
  title: ReactNode
  onClose: () => void
  children: ReactNode
  testId?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const heading = useId()
  useModal(box, onClose)
  return (
    <div className="overlay" onClick={onClose} data-testid="sheet-backdrop">
      <div
        ref={box}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
        data-testid={testId}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-header">
          <h2 id={heading}>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('sheet.close')}>
            <Icon name="close" />
          </button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  )
}
