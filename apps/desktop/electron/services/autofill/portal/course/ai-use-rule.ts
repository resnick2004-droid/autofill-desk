/**
 * The course's own rule on AI tools, shown beside a task so the student sees it before choosing.
 * Information only: it never blocks a run, changes a mode or decides what the app writes.
 *
 * Read from the text the course-first lookup already packed for the task (syllabus, instructions).
 * It returns the nearest sentences that name an AI tool, cut short; wording is matched in English
 * and a few common names only, and a course that words its rule otherwise simply shows none.
 */
const AI_TERM_RE = /\b(chat\s?gpt|generative\s+ai|artificial\s+intelligence|large\s+language\s+model|llms?|copilot|gemini|claude|\bai\b|\bgpt\b)\b/i
const MAX_RULE_CHARS = 400

export function extractAiUseRule(text: string): string | null {
  const flat = String(text || '').replace(/\s+/g, ' ')
  if (!flat) return null
  const sentences = flat.split(/(?<=[.!?])\s+/)
  const hits: string[] = []
  for (let i = 0; i < sentences.length && hits.join(' ').length < MAX_RULE_CHARS; i++) {
    if (AI_TERM_RE.test(sentences[i]) && sentences[i].length <= 320) hits.push(sentences[i].trim())
  }
  if (hits.length === 0) return null
  const joined = hits.join(' ')
  return joined.length > MAX_RULE_CHARS ? `${joined.slice(0, MAX_RULE_CHARS).replace(/\s+\S*$/, '')}…` : joined
}
