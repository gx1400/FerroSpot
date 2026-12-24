import { memo } from 'react'
import { t } from '../i18n/index.ts'

export interface CallsignProps {
  callsign: string
  /** DMR ID, shown after the callsign unless it is the same text. */
  id?: number
  /** The caller's first name (DMR ID database), shown after the callsign. */
  name?: string
}

/** A callsign in monospace, never machine-translated, with the caller's
 * name and DMR ID, labelled as one (*ID 2345678*, #130). */
function Callsign({ callsign, id, name }: CallsignProps) {
  return (
    <>
      {/* Sent by the remote station (DMR talker alias): isolated so BiDi
       * characters cannot reorder the ID next to it; width-bounded in CSS. */}
      <bdi className="callsign" translate="no">
        {callsign}
      </bdi>
      {name && (
        <span className="caller-name">
          {' '}
          <bdi>{name}</bdi>
        </span>
      )}
      {id !== undefined && callsign !== String(id) && (
        <span className="detail call-id"> {t('activity.dmrId', { id: String(id) })}</span>
      )}
    </>
  )
}

export default memo(Callsign)
