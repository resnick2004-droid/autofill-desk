/**
 * Entry: a course material page read for grounding. Compiled to `PAGE_MATERIAL_PAGE` and run as `<module>.run({ shareLinks })` by
 * `buildMaterialPageExtractorScript()` (portal/fallback/reactive-grounding.ts).
 */
import { materialPage, type MaterialPageArgs } from '../grounding/material-page'

export function run(args?: MaterialPageArgs): string {
  return materialPage(args)
}
