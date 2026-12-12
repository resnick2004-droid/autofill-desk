/**
 * Entry: the universal action map. Compiled to `PAGE_ACTION_MAP` and run as `<module>.run()` by
 * `buildUniversalActionMapScript()` (portal/mission/page-scripts.ts).
 */
import { actionMap } from '../portal/action-map'

export function run(): string {
  return actionMap()
}
