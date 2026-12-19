import { useEffect, useMemo, useState } from 'react'
import type { PortalMissionPlan, StudyOverview } from '@copilot/shared'
import { buildUnifiedSchedule, type UnifiedSchedule } from './schedule-model'

const MINUTE = 60_000

/**
 * The one schedule Home, Courses and Calendar read (schedule-model.ts). Read-only: it is built
 * from the mission and Study overview AutoFillApp already holds, fetches nothing and changes
 * nothing. Rebuilt when either changes, and once a minute so Due today and Overdue roll over.
 */
export function useUnifiedSchedule(mission: PortalMissionPlan | null, study: StudyOverview | null): UnifiedSchedule {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE)
    return () => clearInterval(timer)
  }, [])
  const items = mission?.items
  return useMemo(() => buildUnifiedSchedule(items ?? [], study, new Date(now)), [items, study, now])
}
