import { memo, type ReactNode } from 'react'
import type { Tone } from '../status.ts'
import ToneIcon from '../ToneIcon.tsx'

export interface StatusChipProps {
  tone: Tone
  /** Always shown: the state is in words, the colour and icon only repeat it. */
  text: ReactNode
  /** Replaces the tone's icon, e.g. a pulsing dot for a live call. Decorative. */
  icon?: ReactNode
  testId?: string
}

/** A status pill: tone colour, a per-tone symbol and the state in text. */
function StatusChip({ tone, text, icon, testId }: StatusChipProps) {
  return (
    <span className="badge" data-tone={tone} data-testid={testId}>
      {icon ?? <ToneIcon tone={tone} />}
      {/* May hold text off the air (mode, reflector): isolated and kept to one line. */}
      <bdi className="badge-text">{text}</bdi>
    </span>
  )
}

export default memo(StatusChip)
