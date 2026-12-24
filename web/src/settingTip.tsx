// Background help for a Display settings control (#572, decision 104): with
// Help text *Brief* (the default) it is behind an (i) toggletip next to the
// control's name; with *Detailed* it is one more line under the control, as
// on the Settings pages (settings/Fields.tsx).
import { useId, type ReactNode } from 'react'
import { useDisplayPrefs } from './prefs/display.ts'
import Toggletip from './Toggletip.tsx'

export interface SettingTip {
  /** The (i), for beside the control's name; null with Detailed. */
  button: ReactNode
  /** The line under the control; null with Brief. */
  line: ReactNode
  /** The line's id, for the control's `aria-describedby`. */
  lineId?: string
}

export function useSettingTip(label: string, text: string | undefined): SettingTip {
  const id = useId()
  const [{ help }] = useDisplayPrefs()
  if (text === undefined) return { button: null, line: null }
  if (help !== 'detailed') return { button: <Toggletip label={label} text={text} />, line: null }
  return {
    button: null,
    line: (
      <p className="detail" id={id}>
        {text}
      </p>
    ),
    lineId: id,
  }
}

/** The ids that describe a control, or undefined when none does. */
export const describedBy = (...ids: (string | false | undefined)[]) => ids.filter(Boolean).join(' ') || undefined
