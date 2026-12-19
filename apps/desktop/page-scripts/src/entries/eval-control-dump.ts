/**
 * Entry: (eval only) every form control in a fixed walk. Compiled to `PAGE_EVAL_CONTROL_DUMP` and run as `<module>.run()` by
 * `CONTROL_DUMP_SCRIPT` (eval/delivery-observe.ts).
 */
import { controlDump } from '../eval/control-dump'

export function run(): string {
  return controlDump()
}
