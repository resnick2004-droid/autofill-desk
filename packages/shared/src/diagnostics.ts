/**
 * Updates & help contract (PLAN.md G3): the app's version, whether a newer one is out, and a problem
 * report the student reads before they share it. Plain data only, so it crosses the bridge as it
 * is. The work behind it is in the desktop app (`electron/services/diagnostics/`).
 */

export const DIAGNOSTICS_CHANNELS = {
  VERSION: 'diagnostics:version',
  CHECK_FOR_UPDATE: 'diagnostics:check-for-update',
  LAST_UPDATE_CHECK: 'diagnostics:last-update-check',
  OPEN_UPDATE: 'diagnostics:open-update',
  BUILD_PROBLEM_REPORT: 'diagnostics:build-problem-report',
  SAVE_PROBLEM_REPORT: 'diagnostics:save-problem-report'
} as const

/**
 * What an update check found. `not-set-up`: this build has no update address (none is chosen until
 * releases are published). `unreachable`: the address did not answer with a version.
 */
export type UpdateCheckResult =
  | { status: 'not-set-up'; currentVersion: string }
  | { status: 'current'; currentVersion: string; latestVersion: string; checkedAt: string }
  | { status: 'newer'; currentVersion: string; latestVersion: string; releaseDate?: string; checkedAt: string }
  | { status: 'unreachable'; currentVersion: string; checkedAt: string }

/** A problem report, built for the student to read first: nothing is sent anywhere. */
export interface ProblemReportPreview {
  text: string
  bytes: number
}

export interface SavedProblemReport {
  ok: boolean
  /** Where the file was saved, home folder shown as ~ */
  shownPath?: string
  error?: string
}

export interface DiagnosticsBridgeApi {
  /** This app's version, as the student sees it */
  version: () => Promise<string>
  /** Asks the update address now. */
  checkForUpdate: () => Promise<UpdateCheckResult>
  /** The last check's answer (the app checks once at start), or null before any. */
  lastUpdateCheck: () => Promise<UpdateCheckResult | null>
  /** Opens the newer version's download in the student's web browser. */
  openUpdate: () => Promise<boolean>
  buildProblemReport: () => Promise<ProblemReportPreview>
  /** Saves the report to Downloads and shows it in Finder / Explorer. */
  saveProblemReport: () => Promise<SavedProblemReport>
}
