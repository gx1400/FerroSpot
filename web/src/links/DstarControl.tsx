// The D-Star panel of the link control (#723, docs/ux.md → Link control):
// find a reflector in the hotspot's list or type one exactly, choose its
// module, link to it, or unlink. DStarGateway changes the link at once
// (`POST /api/v1/links/dstar`, decision 79); while a D-Star call is on air
// the hotspot asks first. The result comes from the live stream's
// `dstar_links`. The rules (matching, checking) are `dstar.ts`; the form's
// layout is the M17 panel's (`m17-control.css`).
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import ActionButton from '../ActionButton.tsx'
import { feedSlice, useFeedSlice } from '../connection.ts'
import HelpDetails from '../HelpDetails.tsx'
import { logsPlace } from '../httpError.ts'
import Icon from '../icons.tsx'
import { t } from '../i18n/index.ts'
import { tRich } from '../i18n/rich.tsx'
import Link from '../Link.tsx'
import ProblemText, { LOGS_PATH } from '../ProblemText.tsx'
import ToneIcon from '../ToneIcon.tsx'
import { postLink, type LinkRequest, type Provider } from './api.ts'
import { checkDstar, DSTAR_MAX_RESULTS, exactName, linkFor, matchDstar, moduleOn, splitDstar, unlisted } from './dstar.ts'
import { loadDstarList, type DstarList } from './dstarList.ts'
import './m17-control.css'
import Returns from './Returns.tsx'
import { refreshLinks } from './store.ts'

/** How long to wait for DStarGateway to report the new link. */
export const DSTAR_SETTLE_MS = 20_000

const FEED = feedSlice('dstar_links')

/** What a request is for: its progress text, and the target it links to
 * (`null` for Unlink). */
interface Sent {
  text: ReactNode
  target: string | null
}

type Phase =
  | { kind: 'idle' }
  | ({ kind: 'sending' } & Sent)
  /** Sent: the stream says when the gateway has done it. */
  | ({ kind: 'waiting'; started: number } & Sent)
  /** A call is on air: the server's question. */
  | { kind: 'confirm'; text: string; request: LinkRequest; what: Sent }
  | { kind: 'done'; text: ReactNode }
  /** `target`: the link it gave up waiting for, which may still come. */
  | { kind: 'failed'; text: ReactNode; target?: string | null }

type Field = 'reflector' | 'module'

const PROBLEMS = {
  badName: () => t('links.dstar.badName'),
  refOff: () => t('links.dstar.refOff'),
  badModule: () => t('links.dstar.badModule'),
}

/** A reflector or target in a sentence: never translated, and kept in one
 * piece in a right-to-left sentence. */
const name = (text: string) => (
  <bdi translate="no" className="link-name">
    {text}
  </bdi>
)

/** The reflector list: only the panel asks for it, so only someone signed in. */
function useDstarList(): { list?: DstarList; error?: string } {
  const [state, setState] = useState<{ list?: DstarList; error?: string }>({})
  useEffect(() => {
    let live = true
    loadDstarList().then(
      (list) => live && setState({ list }),
      (err: unknown) => live && setState({ error: err instanceof Error ? err.message : String(err) }),
    )
    return () => {
      live = false
    }
  }, [])
  return state
}

/** The D-Star panel, for someone signed in on a hotspot that can change it. */
export default function DstarControl({ provider }: { provider: Provider }) {
  const id = useId()
  const links = useFeedSlice(FEED).snapshot?.dstar_links
  const prefixes = provider.dstar?.prefixes ?? []
  const { list, error } = useDstarList()
  const reflectors = list?.state === 'ok' ? list.reflectors : []
  const [reflector, setReflector] = useState('')
  const [module, setModule] = useState('')
  const [invalid, setInvalid] = useState<{ field: Field; text: string }>()
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const ask = useRef<HTMLParagraphElement>(null)
  const linkButton = useRef<HTMLButtonElement>(null)
  /** What had the focus when the request was made, for after the question. */
  const starter = useRef<HTMLElement | null>(null)
  // Counts the matches chosen, so choosing one moves focus even when its
  // name is in the field already.
  const [picked, setPicked] = useState(0)

  // The stream says when the gateway has done it (state adjusted while
  // rendering, as in the YSF control); after a while, say what it shows.
  const waiting = phase.kind === 'waiting' ? phase : undefined
  // A link that answers after the wait gave up is still reported.
  const late = phase.kind === 'failed' && typeof phase.target === 'string' ? phase : undefined
  const awaited = waiting ?? late
  if (awaited?.target !== undefined && (awaited.target === null ? links?.length === 0 : linkFor(links, awaited.target)?.linked)) {
    const { target } = awaited
    setPhase({ kind: 'done', text: target === null ? t('links.dstar.unlinkedNow') : tRich('links.dstar.linkedNow', { target: name(target) }) })
    // Linked: the fields are free for the next reflector (late, they may
    // hold it already, so they are kept).
    if (target !== null && waiting) {
      setReflector('')
      setModule('')
    }
  }
  useEffect(() => {
    if (!waiting) return
    const { target } = waiting
    const timer = setTimeout(
      () => {
        const logs = (
          <Link className="problem-link" to={LOGS_PATH}>
            {logsPlace()}
          </Link>
        )
        const text =
          target === null ? (
            <ProblemText text={t('links.noChange', { logs: logsPlace() })} />
          ) : linkFor(links, target) ? (
            tRich('links.dstar.noAnswer', { target: name(target) })
          ) : (
            tRich('links.dstar.notStarted', { target: name(target), logs })
          )
        setPhase({ kind: 'failed', text, target })
      },
      Math.max(0, waiting.started + DSTAR_SETTLE_MS - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [waiting, links])
  useEffect(() => {
    if (phase.kind === 'confirm') ask.current?.focus()
  }, [phase.kind])
  // A match was chosen: on to its module, a field or a list by now.
  useEffect(() => {
    if (picked > 0) document.getElementById(`${id}-module`)?.focus()
  }, [id, picked])

  const sending = phase.kind === 'sending' || phase.kind === 'waiting'
  // *Keep after restart* is saving (#610): the link buttons wait for it.
  const [saving, setSaving] = useState(false)
  const busy = sending || saving
  // The link the gateway has now, as the row's *Linked to* line names it.
  const current = links?.find((l) => l.linked)?.reflector
  const chosen = exactName(prefixes, reflector)
  const matches = matchDstar(reflectors, reflector, DSTAR_MAX_RESULTS)
  const check = checkDstar(prefixes, reflector, module)
  const listed = chosen === undefined ? undefined : reflectors.find((r) => r.name === chosen)
  // The reflector's own modules, and the one typed if the list lacks it.
  const options = listed && listed.modules.length > 0 ? listed.modules : undefined
  const typedOption = options && module !== '' && !options.some((o) => o.letter === module)
  const warn = chosen !== undefined && invalid?.field !== 'reflector' && unlisted(reflectors, chosen)

  const send = async (request: LinkRequest, what: Sent) => {
    if (!request.confirm) starter.current = document.activeElement as HTMLElement | null
    setPhase({ kind: 'sending', ...what })
    const r = await postLink('dstar', request)
    if (!r.ok) {
      setPhase(r.confirm ? { kind: 'confirm', text: r.message, request, what } : { kind: 'failed', text: <ProblemText text={r.message} /> })
      return
    }
    void refreshLinks()
    setPhase({ kind: 'waiting', ...what, started: Date.now() })
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!check.ok) {
      setInvalid({ field: check.field, text: PROBLEMS[check.problem]() })
      document.getElementById(`${id}-${check.field}`)?.focus()
      return
    }
    setInvalid(undefined)
    const { target } = check
    if (linkFor(links, target)?.linked) {
      setPhase({ kind: 'done', text: tRich('links.dstar.already', { target: name(target) }) })
      return
    }
    void send({ action: 'link', target }, { text: tRich('links.dstar.linking', { target: name(target) }), target })
  }

  /** A new reflector name starts with the module linked on it now, or none. */
  const choose = (value: string, typedModule?: string) => {
    const next = exactName(prefixes, value)
    setReflector(value)
    if (typedModule) setModule(typedModule)
    else if (next !== undefined && next !== chosen) setModule(moduleOn(links, next) ?? '')
    setInvalid((was) => (was?.field === 'reflector' || typedModule ? undefined : was))
  }
  const typeReflector = (value: string) => {
    const typed = splitDstar(value)
    choose(typed.reflector, typed.module)
  }
  const pick = (listedName: string) => {
    setPicked((n) => n + 1)
    choose(listedName)
  }
  const changeModule = (value: string) => {
    setModule(value.toUpperCase())
    setInvalid((was) => (was?.field === 'module' ? undefined : was))
  }

  const problem = (field: Field) =>
    invalid?.field === field && (
      <p className="link-error" id={`${id}-${field}-error`} data-testid={`link-error-dstar-${field}`}>
        {invalid.text}
      </p>
    )
  const describe = (field: Field, ...also: (string | false)[]) =>
    [...also, invalid?.field === field && `${id}-${field}-error`].filter(Boolean).join(' ') || undefined
  const moduleProps = {
    id: `${id}-module`,
    className: 'mono',
    translate: 'no' as const,
    'aria-describedby': describe('module'),
    'aria-invalid': invalid?.field === 'module' || undefined,
    value: module,
  }

  return (
    <form className="m17-control" noValidate onSubmit={submit}>
      {/* Directly under the row's current link, before the search (#610). */}
      <Returns
        mode="dstar"
        returns={provider.returns}
        linked={current}
        canKeep={provider.actions.includes('keep')}
        busy={sending}
        onSaving={setSaving}
      />
      <div className="m17-fields">
        <div className="m17-field m17-reflector">
          <label htmlFor={`${id}-reflector`}>{t('links.dstar.find')}</label>
          <input
            id={`${id}-reflector`}
            type="search"
            className="mono"
            autoComplete="off"
            spellCheck={false}
            translate="no"
            aria-describedby={describe('reflector', `${id}-count`, warn && `${id}-warn`)}
            aria-invalid={invalid?.field === 'reflector' || undefined}
            placeholder={t('links.dstar.placeholder')}
            readOnly={busy}
            value={reflector}
            onChange={(e) => typeReflector(e.target.value)}
          />
          {problem('reflector')}
          {warn && (
            <p className="link-warning" id={`${id}-warn`} data-testid="link-warning-dstar">
              <ToneIcon tone="warn" />
              <span>{tRich('links.dstar.notListed', { reflector: name(chosen) })}</span>
            </p>
          )}
        </div>
        <p className="detail m17-count" id={`${id}-count`} role="status">
          {error ? (
            <ProblemText text={error} />
          ) : !list ? (
            t('links.dstar.loadingList')
          ) : reflectors.length === 0 ? (
            t('links.dstar.noList')
          ) : reflector.trim() === '' ? (
            t('links.dstar.typeToFind')
          ) : matches.total === 0 ? (
            t('links.dstar.noMatch')
          ) : (
            t('links.dstar.matches', { shown: matches.shown.length, total: matches.total })
          )}
        </p>
        {matches.shown.length > 0 && (
          <ul className="link-results m17-results" aria-label={t('links.dstar.results')}>
            {matches.shown.map((r) => (
              <li key={r.name}>
                <button type="button" className="button link-result" aria-pressed={r.name === chosen} disabled={busy} onClick={() => pick(r.name)}>
                  {r.name === chosen && <Icon name="check" />}
                  {name(r.name)}
                  {r.title && (
                    <>
                      {' '}
                      <bdi className="detail" translate="no">
                        {r.title}
                      </bdi>
                    </>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="m17-field m17-module">
          <label htmlFor={`${id}-module`}>{options ? t('links.dstar.module') : t('links.dstar.moduleLetter')}</label>
          {options ? (
            <select {...moduleProps} disabled={busy} onChange={(e) => changeModule(e.target.value)}>
              <option value="">{t('links.dstar.chooseModule')}</option>
              {typedOption && <option value={module}>{module}</option>}
              {options.map((o) => (
                <option key={o.letter} value={o.letter}>
                  {o.name ? `${o.letter} · ${o.name}` : o.letter}
                </option>
              ))}
            </select>
          ) : (
            <input
              {...moduleProps}
              readOnly={busy}
              type="text"
              maxLength={1}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => changeModule(e.target.value)}
            />
          )}
          {problem('module')}
        </div>
      </div>
      <div className="link-actions">
        <ActionButton type="submit" ref={linkButton} className="button primary" busy={busy} data-testid="link-dstar-link">
          {/* One piece of text, so the button's gap doesn't split the sentence. */}
          <span>{check.ok ? tRich('links.dstar.linkTo', { target: name(check.target) }) : t('links.dstar.link')}</span>
        </ActionButton>
        {links !== undefined && links.length > 0 && (
          <ActionButton
            type="button"
            className="button"
            busy={busy}
            onGone={() => linkButton.current?.focus()}
            onClick={() => void send({ action: 'unlink' }, { text: t('links.dstar.unlinking'), target: null })}
          >
            {t('links.dstar.unlink', { count: links.length })}
          </ActionButton>
        )}
      </div>
      {phase.kind === 'confirm' && (
        <div className="link-confirm" role="group" aria-labelledby={`${id}-ask`}>
          <p id={`${id}-ask`} ref={ask} tabIndex={-1}>
            {phase.text}
          </p>
          <div className="link-actions">
            <ActionButton
              type="button"
              className="button primary"
              busy={false}
              onGone={() => starter.current?.focus()}
              onClick={() => void send({ ...phase.request, confirm: true }, phase.what)}
            >
              {t('links.goAhead')}
            </ActionButton>
            <ActionButton type="button" className="button" busy={false} onGone={() => starter.current?.focus()} onClick={() => setPhase({ kind: 'idle' })}>
              {t('links.wait')}
            </ActionButton>
          </div>
        </div>
      )}
      {/* Always in the page, so a change of its text is announced. */}
      <p className="link-progress" role="status" data-phase={phase.kind} data-testid="link-progress-dstar">
        {phase.kind !== 'idle' && phase.kind !== 'confirm' && phase.text}
      </p>
      <HelpDetails testId="link-help-dstar">
        <p>{t('links.dstar.how')}</p>
        {!prefixes.includes('REF') && <p>{t('links.dstar.howRef')}</p>}
      </HelpDetails>
    </form>
  )
}
