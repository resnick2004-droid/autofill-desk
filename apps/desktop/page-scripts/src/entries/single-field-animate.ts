/**
 * Entry: one field, animated with page timers, returning at once (AppleScript does not await a
 * promise). Compiled to `PAGE_SINGLE_FIELD_ANIMATE` and run as `<module>.run(<JSON args>)` by
 * `buildSingleFieldAnimateStartScript()` (browser/dom-writer.ts).
 */
import { startOneAnimated, type SingleFieldArgs } from '../writer/single-field'

export function run(args: SingleFieldArgs): string {
  return startOneAnimated(args)
}
