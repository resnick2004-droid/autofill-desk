/**
 * Entry: begin a GET to the page's own origin. Compiled to `PAGE_PORTAL_FETCH_START` and run as `<module>.run(<JSON args>)` by
 * `createTabPortalFetch()` (portal/course/portal-fetch-tab.ts).
 */
import { portalFetchStart, type PortalFetchStartArgs } from '../course/portal-fetch'

export function run(args: PortalFetchStartArgs): string {
  return portalFetchStart(args)
}
