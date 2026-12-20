// Saving settings (docs/ux.md "Saving settings"): edits collect into a
// sticky bar ("3 changes · DMR and YSF off the air for a few seconds");
// *Review and apply* opens the diff by page (secrets masked), what restarts
// and the modes it cuts, then applies, now or once the call on air has
// ended (#179). A wait goes on with the sheet closed: the bar then says so
// and offers *Apply now instead* and *Stop waiting*.
import { useCallback } from 'react'
import { t } from '../i18n/index.ts'
import Link from '../Link.tsx'
import Sheet from '../Sheet.tsx'
import ToneIcon from '../ToneIcon.tsx'
import type { Change, Preview } from './api.ts'
import { PAGE_WORDS } from './pages.ts'
import { applyEditor, cancelApply, discard, isDirty, type Editor } from './store.ts'
import type { Doc } from './toml.ts'
import { applyText, canApply, changeText, list, pageOf, restartText, settingName, summary } from './words.ts'

/** The changes, grouped by the page that shows them, each group with a
 * link to its page. */
function Changes({ preview, draft, onOpenPage }: { preview: Preview; draft: Doc; onOpenPage: () => void }) {
  const groups = new Map<string | undefined, Change[]>()
  for (const c of preview.changes) {
    const page = pageOf(c.path)?.page
    groups.set(page, [...(groups.get(page) ?? []), c])
  }
  return (
    <>
      {[...groups].map(([page, changes]) => {
        const words = page ? PAGE_WORDS[page] : undefined
        const title = words ? t(words.title) : t('settings.review.otherPage')
        return (
          <div key={page ?? ''} className="cfg-change-group">
            <h4>
              <span>{title}</span>{' '}
              {page && (
                <Link to={`/settings/${page}`} className="cfg-link" onClick={onOpenPage}>
                  {t('settings.review.edit')} <span className="visually-hidden">{title}</span>
                </Link>
              )}
            </h4>
            <ul className="cfg-changes">
              {changes.map((c) => (
                <li key={c.path}>
                  <span className="cfg-change-name">{settingName(c.path, draft)}</span>
                  <span className="cfg-change-value" translate="no">
                    {changeText(c)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
      {preview.more > 0 && <p className="detail">{t('settings.review.more', { count: preview.more })}</p>}
    </>
  )
}

/** *Apply now instead* and *Stop waiting*, in the sheet and in the bar. */
function WaitActions() {
  return (
    <>
      <button type="button" className="button cfg-danger" onClick={() => void applyEditor('now')}>
        {t('settings.apply.nowInstead')}
      </button>
      <button type="button" className="button" onClick={cancelApply}>
        {t('settings.apply.stopWaiting')}
      </button>
    </>
  )
}

/** The sheet: the diff, the restarts, the call on air, and the apply. */
function ReviewSheet({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const p = editor.preview
  const a = editor.apply
  const busy = p?.busy ?? []
  const working = a.state === 'applying' || a.state === 'waiting'
  const done = a.state === 'done'
  return (
    <Sheet title={t('settings.review.title')} onClose={onClose} testId="config-review">
      {p && !done && (
        <>
          <h3>{t('settings.review.changesTitle')}</h3>
          <Changes preview={p} draft={editor.draft} onOpenPage={onClose} />
          <h3>{t('settings.review.restartsTitle')}</h3>
          <p>{restartText(p.restarts, editor.saved)}</p>
          {busy.length > 0 && !working && (
            <p className="cfg-warn">
              <ToneIcon tone="warn" />
              <span>{t('settings.review.busy', { modes: list(busy) })}</span>
            </p>
          )}
        </>
      )}
      <p className="cfg-apply-status" role="status" data-state={a.state}>
        {applyText(a)}
      </p>
      {a.state === 'waiting' && <p className="detail">{t('settings.apply.waitingClose')}</p>}
      <div className="cfg-actions">
        {done || !p ? (
          <button type="button" className="button primary" onClick={onClose}>
            {t('settings.review.close')}
          </button>
        ) : working ? (
          a.state === 'waiting' && <WaitActions />
        ) : busy.length > 0 ? (
          <>
            <button type="button" className="button primary" onClick={() => void applyEditor('idle')}>
              {t('settings.apply.whenIdle')}
            </button>
            <button type="button" className="button cfg-danger" onClick={() => void applyEditor('now')}>
              {t('settings.apply.nowInterrupt')}
            </button>
          </>
        ) : (
          <button type="button" className="button primary" onClick={() => void applyEditor('now')}>
            {t('settings.apply.apply')}
          </button>
        )}
      </div>
    </Sheet>
  )
}

/** The sticky *Review changes* bar, and the sheet it opens. Whether the
 * sheet is open is the page's (the leave guard opens it too); `setOpen`
 * must be stable. */
export default function ReviewBar({ editor, open, setOpen }: { editor: Editor; open: boolean; setOpen: (open: boolean) => void }) {
  const close = useCallback(() => setOpen(false), [setOpen])
  const dirty = isDirty(editor)
  const status = applyText(editor.apply)
  const state = editor.apply.state
  const working = state === 'waiting' || state === 'applying'
  if (!dirty && !open && !status) return null
  return (
    <div className="cfg-bar" data-testid="config-bar" data-state={state}>
      {/* The sheet has its own status line while it is open. */}
      <p className="cfg-bar-text" role={open ? undefined : 'status'}>
        {working || !dirty ? status : summary(editor)}
      </p>
      {state === 'waiting' ? (
        <div className="cfg-actions">
          <WaitActions />
        </div>
      ) : (
        dirty &&
        !working && (
          <div className="cfg-actions">
            <button type="button" className="button ghost" onClick={discard}>
              {t('settings.review.discard')}
            </button>
            <button type="button" className="button primary" disabled={!canApply(editor)} onClick={() => setOpen(true)}>
              {t('settings.review.open')}
            </button>
          </div>
        )
      )}
      {open && <ReviewSheet editor={editor} onClose={close} />}
    </div>
  )
}
