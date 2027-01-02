// The M17 panel of the link control (#704, docs/ux.md → Link control): pick
// a reflector from the hotspot's list and a module letter, link to it, or
// unlink. A change is saved to the config and m17-gateway restarts with it
// (`POST /api/v1/links/m17`), so the panel says so before it acts, sends
// nothing that would restart it for no change, and tells the result from
// the live stream. While an M17 call is on air the hotspot holds the
// request; *Stop waiting* ends it, and nothing is changed. On a hotspot
// whose m17-gateway changes links live (`how: live`, #819) nothing restarts
// or is saved, and m17-gateway itself holds the change for a call. The rules
// (matching, checking, what counts as linked) are `m17.ts`; the module is
// chosen among those the reflector list offers (`ModuleChoice.tsx`, #844).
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
import { m17RowStatus, m17Target } from '../status.ts'
import Toggletip from '../Toggletip.tsx'
import { alreadyLinked, checkTarget, failedFor, linkedTo, listedReflector, M17_MAX_RESULTS, matchReflectors, notLinked, ownEntry, refused, relinkTarget, splitTarget, stillLinking } from './m17.ts'
import './m17-control.css'
import { loadM17List, type M17Reflector } from './m17List.ts'
import ModuleChoice, { type ModuleChoiceHandle } from './ModuleChoice.tsx'
import { moduleProblem, offerFor, preselect } from './modules.ts'
import { refreshLinks } from './store.ts'
import { addRecent, targetPref } from './targetPrefs.ts'

/** How long to wait for m17-gateway to report the new link once it restarted. */
export const M17_SETTLE_MS = 20_000

/** Settings → Host files with the M17 row open, where *Your own entries*
 * are (#740). */
export const M17_OWN_ENTRIES = '/settings/hostfiles#m17'

const FEED = feedSlice('m17_gateway', 'last_heard')

/** A checked reflector and module, and the two written as one target. */
type Target = { reflector: string; module: string; target: string }

type Phase =
  | { kind: 'idle' }
  /** The request is out: held by the hotspot while a call is on air. */
  | { kind: 'sending'; text: ReactNode }
  /** Saved and restarted: the stream says when the link is there. `to` is
   * the link asked for; `late` once m17-gateway has been linking to it for
   * longer than the settle time (live only, #819): still followed. */
  | { kind: 'settling'; text: ReactNode; done: ReactNode; until: (link: M17GatewayLink | undefined) => boolean; failed?: (link: M17GatewayLink | undefined) => boolean; started: number; to?: Target; late?: boolean }
  /** `linked`: the link the stream confirmed, which Recent records. */
  | { kind: 'done'; text: ReactNode; linked?: Target }
  /** `refused`: the reflector refused it (#847); the row already shows the
   * sentence, so it is only read out here. */
  | { kind: 'failed'; text: ReactNode; refused?: boolean }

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

/** The id of the M17 row's detail line on the Networks page, which says a
 * link was refused; *Relink to …* points at it (#847). */
export const M17_DETAIL_ID = 'networks-m17-detail'

/** The (i) after a refused link's detail line (#847): why a reflector
 * refuses, and what to do. */
export function M17RefusedWhy() {
  return <Toggletip label={t('links.m17.whyRefused')} name={t('links.m17.whyRefused')} text={t('links.m17.whyRefusedBody')} />
}

/** What the reflector list says about each reflector, by name; undefined
 * until it has loaded, or when it can't be (then every module is typed).
 * Asked for again on each mount and each new answer about the targets
 * (`asked`, one object per `GET /api/v1/links`), so it follows the names
 * the panel lists; the browser revalidates it with its `ETag`. Only the
 * newest request's answer is kept. */
function useM17Details(asked: unknown): Map<string, M17Reflector> | undefined {
  const [details, setDetails] = useState<Map<string, M17Reflector>>()
  useEffect(() => {
    let live = true
    loadM17List(true).then(
      (list) => live && setDetails(new Map(list.reflectors.map((r) => [r.name, r]))),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [asked])
  return details
}

/** The M17 panel, for someone signed in on a hotspot that can change it. */
export default function M17Control({ provider }: { provider: Provider }) {
  const id = useId()
  const feed = useFeedSlice(FEED).snapshot
  const link = feed?.m17_gateway
  const list = provider.m17?.reflectors ?? []
  const own = provider.m17?.own ?? []
  const current = provider.m17?.current
  const details = useM17Details(provider.m17)
  const [reflector, setReflector] = useState('')
  const [module, setModule] = useState('')
  // A module typed or picked since the reflector was chosen: what the list
  // says later doesn't replace it.
  const [touched, setTouched] = useState(false)
  const [invalid, setInvalid] = useState<{ field: 'reflector' | 'module'; text: ReactNode }>()
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const request = useRef<AbortController | undefined>(undefined)
  const reflectorField = useRef<HTMLInputElement>(null)
  const moduleChoice = useRef<ModuleChoiceHandle>(null)
  // Counts the matches chosen, so choosing one moves focus (line 29).
  const [picked, setPicked] = useState(0)
  const linkButton = useRef<HTMLButtonElement>(null)
  const relinkButton = useRef<HTMLButtonElement>(null)
  const focusLink = useRef(false)

  // The stream says when m17-gateway has done it (state adjusted while
  // rendering, as in the YSF control); give up after a while.
  const settling = phase.kind === 'settling' ? phase : undefined
  // Live (#819): m17-gateway changes the link without a restart, holding
  // the change itself until no call is on air; nothing is saved.
  const live = provider.how === 'live'
  const callOnAir = feed?.last_heard?.some((c) => c.mode === provider.callMode && c.state === 'start') ?? false
  // A live change held for a call isn't late: wait for the call.
  const heldLive = live && settling !== undefined && callOnAir
  if (settling?.until(link)) {
    setPhase({ kind: 'done', text: settling.done, linked: settling.to })
    // Linked: the field is free for the next reflector.
    if (settling.failed) {
      setReflector('')
      setModule('')
    }
  } else if (settling?.failed?.(link)) {
    setPhase(refused(link) ? { kind: 'failed', text: m17RowStatus(link, true).detail, refused: true } : { kind: 'failed', text: failedText(link) })
  }
  // Once the call has ended, m17-gateway gets the full time to report.
  const wasHeld = useRef(false)
  useEffect(() => {
    if (heldLive) wasHeld.current = true
    else if (wasHeld.current) {
      wasHeld.current = false
      setPhase((p) => (p.kind === 'settling' ? { ...p, started: Date.now() } : p))
    }
  }, [heldLive])
  // The link as the stream says it now, for the settle timer.
  const linkNow = useRef(link)
  useEffect(() => {
    linkNow.current = link
  })
  useEffect(() => {
    if (!settling || heldLive || settling.late) return
    const left = Math.max(0, settling.started + M17_SETTLE_MS - Date.now())
    const timer = setTimeout(
      () =>
        setPhase((p) =>
          // m17-gateway took a live link and is still linking (the reflector
          // hasn't answered, #819): not a failure; keep following it.
          p.kind === 'settling' && live && p.to && stillLinking(linkNow.current, p.to.reflector, p.to.module)
            ? { ...p, late: true }
            : { kind: 'failed', text: <ProblemText text={t('links.noChange', { logs: logsPlace() })} /> },
        ),
      left,
    )
    return () => clearTimeout(timer)
  }, [settling, heldLive, live])
  // Recent records each link the stream confirms, reflector and module
  // (`M17-SEC K`, UI criteria line 12).
  const confirmed = phase.kind === 'done' ? phase.linked : undefined
  useEffect(() => {
    if (confirmed) addRecent('m17', confirmed.target)
  }, [confirmed])
  // A request still held when the panel goes away is ended: nothing changes.
  useEffect(() => () => request.current?.abort(), [])
  const busy = phase.kind === 'sending' || phase.kind === 'settling'
  // *Stop waiting*, *Try again* and *Cancel* leave with the button that had
  // focus: hand it to Link once the panel takes changes again.
  useEffect(() => {
    if (!busy && focusLink.current) {
      focusLink.current = false
      linkButton.current?.focus()
    }
  }, [busy])
  // Refused after your own Link press (#847): the way back, else Link. A
  // refusal reported without a request from here moves no focus.
  const refusedHere = phase.kind === 'failed' && phase.refused === true
  useEffect(() => {
    if (refusedHere) (relinkButton.current ?? linkButton.current)?.focus()
  }, [refusedHere])
  // Refused (#847): the link that was up before, to go back to.
  const back = relinkTarget(link)
  const isRefused = refused(link)
  // m17-gateway is still linking past the settle time: the link asked for.
  const late = settling?.late ? settling.to : undefined
  const waitingForCall = (phase.kind === 'sending' && callOnAir) || heldLive
  const noList = list.length === 0
  const matches = matchReflectors(list, reflector, M17_MAX_RESULTS, own)
  const selected = listedReflector(list, reflector)
  const check = checkTarget(list, reflector, module)
  const entry = selected === undefined ? undefined : details?.get(selected)
  const chosenOwn = selected !== undefined && ownEntry(own, selected) !== undefined
  const problem = selected === undefined ? undefined : moduleProblem(entry, chosenOwn, module)
  const ready = check.ok && problem === undefined ? check : undefined
  // A match was chosen: on to what is still to choose (line 29), or Link
  // when a module is chosen already.
  useEffect(() => {
    if (picked === 0) return
    if (ready && offerFor(entry, chosenOwn) !== 'field') linkButton.current?.focus()
    else moduleChoice.current?.focus()
    // Only on a pick, not as the module changes afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked])

  /** Send one request; whether it was taken (a refusal is shown). */
  const send = async (body: LinkRequest, text: ReactNode) => {
    const controller = new AbortController()
    request.current = controller
    setPhase({ kind: 'sending', text })
    const r = await postLink('m17', body, controller.signal)
    if (request.current === controller) request.current = undefined
    // Stopped from here: the panel is already back to idle.
    if (!r.ok && !r.stopped) setPhase({ kind: 'failed', text: r.busy ? t('links.m17.stillBusy') : <ProblemText text={r.message} /> })
    return r
  }

  const run = async (body: LinkRequest, what: Pick<Extract<Phase, { kind: 'settling' }>, 'text' | 'done' | 'until' | 'failed' | 'to'>) => {
    const r = await send(body, what.text)
    if (!r.ok) return
    void refreshLinks()
    if (r.restartFailed) {
      setPhase({ kind: 'failed', text: tRich('links.m17.restartFailed', { system: <Link to="/system">{t('links.m17.system')}</Link> }) })
      return
    }
    // Live, but not saved: it holds until the hotspot restarts (#819).
    const done = r.notKept ? (
      <>
        {what.done} {t('links.m17.notKept')}
      </>
    ) : (
      what.done
    )
    setPhase({ kind: 'settling', ...what, done, started: Date.now() })
  }

  // A *Link failed* from before this request (`before`, its `since`), or
  // about another link, isn't its result.
  const linkTo = (to: Target, before: string | undefined) =>
    run(
      { action: 'link', target: to.target },
      {
        text: tRich('links.m17.linking', { target: name(to.target) }),
        done: tRich('links.m17.linkedNow', { target: name(to.target) }),
        until: (l) => linkedTo(l, to.reflector, to.module),
        failed: (l) => failedFor(l, to.reflector, to.module, before),
        to,
      },
    )

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy || noList) return
    if (selected === undefined) {
      const typed = reflector.trim().toUpperCase()
      const text =
        typed === '' ? (
          t('links.m17.noReflector')
        ) : (
          <>
            {tRich('links.m17.notListed', { reflector: name(typed) })} <Link to={M17_OWN_ENTRIES}>{t('links.addOwn')}</Link>
          </>
        )
      setInvalid({ field: 'reflector', text })
      reflectorField.current?.focus()
      return
    }
    // Nothing is sent for a module the reflector can't take (lines 8, 22, 23).
    // In the one-letter field (*Other module*), nothing typed is the field's
    // own mistake (line 34).
    const why = moduleChoice.current?.typing() ? moduleProblem(entry, chosenOwn, module, true) : problem
    if (why === 'encrypted') {
      setInvalid(undefined)
      setPhase({ kind: 'failed', text: tRich('links.m17.onlyEncrypted', { reflector: name(selected) }) })
      return
    }
    if (why || !check.ok) {
      const text =
        why === 'choose'
          ? t('links.m17.chooseModuleError')
          : why === 'notListed'
            ? tRich('links.m17.notListedModule', { reflector: name(selected), module: name(module) })
            : why === 'encryptedModule'
              ? tRich('links.m17.encryptedModule', { reflector: name(selected), module: name(module) })
              : t('links.m17.badModule')
      setInvalid({ field: 'module', text })
      moduleChoice.current?.focus()
      return
    }
    setInvalid(undefined)
    const { target } = check
    // Linked to it already: a restart would take M17 off the air for nothing,
    // and a live change would only announce it again. Live, what runs can
    // differ from the saved link (one made before a restart), so only the
    // stream counts.
    if ((live || alreadyLinked(current, check.reflector, check.module)) && linkedTo(link, check.reflector, check.module)) {
      setPhase({ kind: 'done', text: tRich('links.m17.already', { target: name(target) }) })
      return
    }
    void linkTo(check, link?.since)
  }

  const unlink = () =>
    void run({ action: 'unlink' }, { text: t('links.m17.unlinking'), done: t('links.m17.unlinkedNow'), until: notLinked })

  // m17-gateway ignores a link to the one it is already linking to, so
  // *Try again* drops that attempt first, then links afresh.
  const tryAgain = async (to: Target) => {
    const r = await send({ action: 'unlink' }, tRich('links.m17.linking', { target: name(to.target) }))
    if (r.ok) await linkTo(to, linkNow.current?.since)
  }

  const stopWaiting = () => {
    request.current?.abort()
    request.current = undefined
    focusLink.current = true
    setPhase({ kind: 'idle' })
  }

  /** The module a reflector starts with (line 11): the current link's on
   * it, then the newest Recent entry for it, then its only one. */
  const startModule = (next: string) => {
    const on = (r: string | undefined, m: string | undefined) => (r?.toUpperCase() === next.toUpperCase() ? m?.toUpperCase() : undefined)
    const recent = targetPref('m17', 'recent').get().map(splitTarget)
    const remembered = [
      link?.action === 'linking' ? on(link.reflector, link.module) : undefined,
      on(current?.reflector, current?.module),
      ...recent.map((r) => on(r.reflector, r.module)),
    ]
    return preselect(details?.get(next), ownEntry(own, next) !== undefined, undefined, remembered)
  }

  // The list arrived, or changed, for the chosen reflector: it starts with
  // its module again (line 11) unless one was typed or picked since, and a
  // module error about the old list goes (state adjusted while rendering).
  const listedNow = selected === undefined ? undefined : `${selected} ${JSON.stringify(entry ?? null)}`
  const [listedWas, setListedWas] = useState(listedNow)
  if (listedWas !== listedNow) {
    setListedWas(listedNow)
    if (selected !== undefined && !touched) {
      setModule(startModule(selected))
      setInvalid((was) => (was?.field === 'module' ? undefined : was))
    }
  }

  /** A new reflector name starts with its module; `M17-XOR C` typed is the
   * reflector and its module. */
  const choose = (value: string, typedModule?: string) => {
    const next = listedReflector(list, value)
    setReflector(value)
    if (typedModule) setModule(typedModule)
    else if (next !== selected) setModule(next === undefined ? '' : startModule(next))
    if (typedModule || next !== selected) setTouched(typedModule !== undefined)
    setInvalid((was) => (was?.field === 'reflector' || typedModule || next !== selected ? undefined : was))
  }

  const typeReflector = (value: string) => {
    const typed = splitTarget(value)
    if (typed.module) choose(typed.reflector, typed.module)
    else choose(value)
  }

  const pick = (listed: string) => {
    setPicked((n) => n + 1)
    choose(listed)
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
      <div className="m17-fields m17-stack">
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
              // A URF (#845) says so after its name, as plain text.
              const urf = !yours && details?.get(r)?.type === 'urf'
              const said = yours ? (address ? t('links.m17.yoursAt', { name: r, address }) : t('links.m17.yours', { name: r })) : urf ? t('links.m17.urfSaid', { name: r }) : undefined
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
                    {urf && (
                      <>
                        {' '}
                        <span className="link-tag">{t('links.m17.urfType')}</span>
                      </>
                    )}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {/* No module control until a reflector is chosen (line 2). */}
        {selected !== undefined && (
          <ModuleChoice
            id={`${id}-module`}
            ref={moduleChoice}
            reflector={selected}
            entry={entry}
            own={chosenOwn}
            value={module}
            onChange={(letter) => {
              setModule(letter)
              setTouched(true)
              setInvalid((was) => (was?.field === 'module' ? undefined : was))
            }}
            disabled={busy || noList}
            error={invalid?.field === 'module' && invalid.text}
          />
        )}
      </div>
      {restarts && (
        <p className="detail m17-restarts" id={`${id}-restarts`}>
          {t('links.m17.restarts')}
        </p>
      )}
      <div className="link-actions">
        {/* Still linking (#819): the two ways on, in place of Link and Unlink. */}
        {late && (
          <>
            <button
              type="button"
              className="button primary"
              onClick={() => {
                focusLink.current = true
                void tryAgain(late)
              }}
            >
              {t('links.m17.tryAgain')}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => {
                focusLink.current = true
                unlink()
              }}
            >
              {t('links.m17.cancel')}
            </button>
          </>
        )}
        {/* Refused (#847): back to the link that was up, first and primary;
            a normal link request. */}
        {!late && back && (
          <button
            type="button"
            ref={relinkButton}
            className="button primary"
            disabled={busy}
            aria-describedby={[M17_DETAIL_ID, describedBy].filter(Boolean).join(' ')}
            data-testid="link-m17-relink"
            onClick={() => void linkTo(back, link?.since)}
          >
            <span>{tRich('links.m17.relinkTo', { target: name(back.target) })}</span>
          </button>
        )}
        {!late && (
          <button type="submit" ref={linkButton} className={back ? 'button' : 'button primary'} disabled={busy || noList} aria-describedby={describedBy} data-testid="link-m17-link">
            {/* One piece of text, so the button's gap doesn't split the sentence. */}
            <span>{ready ? tRich('links.m17.linkTo', { target: name(ready.target) }) : t('links.m17.link')}</span>
          </button>
        )}
        {/* Refused: nothing is linked to unlink. */}
        {!late && !isRefused && (live ? !notLinked(link) : current) && (
          <button type="button" className="button" disabled={busy} aria-describedby={describedBy} onClick={unlink}>
            {t('links.m17.unlink')}
          </button>
        )}
        {/* A held restart-based request can be dropped; a live one is
            already with m17-gateway. */}
        {waitingForCall && phase.kind === 'sending' && !live && (
          <button type="button" className="button" onClick={stopWaiting}>
            {t('links.m17.stopWaiting')}
          </button>
        )}
      </div>
      {/* Always in the page, so a change of its text is announced. */}
      {/* A refusal's sentence is the row's; here it is only read out. */}
      <p className={refusedHere ? 'link-progress visually-hidden' : 'link-progress'} role="status" data-phase={waitingForCall ? 'waiting' : late ? 'still-linking' : phase.kind} data-testid="link-progress-m17">
        {waitingForCall
          ? t('links.m17.waitingCall')
          : late
            ? tRich('links.m17.stillLinking', { target: name(late.target) })
            : phase.kind !== 'idle' && phase.text}
      </p>
      <HelpDetails testId="link-help-m17">
        <p>{live ? t('links.m17.howLive') : t('links.m17.how')}</p>
        <p>{t('links.m17.howModules')}</p>
      </HelpDetails>
    </form>
  )
}
