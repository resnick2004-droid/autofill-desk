import { useEffect, useState } from 'react'
import type React from 'react'
import type { ProblemReportPreview, UpdateCheckResult } from '@copilot/shared'

/** How often an open Settings re-reads the app's own start-up update check. */
const LAST_CHECK_POLL_MS = 20_000

/** The update line in plain words. */
function updateLine(r: UpdateCheckResult | null, checking: boolean): string {
  if (checking) return 'Checking for a newer version…'
  if (!r) return 'Not checked yet.'
  switch (r.status) {
    case 'not-set-up':
      return 'This copy has no update address yet, so it cannot look for newer versions.'
    case 'current':
      return 'You have the newest version.'
    case 'newer':
      return `Version ${r.latestVersion} is out.`
    case 'unreachable':
      return 'Could not reach the update address. Check your connection and try again.'
  }
}

/**
 * Settings → Updates & help (PLAN.md G3): the version, a check for a newer one, and a problem
 * report the student reads first and then saves or copies to send to whoever helps them. Nothing
 * here sends the report anywhere.
 */
export function UpdatesHelpCard(): React.JSX.Element {
  const api = window.diagnosticsApi
  const [version, setVersion] = useState('')
  const [update, setUpdate] = useState<UpdateCheckResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [report, setReport] = useState<ProblemReportPreview | null>(null)
  const [reportNote, setReportNote] = useState('')

  useEffect(() => {
    if (!api) return
    void api.version().then(setVersion, () => undefined)
    // The app checks once a little after start: read its answer now and again while Settings is open
    const readLast = (): void => {
      void api.lastUpdateCheck().then(
        (r) => {
          if (r) setUpdate((cur) => cur ?? r)
        },
        () => undefined
      )
    }
    readLast()
    const timer = window.setInterval(readLast, LAST_CHECK_POLL_MS)
    return () => window.clearInterval(timer)
  }, [api])

  if (!api) return <></>

  const check = async (): Promise<void> => {
    setChecking(true)
    try {
      setUpdate(await api.checkForUpdate())
    } catch {
      setUpdate((cur) => ({ status: 'unreachable', currentVersion: cur?.currentVersion ?? version, checkedAt: new Date().toISOString() }))
    } finally {
      setChecking(false)
    }
  }

  const makeReport = async (): Promise<void> => {
    setReportNote('')
    try {
      setReport(await api.buildProblemReport())
    } catch {
      setReportNote('The report could not be made. Try again.')
    }
  }

  /** Saves exactly the report shown above (the app keeps that one), never a newer one */
  const save = async (): Promise<void> => {
    try {
      const saved = await api.saveProblemReport()
      setReportNote(saved.ok ? `Saved to ${saved.shownPath}.` : saved.error || 'The report could not be saved.')
    } catch {
      setReportNote('The report could not be saved. Use Copy instead.')
    }
  }

  const download = async (): Promise<void> => {
    try {
      if (!(await api.openUpdate())) setUpdate(null)
    } catch {
      setUpdate(null)
    }
  }

  const copy = async (): Promise<void> => {
    if (!report) return
    try {
      await navigator.clipboard.writeText(report.text)
      setReportNote('Copied. Paste it into an email or message.')
    } catch {
      setReportNote('Could not copy. Use Save as file instead.')
    }
  }

  return (
    <section className="bento-card settings-card" id="settings-help" aria-labelledby="settings-help-title">
      <div className="bento-card-head">
        <div>
          <h2 className="bento-card-title" id="settings-help-title">
            Updates &amp; help
          </h2>
          <p className="bento-card-sub">Your version, and a report to send when something goes wrong</p>
        </div>
      </div>
      <div className="row-list">
        <div className="af-row">
          <div className="af-row-label">
            <span>{version ? `Version ${version}` : 'Version'}</span>
            <small aria-live="polite">{updateLine(update, checking)}</small>
          </div>
          <div className="af-inline-compact">
            {update?.status === 'newer' && (
              <button type="button" className="af-btn af-btn--secondary af-btn--sm" onClick={() => void download()}>
                Download
              </button>
            )}
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" disabled={checking} onClick={() => void check()}>
              Check for updates
            </button>
          </div>
        </div>
        <div className="af-row">
          <div className="af-row-label">
            <span>Problem report</span>
            <small>
              What the app did recently and any crash details. Keys, sign-ins and web addresses are taken out, and so
              are your name, your courses and tasks, and anything in quotes. Read it before you send it: the app sends
              nothing.
            </small>
          </div>
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void makeReport()}>
            {report ? 'Make it again' : 'Make a report'}
          </button>
        </div>
        {report && (
          <div className="row-block">
            <pre className="settings-report" tabIndex={0} aria-label="Problem report">
              {report.text}
            </pre>
            <div className="af-inline-compact">
              <button type="button" className="af-btn af-btn--secondary af-btn--sm" onClick={() => void save()}>
                Save as file
              </button>
              <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void copy()}>
                Copy
              </button>
              {reportNote && (
                <small className="af-hint" aria-live="polite">
                  {reportNote}
                </small>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
