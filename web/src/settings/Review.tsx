// Saving settings (docs/ux.md "Saving settings"): edits collect into a
// sticky bar ("3 changes · DMR and YSF go off the air"); *Review and apply*
// opens the diff by page (secrets masked), the modes that go off the air
// and the services that restart, then applies, now or once the call on air
// has ended (#179). A wait goes on with the sheet closed (#337): the bar
// then says so, with *Stop waiting* and *Apply now instead*. *Discard
// changes* leaves *Undo* in the bar.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useDeviceClass } from '../deviceClass.ts'
import { t } from '../i18n/index.ts'
import Link from '../Link.tsx'
import ProblemText from '../ProblemText.tsx'
import Sheet from '../Sheet.tsx'
import ToneIcon from '../ToneIcon.tsx'
import { tRich } from '../i18n/rich.tsx'
import type { Change, Preview } from './api.ts'
import { PAGE_WORDS } from './pages.ts'
import { applyEditor, cancelApply, discard, isDirty, undoDiscard, type Editor } from './store.ts'
import type { Doc } from './toml.ts'
import {
  applyText,
  canApply,
  changesByPage,
  changeText,
  fieldAt,
  list,
  loginRows,
  ownLines,
  restartText,
  settingName,
  summary,
  talkgroupRows,
  type OwnLine,
} from './words.ts'

/** A box of entries of your own in the review (#740, UI criterion 14): the
 * lines the apply adds and those it takes away, each said in words. */
function OwnChange({ name, lines, more }: { name: string; lines: OwnLine[]; more: number }) {
  return (
    <li>
      <span className="cfg-change-name">{name}</span>
      {lines.length === 0 ? (
        <span>{t('settings.review.ownSame')}</span>
      ) : (
        <ul className="cfg-own-lines">
          {lines.map((l, i) => (
            <li key={i}>
              {tRich(l.kind === 'added' ? 'settings.review.ownAdded' : 'settings.review.ownRemoved', {
                line: (
                  <code translate="no" dir="ltr">
                    {l.text}
                  </code>
                ),
              })}
            </li>
          ))}
          {more > 0 && <li>{t('settings.hostfiles.ownMore', { n: more })}</li>}
        </ul>
      )}
    </li>
  )
}

/** The changes under the page that shows each, with a link to edit there:
 * a heading and plain rows per page. */
function Changes({ preview, saved, draft, onEdit }: { preview: Preview; saved: Doc; draft: Doc; onEdit?: () => void }) {
  const rows = (c: Change) =>
    (talkgroupRows(c, saved, draft) ?? loginRows(c, saved, draft) ?? [{ name: settingName(c.path, draft), value: changeText(c, fieldAt(c.path, draft)) }]).map((row) => (
      <li key={`${c.path} ${row.name}`}>
        <span className="cfg-change-name">{row.name}</span>
        <span className="cfg-change-value" translate="no">
          {row.value}
        </span>
      </li>
    ))
  return (
    <>
      {changesByPage(preview.changes).map(({ page, changes }) => {
        const title = page ? t(PAGE_WORDS[page]!.title) : t('settings.review.otherPage')
        return (
          <section key={page ?? ''} className="cfg-change-group">
            <h4>
              {title}
              {page && (
                <Link to={`/settings/${page}`} className="cfg-link" aria-label={t('settings.review.editPage', { page: title })} onClick={onEdit}>
                  {t('settings.review.edit')}
                </Link>
              )}
            </h4>
            <ul className="cfg-changes">
              {changes.flatMap((c) => {
                const own = ownLines(c, saved, draft)
                return own ? [<OwnChange key={c.path} {...own} />] : rows(c)
              })}
            </ul>
          </section>
        )
      })}
      {preview.more > 0 && <p className="detail">{t('settings.review.more', { count: preview.more })}</p>}
    </>
  )
}

/** The sheet: the diff, the restarts, the call on air, and the apply. */
function ReviewSheet({ editor, onClose, onEdit }: { editor: Editor; onClose: () => void; onEdit: () => void }) {
  return (
    <Sheet title={t('settings.review.title')} onClose={onClose} testId="config-review">
      <ReviewBody editor={editor} onClose={onClose} onEdit={onEdit} />
    </Sheet>
  )
}

/** The diff, the restarts, the call on air, the apply and its result: the
 * review sheet's content, and the setup's last step (#127). `onClose` is
 * the *Done* button's, once there is nothing left to apply; `onEdit` runs
 * as an *Edit* link is followed. `afterApply` sits before *Done* once the
 * apply has succeeded (the setup's *Program your radio*, #439). */
export function ReviewBody({
  editor,
  onClose,
  onEdit,
  afterApply,
}: {
  editor: Editor
  onClose: () => void
  onEdit?: () => void
  afterApply?: React.ReactNode
}) {
  const p = editor.preview
  const a = editor.apply
  const busy = p?.busy ?? []
  const working = a.state === 'applying' || a.state === 'waiting'
  const done = a.state === 'done'
  return (
    <>
      {p && !done && (
        <>
          <h3>{t('settings.review.changesTitle')}</h3>
          <Changes preview={p} saved={editor.saved} draft={editor.draft} onEdit={onEdit} />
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
        <ProblemText text={applyText(a) ?? ''} />
      </p>
      {a.state === 'waiting' && <p className="detail">{t('settings.apply.waitingClose')}</p>}
      <div className="cfg-actions cfg-review-actions">
        {done || !p ? (
          <>
            {done && afterApply}
            <button type="button" className="button primary" onClick={onClose}>
              {t('settings.review.close')}
            </button>
          </>
        ) : working ? (
          a.state === 'waiting' && (
            <>
              <button type="button" className="button cfg-danger" onClick={() => void applyEditor('now')}>
                {t('settings.apply.nowInstead')}
              </button>
              <button type="button" className="button" onClick={cancelApply}>
                {t('settings.apply.stopWaiting')}
              </button>
            </>
          )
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
    </>
  )
}

/**
 * The most of the window's height the bar may cover while it sticks. A
 * taller bar (very large text on a phone: the summary wraps to many lines and
 * the buttons stack) would leave no room to see the field being edited, so it
 * stays at the foot of the page instead (#349).
 */
const STICKY_MAX = 0.4

/**
 * Keeps `--cfg-bar-h` on the settings page at the bar's real height, which
 * grows when the buttons stack (a narrow screen, larger text). settings.css
 * uses it for the page's bottom room and its controls' scroll margin, so a
 * field that takes focus scrolls clear of the bar (WCAG 2.4.11, #349). A bar
 * over STICKY_MAX of the window is marked `data-unstuck` and takes no room.
 */
function useBarHeight(bar: HTMLElement | null) {
  useLayoutEffect(() => {
    const page = bar?.closest<HTMLElement>('.cfg')
    if (!bar || !page) return
    const measure = () => {
      const height = Math.ceil(bar.getBoundingClientRect().height)
      const tall = height > window.innerHeight * STICKY_MAX
      bar.toggleAttribute('data-unstuck', tall)
      page.style.setProperty('--cfg-bar-h', tall ? '0px' : `${height}px`)
    }
    measure()
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined
    sizes?.observe(bar)
    window.addEventListener('resize', measure)
    return () => {
      sizes?.disconnect()
      window.removeEventListener('resize', measure)
      page.style.removeProperty('--cfg-bar-h')
    }
  }, [bar])
}

/** The sticky *Review changes* bar, and the sheet it opens. */
export default function ReviewBar({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false)
  const [bar, setBar] = useState<HTMLDivElement | null>(null)
  useBarHeight(bar)
  // Closing the sheet leaves a wait for the call to end running (#337).
  const close = useCallback(() => setOpen(false), [])
  // Once the sheet has gone (and given focus back to its opener): after
  // *Edit*, focus goes to the page's heading. When the opener has gone too
  // (the bar is waiting, or done), to the bar's line, so the keyboard isn't
  // left on a button it didn't choose: Tab from there reaches the bar's own.
  const toHeading = useRef(false)
  const wasOpen = useRef(false)
  const text = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open) wasOpen.current = true
    if (open || !wasOpen.current) return
    wasOpen.current = false
    if (toHeading.current) document.getElementById('page-title')?.focus()
    else if (!document.activeElement || document.activeElement === document.body) text.current?.focus()
    toHeading.current = false
  })
  // *Discard changes* hands focus to *Undo*, and *Undo* hands it back.
  const focusNext = useRef<'undo' | 'discard' | undefined>(undefined)
  const undo = useRef<HTMLButtonElement>(null)
  const discardButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const next = focusNext.current
    focusNext.current = undefined
    if (next) (next === 'undo' ? undo : discardButton).current?.focus()
  })
  const edit = useCallback(() => {
    toHeading.current = true
    setOpen(false)
  }, [])
  const wide = useDeviceClass() !== 'phone'
  const dirty = isDirty(editor)
  const a = editor.apply
  const working = a.state === 'applying' || a.state === 'waiting'
  const status = applyText(a)
  const discarded = dirty || working ? undefined : editor.discarded
  if (!dirty && !open && !status && !discarded) return null
  // The sheet is the bar's sibling, not its child: the sticky bar is a
  // stacking context (z-index 5), and inside it the sheet's overlay would
  // sit under the sticky status bar (z-index 20, decision 76), which then
  // covers the sheet's header and its Close button.
  return (
    <>
      <div className="cfg-bar" data-testid="config-bar" data-state={discarded ? 'discarded' : a.state} ref={setBar}>
        {/* The sheet has its own status line while it is open. */}
        <div className="cfg-bar-text" role={open ? undefined : 'status'} tabIndex={-1} ref={text}>
          {/* The apply's progress or its result, then what the draft holds
              now. Behind the open sheet, which says the first itself, only
              the second. */}
          {discarded ? (
            <p>{t('settings.review.discarded', { count: discarded.count })}</p>
          ) : (
            status &&
            (!open || !dirty) && (
              <p className="cfg-bar-result" data-state={a.state}>
                <ProblemText text={status} />
              </p>
            )
          )}
          {dirty && (open || !working) && <p>{summary(editor, wide)}</p>}
        </div>
        {a.state === 'waiting' ? (
          // Its own element (the key): otherwise *Review and apply*, the
          // sheet's opener, would turn into *Apply now instead* and get the
          // focus back when the sheet closes.
          <div className="cfg-actions" key="waiting">
            <button type="button" className="button" onClick={cancelApply}>
              {t('settings.apply.stopWaiting')}
            </button>
            <button type="button" className="button cfg-danger" onClick={() => void applyEditor('now')}>
              {t('settings.apply.nowInstead')}
            </button>
          </div>
        ) : discarded ? (
          <div className="cfg-actions" key="discarded">
            <button
              type="button"
              className="button"
              ref={undo}
              onClick={() => {
                focusNext.current = 'discard'
                undoDiscard()
              }}
            >
              {t('settings.review.undoDiscard')}
            </button>
          </div>
        ) : (
          dirty &&
          !working && (
            <div className="cfg-actions">
              <button
                type="button"
                className="button ghost"
                ref={discardButton}
                onClick={() => {
                  focusNext.current = 'undo'
                  discard()
                }}
              >
                {t('settings.review.discard')}
              </button>
              <button type="button" className="button primary" disabled={!canApply(editor)} onClick={() => setOpen(true)}>
                {t('settings.review.open')}
              </button>
            </div>
          )
        )}
      </div>
      {open && <ReviewSheet editor={editor} onClose={close} onEdit={edit} />}
    </>
  )
}
