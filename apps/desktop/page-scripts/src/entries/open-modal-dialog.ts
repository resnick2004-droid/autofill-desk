/**
 * Entry: a dialog the page has opened over itself. Compiled to `PAGE_OPEN_MODAL_DIALOG` and run as `<module>.run()` by
 * `buildOpenModalDialogScript()` (browser/page-dialog.ts).
 */
import { openModalDialog } from '../browser/modal-dialog'

export function run(): string {
  return openModalDialog()
}
