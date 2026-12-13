/**
 * Entry: one answer field's state before the app writes into it (and a choice's own `value`).
 * Compiled to `PAGE_FIELD_STATE_READ` and run as `<module>.run(<JSON args>)` by
 * `buildFieldStateReadScript()` (browser/field-restore.ts). Read only.
 */
import { readFieldState, type FieldStateArgs } from '../writer/restore'

export function run(args: FieldStateArgs): string {
  return readFieldState(args)
}
