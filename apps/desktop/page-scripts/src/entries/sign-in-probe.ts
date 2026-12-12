/**
 * Entry: the sign-in probe, run in every frame. Compiled to `PAGE_SIGN_IN_PROBE` and run as `<module>.run()` by
 * `SIGN_IN_PROBE_SCRIPT` (browser/app-browser-start.ts).
 */
import { signInProbe } from '../browser/sign-in-probe'

export function run(): string {
  return signInProbe()
}
