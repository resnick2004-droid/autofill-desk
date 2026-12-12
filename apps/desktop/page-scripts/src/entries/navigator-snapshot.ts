/**
 * Entry: the AI navigator's numbered list of clickable elements. Compiled to `PAGE_NAVIGATOR_SNAPSHOT` and run as `<module>.run()` by
 * `buildNavigatorSnapshotScript()` (portal/fallback/ai-course-navigator.ts).
 */
import { navigatorSnapshot } from '../grounding/navigator'

export function run(): string {
  return navigatorSnapshot()
}
