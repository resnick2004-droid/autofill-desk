import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { AutoFillOverlayBridgeApi, AutoFillOverlayState } from '@copilot/shared/autofill'

// Keep runtime channel strings inline so Electron's sandboxed preload bundles into one self-contained file
const CH = {
  GET_STATE: 'af-overlay:get-state',
  START: 'af-overlay:start',
  SCAN_PORTAL: 'af-overlay:scan-portal',
  STOP: 'af-overlay:stop',
  OPEN_DASHBOARD: 'af-overlay:open-dashboard',
  OPEN_LOCAL_PATH: 'af-overlay:open-local-path',
  DISMISS: 'af-overlay:dismiss',
  SIGN_IN: 'af-overlay:sign-in',
  ANSWER_PAGE_POPUP: 'af-overlay:answer-page-popup',
  STATE: 'af-overlay:state'
} as const

const autofillOverlayApi: AutoFillOverlayBridgeApi = {
  getState: () => ipcRenderer.invoke(CH.GET_STATE),
  start: () => ipcRenderer.invoke(CH.START),
  scanPortal: () => ipcRenderer.invoke(CH.SCAN_PORTAL),
  stop: () => ipcRenderer.invoke(CH.STOP),
  openDashboard: () => ipcRenderer.invoke(CH.OPEN_DASHBOARD),
  openLocalPath: (filePath) => ipcRenderer.invoke(CH.OPEN_LOCAL_PATH, filePath),
  dismiss: () => ipcRenderer.invoke(CH.DISMISS),
  signIn: () => ipcRenderer.invoke(CH.SIGN_IN),
  answerPagePopup: (popupId, choice) => ipcRenderer.invoke(CH.ANSWER_PAGE_POPUP, popupId, choice),
  onState: (callback) => {
    const listener = (_event: IpcRendererEvent, state: AutoFillOverlayState): void =>
      callback(state)
    ipcRenderer.on(CH.STATE, listener)
    return () => {
      ipcRenderer.removeListener(CH.STATE, listener)
    }
  }
}

contextBridge.exposeInMainWorld('autofillOverlayApi', autofillOverlayApi)
