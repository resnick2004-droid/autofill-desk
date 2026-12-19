/**
 * Entry: the text of a page's account menu. Compiled to `PAGE_ACCOUNT_MENU_TEXT` and run as `<module>.run()` by
 * `ACCOUNT_MENU_TEXT_SCRIPT` (portal/course/course-context.ts).
 */
import { accountMenuText } from '../course/account-menu'

export function run(): string {
  return accountMenuText()
}
