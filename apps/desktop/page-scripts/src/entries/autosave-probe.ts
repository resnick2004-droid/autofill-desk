/**
 * Entry: the autosave probe. Compiled to `PAGE_AUTOSAVE_PROBE` and run as `<module>.run(<JSON args>)`
 * by `buildAutosaveProbeScript()` (browser/autosave-guard.ts).
 */
import { autosaveProbe, type AutosaveProbeArgs } from '../autosave/probe'

export function run(args: AutosaveProbeArgs): string {
  return autosaveProbe(args)
}
