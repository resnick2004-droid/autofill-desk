import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import type { AutoFillStatus, SchoolSignInPayload } from '@copilot/shared'
import type { NavTab } from '../constants'
import type { SchedulePillTone } from '../schedule-model'
import { portalPillOf } from '../today-model'

export function NavIcon({ name }: { name: NavTab }): React.JSX.Element {
  const common = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.9,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const
  }
  switch (name) {
    case 'home':
      return (
        <svg {...common}>
          <path d="M3 10.5 12 3l9 7.5" />
          <path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" />
        </svg>
      )
    case 'homework':
      return (
        <svg {...common}>
          <rect x="5" y="3.5" width="14" height="17.5" rx="2" />
          <path d="M9 3.5V6h6V3.5M9 12l2 2 4-4" />
        </svg>
      )
    case 'study':
      return (
        <svg {...common}>
          <path d="M3 9 12 4l9 5-9 5Z" />
          <path d="M7 11.5V16c0 1.2 2.2 2.5 5 2.5s5-1.3 5-2.5v-4.5" />
        </svg>
      )
    case 'courses':
      return (
        <svg {...common}>
          <path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2Z" />
          <path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7Z" />
        </svg>
      )
    case 'calendar':
      return (
        <svg {...common}>
          <rect x="3" y="4.5" width="18" height="16.5" rx="2" />
          <path d="M3 9.5h18M8 2.5v4M16 2.5v4" />
        </svg>
      )
    case 'voice':
      return (
        <svg {...common}>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
      )
    case 'stealth':
      return (
        <svg {...common}>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      )
    case 'settings':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
        </svg>
      )
  }
}

export function DefaultBookmarkSvg({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="0.5" y="0.5" width="15" height="15" rx="3.2" fill="#CC0000" />
      <path
        d="M4.2 4.3h7.9l-.45 2.0H6.3l-.22 1.0h5.0l-.42 1.85H5.66l-.24 1.15h5.55l-.45 2.0H2.8L4.2 4.3Z"
        fill="#FFFFFF"
      />
    </svg>
  )
}

/** The one chip style: a short state or label, coloured only when the colour means something */
export function Chip({
  tone = 'neutral',
  children,
  title
}: {
  tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'danger'
  children: React.ReactNode
  title?: string
}): React.JSX.Element {
  return (
    <span className={`chip ${tone === 'neutral' ? '' : `chip--${tone}`}`} title={title}>
      {children}
    </span>
  )
}

/** The one segmented control (views and small exclusive choices) */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled
}: {
  value: T
  options: Array<{ value: T; label: string; count?: number; title?: string }>
  onChange: (v: T) => void
  label: string
  disabled?: boolean
}): React.JSX.Element {
  return (
    <div className="seg-control" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          disabled={disabled}
          className={`seg-btn ${value === o.value ? 'is-active' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
          {typeof o.count === 'number' && <span className="seg-count">{o.count}</span>}
        </button>
      ))}
    </div>
  )
}

export function ToggleSwitch({
  checked,
  disabled,
  onChange,
  label
}: {
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
  label?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      className={`ui-switch ${checked ? 'is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="ui-switch-thumb" />
    </button>
  )
}


/**
 * A page opened from inside another one puts the keyboard on its heading, so the next Tab starts
 * at the page's top and a screen reader says where it is. `when` is anything that changes each
 * time the page is opened this way; nothing is moved while it is 0 or false.
 */
export function useHeadingFocus(when: number | boolean = true): React.RefObject<HTMLHeadingElement | null> {
  const ref = useRef<HTMLHeadingElement | null>(null)
  useEffect(() => {
    if (when) ref.current?.focus({ preventScroll: true })
  }, [when])
  return ref
}

// ---------------------------------------------------------------- UI v2 (Bento) pieces, design/bento.css

// ---------------------------------------------------------------- UI v3 shared pieces (docs/product/ux-rules.md)

/**
 * The three button weights. `main` is the one filled button of a screen (the layout audit fails a
 * screen with two); `secondary` is outlined; `quiet` is text only, for repeated row actions.
 */
export function Button({
  variant = 'secondary',
  small,
  className = '',
  type = 'button',
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'main' | 'secondary' | 'quiet'; small?: boolean }): React.JSX.Element {
  const cls = `af-btn ${variant === 'main' ? 'af-btn--primary' : variant === 'quiet' ? 'af-btn--quiet' : 'af-btn--secondary'} ${small ? 'af-btn--sm' : ''} ${className}`
  return <button type={type} className={cls.trim()} {...rest} />
}

/** The top of a page: its title, one plain sentence, and the page's actions at the right */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: React.ReactNode; actions?: React.ReactNode }): React.JSX.Element {
  return (
    <header className="dash-page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  )
}

/** One option of a choice that is bigger than a switch: a name, a plain line, and a tick when picked */
export function ChoiceCard({
  checked,
  disabled,
  title,
  badge,
  children,
  onChoose
}: {
  checked: boolean
  disabled?: boolean
  title: React.ReactNode
  badge?: React.ReactNode
  children?: React.ReactNode
  onChoose: () => void
}): React.JSX.Element {
  return (
    <button type="button" role="radio" aria-checked={checked} disabled={disabled} className={`choice-card ${checked ? 'is-active' : ''}`} onClick={onChoose}>
      <strong>
        {title}
        {badge}
      </strong>
      {children && <span>{children}</span>}
    </button>
  )
}

/** A panel at the right of a page for one item's details, so its row can keep to two controls */
export function SidePanel({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }): React.JSX.Element {
  return (
    <aside className="side-panel" aria-label={title}>
      <div className="side-panel-head">
        <h2>{title}</h2>
        <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={onClose} aria-label={`Close ${title}`}>
          Close
        </button>
      </div>
      <div className="side-panel-body">{children}</div>
    </aside>
  )
}

/**
 * A question that stops the page until it is answered. Focus starts on `initialFocus` (the safe
 * choice) and Escape calls `onClose`; the page behind stays as it was.
 */
export function Modal({
  title,
  onClose,
  children,
  actions
}: {
  title: string
  onClose: () => void
  children: React.ReactNode
  actions: React.ReactNode
}): React.JSX.Element {
  const box = useRef<HTMLDivElement | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    // The last quiet button is Cancel: focus it, so Enter never confirms by accident
    const quiet = box.current?.querySelectorAll<HTMLButtonElement>('.af-btn--quiet')
    quiet?.[quiet.length - 1]?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div className="modal-scrim">
      <div ref={box} className="modal-box" role="alertdialog" aria-modal="true" aria-label={title}>
        <h2 className="modal-title">{title}</h2>
        <div className="modal-body">{children}</div>
        <div className="modal-actions">{actions}</div>
      </div>
    </div>
  )
}

/** A card: a raised surface with a title row and, optionally, one action at its right */
export function BentoCard({
  title,
  subtitle,
  action,
  className = '',
  children,
  label
}: {
  title?: React.ReactNode
  subtitle?: React.ReactNode
  action?: React.ReactNode
  className?: string
  children: React.ReactNode
  /** For a card with no visible title */
  label?: string
}): React.JSX.Element {
  return (
    <section className={`bento-card ${className}`} aria-label={label}>
      {(title || action) && (
        <div className="bento-card-head">
          <div>
            {title && <h2 className="bento-card-title">{title}</h2>}
            {subtitle && <p className="bento-card-sub">{subtitle}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

/** The one schedule pill: amber Due today / Quiz / Exam, coral Overdue, teal Study (schedule-model.ts schedulePill) */
export function Pill({ tone, children, title }: { tone: SchedulePillTone; children: React.ReactNode; title?: string }): React.JSX.Element {
  return (
    <span className={`pill pill--${tone}`} title={title}>
      {children}
    </span>
  )
}

/** A small ring that fills to `value` of 1 (course progress) */
export function ProgressRing({ value, size = 56, label }: { value: number; size?: number; label: string }): React.JSX.Element {
  const share = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
  const r = (size - 6) / 2
  const c = 2 * Math.PI * r
  return (
    <div className="progress-ring" style={{ width: size, height: size }} role="img" aria-label={`${label}: ${Math.round(share * 100)}%`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="progress-ring-track" cx={size / 2} cy={size / 2} r={r} strokeWidth={6} fill="none" />
        <circle
          className="progress-ring-fill"
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={6}
          fill="none"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - share)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="progress-ring-text">{Math.round(share * 100)}%</span>
    </div>
  )
}

/** One topic's mastery as a short bar: not studied · needs work · solid */
export function MasteryBar({ level }: { level: 'unseen' | 'shaky' | 'solid' }): React.JSX.Element {
  const value = level === 'solid' ? 100 : level === 'shaky' ? 50 : 0
  return (
    <span className={`mastery-bar mastery-bar--${level}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-label="Mastery">
      <span className="mastery-bar-fill" style={{ width: `${Math.max(value, 6)}%` }} />
    </span>
  )
}

/** A bar filled to `value` of 1 (a unit's progress, a test's readiness); the colour follows how far it is. */
export function ShareBar({ value, label }: { value: number; label: string }): React.JSX.Element {
  const share = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
  const level = share >= 0.75 ? 'solid' : share >= 0.4 ? 'shaky' : 'unseen'
  return (
    <span className={`mastery-bar mastery-bar--${level}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label={label}>
      <span className="mastery-bar-fill" style={{ width: `${Math.max(share * 100, 3)}%` }} />
    </span>
  )
}

/**
 * The portal status pill at the bottom left of every tab: whether the school portal is being read,
 * the app is working, something needs attention, or when it was last checked. Clicking it opens
 * the class list; Stop ends a check or a run. `signIn` is the school sign-in of AutoFill Desk's own
 * browser (absent with the student's browser): signed out, the app cannot read the portal, so the
 * pill warns instead of reporting the last check.
 */
export function PortalStatusPill({
  status,
  checking,
  running,
  portalUrl,
  checkedAt,
  connected,
  signIn,
  onOpen,
  onStop
}: {
  status: AutoFillStatus
  checking: boolean
  running: boolean
  portalUrl: string
  checkedAt: number | null
  connected: boolean
  signIn?: SchoolSignInPayload['state']
  onOpen: () => void
  onStop: () => void
}): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const host = (() => {
    try {
      return portalUrl ? new URL(portalUrl).hostname.replace(/^www\./, '') : ''
    } catch {
      return ''
    }
  })()
  const state = portalPillOf({ status, checking, running, connected, checkedAt, signIn }, now)
  return (
    <div className="portal-pill-row">
      <button type="button" className={`portal-pill portal-pill--${state.tone}`} role="status" title={host ? `School portal: ${host}` : 'Your classes'} onClick={onOpen}>
        <span className="portal-pill-dot" aria-hidden="true" />
        <span className="portal-pill-text">
          <strong>{host || 'School portal'}</strong>
          <span>{state.text}</span>
        </span>
      </button>
      {(checking || running) && (
        <button type="button" className="af-btn af-btn--quiet af-btn--sm af-btn--danger" onClick={onStop}>
          Stop
        </button>
      )}
    </div>
  )
}
