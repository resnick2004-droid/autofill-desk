/**
 * Pure local parser for importing a student's own past paper (`.docx`, `.pdf`, `.txt`, `.md`)
 * into `My Voice` (0 LLM tokens, zero network, strictly local on the student's machine).
 */
import { basename } from 'path'
import type { WritingVoiceRegister, WritingVoiceSampleInput } from '@copilot/shared'

const REFERENCES_HEAD_RE = /^(?:references|works\s+cited|bibliography|citations|sources)\s*$/i
const PAGE_MARKER_RE = /^---\s*page\s+\d+\s*---$/i

function countWords(s: string): number {
  return (s.match(/[A-Za-z0-9']+/g) ?? []).length
}

function looksLikeMetadataOrCitation(paragraph: string): boolean {
  const p = paragraph.trim()
  if (p.length < 100) return true
  const wc = countWords(p)
  if (wc < 28) return true
  // Skip bibliography entries (e.g. "Smith, J. (2022). ... https://doi.org/...")
  if (/https?:\/\/|doi\.org|\(\d{4}\)\.\s/.test(p) && wc < 55) return true
  // Skip pure title/header blocks with almost no sentence punctuation
  if (!/[.!?]/.test(p)) return true
  return false
}

/**
 * Splits a parsed past paper into 1–3 high-signal body paragraphs (each ~60–260 words)
 * suitable for `My Voice` stylometric calibration. Never imports reference lists or cover pages.
 */
export function extractVoiceSamplesFromDocumentText(
  rawText: string,
  filePathOrName: string,
  register: WritingVoiceRegister = 'analytical',
  maxSamples = 3
): WritingVoiceSampleInput[] {
  const cleanTitle = basename(filePathOrName)
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .slice(0, 70) || 'Imported past paper'

  const lines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')

  // Truncate once we hit References / Works Cited so citations never pollute writing style
  const bodyLines: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (PAGE_MARKER_RE.test(trimmed)) {
      bodyLines.push('')
      continue
    }
    if (REFERENCES_HEAD_RE.test(trimmed) && bodyLines.length > 8) break
    bodyLines.push(line)
  }

  const rawParagraphs = bodyLines
    .join('\n')
    .split(/\n\s*\n+/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => !looksLikeMetadataOrCitation(p))

  if (rawParagraphs.length === 0) return []

  // Pick well-spaced representative paragraphs across the paper (intro/body/analysis),
  // capped at ~240 words each so exemplars stay sharp and compact.
  const candidates = rawParagraphs.map((p) => {
    const words = p.split(/\s+/)
    const trimmed = words.length > 240 ? `${words.slice(0, 240).join(' ')}…` : p
    return { text: trimmed, wc: Math.min(words.length, 240) }
  })

  const picked: Array<{ text: string; wc: number }> = []
  if (candidates.length <= maxSamples) {
    picked.push(...candidates)
  } else {
    const step = (candidates.length - 1) / (maxSamples - 1)
    for (let i = 0; i < maxSamples; i++) {
      const idx = Math.round(i * step)
      const c = candidates[idx]
      if (c && !picked.includes(c)) picked.push(c)
    }
  }

  return picked.map((p, idx) => ({
    promptText:
      picked.length === 1
        ? `Imported: ${cleanTitle}`
        : `Imported: ${cleanTitle} (excerpt ${idx + 1}/${picked.length})`,
    register,
    response: p.text
  }))
}

