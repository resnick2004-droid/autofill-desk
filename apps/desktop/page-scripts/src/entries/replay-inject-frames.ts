/**
 * Entry: (quality tooling only) put saved frames back into a replayed page. Compiled to `PAGE_REPLAY_INJECT_FRAMES` and run as `<module>.run(<JSON args>)` by
 * `injectFramesScript()` (scripts/quality/case-replay.ts).
 */
import { injectFrames, type InjectFramesArgs } from '../quality/inject-frames'

export function run(args: InjectFramesArgs): Promise<string> {
  return injectFrames(args)
}
