/**
 * Entry: scroll to the bottom and back before the scout. Compiled to `PAGE_SCROLL_HYDRATE` and run as `<module>.run()` by
 * `captureExternalPortalScout()` (browser/transport-owned.ts, browser/transport-applescript.ts).
 */
import { scrollHydrate } from '../browser/page-state'

export function run(): string {
  return scrollHydrate()
}
