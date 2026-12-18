import type React from 'react'
import { useEffect, useRef } from 'react'
import type { NavTab } from '../constants'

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
    case 'automate':
      return (
        <svg {...common}>
          <path d="M9 11l3 3L22 4" />
          <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
        </svg>
      )
    case 'stealth':
      return (
        <svg {...common}>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      )
    case 'study':
      return (
        <svg {...common}>
          <path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2Z" />
          <path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7Z" />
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
