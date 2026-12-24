// The simple view's hero (#36, docs/ux.md "Simple view"): the caller on air,
// or the last one while idle, in type read from across the room. Plain
// content with nothing to tap: no links, no buttons, no lookup. It holds no
// page layout and sizes its type from the container it is put in (the
// `--kiosk-*` tokens), so `/screen` (#240) can reuse it at another size.
import { DirTag } from '../activity/CallDetail.tsx'
import type { Call } from '../feed.ts'
import { age, callMode } from '../format.ts'
import { t } from '../i18n/index.ts'
import { direction } from '../statusBar.ts'
import { useNow } from '../ticker.ts'
import ModeTag from '../tiles/ModeTag.tsx'
import Source from '../tiles/Source.tsx'
import { heroStats, type Hero } from './model.ts'
import './now.css'

/** `→ TG 91`, read out as "to TG 91". */
function Target({ call }: { call: Call }) {
  return (
    <span className="simple-to">
      <span className="visually-hidden">{t('simple.to')} </span>
      <span aria-hidden="true">→ </span>
      <bdi className="mono" translate="no">
        {call.to}
      </bdi>
    </span>
  )
}

/** The callsign: one line, an ellipsis when it is too long to fit. */
function HeroCall({ call }: { call: Call }) {
  return (
    <p className="simple-call">
      <bdi translate="no">{call.from}</bdi>
    </p>
  )
}

/** Label over value; the only part of an active hero that ticks. */
function Stats({ call, live }: { call: Call; live: boolean }) {
  const now = useNow()
  return (
    <dl className="simple-stats">
      {heroStats(call, now, live).map((s) => (
        <div key={s.id} className="simple-stat" data-stat={s.id} data-stopped={(s.id === 'on-air' && !live) || undefined}>
          <dt>{s.label}</dt>
          <dd className="num">{s.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** `Last heard 2 min ago`, ticking on its own. */
function LastHeard({ call }: { call: Call }) {
  return <>{t('simple.lastHeard', { ago: age(call.started, useNow()) })}</>
}

/**
 * `live`: the stream is open, so an active call is known to be on air; when
 * it isn't, the dot stops pulsing and the timer gives way to words.
 */
export default function SimpleNow({ hero, live }: { hero: Hero; live: boolean }) {
  if (hero.call === undefined) {
    return (
      <div className="simple-now" data-state={hero.state} data-testid="simple-now">
        <p className="simple-note">{hero.state === 'loading' ? t('simple.connecting') : t('simple.nothingYet')}</p>
      </div>
    )
  }
  const { call } = hero
  if (hero.state === 'idle') {
    return (
      <section className="simple-now" aria-label={t('simple.lastHeardRegion')} data-state="idle" data-testid="simple-now">
        <p className="simple-eyebrow">{t('simple.idle')}</p>
        <HeroCall call={call} />
        <p className="simple-last">
          <LastHeard call={call} />
        </p>
        <p className="simple-meta">
          <ModeTag mode={call.mode} label={callMode(call)} />
          <Target call={call} />
        </p>
      </section>
    )
  }
  return (
    <section
      className="simple-now"
      aria-label={t('simple.onAir')}
      data-state="active"
      data-dir={direction(call)}
      data-live={live || undefined}
      data-testid="simple-now"
    >
      <p className="simple-tags">
        <DirTag call={call} />
        <ModeTag mode={call.mode} label={callMode(call)} />
      </p>
      <HeroCall call={call} />
      {(call.name || call.location) && (
        <p className="simple-name">
          {call.name && <bdi>{call.name}</bdi>}
          {call.name && call.location && ' · '}
          {call.location && <bdi>{call.location}</bdi>}
        </p>
      )}
      <p className="simple-target">
        <Target call={call} />
        <Source call={call} words />
      </p>
      <Stats call={call} live={live} />
    </section>
  )
}
