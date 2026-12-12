/**
 * Entry: the universal action map. Compiled to `PAGE_ACTION_MAP` and run as `<module>.run()` by
 * `buildUniversalActionMapScript()` (portal/page-scripts.ts).
 *
 * The structural checks the map runs on each control (payment fields and forms, controls that post
 * answers) are exported too, exactly as compiled here, so the parity suites can compare them with the
 * hand-written originals on every element of a page (scripts/tests/extractor-parity.test.ts).
 */
import { actionMap } from '../portal/action-map'

export function run(): string {
  return actionMap()
}

export { afPayInForm, afPayIsField } from '../shared/payment'
export { afPostSendsAnswers } from '../shared/answer-post'
