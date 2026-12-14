/**
 * `--self-check`: the app checks the parts it ships as files beside its bundle and exits.
 *
 * A packaged app carries its text-recognition engine, the English model and the page-picture thread
 * as files (electron.vite.config.ts, electron-builder.yml): a build that lost one of them still
 * starts and looks fine, and only fails on the first scanned reading. This check makes that visible
 * in one command on any computer the app is installed on:
 *
 *   "/Applications/<app>.app/Contents/MacOS/<app>" --self-check
 *
 * It prints one line per check and exits 0 when all pass, 1 otherwise. It shows no window, reads
 * no file of the student's, uses no key and no network: the page it reads is one it draws itself.
 */
import { BrowserWindow } from 'electron'
import { configureSavedRecognition, recognizePdfPages, shutdownTextRecognition, textRecognitionStartFailure } from './services/autofill/portal/documents/text-recognition'

const LINES = ['SEVENTEEN GREEN HARBORS', 'READING SCANNED PAGES WORKS', 'LEDGER NUMBER 4821']

/** A one-page PDF whose page is a picture of three lines of text: no text layer, as a scan. */
async function drawScannedPage(): Promise<Buffer> {
  const win = new BrowserWindow({ show: false, width: 900, height: 1100, webPreferences: { sandbox: true, contextIsolation: true } })
  try {
    await win.loadURL('data:text/html,<!doctype html><html><body style="margin:0"></body></html>')
    await win.webContents.executeJavaScript(
      `(() => {
        const c = document.createElement('canvas'); c.width = 1700; c.height = 2200;
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = '#000'; g.font = '72px Helvetica, Arial, sans-serif';
        ${JSON.stringify(LINES)}.forEach((t, i) => g.fillText(t, 140, 320 + i * 190));
        const img = new Image(); img.style.width = '100%'; img.src = c.toDataURL('image/png');
        document.body.appendChild(img);
        return img.decode().then(() => true);
      })()`,
      true
    )
    return await win.webContents.printToPDF({ printBackground: true, pageSize: 'Letter', margins: { top: 0, bottom: 0, left: 0, right: 0 } })
  } finally {
    win.destroy()
  }
}

export async function runSelfCheck(print: (line: string) => void = (l) => console.log(l)): Promise<number> {
  let failed = 0
  const report = (ok: boolean, what: string, detail: string): void => {
    if (!ok) failed++
    print(`${ok ? 'PASS' : 'FAIL'} ${what}: ${detail}`)
  }
  try {
    // Nothing saved by an earlier run may answer: the engine itself has to read the page
    configureSavedRecognition({ dir: null })
    const pdf = await drawScannedPage()
    const started = Date.now()
    const read = await recognizePdfPages(pdf, [1], { budgetMs: 90_000 })
    const text = (read?.pageTexts[0] || '').toUpperCase().replace(/\s+/g, ' ')
    const found = LINES.filter((l) => text.includes(l)).length
    if (!read) report(false, 'text recognition', `the engine did not start: ${textRecognitionStartFailure() || 'no reason recorded'}`)
    else report(found === LINES.length, 'text recognition', `read ${found} of ${LINES.length} lines of a drawn scanned page in ${Date.now() - started} ms`)
  } catch (e) {
    report(false, 'text recognition', `stopped on an error (${e instanceof Error ? e.message.slice(0, 160) : String(e).slice(0, 160)})`)
  }
  await shutdownTextRecognition().catch(() => {})
  print(failed === 0 ? 'SELF-CHECK PASSED' : `SELF-CHECK FAILED (${failed})`)
  return failed === 0 ? 0 : 1
}
