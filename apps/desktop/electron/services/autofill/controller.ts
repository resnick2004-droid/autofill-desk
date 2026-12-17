import { ControllerQuickFillRunner } from './controller/quick-fill-runner'

export type { StealthHudBridge } from './controller/helpers'

/**
 * AutoFillController — thin facade composing focused runner modules:
 *  - controller/helpers.ts          (pure utilities, error formatting, StealthHudBridge)
 *  - controller/core.ts             (shared state, lifecycle, auth, grounding/writing helpers, CRUD)
 *  - controller/bench-and-refine.ts (grounding bench capture/replay, deliverable & writing refine)
 *  - controller/sweep-runner.ts     (portal discovery, class mapping, daily sweep)
 *  - controller/mission-runner.ts   (autonomous multi-step mission execution)
 *  - controller/quick-fill-runner.ts (screen/DOM quick-fill & quick deliverables)
 */
export class AutoFillController extends ControllerQuickFillRunner {}
