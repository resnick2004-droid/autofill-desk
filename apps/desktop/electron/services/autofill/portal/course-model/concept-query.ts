/**
 * Asking a course's concepts: local BM25 over title, summary and keywords. No vector store.
 */
import type { CourseKnowledgeIndex, KnowledgeHit, KnowledgeQueryOptions, KnowledgeQueryResult } from './concept-types'
import { normalizeTitleKey, tokenizeForKnowledge } from './concept-distill'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Local BM25 retrieval (zero vector DB, deterministic, fast)
// ─────────────────────────────────────────────────────────────────────────────────────────────

const BM25_K1 = 1.5
const BM25_B = 0.75

/**
 * Ranks Course Brain entries for a query using field-weighted BM25 + optional unit match and
 * student-starred boost. Also surfaces matching or unit-scoped student notes.
 */
export function queryCourseKnowledge(
  index: CourseKnowledgeIndex,
  options: KnowledgeQueryOptions
): KnowledgeQueryResult {
  const limit = Math.max(1, options.limit ?? 8)
  const minScore = options.minScore ?? 0.15
  const qTokens = [...new Set(tokenizeForKnowledge(options.query))]
  const kindFilter = options.kinds && options.kinds.length > 0 ? new Set(options.kinds) : null
  const wantUnitNorm = options.unitTitle ? normalizeTitleKey(options.unitTitle) : ''

  const candidates = index.entries.filter((e) => !kindFilter || kindFilter.has(e.kind))

  // Build weighted token bags per document
  const docs = candidates.map((entry) => {
    const titleToks = tokenizeForKnowledge(entry.title)
    const kwToks = entry.keywords.flatMap((k) => tokenizeForKnowledge(k))
    const bodyToks = tokenizeForKnowledge(`${entry.summary} ${entry.detail || ''} ${entry.unitTitle || ''}`)
    const tf = new Map<string, number>()
    for (const t of titleToks) tf.set(t, (tf.get(t) || 0) + 3)
    for (const t of kwToks) tf.set(t, (tf.get(t) || 0) + 2)
    for (const t of bodyToks) tf.set(t, (tf.get(t) || 0) + 1)
    let len = 0
    for (const v of tf.values()) len += v
    return { entry, tf, len }
  })

  const N = docs.length
  const avgLen = N > 0 ? docs.reduce((acc, d) => acc + d.len, 0) / N : 1

  // Document frequency per query term
  const df = new Map<string, number>()
  for (const term of qTokens) {
    let count = 0
    for (const d of docs) if (d.tf.has(term)) count++
    df.set(term, count)
  }

  const hits: KnowledgeHit[] = []
  for (const d of docs) {
    let score = 0
    const matchedTerms: string[] = []
    for (const term of qTokens) {
      const f = d.tf.get(term) || 0
      if (f <= 0) continue
      matchedTerms.push(term)
      const n = df.get(term) || 0
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
      const denom = f + BM25_K1 * (1 - BM25_B + BM25_B * (d.len / Math.max(1, avgLen)))
      score += idf * ((f * (BM25_K1 + 1)) / denom)
    }

    // Unit-affinity boost (crucial when grounding an assignment or exam inside a specific week/module)
    const unitMatch =
      (Boolean(options.unitId) && d.entry.unitId === options.unitId) ||
      (Boolean(wantUnitNorm) && normalizeTitleKey(d.entry.unitTitle || '') === wantUnitNorm)
    if (unitMatch) {
      score += qTokens.length === 0 ? 1.5 : 0.75
    }
    if (d.entry.starred && score > 0) {
      score *= 1.25
    }

    if (score >= minScore) {
      hits.push({ entry: d.entry, score: Number(score.toFixed(4)), matchedTerms })
    }
  }

  hits.sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt)

  // Match student notes (always prioritize pinned notes matching the unit or query terms)
  const studentNotes =
    options.includeStudentNotes === false
      ? []
      : index.studentNotes
          .filter((n) => {
            if (options.unitId && n.unitId === options.unitId) return true
            if (wantUnitNorm && normalizeTitleKey(n.unitTitle || '') === wantUnitNorm) return true
            if (qTokens.length === 0) return n.pinnedToAutomation
            const nToks = new Set(tokenizeForKnowledge(`${n.title} ${n.body}`))
            return qTokens.some((t) => nToks.has(t))
          })
          .sort((a, b) => Number(b.pinnedToAutomation) - Number(a.pinnedToAutomation) || b.updatedAt - a.updatedAt)

  return {
    hits: hits.slice(0, limit),
    studentNotes: studentNotes.slice(0, 6)
  }
}

/**
 * Formats retrieved Course Brain results into a clean, citation-preserving prompt block for either
 * Study sessions or Automate grounding, strictly respecting `maxChars`.
 */
export function formatKnowledgeContextBlock(result: KnowledgeQueryResult, maxChars = 6000): string {
  const sections: string[] = []
  let used = 0

  const appendBlock = (block: string): boolean => {
    const needed = block.length + (sections.length > 0 ? 2 : 0)
    if (used + needed > maxChars) return false
    sections.push(block)
    used += needed
    return true
  }

  if (result.studentNotes.length > 0) {
    appendBlock('### Student Course Notes (high priority)')
    for (const note of result.studentNotes) {
      const unitTag = note.unitTitle ? ` (${note.unitTitle})` : ''
      if (!appendBlock(`- **${note.title}**${unitTag}: ${note.body}`)) break
    }
  }

  if (result.hits.length > 0) {
    appendBlock('### Distilled Course Knowledge (source-cited)')
    for (const hit of result.hits) {
      const e = hit.entry
      const cites = e.citations
        .slice(0, 2)
        .map((c) => `${c.sourceTitle}${c.page ? ` p.${c.page}` : ''}`)
        .join('; ')
      const detail = e.detail && !e.summary.includes(e.detail) ? ` | ${e.detail}` : ''
      const line = `- [${e.kind}] **${e.title}**: ${e.summary}${detail}${cites ? ` [Source: ${cites}]` : ''}`
      if (!appendBlock(line)) break
    }
  }

  return sections.join('\n\n')
}

