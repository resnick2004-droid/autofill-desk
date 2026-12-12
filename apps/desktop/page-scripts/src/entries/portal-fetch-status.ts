/**
 * Entry: whether that GET finished. Compiled to `PAGE_PORTAL_FETCH_STATUS` and run as `<module>.run(<JSON args>)` by
 * `createTabPortalFetch()` (portal/course/portal-fetch-tab.ts).
 */
import { portalFetchStatus, type PortalFetchKeyArgs } from '../course/portal-fetch'

export function run(args: PortalFetchKeyArgs): string {
  return portalFetchStatus(args)
}
