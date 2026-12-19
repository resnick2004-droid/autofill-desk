/**
 * Entry: one screen down for the screenshot reader. Compiled to `PAGE_SCROLL_PAGE_DOWN` and run as `<module>.run()` by
 * the screen reader's `pageDown` (controller.ts).
 */
import { scrollPageDown } from '../browser/page-state'

export function run(): string {
  return scrollPageDown()
}
