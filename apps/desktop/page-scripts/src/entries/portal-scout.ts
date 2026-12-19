/**
 * Entry: the portal scout. Compiled to `PAGE_PORTAL_SCOUT` and run as `<module>.run()` by
 * `buildPortalScoutScript()` (portal/mission/page-scripts.ts).
 */
import { portalScout } from '../portal/scout'

export function run(): string {
  return portalScout()
}
