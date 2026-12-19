/**
 * Reads the text of a page from pictures of it — step 3 of the reading ladder for outside pages
 * (portal/documents/outside-page-reader.ts): used only when a page gave no usable text in a background tab
 * and none when shown (a board drawn on a canvas, text inside pictures).
 *
 * One model request for up to `maxScreens` pictures (the visible screen, then one page-down each),
 * so the cost is fixed whatever the page's length. It reads what can be seen: nothing that is only
 * spoken in a video, nothing below the screens it took. The model is asked to copy, not to answer:
 * a question on the page comes back as the question.
 */
import { Type, type Schema } from '@google/genai'
import { generateStructuredJson, type LlmInlineImage } from '../../llm-router'
import { withRateLimitPause } from '../../rate-limit'

export const SCREEN_READ_SYSTEM_INSTRUCTION = `You copy the readable text of a web page from screenshots of it, for a student who cannot select the text. Copy every heading, instruction, question and post exactly as written, top to bottom, one item per line. Keep who-wrote-what labels and numbering. Leave out browser buttons, menus, cookie banners and advertisements. Do not answer, summarise or explain anything on the page. If two screenshots overlap, copy the overlapping text once. If no text can be read, return an empty string.`

const SCREEN_TEXT_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: { text: { type: Type.STRING } },
  required: ['text']
}

export interface ScreenPageReaderDeps {
  /** A JPEG of the screen the page is on, base64. */
  captureScreen: () => Promise<string>
  /** Scrolls the page down one screen; false when it is already at the end (or cannot scroll). */
  pageDown?: () => Promise<boolean>
  /** Puts the page back at its top after reading. */
  backToTop?: () => Promise<void>
  wait?: (ms: number) => Promise<void>
}

export interface ScreenPageReaderOptions {
  apiKey: string
  backupApiKey?: string
  /** Default 3. */
  maxScreens?: number
  onRateLimitWait?: (ms: number) => void
}

/** Returns the page's text as the model copied it, or null when nothing could be read. */
export async function readPageFromScreen(
  deps: ScreenPageReaderDeps,
  opts: ScreenPageReaderOptions,
  signal: AbortSignal
): Promise<string | null> {
  const key = (opts.apiKey || '').trim()
  if (!key || signal.aborted) return null
  const maxScreens = Math.max(1, opts.maxScreens ?? 3)
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  const images: LlmInlineImage[] = []
  try {
    for (let i = 0; i < maxScreens && !signal.aborted; i++) {
      const shot = await deps.captureScreen()
      if (!shot) break
      // A page that did not move shows the same picture again: stop instead of paying for it twice
      if (images.length > 0 && images[images.length - 1].dataBase64 === shot) break
      images.push({ mimeType: 'image/jpeg', dataBase64: shot, caption: `Screen ${i + 1}` })
      if (i + 1 >= maxScreens || !deps.pageDown) break
      if (!(await deps.pageDown().catch(() => false))) break
      await wait(350)
    }
  } finally {
    if (images.length > 1) await deps.backToTop?.().catch(() => undefined)
  }
  if (images.length === 0 || signal.aborted) return null

  try {
    const res = await withRateLimitPause(
      () =>
        generateStructuredJson({
          apiKey: key,
          backupApiKey: opts.backupApiKey,
          tier: 'turbo',
          taskRole: 'vision',
          systemInstruction: SCREEN_READ_SYSTEM_INSTRUCTION,
          promptText: `Copy the page's text from ${images.length === 1 ? 'this screenshot' : `these ${images.length} screenshots (top of the page first)`}.`,
          images,
          geminiSchema: SCREEN_TEXT_SCHEMA,
          thinkingLevel: 'LOW',
          maxOutputTokens: 8192,
          signal
        }),
      signal,
      { onWait: opts.onRateLimitWait }
    )
    const parsed = JSON.parse(res.text) as { text?: unknown }
    const text = typeof parsed.text === 'string' ? parsed.text.trim() : ''
    return text || null
  } catch {
    return null
  }
}
