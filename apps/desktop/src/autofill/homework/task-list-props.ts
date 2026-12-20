import type React from 'react'
import type {
  AutoFillPermissions,
  AutoFillProgressPayload,
  AutoFillState,
  DiscoveredClassCandidate,
  PortalMissionPlan
} from '@copilot/shared'
import type { SettingsSection, TodayView } from '../constants'

/** What Today and Homework both read: the app's state, the task list and the bridges to change it */
export interface TaskListProps {
  state: AutoFillState
  mission: PortalMissionPlan | null
  setMission: (m: PortalMissionPlan | null) => void
  applyState: (s: AutoFillState) => void
  progress: AutoFillProgressPayload
  running: boolean
  busy: boolean
  noKey: boolean
  isMac: boolean
  permissions: AutoFillPermissions | null
  fillShortcutText: string
  portalScanning: boolean
  setPortalScanning: (v: boolean) => void
  portalErr: string
  setPortalErr: (v: string) => void
  actionError: string
  classCandidates: DiscoveredClassCandidate[] | null
  setClassCandidates: React.Dispatch<React.SetStateAction<DiscoveredClassCandidate[] | null>>
  /** The Homework tab: To do ('list'), Ready to check, Done */
  view: TodayView
  setView: (v: TodayView) => void
  openSettings: (section: SettingsSection) => void
  /** Classes were found on the portal: confirm them in Courses → Your classes */
  openClasses: () => void
}
