/**
 * Entry: count boxes the app wrote that still hold text. Compiled to `PAGE_UNSAVED_APP_WORK` and run as `<module>.run()` by
 * `buildUnsavedAppWorkScript()` (browser/page-dialog.ts).
 */
import { unsavedAppWork } from '../browser/unsaved-work'

export function run(): string {
  return unsavedAppWork()
}
