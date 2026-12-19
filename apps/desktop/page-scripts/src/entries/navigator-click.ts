/**
 * Entry: click one numbered element. Compiled to `PAGE_NAVIGATOR_CLICK` and run as `<module>.run(<JSON args>)` by
 * `buildNavigatorClickScript()` (portal/fallback/ai-course-navigator.ts).
 */
import { navigatorClick, type NavigatorClickArgs } from '../grounding/navigator'

export function run(args: NavigatorClickArgs): string {
  return navigatorClick(args)
}
