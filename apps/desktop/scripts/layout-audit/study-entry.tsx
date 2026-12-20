/**
 * What the layout audit draws: the app itself (AutoFillApp, its six tabs and real stylesheets),
 * fed by the made-up student in fixture.ts through stand-ins for the bridges. Every bridge
 * call that would read or change something resolves to nothing; no portal, no model, no file.
 */
import { createRoot, type Root } from 'react-dom/client'
import type { AutoFillBridgeApi, DiagnosticsBridgeApi } from '@copilot/shared'
// The stylesheets in the order the app loads them (src/autofill/main.tsx)
import '../../src/autofill/autofill.css'
import '../../src/autofill/study.css'
import '../../src/autofill/design/tokens.css'
import '../../src/autofill/design/bento.css'
import '../../src/autofill/design/courses.css'
import '../../src/autofill/design/homework.css'
import '../../src/autofill/study-page.css'
import AutoFillApp from '../../src/autofill/AutoFillApp'
import { AUDIT_ACTION_LOG, fakeState, makeFakeStudyApi, type AuditVariant } from './fixture'

let root: Root | null = null

function fakeAutofillApi(variant: AuditVariant, theme: string): AutoFillBridgeApi {
  const state = fakeState(variant, theme)
  return new Proxy({} as AutoFillBridgeApi, {
    get: (_target, key) => {
      if (key === 'platform') return 'darwin'
      if (key === 'getState') return async () => state
      // Settings checks the school sign-in once when AutoFill Desk's own browser is chosen
      if (key === 'getActionLog') return async () => AUDIT_ACTION_LOG
      if (key === 'checkSchoolSignIn') return async () => state.schoolSignIn
      if (typeof key === 'string' && /^on[A-Z]/.test(key)) return () => () => undefined
      return async () => null
    }
  })
}

/** Settings → Updates & help: a newer version out, and a report long enough to scroll. */
function fakeDiagnosticsApi(): DiagnosticsBridgeApi {
  const current = '1.0.0'
  const checkedAt = '2026-12-19T12:00:00.000Z'
  const lines = ['=== AutoFill Desk Sanitized Problem Report ===', 'App Version: 1.0.0', 'Platform: darwin (arm64)', '']
  for (let i = 0; i < 40; i++) lines.push(`2026-12-19T10:${String(i).padStart(2, '0')}:00.000Z INFO [Autopilot 1/1] Opening "…" (HIST-210)… https://school.example.edu/courses/1/assignments/3`)
  const text = lines.join('\n')
  return {
    version: async () => current,
    checkForUpdate: async () => ({ status: 'newer', currentVersion: current, latestVersion: '1.1.0', checkedAt }),
    lastUpdateCheck: async () => ({ status: 'newer', currentVersion: current, latestVersion: '1.1.0', checkedAt }),
    openUpdate: async () => false,
    buildProblemReport: async () => ({ text, bytes: text.length }),
    saveProblemReport: async () => ({ ok: true, shownPath: '~/Downloads/AutoFill-Desk-problem-report.txt' })
  }
}

async function mount(theme: string, variant: AuditVariant): Promise<void> {
  root?.unmount()
  window.studyApi = makeFakeStudyApi(variant)
  window.autofillApi = fakeAutofillApi(variant, theme)
  window.diagnosticsApi = fakeDiagnosticsApi()
  const host = document.getElementById('root') as HTMLElement
  root = createRoot(host)
  root.render(<AutoFillApp />)
}

declare global {
  interface Window {
    __audit: { mount: (theme: string, variant: AuditVariant) => Promise<void> }
  }
}
window.__audit = { mount }
