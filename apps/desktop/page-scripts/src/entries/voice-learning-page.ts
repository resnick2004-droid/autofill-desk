/**
 * Entry: one page read for the student's writing voice. Compiled to `PAGE_VOICE_LEARNING_PAGE` and run as `<module>.run(<JSON args>)` by
 * `buildVoiceLearningPageScript()` (portal/writing/voice-learning.ts).
 */
import { voicePage, type VoicePageArgs } from '../writing/voice-page'

export function run(args: VoicePageArgs): string {
  return voicePage(args)
}
