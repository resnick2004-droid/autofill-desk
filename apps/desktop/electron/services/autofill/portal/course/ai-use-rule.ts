/**
 * The course's own rule on AI tools, shown beside a task so the student sees it before choosing.
 * Information only: it never blocks a run, changes a mode or decides what the app writes.
 *
 * Read from the syllabus and instruction sections of the course material the course-first lookup
 * packed for the task; a reading that is about AI is never taken for the course's rule. It returns
 * the sentences that name an AI tool by its product name or the abbreviation, cut short (no
 * English phrase list: AGENTS.md); a course that words its rule without them simply shows none.
 */
const AI_TERM_RE = /\b(chat\s?gpt|gpt|llms?|copilot|gemini|claude|ai)\b/i
/** The head line of one packed source: `[Source 2 | syllabus] Title` (course-source.ts sourceHeadLine). */
const SOURCE_HEAD_RE = /^\[Source \d+ \| ([a-z-]+)\]/
const RULE_KINDS = new Set(['syllabus', 'instructions'])
const MAX_RULE_CHARS = 400

/** The rule from the packed course material block: only its syllabus and instruction sections are read. */
export function extractAiUseRuleFromPackage(block: string): string | null {
  const kept: string[] = []
  let keep = false
  for (const line of String(block || '').split('\n')) {
    const head = SOURCE_HEAD_RE.exec(line)
    if (head) keep = RULE_KINDS.has(head[1])
    else if (keep) kept.push(line)
  }
  return extractAiUseRule(kept.join('\n'))
}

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
