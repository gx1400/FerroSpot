import { memo } from 'react'
import type { Call } from '../feed.ts'
import { callSource } from '../format.ts'
import Icon from '../icons.tsx'

/** Where a call came from (#130): an antenna for RF, a globe for Network,
 * named in words as its tooltip and accessible name. `words` also shows the
 * name, where there is room. */
function Source({ call, words }: { call: Pick<Call, 'source'>; words?: boolean }) {
  const name = callSource(call)
  return (
    <span className="src-icon" title={name} data-source={call.source === 'rf' ? 'rf' : 'network'}>
      <Icon name={call.source === 'rf' ? 'radio' : 'globe'} />
      <span className={words ? undefined : 'visually-hidden'}>{name}</span>
    </span>
  )
}

export default memo(Source)
