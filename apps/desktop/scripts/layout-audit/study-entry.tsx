/**
 * What the layout audit draws: the app itself (AutoFillApp, its six tabs and real stylesheets),
 * fed by the made-up student in fixture.ts through stand-ins for the two bridges. Every bridge
 * call that would read or change something resolves to nothing; no portal, no model, no file.
 */
import { createRoot, type Root } from 'react-dom/client'
import type { AutoFillBridgeApi } from '@copilot/shared'
// The stylesheets in the order the app loads them (src/autofill/main.tsx)
import '../../src/autofill/autofill.css'
import '../../src/autofill/study.css'
import '../../src/autofill/design/tokens.css'
import '../../src/autofill/design/bento.css'
import AutoFillApp from '../../src/autofill/AutoFillApp'
import { fakeState, makeFakeStudyApi, type AuditVariant } from './fixture'

let root: Root | null = null

function fakeAutofillApi(variant: AuditVariant, theme: string): AutoFillBridgeApi {
  const state = fakeState(variant, theme)
  return new Proxy({} as AutoFillBridgeApi, {
    get: (_target, key) => {
      if (key === 'platform') return 'darwin'
      if (key === 'getState') return async () => state
      // Settings checks the school sign-in once when AutoFill Desk's own browser is chosen
      if (key === 'checkSchoolSignIn') return async () => state.schoolSignIn
      if (typeof key === 'string' && /^on[A-Z]/.test(key)) return () => () => undefined
      return async () => null
    }
  })
}

async function mount(theme: string, variant: AuditVariant): Promise<void> {
  root?.unmount()
  window.studyApi = makeFakeStudyApi(variant)
  window.autofillApi = fakeAutofillApi(variant, theme)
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
