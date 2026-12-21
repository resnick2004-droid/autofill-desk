/**
 * The page-picture thread (a Node worker thread, started by text-recognition.ts): opens a scanned PDF
 * with pdf.js and lays out the pictures of the pages asked for (page-picture.ts), so that decoding
 * and laying out never holds the app's main thread. Built as its own file next to the main bundle
 * (`ocr-pictures-worker.js`: electron.vite.config.ts for the app, the test command for the test
 * bundle).
 *
 * Messages (one document may be open per id; requests of one id are answered in order):
 *   in  { op: 'open', id, bytes }                 → { op: 'opened', id, pages } | { op: 'failed', id }
 *   in  { op: 'picture', id, req, n, limits, text } → { op: 'picture', id, req, pic: PagePicture | null, ms }
 *   in  { op: 'close', id }                       → nothing
 * A picture's pixels are transferred, not copied. Never logs document content.
 */
import { parentPort } from 'worker_threads'
import { loadPdfJs, type PdfJsModule } from './pdfjs-node'
import { openPicturePdf, pagePicture, type PagePicture, type PictureLimits } from './page-picture'

type LoadingTask = ReturnType<PdfJsModule['getDocument']>
type Doc = Awaited<LoadingTask['promise']>

export type PictureRequest =
  | { op: 'open'; id: number; bytes: Uint8Array }
  | { op: 'picture'; id: number; req: number; n: number; limits: PictureLimits; text?: boolean }
  | { op: 'close'; id: number }

export type PictureReply =
  | { op: 'opened'; id: number; pages: number }
  | { op: 'failed'; id: number }
  | { op: 'picture'; id: number; req: number; pic: PagePicture | null; ms: number }

const port = parentPort
if (port) {
  const docs = new Map<number, { task: LoadingTask; doc: Promise<Doc | null> }>()
  let pdfjs: PdfJsModule | null = null
  // One request at a time, in arrival order: the thread does one picture's work at a time.
  let chain: Promise<void> = Promise.resolve()
  const reply = (m: PictureReply, transfer: ArrayBuffer[] = []): void => port.postMessage(m, transfer)

  const handle = async (m: PictureRequest): Promise<void> => {
    if (m.op === 'open') {
      try {
        pdfjs ??= await loadPdfJs()
        const task = openPicturePdf(pdfjs, m.bytes)
        const doc = task.promise.then(
          (d) => d,
          () => null
        )
        docs.set(m.id, { task, doc })
        const d = await doc
        if (d) reply({ op: 'opened', id: m.id, pages: d.numPages })
        else {
          docs.delete(m.id)
          reply({ op: 'failed', id: m.id })
        }
      } catch {
        docs.delete(m.id)
        reply({ op: 'failed', id: m.id })
      }
      return
    }
    if (m.op === 'close') {
      const open = docs.get(m.id)
      docs.delete(m.id)
      if (open) await open.task.destroy().catch(() => undefined)
      return
    }
    let pic: PagePicture | null = null
    const started = Date.now()
    try {
      const d = pdfjs ? await docs.get(m.id)?.doc : null
      if (d && pdfjs) {
        const page = await d.getPage(m.n)
        pic = await pagePicture(page, pdfjs, m.limits, { text: m.text === true })
        page.cleanup()
      }
    } catch {
      pic = null // one damaged page does not lose the rest
    }
    const transfer = pic && pic.data.byteOffset === 0 && pic.data.byteLength === pic.data.buffer.byteLength ? [pic.data.buffer as ArrayBuffer] : []
    reply({ op: 'picture', id: m.id, req: m.req, pic, ms: Date.now() - started }, transfer)
  }

  port.on('message', (m: PictureRequest) => {
    chain = chain.then(() => handle(m)).catch(() => undefined)
  })
}
