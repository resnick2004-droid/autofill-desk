/**
 * Entry: the error messages a page shows (after a hand-in). Compiled to `PAGE_PAGE_ERRORS` and run as
 * `<module>.run()` by `readBrowserPageErrors()` (browser/step-submit.ts).
 */
import { pageErrors } from '../submit/page-error'

export function run(): string {
  return pageErrors()
}
