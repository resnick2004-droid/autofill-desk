/**
 * Entry: click one table-of-contents entry by its text. Compiled to `PAGE_IN_PAGE_NAV_CLICK` and run as `<module>.run(<JSON args>)` by
 * `buildClickInPageNavEntryScript()` (portal/fallback/reactive-grounding.ts).
 */
import { inPageNavClick, type InPageNavClickArgs } from '../grounding/in-page-nav'

export function run(args: InPageNavClickArgs): string {
  return inPageNavClick(args)
}
