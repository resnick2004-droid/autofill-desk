/**
 * Updates & help bridge (PLAN.md G3): the update check, opening a newer version's download, and
 * the problem report. The only request that leaves the computer is the update check, to this
 * build's update address; the report is saved, never sent.
 * Every request carries no input: nothing the page sends is read.
 */
import { app, ipcMain, shell, Notification } from 'electron'
import { DIAGNOSTICS_CHANNELS, type AutoFillLogEntry, type AutoFillState, type UpdateCheckResult } from '@copilot/shared'
import { buildProblemReport, saveProblemReport } from '../services/diagnostics/problem-report'
import { isEvalMode } from '../services/autofill/eval/eval-mode'
import { UPDATE_FEED_URL, checkForUpdate, type FetchLike } from '../services/diagnostics/update-check'

export interface DiagnosticsDeps {
  crashLogDir: string
  appVersion: string
  platform: string
  arch?: string
  feedUrl: string | undefined
  fetchImpl: FetchLike
  logs: () => readonly AutoFillLogEntry[]
  /** Names the app knows, hidden in the report (`privateNamesOf`) */
  privateNames: () => readonly (string | undefined | null)[]
  downloadsDir: () => string
  openExternal: (url: string) => Promise<void>
  showInFolder: (path: string) => void
}

/** What each channel does (no Electron in it, so the tests call it directly). */
export function diagnosticsRequestHandlers(deps: DiagnosticsDeps): Record<string, () => unknown> & {
  checkNow: () => Promise<UpdateCheckResult>
} {
  let last: UpdateCheckResult | null = null
  let downloadUrl: string | undefined
  /** The report the student was last shown: Save writes exactly this, never a newer one */
  let shown: string | null = null
  const checkNow = async (): Promise<UpdateCheckResult> => {
    const outcome = await checkForUpdate({
      feedUrl: deps.feedUrl,
      currentVersion: deps.appVersion,
      platform: deps.platform,
      arch: deps.arch,
      fetchImpl: deps.fetchImpl
    })
    last = outcome.result
    downloadUrl = outcome.downloadUrl
    return outcome.result
  }
  return {
    checkNow,
    [DIAGNOSTICS_CHANNELS.VERSION]: () => deps.appVersion,
    [DIAGNOSTICS_CHANNELS.CHECK_FOR_UPDATE]: checkNow,
    [DIAGNOSTICS_CHANNELS.LAST_UPDATE_CHECK]: () => last,
    [DIAGNOSTICS_CHANNELS.OPEN_UPDATE]: async () => {
      if (last?.status !== 'newer' || !downloadUrl) return false
      // A release published since the last check would make the old versioned file a 404 page
      await checkNow()
      if (last?.status !== 'newer' || !downloadUrl) return false
      await deps.openExternal(downloadUrl)
      return true
    },
    [DIAGNOSTICS_CHANNELS.BUILD_PROBLEM_REPORT]: () => {
      const report = buildProblemReport({
        crashLogDir: deps.crashLogDir,
        appVersion: deps.appVersion,
        logs: deps.logs(),
        privateNames: deps.privateNames()
      })
      shown = report.text
      return report
    },
    [DIAGNOSTICS_CHANNELS.SAVE_PROBLEM_REPORT]: () => {
      if (shown === null) return { ok: false, error: 'Make the report first, then save it.' }
      const saved = saveProblemReport(shown, deps.downloadsDir())
      if (saved.ok && saved.path) deps.showInFolder(saved.path)
      return { ok: saved.ok, shownPath: saved.shownPath, error: saved.error }
    }
  }
}

/** Every name the app knows about the student and their school, to hide in a problem report. */
export function privateNamesOf(state: AutoFillState): Array<string | undefined> {
  const names: Array<string | undefined> = [state.profileName, state.portalHomeUrl]
  for (const c of state.courseMap ?? []) names.push(c.name, c.workLabel, c.courseUrl, c.workUrl)
  for (const s of state.portalSources ?? []) names.push(s.name, s.url)
  for (const i of state.mission?.items ?? []) names.push(i.title, i.course)
  return names
}

/** The update address: this build's own, or `AUTOFILL_UPDATE_FEED_URL` (tests, a release rehearsal). */
export function updateFeedUrl(): string {
  return process.env.AUTOFILL_UPDATE_FEED_URL?.trim() || UPDATE_FEED_URL
}

/**
 * Registers the bridge and checks for a newer version once, a little after start. A newer version
 * is told once per launch in a system notice; Settings → Updates & help shows the same.
 */
export function registerDiagnosticsIpcHandlers(opts: {
  crashLogDir: string
  logs: () => readonly AutoFillLogEntry[]
  privateNames: () => readonly (string | undefined | null)[]
}): void {
  const handlers = diagnosticsRequestHandlers({
    crashLogDir: opts.crashLogDir,
    appVersion: app.getVersion(),
    platform: process.platform,
    // An Intel build running translated on Apple silicon should be offered the Apple silicon installer
    arch: app.runningUnderARM64Translation ? 'arm64' : process.arch,
    feedUrl: updateFeedUrl(),
    fetchImpl: (url, init) => fetch(url, init),
    logs: opts.logs,
    privateNames: opts.privateNames,
    downloadsDir: () => app.getPath('downloads'),
    openExternal: (url) => shell.openExternal(url),
    showInFolder: (path) => shell.showItemInFolder(path)
  })
  for (const channel of Object.values(DIAGNOSTICS_CHANNELS)) {
    const handler = handlers[channel]
    ipcMain.handle(channel, () => handler())
  }
  // Dev, eval and simulated-student runs never contact the update address on their own
  if (!updateFeedUrl() || !app.isPackaged || isEvalMode()) return
  setTimeout(() => {
    void handlers.checkNow().then((result) => {
      if (result.status !== 'newer' || !Notification.isSupported()) return
      new Notification({
        title: 'A new AutoFill Desk is out',
        body: `Version ${result.latestVersion} is ready (you have ${result.currentVersion}). Settings → Updates & help downloads it.`
      }).show()
    })
  }, 15_000).unref?.()
}
