import { ControllerCore } from './controller/core'
import { BenchAndRefineRunner } from './controller/bench-and-refine'
import { SweepRunner } from './controller/sweep-runner'
import { MissionRunner } from './controller/mission-runner'
import { QuickFillRunner } from './controller/quick-fill-runner'
import { PastCourseBench } from './controller/past-course-bench'

export type { StealthHudBridge } from './controller/helpers'

/**
 * AutoFillController — the one object the rest of the app talks to. It keeps the shared state and
 * lifecycle (controller/core.ts) and owns five runners, each built on a narrow context type
 * (controller/contexts.ts) rather than inheriting the controller:
 *  - controller/bench-and-refine.ts  (grounding bench capture/replay, deliverable & writing refine)
 *  - controller/sweep-runner.ts      (portal discovery, class mapping, daily sweep)
 *  - controller/mission-runner.ts    (autonomous multi-step mission execution)
 *  - controller/quick-fill-runner.ts (screen/DOM quick-fill & quick deliverables)
 *  - controller/past-course-bench.ts (dev only: the student's past courses saved for the eval)
 * The methods below only forward to the runner that owns them.
 */
export class AutoFillController extends ControllerCore {
  private readonly benchRunner = new BenchAndRefineRunner(this)
  private readonly sweepRunner = new SweepRunner(this, this.benchRunner)
  private readonly missionRunner = new MissionRunner(this, this.benchRunner)
  private readonly quickFillRunner = new QuickFillRunner(this, this.sweepRunner)
  private readonly pastCourseBench = new PastCourseBench(this)

  // past-course-bench.ts (dev harness only)
  listEnrolledCourses(): ReturnType<PastCourseBench['listCourses']> {
    return this.pastCourseBench.listCourses()
  }

  startPastCourseSnapshots(...args: Parameters<PastCourseBench['startSnapshots']>): ReturnType<PastCourseBench['startSnapshots']> {
    return this.pastCourseBench.startSnapshots(...args)
  }

  pastCourseReport(): ReturnType<PastCourseBench['report']> {
    return this.pastCourseBench.report()
  }

  // bench-and-refine.ts
  runResearchProbe(...args: Parameters<BenchAndRefineRunner['runResearchProbe']>): ReturnType<BenchAndRefineRunner['runResearchProbe']> {
    return this.benchRunner.runResearchProbe(...args)
  }

  startCourseGroundingBench(...args: Parameters<BenchAndRefineRunner['startCourseGroundingBench']>): ReturnType<BenchAndRefineRunner['startCourseGroundingBench']> {
    return this.benchRunner.startCourseGroundingBench(...args)
  }

  startCourseFirstProbe(...args: Parameters<BenchAndRefineRunner['startCourseFirstProbe']>): ReturnType<BenchAndRefineRunner['startCourseFirstProbe']> {
    return this.benchRunner.startCourseFirstProbe(...args)
  }

  listCoursesDue(...args: Parameters<BenchAndRefineRunner['listCoursesDue']>): ReturnType<BenchAndRefineRunner['listCoursesDue']> {
    return this.benchRunner.listCoursesDue(...args)
  }

  portalGetShape(...args: Parameters<BenchAndRefineRunner['portalGetShape']>): ReturnType<BenchAndRefineRunner['portalGetShape']> {
    return this.benchRunner.portalGetShape(...args)
  }

  runBenchmarkBaseline(...args: Parameters<BenchAndRefineRunner['runBenchmarkBaseline']>): ReturnType<BenchAndRefineRunner['runBenchmarkBaseline']> {
    return this.benchRunner.runBenchmarkBaseline(...args)
  }

  analyzeVoice(...args: Parameters<BenchAndRefineRunner['analyzeVoice']>): ReturnType<BenchAndRefineRunner['analyzeVoice']> {
    return this.benchRunner.analyzeVoice(...args)
  }

  testVoice(...args: Parameters<BenchAndRefineRunner['testVoice']>): ReturnType<BenchAndRefineRunner['testVoice']> {
    return this.benchRunner.testVoice(...args)
  }

  openPortalUrl(...args: Parameters<BenchAndRefineRunner['openPortalUrl']>): ReturnType<BenchAndRefineRunner['openPortalUrl']> {
    return this.benchRunner.openPortalUrl(...args)
  }

  getLastTaskTab(...args: Parameters<BenchAndRefineRunner['getLastTaskTab']>): ReturnType<BenchAndRefineRunner['getLastTaskTab']> {
    return this.benchRunner.getLastTaskTab(...args)
  }

  openLocalPath(...args: Parameters<BenchAndRefineRunner['openLocalPath']>): ReturnType<BenchAndRefineRunner['openLocalPath']> {
    return this.benchRunner.openLocalPath(...args)
  }

  refineDeliverable(...args: Parameters<BenchAndRefineRunner['refineDeliverable']>): ReturnType<BenchAndRefineRunner['refineDeliverable']> {
    return this.benchRunner.refineDeliverable(...args)
  }

  undoRefineDeliverable(...args: Parameters<BenchAndRefineRunner['undoRefineDeliverable']>): ReturnType<BenchAndRefineRunner['undoRefineDeliverable']> {
    return this.benchRunner.undoRefineDeliverable(...args)
  }

  refineWritingDraft(...args: Parameters<BenchAndRefineRunner['refineWritingDraft']>): ReturnType<BenchAndRefineRunner['refineWritingDraft']> {
    return this.benchRunner.refineWritingDraft(...args)
  }

  humanizeWritingDraft(...args: Parameters<BenchAndRefineRunner['humanizeWritingDraft']>): ReturnType<BenchAndRefineRunner['humanizeWritingDraft']> {
    return this.benchRunner.humanizeWritingDraft(...args)
  }

  undoRefineWritingDraft(...args: Parameters<BenchAndRefineRunner['undoRefineWritingDraft']>): ReturnType<BenchAndRefineRunner['undoRefineWritingDraft']> {
    return this.benchRunner.undoRefineWritingDraft(...args)
  }

  // sweep-runner.ts
  discoverClasses(...args: Parameters<SweepRunner['discoverClasses']>): ReturnType<SweepRunner['discoverClasses']> {
    return this.sweepRunner.discoverClasses(...args)
  }

  mapClasses(...args: Parameters<SweepRunner['mapClasses']>): ReturnType<SweepRunner['mapClasses']> {
    return this.sweepRunner.mapClasses(...args)
  }

  inspectCourse(...args: Parameters<SweepRunner['inspectCourse']>): ReturnType<SweepRunner['inspectCourse']> {
    return this.sweepRunner.inspectCourse(...args)
  }

  runDailySweep(...args: Parameters<SweepRunner['runDailySweep']>): ReturnType<SweepRunner['runDailySweep']> {
    return this.sweepRunner.runDailySweep(...args)
  }

  scanPortal(...args: Parameters<SweepRunner['scanPortal']>): ReturnType<SweepRunner['scanPortal']> {
    return this.sweepRunner.scanPortal(...args)
  }

  scanAllPortalSources(...args: Parameters<SweepRunner['scanAllPortalSources']>): ReturnType<SweepRunner['scanAllPortalSources']> {
    return this.sweepRunner.scanAllPortalSources(...args)
  }

  // mission-runner.ts
  getFlightTrace(...args: Parameters<MissionRunner['getFlightTrace']>): ReturnType<MissionRunner['getFlightTrace']> {
    return this.missionRunner.getFlightTrace(...args)
  }

  prepareScopedCengageTask(...args: Parameters<MissionRunner['prepareScopedCengageTask']>): ReturnType<MissionRunner['prepareScopedCengageTask']> {
    return this.missionRunner.prepareScopedCengageTask(...args)
  }

  runMission(...args: Parameters<MissionRunner['runMission']>): ReturnType<MissionRunner['runMission']> {
    return this.missionRunner.runMission(...args)
  }

  // quick-fill-runner.ts
  fillScreen(...args: Parameters<QuickFillRunner['fillScreen']>): ReturnType<QuickFillRunner['fillScreen']> {
    return this.quickFillRunner.fillScreen(...args)
  }
}
