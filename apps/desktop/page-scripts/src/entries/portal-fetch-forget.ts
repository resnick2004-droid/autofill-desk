/**
 * Entry: drop its bytes. Compiled to `PAGE_PORTAL_FETCH_FORGET` and run as `<module>.run(<JSON args>)` by
 * `createTabPortalFetch()` (portal/course/portal-fetch-tab.ts).
 */
import { portalFetchForget, type PortalFetchKeyArgs } from '../course/portal-fetch'

export function run(args: PortalFetchKeyArgs): string {
  return portalFetchForget(args)
}
