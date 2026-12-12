/**
 * Entry: read one written field back. Compiled to `PAGE_SINGLE_FIELD_VERIFY` and run as
 * `<module>.run(<JSON args>)` by `buildSingleFieldVerifyScript()` (browser/dom-writer.ts).
 */
import { verifyOne, type VerifyArgs } from '../writer/single-field'

export function run(args: VerifyArgs): string {
  return verifyOne(args)
}
