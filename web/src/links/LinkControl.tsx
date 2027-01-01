// Link control (#241, decision 77, docs/ux.md → Link control): link and
// unlink a YSF reflector or FCS room, switch or clear a DMR talkgroup per
// slot, link and unlink an M17 reflector module (#704, `M17Control.tsx`) or
// a D-Star one (#723, `DstarControl.tsx`),
// and the parrot test, for one mode. The same control sits on the
// Networks page, in the Networks card's sheet and in the mode pills' sheets.
// It shows only what the hotspot's provider says it can do
// (`GET /api/v1/links`), asks before cutting off a call on air (the server's
// `409`), and tells the result from the live stream in a polite live region.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import ActionButton from '../ActionButton.tsx'
import { loginUrl, useSignedIn } from '../auth/session.ts'
import { feedSlice, useFeedSlice } from '../connection.ts'
import type { Call, Snapshot } from '../feed.ts'
import { t } from '../i18n/index.ts'
import { tRich } from '../i18n/rich.tsx'
import Link from '../Link.tsx'
import { usePathname, useSearch } from '../location.ts'
import { getLocale } from '../i18n/locale.ts'
import { logsPlace } from '../httpError.ts'
import HelpDetails from '../HelpDetails.tsx'
import { useClock } from '../prefs/display.ts'
import ProblemText from '../ProblemText.tsx'
import { filterEntries, loadReflectors, type Entry, type Reflectors } from '../settings/ysf/reflectors.ts'
import { MIN_PARROT_CALL_S } from '../dashboard/parrotReply.ts'
import { fixed } from '../format.ts'
import { postLink, type LinkRequest, type Provider, type StaticTalkgroup } from './api.ts'
import { berResult, parrotWords } from './berWords.ts'
import CalibrationLink, { Verdict } from './CalibrationLink.tsx'
import DstarControl from './DstarControl.tsx'
import './links.css'
import M17Control from './M17Control.tsx'
import Returns from './Returns.tsx'
import { isDefault } from './returns.ts'
import { refreshLinks, useProvider } from './store.ts'

/** Most matches listed under the search field: typing more narrows them. */
export const MAX_RESULTS = 8
/** How long to wait for the gateway to report a new link. */
export const SETTLE_MS = 20_000

const FEED = feedSlice('ysf_link', 'ysf_gateway', 'last_heard')
type LinkFeed = Pick<Snapshot, 'ysf_link' | 'ysf_gateway' | 'last_heard'> | undefined

type Phase =
  | { kind: 'idle' }
  | { kind: 'busy'; text: string }
  | { kind: 'waiting'; text: string; until: (s: LinkFeed) => boolean; done: string; started: number }
  | { kind: 'done'; text: string }
  | { kind: 'failed'; text: string }
  | { kind: 'confirm'; text: string; request: LinkRequest; what: Pending }

/** What a request is for, to word its progress and its result. */
interface Pending {
  /** Shown while it is sent: "Linking to US-KCWide…". */
  sending: string
  /** Shown once it worked. */
  done: string
  /** When set, the result is what the stream reports: wait for it. */
  until?: (s: LinkFeed) => boolean
}

const sameName = (a: string | undefined, b: string) => (a ?? '').trim().toUpperCase() === b.trim().toUpperCase()

/** Send link requests for `mode` and follow them to their result. */
function useLinkAction(mode: string, feed: LinkFeed) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  /** What had the focus when the request was made, for after the question. */
  const starter = useRef<HTMLElement | null>(null)
  const run = async (request: LinkRequest, what: Pending) => {
    if (!request.confirm) starter.current = document.activeElement as HTMLElement | null
    setPhase({ kind: 'busy', text: what.sending })
    const r = await postLink(mode, request)
    if (!r.ok) {
      setPhase(r.confirm ? { kind: 'confirm', text: r.message, request, what } : { kind: 'failed', text: r.message })
      return
    }
    void refreshLinks()
    setPhase(
      what.until
        ? { kind: 'waiting', text: what.sending, until: what.until, done: what.done, started: Date.now() }
        : { kind: 'done', text: what.done },
    )
  }
  // The stream says when the gateway has done it (state adjusted while
  // rendering, as React recommends); give up after a while.
  const waiting = phase.kind === 'waiting' ? phase : undefined
  if (waiting?.until(feed)) setPhase({ kind: 'done', text: waiting.done })
  useEffect(() => {
    if (!waiting) return
    const left = Math.max(0, waiting.started + SETTLE_MS - Date.now())
    const timer = setTimeout(() => setPhase({ kind: 'failed', text: t('links.noChange', { logs: logsPlace() }) }), left)
    return () => clearTimeout(timer)
  }, [waiting, feed])
  return {
    phase,
    busy: phase.kind === 'busy' || phase.kind === 'waiting',
    run,
    confirm: () => phase.kind === 'confirm' && void run({ ...phase.request, confirm: true }, phase.what),
    cancel: () => setPhase({ kind: 'idle' }),
    focusStarter: () => starter.current?.focus(),
  }
}

/** The request's progress and result, and the question while a call is on air. */
function Progress({ action }: { action: ReturnType<typeof useLinkAction> }) {
  const { phase } = action
  const ask = useRef<HTMLParagraphElement>(null)
  const id = useId()
  useEffect(() => {
    if (phase.kind === 'confirm') ask.current?.focus()
  }, [phase.kind])
  return (
    <>
      {phase.kind === 'confirm' && (
        <div className="link-confirm" role="group" aria-labelledby={id}>
          <p id={id} ref={ask} tabIndex={-1}>
            {phase.text}
          </p>
          <div className="link-actions">
            <ActionButton type="button" className="button primary" busy={false} onGone={action.focusStarter} onClick={action.confirm}>
              {t('links.goAhead')}
            </ActionButton>
            <ActionButton type="button" className="button" busy={false} onGone={action.focusStarter} onClick={action.cancel}>
              {t('links.wait')}
            </ActionButton>
          </div>
        </div>
      )}
      {/* Always in the page, so a change of its text is announced. */}
      <p className="link-progress" role="status" data-phase={phase.kind} data-testid="link-progress">
        {(phase.kind === 'busy' || phase.kind === 'waiting' || phase.kind === 'done') && phase.text}
        {phase.kind === 'failed' && <ProblemText text={phase.text} />}
      </p>
    </>
  )
}

/** In place of the controls for someone not signed in (#509): what's linked
 * shows to everyone, changing it needs a session (decision 53). */
function SignInToChange({ mode }: { mode: string }) {
  const to = usePathname() + useSearch()
  return (
    <p className="link-sign-in" data-testid={`link-sign-in-${mode}`}>
      {tRich('links.signInToChange', { signIn: <Link to={loginUrl(to)}>{t('links.signInLink')}</Link> })}
    </p>
  )
}

/** Link control for `mode` (`ysf`, `dmr`, `m17`, `dstar`). A viewer sees the link state, with
 * a sign-in line where the controls would be (#509, decision 98). `inTile`:
 * under the Networks page's network row, whose pill already says what YSF
 * is linked to, so the control doesn't say it again (#415, decision 103);
 * the *Change reflector* sheet has no row and keeps the line. M17's state
 * and D-Star's state is its row's alone, so those panels are the same in
 * and out of a tile. */
export default function LinkControl({ mode, inTile = false }: { mode: 'ysf' | 'dmr' | 'm17' | 'dstar'; inTile?: boolean }) {
  const signedIn = useSignedIn()
  const { provider, error } = useProvider(mode)
  if (!provider) {
    return error ? (
      <p className="detail link-unavailable">
        <ProblemText text={error} />
      </p>
    ) : (
      <p className="detail link-unavailable">{t('links.loading')}</p>
    )
  }
  return (
    <div className="link-control" data-mode={mode} data-testid={`link-control-${mode}`}>
      {mode === 'ysf' ? (
        <YsfControl provider={provider} signedIn={signedIn} inTile={inTile} />
      ) : mode === 'dmr' ? (
        <DmrControl provider={provider} signedIn={signedIn} />
      ) : provider.how === 'unavailable' ? (
        <Unavailable provider={provider} />
      ) : !signedIn ? (
        <SignInToChange mode={mode} />
      ) : mode === 'dstar' ? (
        <DstarControl provider={provider} />
      ) : (
        <M17Control provider={provider} />
      )}
    </div>
  )
}

/** Why a provider can't change links here. */
function Unavailable({ provider }: { provider: Provider }) {
  return <p className="detail link-unavailable">{provider.reason ?? t('links.unavailable')}</p>
}

// --- YSF ------------------------------------------------------------------

/** The reflector list, only for someone signed in: it is a signed-in route,
 * and a viewer's `401` would read as a session that ended. */
function useReflectorList(signedIn: boolean): { list?: Reflectors; error?: string } {
  const [state, setState] = useState<{ list?: Reflectors; error?: string }>({})
  useEffect(() => {
    if (!signedIn) return
    let live = true
    loadReflectors().then(
      (list) => live && setState({ list }),
      (err: unknown) => live && setState({ error: err instanceof Error ? err.message : String(err) }),
    )
    return () => {
      live = false
    }
  }, [signedIn])
  return state
}

function YsfControl({ provider, signedIn, inTile }: { provider: Provider; signedIn: boolean; inTile: boolean }) {
  const feed = useFeedSlice(FEED).snapshot
  const action = useLinkAction('ysf', feed)
  const id = useId()
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  // *Keep after restart* is saving (#610): the link buttons wait for it.
  const [saving, setSaving] = useState(false)
  const busy = action.busy || saving
  const { list, error } = useReflectorList(signedIn)
  const linked = feed?.ysf_link
  const matches = useMemo(
    () => (list && query.trim() !== '' ? filterEntries(list, query, MAX_RESULTS) : undefined),
    [list, query],
  )
  const results = matches ? [...matches.ysf, ...matches.fcs].slice(0, MAX_RESULTS) : []

  const link = (e: Entry) =>
    void action.run(
      { action: 'link', target: e.value },
      {
        sending: t('links.ysf.linking', { reflector: e.value }),
        done: t('links.ysf.linkedNow', { reflector: e.value }),
        until: (s) => sameName(s?.ysf_link, e.value),
      },
    )
  const unlink = () =>
    void action.run(
      { action: 'unlink' },
      { sending: t('links.ysf.unlinking'), done: t('links.ysf.unlinkedNow'), until: (s) => !s?.ysf_link },
    )

  return (
    <>
      {!inTile && (
        <p className="link-now" data-testid="link-now-ysf">
          {!linked
            ? t('links.ysf.none')
            : t(signedIn && isDefault(provider.returns, linked) ? 'links.current.isDefault' : 'links.ysf.current', { reflector: linked })}
        </p>
      )}
      {provider.how === 'unavailable' ? (
        <Unavailable provider={provider} />
      ) : !signedIn ? (
        <SignInToChange mode="ysf" />
      ) : (
        <>
          <Returns
            mode="ysf"
            returns={provider.returns}
            linked={linked}
            canKeep={provider.actions.includes('keep')}
            busy={action.busy}
            onSaving={setSaving}
          />
          <div className="link-find">
            <label htmlFor={id}>{t('links.ysf.find')}</label>
            <input
              id={id}
              ref={search}
              type="search"
              className="mono"
              autoComplete="off"
              spellCheck={false}
              translate="no"
              aria-describedby={`${id}-count`}
              placeholder={t('links.ysf.placeholder')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <p className="detail" id={`${id}-count`} role="status">
              {error ? (
                <ProblemText text={error} />
              ) : matches ? (
                matches.total === 0 ? (
                  t('links.ysf.noMatch')
                ) : (
                  t('links.ysf.matches', { shown: results.length, total: matches.total })
                )
              ) : (
                t('links.ysf.typeToFind')
              )}
            </p>
          </div>
          {results.length > 0 && (
            <ul className="link-results" aria-label={t('links.ysf.results')}>
              {results.map((e) => (
                <li key={`${e.group}-${e.value}`}>
                  <ActionButton type="button" className="button link-result" busy={busy} onClick={() => link(e)}>
                    <span className="link-verb">{t('links.ysf.linkTo')}</span>{' '}
                    <span className="link-name" translate="no">
                      {e.value}
                    </span>{' '}
                    <span className="detail">{e.detail ? `${e.id} · ${e.detail}` : e.id}</span>
                  </ActionButton>
                </li>
              ))}
            </ul>
          )}
          <div className="link-actions">
            {linked && (
              <ActionButton type="button" className="button" busy={busy} onGone={() => search.current?.focus()} onClick={unlink}>
                {t('links.ysf.unlink')}
              </ActionButton>
            )}
            {provider.parrot?.search && (
              <button type="button" className="button ghost" onClick={() => setQuery(provider.parrot!.search!)}>
                {t('links.ysf.findParrot')}
              </button>
            )}
          </div>
          <Progress action={action} />
        </>
      )}
      <HelpDetails testId="link-help-ysf">
        <p>{t('links.ysf.how')}</p>
      </HelpDetails>
    </>
  )
}

// --- DMR ------------------------------------------------------------------

/** "1 to 3999" or "1 to 99, 100 to 109". */
const rangesText = (ranges: [number, number][]) =>
  ranges.map(([a, b]) => (a === b ? String(a) : t('links.dmr.range', { first: a, last: b }))).join(', ')

/** "Static: TG 313136 Missouri, TG 91 World-wide": numbers and names are
 * never translated. */
function StaticsText({ statics }: { statics: StaticTalkgroup[] }) {
  return (
    <>
      {t('links.dmr.static')}{' '}
      {statics.map((s, i) => (
        <span key={s.talkgroup} translate="no">
          {i > 0 && ', '}
          {t('links.dmr.tg', { tg: s.talkgroup })}
          {s.name && ` ${s.name}`}
        </span>
      ))}
    </>
  )
}

/** A slot changed from the radio: one line, its statics first. */
function RadioSlot({ slot }: { slot: Provider['slots'][number] }) {
  const has = slot.statics.length > 0
  return (
    <p className="link-slot-line" data-testid={`link-slot-${slot.slot}`}>
      <strong>{t('links.dmr.slot', { slot: slot.slot })}</strong>
      {' · '}
      {has && (
        <>
          <StaticsText statics={slot.statics} />
          {' · '}
        </>
      )}
      {t(has ? 'links.dmr.keyUpOthers' : 'links.dmr.keyUp')}
    </p>
  )
}

function DmrSlot({
  provider,
  slot,
  action,
  signedIn,
}: {
  provider: Provider
  slot: Provider['slots'][number]
  action: ReturnType<typeof useLinkAction>
  signedIn: boolean
}) {
  const id = useId()
  const [tg, setTg] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const selected = provider.selected[slot.slot]
  const valid = /^\d{1,8}$/.test(tg.trim())
  const link = () =>
    void action.run(
      { action: 'link', slot: slot.slot, target: tg.trim() },
      { sending: t('links.dmr.switching', { slot: slot.slot, tg: tg.trim() }), done: t('links.dmr.switched', { slot: slot.slot, tg: tg.trim() }) },
    )
  const clear = () =>
    void action.run(
      { action: 'unlink', slot: slot.slot },
      { sending: t('links.dmr.clearing', { slot: slot.slot }), done: t('links.dmr.cleared', { slot: slot.slot }) },
    )
  if (slot.how === 'radio') return <RadioSlot slot={slot} />
  return (
    <fieldset className="link-slot" data-testid={`link-slot-${slot.slot}`}>
      <legend>{t('links.dmr.slot', { slot: slot.slot })}</legend>
      {slot.statics.length > 0 && (
        <p className="link-slot-line">
          <StaticsText statics={slot.statics} />
        </p>
      )}
      <p className="link-now">
        {selected !== undefined ? t('links.dmr.selected', { tg: selected }) : t('links.dmr.noneSelected')}
      </p>
      {/* `TGDynRewrite` has no startup talkgroup: nothing to keep (#610). */}
      {signedIn && selected !== undefined && <p className="detail">{t('links.dmr.droppedOnRestart')}</p>}
      {/* A viewer sees what's set, not the form (#509): the DMR card's
          sign-in line stands in for it. */}
      {signedIn && (
        <>
          <form
            className="link-tg"
            onSubmit={(e) => {
              e.preventDefault()
              if (valid) link()
            }}
          >
            <label htmlFor={id}>{t('links.dmr.talkgroup')}</label>
            <input
              id={id}
              ref={field}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              className="mono"
              aria-describedby={`${id}-range`}
              value={tg}
              onChange={(e) => setTg(e.target.value)}
            />
            <ActionButton type="submit" className="button primary" disabled={!valid} busy={action.busy}>
              {t('links.dmr.switch')}
            </ActionButton>
            {selected !== undefined && (
              <ActionButton type="button" className="button" busy={action.busy} onGone={() => field.current?.focus()} onClick={clear}>
                {t('links.dmr.clear')}
              </ActionButton>
            )}
          </form>
          <p className="detail" id={`${id}-range`}>
            {t('links.dmr.ranges', { ranges: rangesText(slot.ranges) })}
          </p>
        </>
      )}
    </fieldset>
  )
}

/** The newest DMR call to the parrot, and the echo after it. */
function parrotCalls(calls: readonly Call[] | undefined, id: number): { sent?: Call; echo?: Call } {
  const isParrot = (c: Call) => c.mode === 'DMR' && new RegExp(`\\b${id}\\b`).test(c.to)
  const sent = calls?.find((c) => isParrot(c) && c.source === 'rf')
  const echo = sent && calls?.find((c) => c.mode === 'DMR' && c.source !== 'rf' && new RegExp(`\\b${id}\\b`).test(c.from) && c.started >= sent.started)
  return { sent, echo }
}

/** What the newest parrot call says (#447): nothing while it is on air, too
 * short to judge, or a verdict on its BER (when measured) with the figures
 * that were measured. The echo's figures are a network measurement: they
 * get no verdict. */
function parrotOutcome(calls: readonly Call[] | undefined, id: number) {
  const { sent, echo } = parrotCalls(calls, id)
  if (!sent || sent.state === 'start') return undefined
  if (sent.duration_s !== undefined && sent.duration_s < MIN_PARROT_CALL_S) return { short: true as const }
  const figures: string[] = []
  if (sent.rssi_dbm !== undefined) figures.push(`${fixed(sent.rssi_dbm, 0).replace('-', '\u2212')} dBm`)
  if (!echo) figures.push(t('links.dmr.parrotWaiting'))
  else if (echo.loss_pct !== undefined) figures.push(t('links.dmr.parrotEchoLoss', { loss: fixed(echo.loss_pct, 0) }))
  return { short: false as const, result: sent.ber_pct === undefined ? undefined : berResult(sent.ber_pct), figures }
}

/** The verdict first, in the section's polite live region: it changes once
 * per call (empty while on air, then the verdict), so it is announced once,
 * not on every frame. Then the fix for a poor one, then the figures. */
function ParrotResult({ id }: { id: number }) {
  const calls = useFeedSlice(FEED).snapshot?.last_heard
  const outcome = parrotOutcome(calls, id)
  const result = outcome && !outcome.short ? outcome.result : undefined
  return (
    <>
      <p className="parrot-verdict" role="status" data-testid="parrot-verdict">
        {outcome?.short ? t('links.dmr.berTooShort') : result && <Verdict verdict={result.verdict} text={parrotWords(result.verdict, result.ber)} />}
      </p>
      {result?.verdict === 'poor' && <CalibrationLink />}
      {outcome && !outcome.short && outcome.figures.length > 0 && (
        <p className="detail" data-testid="parrot-result">
          {outcome.figures.join(' · ')}
        </p>
      )}
    </>
  )
}

/** "1 or 2", in the page's language. */
const either = (items: number[]) =>
  new Intl.ListFormat(getLocale(), { type: 'disjunction' }).format(items.map(String))

function DmrControl({ provider, signedIn }: { provider: Provider; signedIn: boolean }) {
  const feed = useFeedSlice(FEED).snapshot
  const action = useLinkAction('dmr', feed)
  const heading = useId()
  const clock = useClock()
  const parrot = provider.parrot
  // Every slot is changed from the radio: the slots say so, not the reason.
  const radioOnly = provider.slots.length > 0 && provider.slots.every((s) => s.how === 'radio')
  const slots = provider.how === 'live' || radioOnly ? provider.slots : []
  return (
    <>
      {provider.how === 'unavailable' && !radioOnly && <Unavailable provider={provider} />}
      {slots.map((slot) => (
        <DmrSlot key={slot.slot} provider={provider} slot={slot} action={action} signedIn={signedIn} />
      ))}
      {provider.how === 'live' && (signedIn ? <Progress action={action} /> : <SignInToChange mode="dmr" />)}
      {parrot?.how === 'radio' && parrot.privateCall !== undefined && (
        <section className="link-parrot" aria-labelledby={heading}>
          <p id={heading}>{t('links.dmr.parrotBrief', { id: parrot.privateCall })}</p>
          <ParrotResult id={parrot.privateCall} />
        </section>
      )}
      <HelpDetails testId="link-help-dmr">
        {slots.some((s) => s.statics.length > 0) && <p>{t('links.dmr.howStatic')}</p>}
        <p>{t('links.dmr.howDynamic')}</p>
        <p>{t('links.dmr.drop4000')}</p>
        {parrot?.how === 'radio' && parrot.privateCall !== undefined && (
          <p>
            {t('links.dmr.parrotHow', {
              id: parrot.privateCall,
              slots: either(parrot.slots),
              network: parrot.network ?? 'BrandMeister',
            })}
          </p>
        )}
        {provider.statics && (
          <p className="detail">
            {t('links.dmr.staticsFrom', { network: provider.statics.network, time: clock(new Date(provider.statics.fetchedAt).toISOString()) })}
          </p>
        )}
      </HelpDetails>
    </>
  )
}
