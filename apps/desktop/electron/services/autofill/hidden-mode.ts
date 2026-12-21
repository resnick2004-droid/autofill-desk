import { app, BrowserWindow } from 'electron'

/**
 * Runs the app (or a test run) without ever putting a window on screen or taking focus from the
 * person at the computer: AUTOFILL_HIDDEN=1 in an unpackaged build. Windows still exist and draw
 * (pictures of them are taken from their own page, not the screen), but showing, focusing and
 * raising them do nothing, the Dock icon stays hidden and a window made visible at creation is
 * hidden again at once. A packaged app never reads this.
 */
export function installHiddenMode(): boolean {
  if (app.isPackaged || process.env.AUTOFILL_HIDDEN !== '1') return false
  const proto = BrowserWindow.prototype as unknown as Record<string, unknown>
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
