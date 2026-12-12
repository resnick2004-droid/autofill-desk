/**
 * Entry: click a question block's own submit control. Compiled to `PAGE_QUESTION_SUBMIT_CLICK` and run as `<module>.run(<JSON args>)` by
 * `clickBrowserQuestionSubmit()` (browser/step-submit.ts).
 */
import { questionSubmitClick, type QuestionSubmitArgs } from '../submit/question-submit'

export function run(args: QuestionSubmitArgs): string {
  return questionSubmitClick(args)
}
