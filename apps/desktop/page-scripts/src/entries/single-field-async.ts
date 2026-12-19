/**
 * Entry: one field, animated, awaited in the page. Compiled to `PAGE_SINGLE_FIELD_ASYNC` and run as
 * `<module>.run(<JSON args>)` by `buildSingleFieldAsyncScript()` (browser/dom-writer.ts); the call is
 * a promise resolving to the result JSON (Electron `executeJavaScript` awaits it).
 */
import { fillOneAnimated, type SingleFieldArgs } from '../writer/single-field'

export function run(args: SingleFieldArgs): Promise<string> {
  return fillOneAnimated(args)
}
