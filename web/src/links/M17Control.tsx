// The M17 panel of the link control (#704, docs/ux.md → Link control): pick
// a reflector from the hotspot's list and a module letter, link to it, or
// unlink. A change is saved to the config and m17-gateway restarts with it
// (`POST /api/v1/links/m17`), so the panel says so before it acts, sends
// nothing that would restart it for no change, and tells the result from
// the live stream. While an M17 call is on air the hotspot holds the
// request; *Stop waiting* ends it, and nothing is changed. The rules
// (matching, checking, what counts as linked) are `m17.ts`.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { feedSlice, useFeedSlice } from '../connection.ts'
import type { M17GatewayLink } from '../feed.ts'
import HelpDetails from '../HelpDetails.tsx'
import { logsPlace } from '../httpError.ts'
import Icon from '../icons.tsx'
import { t } from '../i18n/index.ts'
import { tRich } from '../i18n/rich.tsx'
import Link from '../Link.tsx'
import ProblemText from '../ProblemText.tsx'
import { postLink, type LinkRequest, type Provider } from './api.ts'
import { m17Target } from '../status.ts'
import { alreadyLinked, checkTarget, failedFor, linkedTo, listedReflector, M17_MAX_RESULTS, matchReflectors, notLinked, ownEntry, splitTarget } from './m17.ts'
import './m17-control.css'
import { refreshLinks } from './store.ts'

/** How long to wait for m17-gateway to report the new link once it restarted. */
export const M17_SETTLE_MS = 20_000

/** Settings → Host files with the M17 row open, where *Your own entries*
 * are (#740). */
export const M17_OWN_ENTRIES = '/settings/hostfiles#m17'

const FEED = feedSlice('m17_gateway', 'last_heard')

type Phase =
  | { kind: 'idle' }
  /** The request is out: held by the hotspot while a call is on air. */
  | { kind: 'sending'; text: ReactNode }
  /** Saved and restarted: the stream says when the link is there. */
  | { kind: 'settling'; text: ReactNode; done: ReactNode; until: (link: M17GatewayLink | undefined) => boolean; failed?: (link: M17GatewayLink | undefined) => boolean; started: number }
  | { kind: 'done'; text: ReactNode }
  | { kind: 'failed'; text: ReactNode }

/** A reflector and module in a sentence: never translated, and kept in one
 * piece in a right-to-left sentence. */
const name = (target: string) => (
  <bdi translate="no" className="link-name">
    {target}
  </bdi>
)

/** m17-gateway's *Link failed* in the row's own words. */
const failedText = (link: M17GatewayLink | undefined) =>
  t('dashboard.m17.failedDetail', { reflector: m17Target(link) ?? 'none', reason: link?.reason ?? 'none' })

/** The M17 panel, for someone signed in on a hotspot that can change it. */
export default function M17Control({ provider }: { provider: Provider }) {
  const id = useId()
  const feed = useFeedSlice(FEED).snapshot
  const link = feed?.m17_gateway
  const list = provider.m17?.reflectors ?? []
  const own = provider.m17?.own ?? []
  const current = provider.m17?.current
  const [reflector, setReflector] = useState('')
  const [module, setModule] = useState(current?.module?.toUpperCase() ?? '')
  const [invalid, setInvalid] = useState<{ field: 'reflector' | 'module'; text: ReactNode }>()
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const request = useRef<AbortController | undefined>(undefined)
  const reflectorField = useRef<HTMLInputElement>(null)
  const moduleField = useRef<HTMLInputElement>(null)
  const linkButton = useRef<HTMLButtonElement>(null)
  const focusLink = useRef(false)

  // The stream says when m17-gateway has done it (state adjusted while
  // rendering, as in the YSF control); give up after a while.
  const settling = phase.kind === 'settling' ? phase : undefined
  if (settling?.until(link)) {
    setPhase({ kind: 'done', text: settling.done })
    // Linked: the field is free for the next reflector.
    if (settling.failed) setReflector('')
  } else if (settling?.failed?.(link)) setPhase({ kind: 'failed', text: failedText(link) })
  useEffect(() => {
    if (!settling) return
    const left = Math.max(0, settling.started + M17_SETTLE_MS - Date.now())
    const timer = setTimeout(() => setPhase({ kind: 'failed', text: <ProblemText text={t('links.noChange', { logs: logsPlace() })} /> }), left)
    return () => clearTimeout(timer)
  }, [settling])
  // A request still held when the panel goes away is ended: nothing changes.
  useEffect(() => () => request.current?.abort(), [])
  // *Stop waiting* leaves with the button that had focus: hand it to Link.
  useEffect(() => {
    if (phase.kind === 'idle' && focusLink.current) {
      focusLink.current = false
      linkButton.current?.focus()
    }
  }, [phase.kind])

  const busy = phase.kind === 'sending' || phase.kind === 'settling'
  const callOnAir = feed?.last_heard?.some((c) => c.mode === provider.callMode && c.state === 'start') ?? false
  const waitingForCall = phase.kind === 'sending' && callOnAir
  const noList = list.length === 0
  const matches = matchReflectors(list, reflector, M17_MAX_RESULTS, own)
  const selected = listedReflector(list, reflector)
  const check = checkTarget(list, reflector, module)

  const run = async (body: LinkRequest, what: Pick<Extract<Phase, { kind: 'settling' }>, 'text' | 'done' | 'until' | 'failed'>) => {
    const controller = new AbortController()
    request.current = controller
    setPhase({ kind: 'sending', text: what.text })
    const r = await postLink('m17', body, controller.signal)
    if (request.current === controller) request.current = undefined
    // Stopped from here: the panel is already back to idle.
    if (!r.ok && r.stopped) return
    if (!r.ok) {
      setPhase({ kind: 'failed', text: r.busy ? t('links.m17.stillBusy') : <ProblemText text={r.message} /> })
      return
    }
    void refreshLinks()
    if (r.restartFailed) {
      setPhase({ kind: 'failed', text: tRich('links.m17.restartFailed', { system: <Link to="/system">{t('links.m17.system')}</Link> }) })
      return
    }
    setPhase({ kind: 'settling', ...what, started: Date.now() })
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy || noList) return
    if (!check.ok) {
      const typed = reflector.trim().toUpperCase()
      const text =
        check.problem === 'badModule'
          ? t('links.m17.badModule')
          : typed === ''
            ? t('links.m17.noReflector')
            : (
                <>
                  {tRich('links.m17.notListed', { reflector: name(typed) })} <Link to={M17_OWN_ENTRIES}>{t('links.addOwn')}</Link>
                </>
              )
      setInvalid({ field: check.field, text })
      ;(check.field === 'reflector' ? reflectorField : moduleField).current?.focus()
      return
    }
    setInvalid(undefined)
    const { target } = check
    // Linked to it already: a restart would take M17 off the air for nothing.
    if (alreadyLinked(current, check.reflector, check.module) && linkedTo(link, check.reflector, check.module)) {
      setPhase({ kind: 'done', text: tRich('links.m17.already', { target: name(target) }) })
      return
    }
    // A *Link failed* from before this request, or about another link, isn't
    // its result.
    const before = link?.since
    void run(
      { action: 'link', target },
      {
        text: tRich('links.m17.linking', { target: name(target) }),
        done: tRich('links.m17.linkedNow', { target: name(target) }),
        until: (l) => linkedTo(l, check.reflector, check.module),
        failed: (l) => failedFor(l, check.reflector, check.module, before),
      },
    )
  }

  const unlink = () =>
    void run({ action: 'unlink' }, { text: t('links.m17.unlinking'), done: t('links.m17.unlinkedNow'), until: notLinked })

  const stopWaiting = () => {
    request.current?.abort()
    request.current = undefined
    focusLink.current = true
    setPhase({ kind: 'idle' })
  }

  const typeReflector = (value: string) => {
    const typed = splitTarget(value)
    // `M17-XOR C` is the reflector and its module.
    if (typed.module) {
      setReflector(typed.reflector)
      setModule(typed.module)
    } else setReflector(value)
    setInvalid((was) => (was?.field === 'reflector' || typed.module ? undefined : was))
  }

  const pick = (listed: string) => {
    setReflector(listed)
    setInvalid((was) => (was?.field === 'reflector' ? undefined : was))
    moduleField.current?.focus()
  }

  const restarts = provider.how === 'restart'
  const describedBy = restarts ? `${id}-restarts` : undefined
  const error = (field: 'reflector' | 'module') =>
    invalid?.field === field && (
      <p className="link-error" id={`${id}-${field}-error`} data-testid={`link-error-m17-${field}`}>
        {invalid.text}
      </p>
    )
  const describe = (field: 'reflector' | 'module', also?: string) =>
    [also, invalid?.field === field ? `${id}-${field}-error` : undefined].filter(Boolean).join(' ') || undefined

  return (
    <form className="m17-control" noValidate onSubmit={submit}>
      <div className="m17-fields">
        <div className="m17-field m17-reflector">
          <label htmlFor={`${id}-reflector`}>{t('links.m17.find')}</label>
          <input
            id={`${id}-reflector`}
            ref={reflectorField}
            type="search"
            className="mono"
            autoComplete="off"
            spellCheck={false}
            translate="no"
            aria-describedby={describe('reflector', `${id}-count`)}
            aria-invalid={invalid?.field === 'reflector' || undefined}
            placeholder={t('links.m17.placeholder')}
            disabled={busy || noList}
            value={reflector}
            onChange={(e) => typeReflector(e.target.value)}
          />
          {error('reflector')}
        </div>
        <p className="detail m17-count" id={`${id}-count`} role="status">
          {noList
            ? t('links.m17.noList')
            : reflector.trim() === ''
              ? t('links.m17.typeToFind')
              : matches.total === 0
                ? t('links.m17.noMatch')
                : t('links.m17.matches', { shown: matches.shown.length, total: matches.total })}
        </p>
        {matches.shown.length > 0 && (
          <ul className="link-results m17-results" aria-label={t('links.m17.results')}>
            {matches.shown.map((r) => {
              const yours = ownEntry(own, r)
              // One only you have has no downloaded details: its address
              // stands where they would be. The text is in the order the
              // name is said (WCAG 2.5.3); the tag is shown before the
              // address (`m17-control.css`).
              const address = yours && !yours.replaces ? yours.address : undefined
              const said = yours && (address ? t('links.m17.yoursAt', { name: r, address }) : t('links.m17.yours', { name: r }))
              return (
                <li key={r}>
                  <button type="button" className="button link-result" aria-label={said} aria-pressed={r === selected} disabled={busy} onClick={() => pick(r)}>
                    {r === selected && <Icon name="check" />}
                    <span className="link-name" translate="no">
                      {r}
                    </span>
                    {address && (
                      <>
                        {' '}
                        <span className="m17-address mono" translate="no">
                          {address}
                        </span>
                      </>
                    )}
                    {yours && (
                      <>
                        {' '}
                        <span className="link-tag">{t('links.browse.yoursTag')}</span>
                      </>
                    )}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        <div className="m17-field m17-module">
          <label htmlFor={`${id}-module`}>{t('links.m17.module')}</label>
          <input
            id={`${id}-module`}
            ref={moduleField}
            type="text"
            className="mono"
            maxLength={1}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            translate="no"
            aria-describedby={describe('module')}
            aria-invalid={invalid?.field === 'module' || undefined}
            disabled={busy || noList}
            value={module}
            onChange={(e) => {
              setModule(e.target.value.toUpperCase())
              setInvalid((was) => (was?.field === 'module' ? undefined : was))
            }}
          />
          {error('module')}
        </div>
      </div>
      {restarts && (
        <p className="detail m17-restarts" id={`${id}-restarts`}>
          {t('links.m17.restarts')}
        </p>
      )}
      <div className="link-actions">
        <button type="submit" ref={linkButton} className="button primary" disabled={busy || noList} aria-describedby={describedBy} data-testid="link-m17-link">
          {/* One piece of text, so the button's gap doesn't split the sentence. */}
          <span>{check.ok ? tRich('links.m17.linkTo', { target: name(check.target) }) : t('links.m17.link')}</span>
        </button>
        {current && (
          <button type="button" className="button" disabled={busy} aria-describedby={describedBy} onClick={unlink}>
            {t('links.m17.unlink')}
          </button>
        )}
        {waitingForCall && (
          <button type="button" className="button" onClick={stopWaiting}>
            {t('links.m17.stopWaiting')}
          </button>
        )}
      </div>
      {/* Always in the page, so a change of its text is announced. */}
      <p className="link-progress" role="status" data-phase={waitingForCall ? 'waiting' : phase.kind} data-testid="link-progress-m17">
        {waitingForCall ? t('links.m17.waitingCall') : phase.kind !== 'idle' && phase.text}
      </p>
      <HelpDetails testId="link-help-m17">
        <p>{t('links.m17.how')}</p>
      </HelpDetails>
    </form>
  )
}
