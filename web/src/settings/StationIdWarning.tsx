// The warning under a DMR ID field when RadioID's database disagrees with it
// (#441, stationId.ts): the station's ID on Settings → Station, a network's
// own ID on Settings → Network logins (`warning` in pages.ts).
import { feedSlice, useFeedSlice } from '../connection.ts'
import { fieldProblem } from '../stationId.ts'
import ToneIcon from '../ToneIcon.tsx'
import type { WarningProps } from './Fields.tsx'
import { getIn } from './model.ts'

const STATION = feedSlice('station')

export default function StationIdWarning({ id, path, editor }: WarningProps) {
  const check = useFeedSlice(STATION).snapshot?.station?.radioid
  const callsign = getIn(editor.draft, ['station', 'callsign'])
  const problem = fieldProblem(check, getIn(editor.draft, path), callsign)
  if (!problem) return null
  return (
    <span className="cfg-warn" id={id}>
      <ToneIcon tone="warn" />
      <span>{problem}</span>
    </span>
  )
}
