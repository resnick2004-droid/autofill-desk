import type React from 'react'
import type { AutoFillState, AutoFillStatus, PortalMissionPlan } from '@copilot/shared'
import { initialsFor, type NavTab } from '../constants'
import { NavIcon, PortalStatusPill } from './UiPrimitives'

/** Six flat tabs (docs/decisions.md 2026-12-18) */
export const NAV: ReadonlyArray<{ id: NavTab; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'courses', label: 'Courses' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'voice', label: 'My Voice' },
  { id: 'stealth', label: 'Stealth' },
  { id: 'settings', label: 'Settings' }
]

/** The main window's sidebar: who is signed in, the six tabs, and the portal status pill at the bottom. */
export function AppSidebar({
  state,
  mission,
  tab,
  onTab,
  toDo,
  status,
  running,
  portalScanning,
  onOpenClasses,
  onStop
}: {
  state: AutoFillState
  mission: PortalMissionPlan | null
  tab: NavTab
  onTab: (tab: NavTab) => void
  /** The to-do count on Home's tab */
  toDo: number
  status: AutoFillStatus
  running: boolean
  portalScanning: boolean
  onOpenClasses: () => void
  onStop: () => void
}): React.JSX.Element {
  return (
    <aside className="dash-sidebar">
      <div className="dash-brand">
        <div className="dash-avatar" aria-hidden="true">
          {initialsFor(state.profileName)}
        </div>
        <div className="dash-brand-text">
          <strong>AutoFill Desk</strong>
          <span>{state.profileName}</span>
        </div>
      </div>

      <nav className="dash-nav" aria-label="Main">
        {NAV.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-current={tab === item.id ? 'page' : undefined}
            className={`dash-nav-item ${tab === item.id ? 'is-active' : ''}`}
            onClick={() => onTab(item.id)}
          >
            <span className="dash-nav-icon">
              <NavIcon name={item.id} />
            </span>
            <span>{item.label}</span>
            {item.id === 'home' && toDo > 0 && (
              <span className="dash-badge" aria-label={`${toDo} to do`}>
                {toDo}
              </span>
            )}
          </button>
        ))}
      </nav>

      <div className="dash-sidebar-foot">
        <PortalStatusPill
          status={status}
          checking={portalScanning || mission?.status === 'scanning'}
          running={running}
          portalUrl={state.portalHomeUrl}
          checkedAt={mission?.scannedAt ?? null}
          connected={state.browserTransport !== 'app-browser' || Boolean(state.portalHomeUrl) || state.courseMap.length > 0}
          signIn={state.browserTransport === 'app-browser' ? state.schoolSignIn.state : undefined}
          onOpen={onOpenClasses}
          onStop={onStop}
        />
      </div>
    </aside>
  )
}
