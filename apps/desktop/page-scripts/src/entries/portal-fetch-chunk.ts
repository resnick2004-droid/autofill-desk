/**
 * Entry: one slice of its bytes as base64. Compiled to `PAGE_PORTAL_FETCH_CHUNK` and run as `<module>.run(<JSON args>)` by
 * `createTabPortalFetch()` (portal/course/portal-fetch-tab.ts).
 */
import { portalFetchChunk, type PortalFetchChunkArgs } from '../course/portal-fetch'

export function run(args: PortalFetchChunkArgs): string {
  return portalFetchChunk(args)
}
