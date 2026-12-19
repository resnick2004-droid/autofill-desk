/**
 * Entry: the field extractor. Compiled to `PAGE_FIELD_EXTRACTOR` (page-bundle.generated.ts) and run
 * as `<module>.run(<JSON args>)` by `buildExtractorScript()` (browser/dom-extractor.ts).
 */
import type { FieldExtractorArgs } from '../field-extractor/context'
import { extractFields } from '../field-extractor/extract'

export function run(args: FieldExtractorArgs): string {
  return extractFields(args)
}
