// The (i) toggletip (#569, docs/ux.md → Toggletip): background help behind
// a button named "About {label}". It opens on click, tap, Enter or Space,
// and after a 300 ms rest of the pointer where the pointer can hover; focus
// alone never opens it. It closes on Esc (focus stays where it was, or on
// the button if it was in the tip), a second press, a click outside and
// focus leaving both parts, and stays open while the pointer is over the
// button or the tip (WCAG 1.4.13). One is open at a time. The tip is a
// live region right after the button, so a screen reader hears the text as
// it opens and finds it next in reading order. A tip opened by hovering
// closes when the pointer leaves both parts; pressing the (i) while it is
// open that way keeps it open.
//
// The tip is placed above its nearest positioned ancestor (a settings
// field), so it never covers the field or its error and keeps its width.
// Opened by a press, it is scrolled into view clear of the status bar.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import Icon from './icons.tsx'
import { t } from './i18n/index.ts'
import './Toggletip.css'

/** How long the pointer rests on the (i) before it opens. */
export const HOVER_MS = 300

/** The open tip's close, so opening another closes it. */
let closeOpen: (() => void) | undefined

const canHover = () => typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover)').matches

/** `text` is words, or words with links (Host files' credit, #571). */
export default function Toggletip({ label, text }: { label: string; text: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState<false | 'press' | 'hover'>(false)
  const wrap = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const tipEl = useRef<HTMLSpanElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const close = useCallback(() => setOpen(false), [])
  const show = (how: 'press' | 'hover') => {
    if (closeOpen !== close) closeOpen?.()
    closeOpen = close
    setOpen(how)
  }

  useEffect(() => {
    if (!open) return
    // Again on every change of how it is open: the cleanup below cleared it.
    closeOpen = close
    // Opened by a press, the tip is brought clear of the sticky bars; not
    // by hover, which would move the page under the pointer.
    if (open === 'press') tipEl.current?.scrollIntoView?.({ block: 'nearest' })
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Focus moves to the (i) only from inside the toggletip, never out
      // of a field the user is typing in (WCAG 1.4.13).
      const inside = wrap.current?.contains(document.activeElement)
      // This Esc is the tip's alone: a sheet around it stays open (#572).
      e.stopImmediatePropagation()
      close()
      if (inside) button.current?.focus()
    }
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) close()
    }
    // Capturing, so it runs before a sheet's own Esc (dialog.ts).
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onDown)
      if (closeOpen === close) closeOpen = undefined
    }
  }, [open, close])
  useEffect(() => () => clearTimeout(timer.current), [])

  return (
    <span
      ref={wrap}
      className="toggletip"
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse' || !canHover() || open) return
        timer.current = setTimeout(() => show('hover'), HOVER_MS)
      }}
      onPointerLeave={() => {
        clearTimeout(timer.current)
        if (open === 'hover') close()
      }}
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget as Node | null)) close()
      }}
    >
      <button
        ref={button}
        type="button"
        className="toggletip-button"
        aria-label={t('help.about', { label })}
        aria-expanded={!!open}
        aria-controls={id}
        onClick={() => {
          clearTimeout(timer.current)
          if (open === 'press') close()
          else show('press')
        }}
      >
        <Icon name="info" />
      </button>
      <span id={id} role="status" className="toggletip-live">
        {open && (
          <span ref={tipEl} className="toggletip-tip">
            {text}
          </span>
        )}
      </span>
    </span>
  )
}
