import { app, BrowserWindow } from 'electron'
import { createEvalTap } from './eval/llm-tap'
import { setLlmInterceptor } from './llm-router'
import { canvasInventoryReply, openEditorReply, postButtonReply } from './eval/inventory-reply'
import { isOpenWritingEditorStep, TASK_STEP_SYSTEM_INSTRUCTION } from './portal-autopilot'
import { COURSE_INVENTORY_SYSTEM_INSTRUCTION } from './portal/course/course-discovery'
import { rememberRealWindowControls } from './browser/hidden-sign-in'

/**
 * Runs the app (or a test run) without ever putting a window on screen or taking focus from the
 * person at the computer: AUTOFILL_HIDDEN=1 in an unpackaged build. Windows still exist and draw
 * (pictures of them are taken from their own page, not the screen), but showing, focusing and
 * raising them do nothing, the Dock icon stays hidden and a window made visible at creation is
 * hidden again at once. A packaged app never reads this. With AUTOFILL_HIDDEN_SHOW_SIGN_IN=1 too, the
 * app browser's sign-in window is the one exception (browser/hidden-sign-in.ts).
 */
export function installHiddenMode(): boolean {
  if (app.isPackaged || process.env.AUTOFILL_HIDDEN !== '1') return false
  const proto = BrowserWindow.prototype as unknown as Record<string, unknown>
  const realShow = proto.show as (this: unknown) => void
  const realFocus = proto.focus as (this: unknown) => void
  const realAppFocus = app.focus.bind(app)
  rememberRealWindowControls({
    show: (win) => realShow.call(win),
    focus: (win) => realFocus.call(win),
    focusApp: () => realAppFocus({ steal: true })
  })
  for (const name of ['show', 'showInactive', 'focus', 'moveTop', 'restore', 'maximize', 'setFullScreen', 'setAlwaysOnTop']) {
    proto[name] = (): void => undefined
  }
  app.focus = (): void => undefined
  app.dock?.hide()
  app.on('browser-window-created', (_event, win) => {
    // hide() is the one call left that is not patched; a window created with show: true is hidden again
    win.setOpacity(0)
    win.hide()
  })
  return true
}

/**
 * AUTOFILL_STAND_IN_AI=1 in an unpackaged build: every model request is answered by the eval's own
 * stand-in (eval/llm-tap.ts, replay mode, no cassette) and none leaves the machine, so a practice
 * run can check that the app handles answers with no AI key and no spend. Real course reading
 * still runs (unlike MOCK_SOLVER, which replaces it with the mock portal's).
 */
export function installStandInAi(): boolean {
  if (app.isPackaged || process.env.AUTOFILL_STAND_IN_AI !== '1') return false
  const tap = createEvalTap({ caseId: 'stand-in-run', mode: 'replay' })
  setLlmInterceptor(async (req) => {
    if (req.systemInstruction === COURSE_INVENTORY_SYSTEM_INSTRUCTION) {
      return { text: canvasInventoryReply(req.promptText), provider: 'gemini', model: 'stand-in', usedBackup: false }
    }
    if (req.systemInstruction === TASK_STEP_SYSTEM_INSTRUCTION && isOpenWritingEditorStep(req)) {
      return { text: openEditorReply(req.promptText), provider: 'gemini', model: 'stand-in', usedBackup: false }
    }
    if (req.systemInstruction === TASK_STEP_SYSTEM_INSTRUCTION) {
      return { text: postButtonReply(req.promptText), provider: 'gemini', model: 'stand-in', usedBackup: false }
    }
    return tap.intercept(req)
  })
  return true
}
