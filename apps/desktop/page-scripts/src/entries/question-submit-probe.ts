/**
 * Entry: the page state read while a question submit is answered. Compiled to `PAGE_QUESTION_SUBMIT_PROBE` and run as `<module>.run(<JSON args>)` by
 * `clickBrowserQuestionSubmit()` (browser/step-submit.ts).
 */
import { questionSubmitProbe, type QuestionSubmitArgs } from '../submit/question-submit'

export function run(args: QuestionSubmitArgs): string {
  return questionSubmitProbe(args)
}
