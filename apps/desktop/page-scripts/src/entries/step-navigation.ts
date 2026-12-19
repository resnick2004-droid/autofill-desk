/**
 * Entry: step navigation (launch / advance / final submit). Compiled to `PAGE_STEP_NAVIGATION` and run
 * as `<module>.run(<JSON args>)` by `buildStepNavigationScript()` (portal/mission/page-scripts.ts).
 */
import { stepNavigation, type StepNavigationArgs } from '../portal/step-navigation'

export function run(args: StepNavigationArgs): string {
  return stepNavigation(args)
}
