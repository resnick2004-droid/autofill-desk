/**
 * Entry: click a control the action map stamped. Compiled to `PAGE_CLICK_NAV_ELEMENT` and run as
 * `<module>.run(<JSON args>)` by `buildClickNavElementScript()` (portal/mission/page-scripts.ts).
 */
import { clickNavElement, type ClickNavArgs } from '../portal/click-nav'

export function run(args: ClickNavArgs): string {
  return clickNavElement(args)
}
