/**
 * Entry: the answer fields the app sees on a page, for the dev harness. Compiled to
 * `PAGE_TAB_FIELDS` and run as `<module>.run()` by `buildTabFieldsScript()`
 * (electron/.../browser/tab-fields.ts). Reads only.
 */
import { readTabFields } from '../browser/tab-fields'

export function run(): string {
  return readTabFields()
}
