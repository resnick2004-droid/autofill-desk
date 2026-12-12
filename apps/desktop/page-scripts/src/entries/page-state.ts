/**
 * Entry: the app browser's page-settled probe. Compiled to `PAGE_PAGE_STATE` and run as `<module>.run()` by
 * `waitForOwnedReady()` (browser/transport-owned.ts).
 */
import { pageState } from '../browser/page-state'

export function run(): string {
  return pageState()
}
