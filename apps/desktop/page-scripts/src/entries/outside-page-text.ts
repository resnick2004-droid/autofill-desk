/**
 * Entry: a page's whole readable text. Compiled to `PAGE_OUTSIDE_PAGE_TEXT` and run as `<module>.run()` by
 * `OUTSIDE_PAGE_TEXT_SCRIPT` (portal/course/course-context.ts).
 */
import { outsidePageText } from '../course/outside-page-text'

export function run(): string {
  return outsidePageText()
}
