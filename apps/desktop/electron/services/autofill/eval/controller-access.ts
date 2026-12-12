/**
 * What the offline eval runner (eval/runner.ts) may do with the controller (docs/quality/process.md
 * §0). Types only. The controller hands this out from `evalAccess()`, which is null outside eval mode.
 */
import type { PortalMissionPlan } from '@copilot/shared'
import type { BrowserTabTarget } from '../browser/types'
import type { FlightEvent } from '../flight-recorder'
import type { CourseContextSnippet } from '../portal/course-context-store'
import type { GroundingBrowser } from '../portal/grounding-browser'

/** Per-case overrides of the item path. Each one is read at a seam marked "eval seam". */
export interface EvalOverrides {
  /** Browser for every course lookup of the item path (saved pages instead of the live browser). */
  groundingBrowser?: GroundingBrowser
  /** Folder for every file the item path writes (deliverables, drafts, prepared answers). */
  outDir?: string
  /** Told what each course lookup handed the writer. */
  onGrounding?: (sources: Array<{ title: string; sourceKind: string }>) => void
}

export interface EvalControllerAccess {
  setOverrides(o: EvalOverrides | null): void
  /** Clean state for one case: no mission, course map, saved course material or requirement cache. */
  resetForCase(): void
  seedCourse(entry: { name: string; courseUrl: string }): void
  setMission(plan: PortalMissionPlan, tab: BrowserTabTarget | null): void
  /** Runs the mission; rejects when a previous run is still active, no item is set or no key. */
  runMission(): Promise<void>
  /** A mission run is active (its promise has not settled yet). */
  isRunning(): boolean
  getMission(): PortalMissionPlan | null
  stop(): void
  recentEvents(limit: number): FlightEvent[]
  courseSnippets(course: string): CourseContextSnippet[]
}
