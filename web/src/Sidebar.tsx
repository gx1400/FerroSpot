import { useEffect, useRef, useState, type ButtonHTMLAttributes } from 'react'
import { LOGIN_PATH, signOut, useAuth } from './auth/session.ts'
import { BrandIcon } from './BrandMark.tsx'
import { DisplaySettingsButton } from './DisplaySettings.tsx'
import { t } from './i18n/index.ts'
import Icon, { type IconName } from './icons.tsx'
import Link from './Link.tsx'
import { leave } from './location.ts'
import { SECTIONS, type Route } from './routes.ts'
import { loadCollapsed, saveCollapsed } from './sidebarPrefs.ts'
import { nextThemePref, themeLabel, useThemePref, type ThemePref } from './theme.ts'

const THEME_ICON: Record<ThemePref, IconName> = { system: 'monitor', light: 'sun', dark: 'moon' }

/** An icon-only button of the sidebar's foot (#130). `name` is its accessible
 * name and its tooltip, shown on hover and on keyboard focus; Escape (while
 * focused or hovered) hides the tooltip until the pointer or the focus
 * leaves (WCAG 1.4.13). */
function ToolButton({
  name,
  icon,
  className = '',
  ...rest
}: { name: string; icon: IconName } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const [tipOff, setTipOff] = useState(false)
  const [hovered, setHovered] = useState(false)
  const tipOn = () => setTipOff(false)
  const ref = useRef<HTMLButtonElement>(null)
  // Native enter and leave: React's are built from pointerover/out, and
  // Chromium sent no pointerout when Escape hid the tip under the pointer,
  // so the tip stayed off after the pointer left.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const enter = () => setHovered(true)
    const leave = () => {
      setHovered(false)
      setTipOff(false)
    }
    el.addEventListener('pointerenter', enter)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.removeEventListener('pointerenter', enter)
      el.removeEventListener('pointerleave', leave)
    }
  }, [])
  // Hovered, the tip is open wherever focus is, so Escape is heard there too.
  useEffect(() => {
    if (!hovered || tipOff) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTipOff(true)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [hovered, tipOff])
  return (
    <button
      type="button"
      className={`tool-button ${className}`.trim()}
      aria-label={name}
      data-tip={tipOff ? undefined : name}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setTipOff(true)
      }}
      onBlur={tipOn}
      ref={ref}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  )
}

/** Cycles Auto → Light → Dark. Its name is the current value (*Appearance:
 * Auto*): a word row in the phone's status sheet, an icon button with that
 * tooltip in the sidebar (`iconOnly`). */
export function ThemeToggle({ iconOnly }: { iconOnly?: boolean }) {
  const [pref, setPref] = useThemePref()
  const name = t('sidebar.appearance', { value: themeLabel(pref) })
  const cycle = () => setPref(nextThemePref(pref))
  if (iconOnly) return <ToolButton name={name} icon={THEME_ICON[pref]} onClick={cycle} data-testid="theme-toggle" />
  return (
    <button type="button" className="nav-button" onClick={cycle} data-testid="theme-toggle">
      <Icon name={THEME_ICON[pref]} />
      <span className="nav-label">{name}</span>
    </button>
  )
}

function NavLink({ to, icon, label, current }: { to: string; icon: IconName; label: string; current: boolean }) {
  return (
    <li>
      <Link to={to} aria-current={current ? 'page' : undefined} title={label}>
        <Icon name={icon} />
        <span className="nav-label">{label}</span>
      </Link>
    </li>
  )
}

/** The About page (#259): a link styled like the tool buttons beside it. */
export function AboutLink({ current, onClick }: { current?: boolean; onClick?: () => void }) {
  return (
    <Link
      to="/about"
      className="nav-button"
      aria-current={current ? 'page' : undefined}
      title={t('sidebar.aboutTitle')}
      onClick={onClick}
      data-testid="about-link"
    >
      <Icon name="info" />
      <span className="nav-label">{t('sidebar.about')}</span>
    </Link>
  )
}

/** Shown to someone signed in only; a viewer gets the header's "Sign in". */
export function SignOutButton() {
  const auth = useAuth()
  if (auth.status !== 'signed-in') return null
  return (
    <button
      type="button"
      className="nav-button"
      onClick={() => leave(LOGIN_PATH, () => void signOut())}
      title={t('sidebar.signOutTitle', { user: auth.user.username })}
      data-testid="sign-out"
    >
      <Icon name="logout" />
      <span className="nav-label">{t('sidebar.signOut')}</span>
    </button>
  )
}

/** Main navigation: a sidebar (≥ 1024 px, collapsible), an icon rail
 * (600–1023 px) or a bottom tab bar (< 600 px). The layout is pure CSS. */
export default function Sidebar({ current }: { current?: Route }) {
  const [collapsed, setCollapsed] = useState(() => loadCollapsed(window.localStorage))
  const toggle = () => {
    saveCollapsed(window.localStorage, !collapsed)
    setCollapsed(!collapsed)
  }
  const operate = SECTIONS.filter((s) => s.id !== 'settings')
  const settings = SECTIONS.find((s) => s.id === 'settings')!
  return (
    <aside className="sidebar" data-collapsed={collapsed || undefined}>
      <Link to="/" className="brand" title={t('sidebar.brand')}>
        <span className="brand-mark">
          <BrandIcon size={22} />
        </span>
        <span className="nav-label brand-name" translate="no">
          {t('sidebar.brand')}
        </span>
      </Link>
      <nav aria-label={t('sidebar.nav')} className="site-nav">
        <ul className="nav-main">
          {operate.map((s) => (
            <NavLink key={s.id} to={s.path} icon={s.icon} label={s.label} current={current?.section === s.id} />
          ))}
        </ul>
        <ul className="nav-settings">
          <NavLink
            to={settings.path}
            icon={settings.icon}
            label={settings.label}
            current={current?.section === 'settings'}
          />
        </ul>
      </nav>
      {/* Three word rows, then the two rarely used toggles as one row of
        * icon buttons (#130). */}
      <div className="sidebar-tools">
        <DisplaySettingsButton />
        <AboutLink current={current?.id === 'about' || current?.id === 'attributions'} />
        <SignOutButton />
        <div className="sidebar-icons">
          <ThemeToggle iconOnly />
          <ToolButton
            name={t('sidebar.collapse')}
            icon="panel"
            className="collapse-toggle"
            onClick={toggle}
            aria-pressed={collapsed}
            data-testid="sidebar-toggle"
          />
        </div>
      </div>
    </aside>
  )
}
