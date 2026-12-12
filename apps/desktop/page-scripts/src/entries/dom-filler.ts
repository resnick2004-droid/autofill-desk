/**
 * Entry: write every answer at once. Compiled to `PAGE_DOM_FILLER` and run as
 * `<module>.run(<JSON args>)` by `buildFillerScript()` (browser/dom-writer.ts).
 */
import { fillAll, type FillerArgs } from '../writer/filler'

export function run(args: FillerArgs): string {
  return fillAll(args)
}
