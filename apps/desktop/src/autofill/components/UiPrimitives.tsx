import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import type { AutoFillStatus } from '@copilot/shared'
import { STATUS_LABELS, type NavTab } from '../constants'
import type { SchedulePillTone } from '../schedule-model'
import { relativeTime } from '../today-model'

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

/** A Bento card: a white surface with a title row and, optionally, one action at its right */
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

/** The one schedule pill: amber Due today / Quiz / Exam, coral Overdue, indigo Study (schedule-model.ts schedulePill) */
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

/**
 * The portal status pill at the bottom left of every tab: whether the school portal is being read,
 * the app is working, something needs attention, or when it was last checked. Clicking it opens
 * the class list; Stop ends a check or a run.
 */
export function PortalStatusPill({
  status,
  checking,
  running,
  portalUrl,
  checkedAt,
  connected,
  onOpen,
  onStop
}: {
  status: AutoFillStatus
  checking: boolean
  running: boolean
  portalUrl: string
  checkedAt: number | null
  connected: boolean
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
  const state: { tone: 'sync' | 'ok' | 'warn' | 'idle'; text: string } = checking
    ? { tone: 'sync', text: 'Checking your portal…' }
    : running || (status !== 'idle' && status !== 'listening' && status !== 'error')
      ? { tone: 'sync', text: STATUS_LABELS[status] === 'Ready' ? 'Working…' : `${STATUS_LABELS[status]}…` }
      : status === 'error'
        ? { tone: 'warn', text: STATUS_LABELS.error }
        : !connected
          ? { tone: 'idle', text: 'Portal not connected' }
          : checkedAt
            ? { tone: 'ok', text: `Checked ${relativeTime(checkedAt, now)}` }
            : { tone: 'idle', text: 'Not checked yet' }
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
