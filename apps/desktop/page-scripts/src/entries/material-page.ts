/**
 * Entry: a course material page read for grounding. Compiled to `PAGE_MATERIAL_PAGE` and run as `<module>.run()` by
 * `buildMaterialPageExtractorScript()` (portal/fallback/reactive-grounding.ts).
 */
import { materialPage } from '../grounding/material-page'

export function run(): string {
  return materialPage()
}
