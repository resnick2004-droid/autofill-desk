/**
 * What the offline eval runner (eval/runner.ts) may do with the controller (docs/quality/process.md
 * §0). Types only. The controller hands this out from `evalAccess()`, which is null outside eval mode.
 */
import type { PortalMissionPlan } from '@copilot/shared'
import type { BrowserTabTarget } from '../browser/types'
import type { FlightEvent } from '../flight-recorder'
import type { CourseContextSnippet } from '../portal/course/course-context-store'
import type { PortalFetch } from '../portal/course/course-source'
import type { GroundingBrowser } from '../portal/fallback/grounding-browser'

/** Per-case overrides of the item path. Each one is read at a seam marked "eval seam". */
export interface EvalOverrides {
  /** Browser for every course lookup of the item path (saved pages instead of the live browser). */
  groundingBrowser?: GroundingBrowser
  /** Folder for every file the item path writes (deliverables, drafts, prepared answers). */
  outDir?: string
  /** Told what each course lookup handed the writer. */
  onGrounding?: (sources: Array<{ title: string; sourceKind: string }>) => void
  /**
   * Answers every course-connector request of the item path from the case's saved course snapshot
   * (eval/course-snapshot-fetch.ts), in place of the signed-in tab. Absent when the case has no
   * snapshot (`EvalCase.courseSnapshot`): the item path then runs as it does without one.
   */
  portalFetch?: PortalFetch
  /**
   * Told what the course-first path decided for the assignment: where it placed it (a short label,
   * e.g. "address: module 3"), the sources it packed in order, and the picks it left out and why.
   */
  onCourseFirst?: (r: CourseFirstReport) => void
  /**
   * True when the case's saved pages hold a read of the course's table of contents by the generic
   * outline reader (`CaptureIndex.outline`): only then may the item path read the saved course
   * that way. False or absent: the outline reader is not tried, as before it existed.
   */
  outlineCaptured?: boolean
  /**
   * The eval option `--type-on-saving-pages` (eval/saving-page-typing.ts): true when this run asked
   * for it AND every condition of the option holds right now. Read only by the autosave hold
   * (`detectAutosaveHold`) once a page is known to save while typing; absent in every other run.
   */
  typeOnSavingPages?: () => boolean
}

/** What `EvalOverrides.onCourseFirst` receives (titles, roles, counts; no body text). */
export interface CourseFirstReport {
  placement: string
  packed: Array<{ title: string; role: string; chars: number; whole: boolean }>
  left: Array<{ title: string; why: string }>
}

export interface EvalControllerAccess {
  setOverrides(o: EvalOverrides | null): void
  /** Clean state for one case: no mission, course map, saved course material or requirement cache. */
  resetForCase(): void
  seedCourse(entry: { name: string; courseUrl: string }): void
  /** The notes the student kept for a course while studying it (`EvalCase.studentNotes`), into the eval's own app data. */
  seedStudyNotes(course: string, notes: ReadonlyArray<{ title: string; body: string; unitTitle?: string }>): void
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
