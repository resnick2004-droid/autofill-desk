/**
 * Entry: the portal scroll sweep. Compiled to `PAGE_PORTAL_SCROLL_SWEEP` and run as `<module>.run()`
 * by `buildPortalScrollSweepScript()` (portal/mission/page-scripts.ts); the call is a promise resolving to 'ok'.
 */
import { scrollSweep } from '../portal/scroll-sweep'

export function run(): Promise<string> {
  return scrollSweep()
}
