/**
 * Entry: the student's-browser page-settled probe after a navigation. Compiled to `PAGE_NAVIGATION_STATE` and run as `<module>.run()` by
 * `navigateBrowserTabAndWait()` (browser/transport-applescript.ts).
 */
import { navigationState } from '../browser/page-state'

export function run(): string {
  return navigationState()
}
