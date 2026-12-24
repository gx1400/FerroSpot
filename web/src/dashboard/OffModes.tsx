// The modes that are off, as one quiet row (#415, docs/ux.md → Networks):
// the Networks page and the dashboard's Networks card show a tile or rows
// only for a mode that is on, and list the networked modes that are off as
// neutral pills: `Off: YSF · D-Star`. Off is a choice, not a problem, so the
// row never looks like a warning. Signed in, each pill opens Settings → Modes.
import { useId } from 'react'
import { useSignedIn } from '../auth/session.ts'
import { t } from '../i18n/index.ts'
import { tRich } from '../i18n/rich.tsx'
import Link from '../Link.tsx'
import Pill from '../tiles/Pill.tsx'

const MODES_PATH = '/settings/modes'

/** `Off:` and one neutral pill per mode, a `ul` named by its label. */
export function OffRow({ modes }: { modes: readonly string[] }) {
  const signedIn = useSignedIn()
  const id = useId()
  if (modes.length === 0) return null
  return (
    <div className="off-row" data-testid="off-modes">
      <span id={id} className="off-label">
        {t('networks.offLabel')}
      </span>
      <ul aria-labelledby={id}>
        {modes.map((m, i) => {
          const name = t('networks.offOpen', { mode: m })
          // Only the mode's name is a protocol name; the link's label and
          // hover text around it are translated as usual.
          return (
            <li key={m}>
              {i > 0 && (
                <span className="off-sep" aria-hidden="true">
                  ·
                </span>
              )}
              {signedIn ? (
                <Link to={MODES_PATH} aria-label={name} title={name} data-testid={`off-mode-${m}`}>
                  <span className="off-name" translate="no">
                    <Pill text={m} />
                  </span>
                </Link>
              ) : (
                <span className="off-name" translate="no">
                  <Pill text={m} testId={`off-mode-${m}`} />
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** *No mode with a network is on.*, and signed in, where to turn one on. */
export function NoneOn() {
  const signedIn = useSignedIn()
  return (
    <p className="empty" data-testid="networks-none-on">
      {t('networks.noneOn')}
      {signedIn && (
        <>
          {' '}
          {tRich('networks.turnOneOn', { modes: <Link to={MODES_PATH}>{t('networks.modesLink')}</Link> })}
        </>
      )}
    </p>
  )
}
