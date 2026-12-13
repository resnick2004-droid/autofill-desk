/**
 * Entry: put one answer field back to the state read before the app wrote into it. Compiled to
 * `PAGE_FIELD_STATE_RESTORE` and run as `<module>.run(<JSON args>)` by
 * `buildFieldStateRestoreScript()` (browser/field-restore.ts).
 */
import { restoreFieldState, type FieldRestoreArgs } from '../writer/restore'

export function run(args: FieldRestoreArgs): string {
  return restoreFieldState(args)
}
