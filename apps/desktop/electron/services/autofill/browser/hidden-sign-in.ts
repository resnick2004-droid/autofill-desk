/**
 * A hidden run (hidden-mode.ts, AUTOFILL_HIDDEN=1) keeps every window off screen. A live read of a
 * real portal still needs the student to sign in by hand, so a run started with
 * AUTOFILL_HIDDEN_SHOW_SIGN_IN=1 as well shows the app browser's sign-in window, and only that
 * window: it is made visible and brought forward once when it opens. Every other window stays hidden.
 *
 * Hidden mode replaces the window methods that show or raise a window on the window prototype, so
 * the real ones are handed over here before they are replaced. This module imports nothing from
 * Electron: browser/transport-owned.ts loads under plain node in tests.
 */

export interface RealWindowControls {
  show(win: unknown): void
  focus(win: unknown): void
  /** Brings the app forward, which hidden mode otherwise stops. */
  focusApp(): void
}

let real: RealWindowControls | null = null

/** Called by hidden mode before it replaces the window methods; null forgets them (tests). */
export function rememberRealWindowControls(controls: RealWindowControls | null): void {
  real = controls
}

/**
 * Shows the sign-in window of a hidden run started with AUTOFILL_HIDDEN_SHOW_SIGN_IN=1. Returns
 * whether it was shown; outside hidden mode the window was shown when it was made, and this does
 * nothing.
 */
export function revealSignInWindow(win: { setOpacity(opacity: number): void }, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!real || env.AUTOFILL_HIDDEN_SHOW_SIGN_IN !== '1') return false
  // hidden mode made the window see-through when it was created
  win.setOpacity(1)
  real.show(win)
  real.focus(win)
  real.focusApp()
  return true
}
