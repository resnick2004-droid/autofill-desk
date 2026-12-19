/**
 * Local zero-token BM25 course retrieval (`portal/course/local-search.ts`) backed by `minisearch`.
 *
 * Replaces unnecessary LLM ranking calls and shrinks giant 60k-char source dumps into high-signal
 * passages in <10 ms locally with zero external API spend.
 */
import MiniSearch from 'minisearch'

export interface Bm25Candidate {
  id: string
  title: string
  hint?: string
  kind?: string
}

export interface Bm25RankingResult {
  ids: string[]
  /** True when the top BM25 scores clearly separate from the rest, so an LLM ranker call can be skipped. */
  highConfidence: boolean
  topScore: number
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'your', 'have', 'will', 'what', 'when',
  'where', 'which', 'about', 'into', 'than', 'then', 'them', 'they', 'their', 'there', 'here',
  'some', 'such', 'only', 'also', 'more', 'most', 'very', 'each', 'other', 'does', 'using',
  'based', 'write', 'paper', 'essay', 'assignment', 'course', 'class', 'module', 'section',
  'discussion', 'post', 'please', 'make', 'sure', 'include', 'explain', 'describe', 'discuss'
])

function tokenizeQuery(raw: string): string {
  const words = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9\p{L}\p{N}]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
  // Keep up to 24 unique informative terms so MiniSearch stays fast and focused
  const unique: string[] = []
  for (const w of words) {
    if (!unique.includes(w)) unique.push(w)
    if (unique.length >= 24) break
  }
  return unique.join(' ')
}

/**
 * Ranks course material candidates locally using MiniSearch BM25 (title boosted 2.5x over hint).
 * Sets `highConfidence: true` when strong lexical overlap clearly separates the top `want` picks,
 * letting callers avoid an extra LLM ranking round-trip.
 */
export function rankCandidatesBm25(
  query: string,
  candidates: readonly Bm25Candidate[],
  want: number
): Bm25RankingResult {
  if (candidates.length === 0 || want <= 0) {
    return { ids: [], highConfidence: false, topScore: 0 }
  }
  const cleanQuery = tokenizeQuery(query)
  if (!cleanQuery) {
    return { ids: [], highConfidence: false, topScore: 0 }
  }

  const index = new MiniSearch<Bm25Candidate>({
    fields: ['title', 'hint'],
    storeFields: ['id'],
    searchOptions: {
      boost: { title: 2.5, hint: 1.0 },
      prefix: true,
      fuzzy: 0.15,
      combineWith: 'OR'
    }
  })

  index.addAll(
    candidates.map((c) => ({
      id: c.id,
      title: c.title || '',
      hint: c.hint || ''
    }))
  )

  const hits = index.search(cleanQuery)
  if (hits.length === 0) {
    return { ids: [], highConfidence: false, topScore: 0 }
  }

  const picked = hits.slice(0, want)
  const topScore = picked[0]?.score ?? 0
  const cutoffScore = hits[want]?.score ?? 0
  // High confidence if we found at least `min(want, candidates.length)` strong hits AND
  // the selected set clearly separates from unselected items (or all matching hits fit inside `want`).
  const distinctEnough = hits.length <= want || cutoffScore <= 0 || picked[picked.length - 1].score >= cutoffScore * 1.35
  const highConfidence = topScore >= 3.5 && picked.length >= Math.min(want, candidates.length) && distinctEnough

  return {
    ids: picked.map((h) => String(h.id)),
    highConfidence,
    topScore: Math.round(topScore * 100) / 100
  }
}

export interface CoursePassage {
  sourceTitle: string
  chunkIndex: number
  text: string
  score: number
}

/**
 * Splits large course sources into paragraph windows and returns the top-K highest-scoring
 * passages via MiniSearch BM25 — keeping prompt size lean and grounded in <10 ms locally.
 */
export function selectRelevantPassagesBm25(
  query: string,
  sources: ReadonlyArray<{ title: string; text: string }>,
  opts: { maxPassages?: number; maxChunkChars?: number } = {}
): CoursePassage[] {
  const maxPassages = Math.max(1, opts.maxPassages ?? 8)
  const maxChunkChars = Math.max(300, opts.maxChunkChars ?? 1200)
  const cleanQuery = tokenizeQuery(query)
  if (!cleanQuery || sources.length === 0) return []

  type ChunkDoc = { id: string; sourceTitle: string; chunkIndex: number; text: string }
  const docs: ChunkDoc[] = []
  let seq = 0

  for (const src of sources) {
    const paragraphs = String(src.text || '')
      .replace(/\r\n/g, '\n')
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 40)

    let buf = ''
    let chunkIdx = 0
    const flush = (): void => {
      if (!buf.trim()) return
      docs.push({
        id: `c${seq++}`,
        sourceTitle: src.title,
        chunkIndex: chunkIdx++,
        text: buf.trim()
      })
      buf = ''
    }

    for (const para of paragraphs) {
      if (buf && buf.length + para.length + 2 > maxChunkChars) {
        flush()
      }
      buf = buf ? `${buf}\n\n${para}` : para
      if (buf.length >= maxChunkChars) {
        flush()
      }
    }
    flush()
  }

  if (docs.length === 0) return []

  const index = new MiniSearch<ChunkDoc>({
    fields: ['sourceTitle', 'text'],
    storeFields: ['sourceTitle', 'chunkIndex', 'text'],
    searchOptions: {
      boost: { sourceTitle: 2.0, text: 1.0 },
      prefix: true,
      fuzzy: 0.12,
      combineWith: 'OR'
    }
  })
  index.addAll(docs)

  return index
    .search(cleanQuery)
    .slice(0, maxPassages)
    .map((h) => ({
      sourceTitle: String(h.sourceTitle),
      chunkIndex: Number(h.chunkIndex),
      text: String(h.text),
      score: Math.round(h.score * 100) / 100
    }))
}
