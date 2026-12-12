import { Type, type Schema } from '@google/genai'
import { detectProviderFromKey, generateStructuredJson } from '../../llm-router'
import { withRateLimitPause } from '../../rate-limit'
import { looksLikeGarbledText } from '../course/course-context-store'

/**
 * Reads course documents that have no text layer (scanned book chapters, photographed handouts,
 * image-only PDFs) by handing the PDF itself to Gemini, which reads page images natively. Only
 * used when the app's key is a Gemini key (free tier): an 18-page scan costs ~5k input tokens.
 */
export type ScannedDocumentReader = (input: {
  title: string
  mimeType: string
  dataBase64: string
  signal: AbortSignal
  /** Called each second while paused for a rate limit (free-tier quotas pause, never cancel). */
  onRateLimitWait?: (remainingSec: number, attempt: number, maxAttempts: number) => void
}) => Promise<string>

/** Gemini's inline request limit is 20 MB; base64 inflates by 4/3, so cap raw bytes at ~14 MB. */
const MAX_SCANNED_DOC_BASE64_CHARS = 19 * 1024 * 1024

const NOTES_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    notes: { type: Type.STRING }
  },
  required: ['notes']
}

export const SYSTEM_INSTRUCTION = `You write study notes on an assigned course reading so a student can understand and cite it.
Rules:
- Write entirely IN YOUR OWN WORDS. Do NOT copy or quote sentences or passages from the document; paraphrase everything. Individual key terms (a few words) may appear in quotes.
- Use ONLY ideas from the document. Never add outside facts, examples, or statistics.
- First line: a reference for the work (authors, year, title, publisher/journal) in APA style.
- Then cover: the central argument; key concepts with short definitions; the main supporting points and cases; any data the document reports (paraphrased, with page numbers).
- If the document is a SYLLABUS or ASSIGNMENT SHEET, instead list: course description and learning objectives; EVERY assignment/project with its full requirements, components, format, length and grading weight (be complete and specific for final projects); the schedule of modules/topics; and the required readings with authors.
- Ignore copyright notices, headers/footers and database watermarks.
- Plain text, compact, at most ~1500 words.
Return JSON: {"notes": "..."}`

export const BRIEF_INSTRUCTION = `Summarize this course reading in your own words (no quotations, no copied sentences): one APA-style reference line, then the central argument, 5-8 key concepts with one-line definitions, and the main supporting points. At most ~600 words. Use only ideas from the document.
Return JSON: {"notes": "..."}`

export function createScannedDocumentReader(
  apiKey: string | undefined,
  backupApiKey?: string
): ScannedDocumentReader | undefined {
  const key = (apiKey || '').trim()
  if (!key || detectProviderFromKey(key) !== 'gemini') return undefined

  return async ({ title, mimeType, dataBase64, signal, onRateLimitWait }) => {
    if (!dataBase64 || dataBase64.length > MAX_SCANNED_DOC_BASE64_CHARS) return ''
    const ask = async (systemInstruction: string): Promise<string> => {
      const res = await withRateLimitPause(
        () =>
          generateStructuredJson({
        apiKey: key,
        backupApiKey: backupApiKey && detectProviderFromKey(backupApiKey) === 'gemini' ? backupApiKey : undefined,
        tier: 'turbo',
        taskRole: 'scan',
        systemInstruction,
        promptText: `Course reading: "${title.slice(0, 160)}". Write the notes now, paraphrased in your own words.`,
        images: [{ mimeType, dataBase64 }],
        geminiSchema: NOTES_SCHEMA,
        thinkingLevel: 'LOW',
        maxOutputTokens: 8192,
        signal
          }),
        signal,
        { onWait: onRateLimitWait }
      )
      try {
        const parsed = JSON.parse(res.text) as { notes?: unknown }
        return typeof parsed.notes === 'string' ? parsed.notes.trim() : ''
      } catch {
        return ''
      }
    }
    try {
      return await ask(SYSTEM_INSTRUCTION)
    } catch (err) {
      // Gemini withholds output that tracks copyrighted text too closely (finishReason RECITATION):
      // retry once with a shorter, summary-only request that stays far from the source wording.
      if (!/RECITATION/i.test(err instanceof Error ? err.message : String(err)) || signal.aborted) throw err
      return ask(BRIEF_INSTRUCTION)
    }
  }
}

/**
 * True when a PDF's extracted text cannot stand in for its content: glyph-code noise from fonts
 * without a Unicode map, or only boilerplate (repeated database footers/watermarks) relative to
 * its size because the pages are images. Either way the pages need to be read by the model.
 */
export function looksLikeScannedPdfText(text: string, byteLength: number): boolean {
  // Text layer present but undecodable (fonts without a Unicode map): needs page reading too
  if (looksLikeGarbledText(text)) return true
  if (byteLength < 60_000) return false
  const uniqueLines = new Set(
    text
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim().toLowerCase())
      .filter((l) => l.length > 2)
  )
  const uniqueChars = [...uniqueLines].reduce((n, l) => n + l.length, 0)
  return uniqueChars < Math.max(1200, byteLength / 2500)
}
