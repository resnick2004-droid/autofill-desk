/**
 * The status bar's handler for a page pop-up's buttons: the ONE place the student's click on OK or
 * Cancel is passed to the page (roadmap A4 part 2). It claims, once, the only function that can
 * answer a pop-up in the app's own browser (`claimStudentPopupAnswer`, browser/transport-owned.ts),
 * so no other code can. It answers only for a message sent by the status bar's own page, for a
 * pop-up id the status bar was shown, with the choice the student clicked. Kept free of `electron`
 * so the test suite can drive the same handler.
 */
import { claimStudentPopupAnswer } from '../services/autofill/browser/transport'

export type StudentPopupAnswerHandler = (event: { sender: unknown }, popupId: unknown, choice: unknown) => Promise<boolean>

export function createStudentPopupAnswerHandler(opts: {
  /** True only for the status bar's own page (the IPC message's sender) */
  isStatusBar: (sender: unknown) => boolean
}): StudentPopupAnswerHandler {
  const passOn = claimStudentPopupAnswer()
  return async (event, popupId, choice) => {
    if (!event || !opts.isStatusBar(event.sender)) return false
    if (typeof popupId !== 'string' || !popupId || (choice !== 'ok' && choice !== 'cancel')) return false
    return (await passOn(popupId, choice)) === 'answered'
  }
}
