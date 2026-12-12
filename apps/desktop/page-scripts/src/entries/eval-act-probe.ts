/**
 * Entry: (eval only) the after-click state diagnosis. Compiled to `PAGE_EVAL_ACT_PROBE` and run as `<module>.run()` by
 * `ACT_STATE_PROBE` (eval/act-probe.ts).
 */
import { actStateProbe } from '../eval/act-probe'

export function run(): string {
  return actStateProbe()
}
