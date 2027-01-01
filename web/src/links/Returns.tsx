// Where a link returns, and *Keep after restart* (#610, docs/ux.md → Link
// control): one quiet line under a mode's current link, shown only when a
// restart or a quiet spell lands somewhere else, and a button that makes
// the link of the moment the mode's default link. The question is inline
// (as *A call is on air*), the save goes through the hotspot's validated
// config apply (`{"action": "keep"}`), and what it restarts comes from the
// hotspot's own preview. One component for every place the link control
// renders; only for someone signed in.
import { useEffect, useId, useRef, useState } from 'react'
import ActionButton from '../ActionButton.tsx'
import { t, type MessageKey } from '../i18n/index.ts'
import Link from '../Link.tsx'
import ProblemText from '../ProblemText.tsx'
import ToneIcon from '../ToneIcon.tsx'
import { postKeep, type Returns as ReturnsFacts } from './api.ts'
import { restartNames, returnsLine, sameLink } from './returns.ts'
import { refreshLinks } from './store.ts'

const HOST_FILES = '/settings/hostfiles'

type Step = 'ask' | 'save'
type Focus = 'ask' | 'save' | 'status' | 'button'
type Phase =
  | { kind: 'idle' }
  | { kind: 'asking' }
  | { kind: 'confirm' | 'saving'; restarts: string[] }
  | { kind: 'done'; target: string }
  | { kind: 'failed'; text: string; step: Step; restarts: string[] }

interface Props {
  mode: string
  /** The provider's `returns`; absent for a mode without any. */
  returns?: ReturnsFacts
  /** What is linked now, as the current-link line writes it. */
  linked?: string
  /** Whether the provider takes `keep`. */
  canKeep: boolean
  /** A link request is under way: nothing is kept meanwhile. */
  busy: boolean
  /** Told while the save runs, so the link buttons wait too. */
  onSaving: (saving: boolean) => void
}

const say = t as (key: MessageKey, params: object) => string

export default function Returns({ mode, returns, linked, canKeep, busy, onSaving }: Props) {
  // Where focus goes travels with the phase it belongs to, so a quick
  // second change can't take it from an element that isn't there yet.
  const [state, setState] = useState<{ phase: Phase; focus?: Focus }>({ phase: { kind: 'idle' } })
  const { phase } = state
  const setPhase = (next: Phase) => setState({ phase: next })
  const id = useId()
  const ask = useRef<HTMLParagraphElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  // Linked somewhere else since: the result is about another link.
  if ((phase.kind === 'done' && linked && !sameLink(linked, phase.target)) || (phase.kind === 'confirm' && !linked)) {
    setPhase({ kind: 'idle' })
  }
  useEffect(() => {
    if (state.focus === 'ask') ask.current?.focus()
    else if (state.focus === 'save') saveButton.current?.focus()
    else if (state.focus === 'status') status.current?.focus()
    else if (state.focus === 'button') button.current?.focus()
  }, [state])

  const line = phase.kind === 'done' ? undefined : returnsLine(returns, linked)
  if (!line && phase.kind === 'idle') return null
  const target = linked ?? ''
  const go = (next: Phase, focus?: Focus) => setState({ phase: next, focus })
  const fail = (text: string, step: Step, restarts: string[]) => go({ kind: 'failed', text, step, restarts }, 'status')
  const open = async () => {
    // From *Keep after restart*, or *Try again*, which is gone by now.
    go({ kind: 'asking' }, 'button')
    const r = await postKeep(mode, target, true)
    if (r.ok) go({ kind: 'confirm', restarts: r.restarts }, 'ask')
    else fail(r.message, 'ask', [])
  }
  const save = async (restarts: string[]) => {
    go({ kind: 'saving', restarts }, 'save')
    onSaving(true)
    const r = await postKeep(mode, target, false)
    onSaving(false)
    if (!r.ok) return fail(r.message, 'save', restarts)
    void refreshLinks()
    go({ kind: 'done', target }, 'status')
  }
  const cancel = () => go({ kind: 'idle' }, 'button')
  const asked = phase.kind === 'confirm' || phase.kind === 'saving'
  const saving = phase.kind === 'saving'

  return (
    <div className="link-returns" data-testid={`link-returns-${mode}`}>
      {asked ? (
        <div
          className="link-keep"
          role="group"
          aria-labelledby={`${id}-title`}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !saving) cancel()
          }}
        >
          <p id={`${id}-title`} className="link-keep-title" ref={ask} tabIndex={-1}>
            {t('links.keep.title', { target })}
          </p>
          <p>{returns?.startup ? t('links.keep.change', { old: returns.startup, target }) : t('links.keep.changeNone', { target })}</p>
          {phase.restarts.length > 0 && (
            <p>{t('links.keep.restartNote', { gateway: restartNames(phase.restarts), count: phase.restarts.length })}</p>
          )}
          <div className="link-actions">
            <ActionButton type="button" className="button primary" ref={saveButton} busy={saving} onClick={() => void save(phase.restarts)}>
              {t('links.keep.button')}
            </ActionButton>
            <ActionButton type="button" className="button" busy={saving} onClick={cancel}>
              {t('links.keep.cancel')}
            </ActionButton>
          </div>
        </div>
      ) : (
        line && (
          <div className="link-returns-row">
            <p id={`${id}-line`} className="link-returns-line" data-tone={line.missing ? 'warn' : undefined} data-testid={`link-returns-line-${mode}`}>
              {line.missing && <ToneIcon tone="warn" />}
              <span>{say(line.key, { target: line.target, minutes: line.minutes })}</span>
              {line.missing && <Link to={HOST_FILES}>{t('links.returns.openHostFiles')}</Link>}
            </p>
            {line.keep && canKeep && phase.kind !== 'failed' && (
              <ActionButton
                type="button"
                className="button"
                ref={button}
                aria-describedby={`${id}-line`}
                busy={busy || phase.kind === 'asking'}
                onClick={() => void open()}
              >
                {t('links.keep.button')}
              </ActionButton>
            )}
          </div>
        )
      )}
      {/* Always in the page while the control is, so a change is announced. */}
      <p className="link-keep-status" role="status" ref={status} tabIndex={-1} data-phase={phase.kind} data-testid={`link-keep-status-${mode}`}>
        {saving && t('links.keep.saving', { target })}
        {phase.kind === 'done' && t('links.keep.done', { target: phase.target })}
        {phase.kind === 'failed' && <ProblemText text={phase.text} />}
      </p>
      {phase.kind === 'failed' && (
        <div className="link-actions">
          <button type="button" className="button" onClick={() => void (phase.step === 'ask' ? open() : save(phase.restarts))}>
            {t('links.keep.tryAgain')}
          </button>
        </div>
      )}
    </div>
  )
}
