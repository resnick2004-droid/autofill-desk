/**
 * What the Study layout audit draws: the app's own shell (sidebar and content column, from the
 * real stylesheet) around the real Study tab, fed by the made-up student in fixture.ts.
 */
import { createRoot, type Root } from 'react-dom/client'
// The stylesheets in the order the app loads them (src/autofill/main.tsx)
import '../../src/autofill/autofill.css'
import '../../src/autofill/study.css'
import { NavIcon } from '../../src/autofill/components/UiPrimitives'
import { StudyTab } from '../../src/autofill/tabs/StudyTab'
import { studyPromptOf } from '../../src/autofill/study-words'
import { makeFakeStudyApi, type AuditVariant } from './fixture'

const NAV = [
  { id: 'automate', label: 'Automate' },
  { id: 'study', label: 'Study' },
  { id: 'stealth', label: 'Stealth' },
  { id: 'settings', label: 'Settings' }
] as const

let root: Root | null = null

async function mount(theme: string, variant: AuditVariant): Promise<void> {
  root?.unmount()
  const api = makeFakeStudyApi(variant)
  window.studyApi = api
  const prompt = studyPromptOf(await api.overview())
  const host = document.getElementById('root') as HTMLElement
  root = createRoot(host)
  root.render(
    <div className="dash" data-theme={theme} data-accent="blue">
      <aside className="dash-sidebar">
        <div className="dash-brand">
          <div className="dash-avatar" aria-hidden="true">
            AS
          </div>
          <div className="dash-brand-text">
            <strong>AutoFill Desk</strong>
            <span>A Student</span>
          </div>
        </div>
        <nav className="dash-nav" aria-label="Main">
          {NAV.map((item) => (
            <button key={item.id} type="button" className={`dash-nav-item ${item.id === 'study' ? 'is-active' : ''}`}>
              <span className="dash-nav-icon">
                <NavIcon name={item.id} />
              </span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      </aside>
      <main className="dash-content">
        {prompt && (
          <div className="notice study-prompt" style={{ marginBottom: 24 }}>
            <span>{prompt.text}</span>
            <button type="button" className="af-btn af-btn--sm">
              Open Study
            </button>
          </div>
        )}
        <StudyTab refreshKey="" focus={null} openAutomate={() => undefined} />
      </main>
    </div>
  )
}

declare global {
  interface Window {
    __audit: { mount: (theme: string, variant: AuditVariant) => Promise<void> }
  }
}
window.__audit = { mount }
