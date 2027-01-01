// Settings → Account (#701, fs-ux's UI criteria on the issue): change your
// own password. Its own form with its own button, outside the config draft
// (like Security); nothing restarts. A mistake shows at its field once the
// field is left (the repeat once it is left or the form sent), then live
// while it is fixed; the server's answers are worded here (auth/password.ts).
import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode, type RefObject } from 'react'
import ActionButton from '../ActionButton.tsx'
import { MIN_PASSWORD_CHARS, useAuth } from '../auth/session.ts'
import { changePassword, ruleBreak, type RuleBreak } from '../auth/password.ts'
import { t } from '../i18n/index.ts'
import { tRich } from '../i18n/rich.tsx'
import { useClock } from '../prefs/display.ts'
import ProblemText from '../ProblemText.tsx'
import { describedBy, useSettingTip } from '../settingTip.tsx'
import ToneIcon from '../ToneIcon.tsx'
import './account.css'

const RULE_TEXT: Record<RuleBreak, () => string> = {
  short: () => t('auth.setup.tooShort', { min: MIN_PASSWORD_CHARS }),
  long: () => t('settings.account.tooLong'),
  control: () => t('settings.account.control'),
}

type Field = 'current' | 'next' | 'again'

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string
  error?: string
  /** The error came from the server: announced as it appears. */
  loud?: boolean
  inputRef: RefObject<HTMLInputElement | null>
  tip?: string
}

function PasswordField({ label, error, loud, inputRef, tip: tipText, ...input }: FieldProps) {
  const id = useId()
  const tip = useSettingTip(label, tipText)
  const err = error ? `${id}-error` : undefined
  return (
    <div className="cfg-field">
      <span className="cfg-label-row">
        <label htmlFor={id}>{label}</label>
        {tip.button}
      </span>
      <input
        ref={inputRef}
        id={id}
        type="password"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(tip.lineId, err)}
        {...input}
      />
      {tip.line}
      {error && (
        <span className="cfg-error" id={err} role={loud ? 'alert' : undefined}>
          <ToneIcon tone="error" />
          <span>{error}</span>
        </span>
      )}
    </div>
  )
}

export default function Account() {
  const auth = useAuth()
  const username = auth.status === 'signed-in' ? auth.user.username : ''
  const clock = useClock()
  const [values, setValues] = useState<Record<Field, string>>({ current: '', next: '', again: '' })
  const [left, setLeft] = useState<Partial<Record<Field, boolean>>>({})
  const [server, setServer] = useState<{ field: 'current' | 'next'; text: string }>()
  const [busy, setBusy] = useState(false)
  const [until, setUntil] = useState<number>()
  const [problem, setProblem] = useState<ReactNode>()
  const [done, setDone] = useState(false)
  const inputs = { current: useRef<HTMLInputElement>(null), next: useRef<HTMLInputElement>(null), again: useRef<HTMLInputElement>(null) }
  const button = useRef<HTMLButtonElement>(null)
  const alertId = useId()
  // Focus moves after the render that empties the field.
  const focusNext = useRef<RefObject<HTMLElement | null>>(undefined)
  useEffect(() => {
    focusNext.current?.current?.focus()
    focusNext.current = undefined
  })

  // The button comes back by itself once the wait is over.
  useEffect(() => {
    if (until === undefined) return
    const timer = setTimeout(() => {
      setUntil(undefined)
      setProblem(undefined)
    }, Math.max(0, until - Date.now()))
    return () => clearTimeout(timer)
  }, [until])

  const broken = ruleBreak(values.next)
  const errors: Partial<Record<Field, string>> = {
    current: server?.field === 'current' ? server.text : left.current && !values.current ? t('settings.account.currentEmpty') : undefined,
    next: server?.field === 'next' ? server.text : left.next && broken ? RULE_TEXT[broken]() : undefined,
    again: left.again && values.again !== values.next ? t('auth.setup.mismatch') : undefined,
  }

  const edit = (field: Field) => (e: { target: { value: string } }) => {
    setValues((v) => ({ ...v, [field]: e.target.value }))
    if (server?.field === field) setServer(undefined)
    setDone(false)
  }
  // The current password is checked on send only: tabbing past it says nothing.
  const leave = (field: Field) => () => field !== 'current' && setLeft((l) => ({ ...l, [field]: true }))

  const submit = async () => {
    if (busy || until !== undefined) return
    setLeft({ current: true, next: true, again: true })
    const first = !values.current ? 'current' : broken ? 'next' : values.again !== values.next ? 'again' : undefined
    if (first) {
      // No request for a mistake the page can see.
      setServer(undefined)
      inputs[first].current?.focus()
      return
    }
    setBusy(true)
    setProblem(undefined)
    setDone(false)
    const r = await changePassword(values.current, values.next)
    setBusy(false)
    switch (r.kind) {
      case 'changed':
        setValues({ current: '', next: '', again: '' })
        setLeft({})
        setServer(undefined)
        setDone(true)
        focusNext.current = button
        return
      case 'wrong':
        setValues((v) => ({ ...v, current: '' }))
        setServer({ field: 'current', text: t('settings.account.wrongCurrent') })
        focusNext.current = inputs.current
        return
      case 'rule':
        setServer({ field: 'next', text: r.text })
        focusNext.current = inputs.next
        return
      case 'limited':
        setUntil(r.until)
        setProblem(t('settings.account.tooMany', { time: clock(new Date(r.until).toISOString()) }))
        return
      case 'busy':
        setProblem(t('settings.account.busy'))
        return
      case 'failed':
        setProblem(r.text ? tRich('settings.account.failed', { reason: <ProblemText text={r.text} /> }) : t('auth.unreachable.title'))
        return
      case 'ended':
        // The app shows the sign-in card.
        return
    }
  }

  const common = (field: Field) => ({
    inputRef: inputs[field],
    value: values[field],
    onChange: edit(field),
    onBlur: leave(field),
    readOnly: busy,
    error: errors[field],
    loud: server?.field === field,
  })

  return (
    <div className="account-page">
      <h2>{t('settings.account.passwordTitle')}</h2>
      <p className="detail">{tRich('settings.account.signedInAs', { name: <span className="mono">{username}</span> })}</p>
      <form
        className="account-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        {/* For password managers only (criterion 8): never focused or read out. */}
        <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
        <PasswordField label={t('settings.account.current')} name="current-password" autoComplete="current-password" {...common('current')} />
        <PasswordField
          label={t('settings.account.new')}
          name="new-password"
          autoComplete="new-password"
          tip={t('settings.account.newTip')}
          {...common('next')}
        />
        <PasswordField label={t('settings.account.again')} name="new-password-again" autoComplete="new-password" {...common('again')} />
        <p className="cfg-error account-problem" id={alertId} role="alert">
          {problem && (
            <>
              <ToneIcon tone="error" />
              <span>{problem}</span>
            </>
          )}
        </p>
        <ActionButton
          ref={button}
          type="submit"
          className="button primary"
          busy={busy || until !== undefined}
          aria-describedby={until !== undefined ? alertId : undefined}
        >
          {busy ? t('settings.account.changing') : t('settings.account.submit')}
        </ActionButton>
        <p className="account-done" role="status">
          {done && (
            <>
              <ToneIcon tone="ok" />
              <span>{t('settings.account.changed')}</span>
            </>
          )}
        </p>
      </form>
    </div>
  )
}
