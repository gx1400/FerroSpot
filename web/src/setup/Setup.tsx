// First-run setup (#127, docs/ux.md "First-run setup"): four steps over the
// settings editor's one draft (settings/store.ts), then one apply through
// the hotspot's validate-then-apply, never a partial config. The progress
// is saved on the hotspot (progress.ts), passwords aside (decision 96).
// Radio-scoped (decision 32): it asks `configBase(useCurrentRadio())`.
// Loaded on its own chunk when first opened (App.tsx).
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ConfigDiagnostic } from '../api.ts'
import { feedSlice, useFeedSlice } from '../connection.ts'
import { useCurrentRadio } from '../currentRadio.ts'
import { t } from '../i18n/index.ts'
import Link from '../Link.tsx'
import { navigate, replace } from '../location.ts'
import ProblemText from '../ProblemText.tsx'
import ProgramRadioButton from '../program/ProgramRadioButton.tsx'
import { useStore } from '../store.ts'
import ToneIcon from '../ToneIcon.tsx'
import { configBase } from '../settings/api.ts'
import { List, Section } from '../settings/Fields.tsx'
import { HeadingLevel, RevealMistakes } from '../settings/headingLevel.ts'
import { byPath, diagnosticText } from '../settings/model.ts'
import { ReviewBody } from '../settings/Review.tsx'
import { check, editor, isDirty, loadEditor, type Editor } from '../settings/store.ts'
import { canApply, settingName, summary } from '../settings/words.ts'
import { forget, resume, saveNow, saveSoon } from './progress.ts'
import { SETUP_PATH } from './redirect.ts'
import { STEPS, stepErrors, stepIndex, stepOf, type SetupStep, type StepId } from './steps.ts'
import '../settings/settings.css'
import './setup.css'

/** The mistakes `errors`, each with the step that shows it (a button that
 * opens the step) or, for a setting no step shows, a link to Settings. */
function Mistakes({
  errors,
  draft,
  here,
  onOpen,
}: {
  errors: readonly ConfigDiagnostic[]
  draft: Editor['draft']
  /** The step showing the list: its own mistakes need no way there. */
  here?: StepId
  onOpen?: (s: StepId) => void
}) {
  return (
    <ul className="setup-mistakes">
      {errors.map((d, i) => {
        const step = d.path ? stepOf(d.path, draft) : undefined
        const where = step && STEPS[stepIndex(step)]!
        return (
          <li key={i}>
            <ToneIcon tone="error" />
            <span>
              {d.path ? t('settings.elsewhere.item', { setting: settingName(d.path, draft), problem: diagnosticText(d) }) : diagnosticText(d)}{' '}
              {where && where.id === here ? null : where ? (
                <button type="button" className="cfg-link" onClick={() => onOpen?.(where.id)}>
                  {t('setup.fixOn', { step: t(where.title) })}
                </button>
              ) : (
                <Link to="/settings">{t('setup.fixInSettings')}</Link>
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** One step's settings, with its mistakes listed first when the user was
 * sent back to fix them. */
function StepForm({ step, e, flagged, restored }: { step: SetupStep; e: Editor; flagged: boolean; restored: boolean }) {
  const errors = useMemo(() => byPath(e.errors), [e.errors])
  const own = stepErrors(step, e.errors, e.draft)
  const spec = step.spec!
  return (
    <HeadingLevel.Provider value={3}>
      <RevealMistakes.Provider value={flagged}>
        <form className="cfg-form" onSubmit={(ev) => ev.preventDefault()} noValidate>
          {flagged && own.length > 0 && (
            <div className="setup-flagged" role="alert">
              <p>{t('setup.stepMistakes', { count: own.length })}</p>
              <Mistakes errors={own} draft={e.draft} here={step.id} />
            </div>
          )}
          {step.secrets && <p className="detail cfg-note">{t(restored ? 'setup.secretAgain' : 'setup.secretNote')}</p>}
          {spec.sections.map((s, i) =>
            'list' in s ? (
              <List key={i} list={s.list} editor={e} errors={errors} />
            ) : (
              <Section key={i} section={s} editor={e} errors={errors} />
            ),
          )}
        </form>
      </RevealMistakes.Provider>
    </HeadingLevel.Provider>
  )
}

const RADIO = feedSlice('radio')

/** The end of setup's *Program your radio* (#439, UI criteria line 27): the
 * Radio card's button, once the hotspot has reported its frequencies. */
function ProgramAtEnd() {
  const { snapshot } = useFeedSlice(RADIO)
  return snapshot?.radio ? <ProgramRadioButton /> : null
}

/** The last step: what changes, what restarts, then the apply. A refused
 * apply (`error` with mistakes) shows the mistakes, not *Apply* again. */
function Review({ e, onOpen }: { e: Editor; onOpen: (s: StepId) => void }) {
  const working = e.apply.state !== 'idle' && e.apply.state !== 'error'
  if (working || canApply(e))
    return <ReviewBody editor={e} onClose={() => navigate('/')} afterApply={<ProgramAtEnd />} />
  const p = e.preview
  const nothing = e.errors.length === 0 && !e.checking && (!isDirty(e) || (p !== undefined && p.changes.length + p.more === 0))
  return (
    <>
      <p role="status">{nothing ? t('setup.nothingToApply') : summary(e)}</p>
      {e.errors.length > 0 && <Mistakes errors={e.errors} draft={e.draft} onOpen={onOpen} />}
      {nothing && (
        <p>
          <Link to="/">{t('setup.toDashboard')}</Link>
        </p>
      )}
    </>
  )
}

export default function Setup() {
  const radio = useCurrentRadio()
  const base = configBase(radio)
  const e = useStore(editor, (s) => s)
  const [step, setStep] = useState<StepId>()
  const [flagged, setFlagged] = useState<StepId>()
  const [saveError, setSaveError] = useState<string>()
  // Whether the user has moved between steps: the step's heading then
  // takes the focus (on the first load, App.tsx focuses the page's).
  const [moved, setMoved] = useState(false)
  const [handled, setHandled] = useState<Editor['apply']>()
  // Carried on from the saved progress, which keeps no typed password.
  const [restored, setRestored] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)

  // Load the settings, then carry on from the saved progress, or, from
  // System's *Run setup again* (`?again`), start over from the settings in
  // use, read again, so changes not applied are dropped too; the URL then
  // loses `?again`, so a reload carries on.
  useEffect(() => {
    let live = true
    const again = new URLSearchParams(window.location.search).has('again')
    if (again) replace(SETUP_PATH)
    void loadEditor(base, again)
      .then(() => resume(radio, again))
      .then((r) => {
        // The saved settings' mistakes, before anything is typed.
        void check()
        if (!live) return
        setRestored(r.restored)
        setStep(r.step)
      })
    return () => {
      live = false
    }
  }, [base, radio])

  const done = e.apply.state === 'done'
  const dirty = isDirty(e)
  const report = (r: true | string) => setSaveError(r === true ? undefined : r)
  // Save the progress a moment after each change (nothing to keep while
  // the settings are as applied); once applied, drop it. The hotspot drops
  // it after any apply too (decision 96); this also cancels a waiting save.
  useEffect(() => {
    if (!step || !dirty || done) return
    saveSoon(radio, step, e.draft, (r) => setSaveError(r === true ? undefined : r))
  }, [radio, step, e.draft, dirty, done])
  useEffect(() => {
    if (done) void forget(radio).then((r) => setSaveError(r === true ? undefined : r))
  }, [done, radio])

  useEffect(() => {
    if (moved) heading.current?.focus()
  }, [step, moved])

  const go = (to: StepId, flag = false) => {
    setMoved(true)
    setFlagged(flag ? to : undefined)
    setStep(to)
    if (dirty) void saveNow(radio, to, e.draft).then(report)
  }

  // A refused apply sends the user to the first step with a mistake, once
  // per refusal.
  if (e.apply.state === 'error' && e.errors.length > 0 && e.apply !== handled) {
    setHandled(e.apply)
    const first = e.errors.map((d) => stepOf(d.path, e.draft)).find(Boolean)
    if (first) {
      setMoved(true)
      setFlagged(first)
      setStep(first)
    }
  }

  const current = step ? STEPS[stepIndex(step)]! : undefined
  const at = step ? stepIndex(step) : 0
  return (
    <div className="setup" data-testid="page-setup">
      <h1 id="page-title" tabIndex={-1}>
        {t('setup.title')}
      </h1>
      <p className="page-summary">{t('setup.summary')}</p>
      <nav aria-label={t('setup.stepsLabel')}>
        <ol className="setup-steps">
          {STEPS.map((s, i) => {
            const mistakes = s.spec ? stepErrors(s, e.errors, e.draft).length : 0
            return (
              <li key={s.id}>
                <button
                  type="button"
                  className="setup-step"
                  aria-current={s.id === step ? 'step' : undefined}
                  disabled={!step}
                  onClick={() => go(s.id)}
                >
                  <span className="setup-step-n" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span>
                    {t(s.title)}
                    {mistakes > 0 && (
                      <span className="setup-step-flag">
                        <ToneIcon tone="error" />
                        {t('setup.stepHasMistakes', { count: mistakes })}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>
      {e.load === 'error' ? (
        <p className="cfg-error" role="alert">
          <ToneIcon tone="error" />
          <span>{e.loadError && <ProblemText text={e.loadError} />}</span>
        </p>
      ) : !current || e.load !== 'ready' || !e.schema ? (
        <p className="empty">{t('settings.load.loading')}</p>
      ) : (
        <section className="setup-body" aria-labelledby="setup-step-title">
          <p className="detail setup-count">{t('setup.stepCount', { n: at + 1, total: STEPS.length })}</p>
          <h2 id="setup-step-title" ref={heading} tabIndex={-1}>
            {t(current.title)}
          </h2>
          <p className="detail">{t(current.intro)}</p>
          {current.spec ? (
            <StepForm step={current} e={e} flagged={flagged === current.id} restored={restored} />
          ) : (
            <Review e={e} onOpen={(s) => go(s, true)} />
          )}
          {saveError && !done && (
            <p className="cfg-warn" role="status">
              <ToneIcon tone="warn" />
              <span>{t('setup.notSaved', { reason: saveError })}</span>
            </p>
          )}
          {!done && (
            <div className="cfg-actions setup-nav">
              {at > 0 && (
                <button type="button" className="button" onClick={() => go(STEPS[at - 1]!.id)}>
                  {t('setup.back')}
                </button>
              )}
              {at < STEPS.length - 1 && (
                <button type="button" className="button primary" onClick={() => go(STEPS[at + 1]!.id)}>
                  {t('setup.next', { step: t(STEPS[at + 1]!.title) })}
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
