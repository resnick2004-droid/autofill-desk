/**
 * Entry: script-driven table-of-contents entries. Compiled to `PAGE_IN_PAGE_NAV_ENTRIES` and run as `<module>.run()` by
 * `buildInPageNavEntriesScript()` (portal/fallback/reactive-grounding.ts).
 */
import { inPageNavEntries } from '../grounding/in-page-nav'

export function run(): string {
  return inPageNavEntries()
}
