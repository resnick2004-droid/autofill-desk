import type {
  AutoFillBridgeApi,
  AutoFillOverlayBridgeApi,
  DiagnosticsBridgeApi,
  HudBridgeApi,
  StudyBridgeApi
} from '@copilot/shared'

declare global {
  interface Window {
    hudApi: HudBridgeApi
    /** Only present in the Main Dashboard / AutoFill Studio window */
    autofillApi?: AutoFillBridgeApi
    /** The Study tab's bridge; present in the same window */
    studyApi?: StudyBridgeApi
    /** Settings → Updates & help; present in the same window */
    diagnosticsApi?: DiagnosticsBridgeApi
    /** Only present in the floating Assignment Mode status pill */
    autofillOverlayApi?: AutoFillOverlayBridgeApi
  }
}

export {}
