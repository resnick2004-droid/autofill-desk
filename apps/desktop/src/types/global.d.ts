import type {
  AutoFillBridgeApi,
  AutoFillOverlayBridgeApi,
  HudBridgeApi
} from '@copilot/shared'

declare global {
  interface Window {
    hudApi: HudBridgeApi
    /** Only present in the Main Dashboard / AutoFill Studio window */
    autofillApi?: AutoFillBridgeApi
    /** Only present in the floating Assignment Mode status pill */
    autofillOverlayApi?: AutoFillOverlayBridgeApi
  }
}

export {}
