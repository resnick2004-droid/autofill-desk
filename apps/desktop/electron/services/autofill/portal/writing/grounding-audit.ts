/**
 * Body-Level Course Grounding & Specificity Auditor (0 LLM tokens, <10 ms).
 *
 * Unlike `checkReferences` (which only audits the References list), this inspects the actual body
 * prose and slide bullets to verify that an output genuinely uses THIS class's readings, concepts,
 * frameworks, and numbers rather than generic chatbot filler.
 */

export interface BodyGroundingReport {
  /** Composite 0–100 grounding & specificity score. */
  score: number
  /** Distinctive course terms from `<course_materials>` that appear in the body. */
  matchedCourseTerms: string[]
  /** Distinctive course terms extracted from `<course_materials>` (denominator). */
  totalCourseTerms: number
  /** Course source titles (or author surnames) referenced in the body. */
  matchedSources: string[]
  /** Generic unsupported filler phrases found in the body. */
  fillerFlags: string[]
  /** Numeric tokens in the body that appear in `<course_materials>`. */
  groundedNumbers: number
  /** Numeric tokens in the body (excluding small ordinals/years) not found in `<course_materials>`. */
  untracedNumbers: number
  /** True when course materials were supplied but body grounding is thin (< 65). */
  needsGroundingRepair: boolean
  /** Short, concrete feedback sentence if repair is warranted. */
  repairHint: string
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'been', 'were', 'they', 'their',
  'what', 'when', 'where', 'which', 'while', 'about', 'after', 'before', 'other', 'there', 'these',
  'those', 'through', 'between', 'under', 'over', 'into', 'such', 'also', 'more', 'most', 'less',
  'many', 'much', 'some', 'very', 'only', 'than', 'then', 'them', 'your', 'will', 'would', 'could',
  'should', 'must', 'does', 'doing', 'done', 'being', 'because', 'since', 'each', 'both', 'same',
  'well', 'make', 'made', 'take', 'used', 'using', 'based', 'course', 'class', 'week', 'module',
  'assignment', 'project', 'paper', 'slide', 'slides', 'student', 'students', 'reading', 'readings',
  'lecture', 'notes', 'chapter', 'page', 'pages', 'section', 'part', 'question', 'questions',
  'explain', 'describe', 'discuss', 'analyze', 'analysis', 'include', 'following', 'however',
  'therefore', 'although', 'within', 'without', 'during', 'across', 'around', 'using', 'first',
  'second', 'third', 'example', 'examples', 'different', 'important', 'significant', 'various'
])

const GENERIC_FILLER_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'various stakeholders', re: /\bvarious stakeholders\b/i },
  { label: 'throughout history / since the dawn', re: /\b(?:throughout history|since the dawn of)\b/i },
  { label: 'current research reveals', re: /\b(?:current|recent) research (?:reveals|shows|suggests) (?:significant |that )?(?:gaps|many)\b/i },
  { label: 'many factors contribute', re: /\b(?:many|numerous|various) factors contribute\b/i },
  { label: 'plays a crucial/vital role', re: /\bplays? a (?:crucial|vital|pivotal|key|important) role\b/i },
  { label: 'in modern society', re: /\bin (?:modern|today['’]?s) society\b/i },
  { label: 'holistic approach', re: /\bholistic (?:approach|framework|solution)\b/i },
  { label: 'it is essential to consider', re: /\bit is (?:essential|crucial|imperative) to (?:consider|note|understand)\b/i }
]

function extractContentTokens(text: string): string[] {
  return (String(text || '').toLowerCase().match(/[a-z][a-z'-]{3,}/g) ?? []).filter(
    (w) => !STOPWORDS.has(w) && !/^\d+$/.test(w)
  )
}

function extractDistinctiveCourseTerms(courseMaterials: string, maxTerms = 36): string[] {
  const tokens = extractContentTokens(courseMaterials)
  if (tokens.length === 0) return []

  const counts = new Map<string, number>()
  for (const tok of tokens) {
    counts.set(tok, (counts.get(tok) ?? 0) + 1)
  }

  // Prefer multi-occurrence domain terms (appear >= 2 times in course materials, or capitalized proper nouns)
  const properNouns = new Set(
    (courseMaterials.match(/\b[A-Z][a-z]{3,}(?:\s+[A-Z][a-z]{2,})?\b/g) ?? [])
      .map((p) => p.toLowerCase())
      .filter((p) => !STOPWORDS.has(p))
  )

  const ranked = [...counts.entries()]
    .map(([term, freq]) => {
      const bonus = properNouns.has(term) ? 1.5 : 1.0
      // Sweet spot: recurring course vocabulary without being ultra-generic glue words
      const score = Math.log2(freq + 1) * bonus * (term.length >= 6 ? 1.2 : 1.0)
      return { term, freq, score }
    })
    .filter((x) => x.freq >= 2 || properNouns.has(x.term))
    .sort((a, b) => b.score - a.score)

  return ranked.slice(0, maxTerms).map((x) => x.term)
}

function extractSignificantNumbers(text: string): string[] {
  const matches = String(text || '').match(/\b\d{1,3}(?:,\d{3})*(?:\.\d+)?%?/g) ?? []
  return matches
    .map((m) => m.replace(/,/g, ''))
    .filter((m) => {
      const n = Number(m.replace(/%$/, ''))
      // Skip tiny counts (1..12) and plain calendar years (1900..2035) unless percentage/decimal
      if (m.includes('%') || m.includes('.')) return true
      if (n <= 12) return false
      if (n >= 1900 && n <= 2035) return false
      return true
    })
}

export function auditBodyGrounding(params: {
  bodyText: string
  courseMaterials?: string
  courseSources?: Array<{ title: string }>
}): BodyGroundingReport {
  const body = String(params.bodyText || '').trim()
  const materials = String(params.courseMaterials || '').trim()
  const bodyLower = body.toLowerCase()

  const fillerFlags: string[] = []
  for (const p of GENERIC_FILLER_PATTERNS) {
    if (p.re.test(body)) fillerFlags.push(p.label)
  }

  // If no course materials were supplied, score purely on specificity & absence of generic filler
  if (materials.length < 120) {
    const score = Math.max(30, Math.min(100, 88 - fillerFlags.length * 10))
    return {
      score,
      matchedCourseTerms: [],
      totalCourseTerms: 0,
      matchedSources: [],
      fillerFlags,
      groundedNumbers: 0,
      untracedNumbers: 0,
      needsGroundingRepair: fillerFlags.length >= 3,
      repairHint:
        fillerFlags.length > 0
          ? `Replace vague filler (${fillerFlags.slice(0, 3).join(', ')}) with concrete actors, mechanisms, and examples.`
          : ''
    }
  }

  const bodyStems = new Set(extractContentTokens(body).map((w) => w.slice(0, 6)))
  const courseTerms = extractDistinctiveCourseTerms(materials, 32)
  const matchedCourseTerms = courseTerms.filter(
    (t) => bodyLower.includes(t) || bodyStems.has(t.slice(0, 6))
  )

  const matchedSources: string[] = []
  for (const src of params.courseSources ?? []) {
    const cleanTitle = String(src.title || '')
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim()
    const keywords = extractContentTokens(cleanTitle).slice(0, 4)
    if (
      keywords.length > 0 &&
      keywords.some((kw) => bodyLower.includes(kw) || bodyStems.has(kw.slice(0, 6)))
    ) {
      matchedSources.push(src.title)
    }
  }

  const matClean = materials.replace(/,/g, '').toLowerCase()
  const bodyNums = [...new Set(extractSignificantNumbers(body))]
  let groundedNumbers = 0
  let untracedNumbers = 0
  for (const num of bodyNums) {
    const bare = num.replace(/%$/, '')
    if (matClean.includes(num.toLowerCase()) || matClean.includes(bare)) {
      groundedNumbers += 1
    } else {
      untracedNumbers += 1
    }
  }

  // Compute composite grounding score (0–100)
  // Expecting at least ~25% of top-32 course terms to appear in a well-grounded assignment
  const termRatio = courseTerms.length > 0 ? Math.min(1, matchedCourseTerms.length / Math.max(6, Math.min(12, courseTerms.length * 0.35))) : 1
  const sourceBonus =
    (params.courseSources?.length ?? 0) > 0
      ? Math.min(15, Math.round((matchedSources.length / Math.min(3, params.courseSources!.length)) * 15))
      : 10
  const numberBonus = groundedNumbers > 0 ? Math.min(10, groundedNumbers * 3) : 0
  const fillerPenalty = Math.min(28, fillerFlags.length * 8)
  const untracedPenalty = untracedNumbers >= 3 && groundedNumbers === 0 ? 12 : Math.min(10, Math.max(0, untracedNumbers - 2) * 3)

  const rawScore = Math.round(termRatio * 75 + sourceBonus + numberBonus - fillerPenalty - untracedPenalty)
  const score = Math.max(10, Math.min(100, rawScore))
  const needsGroundingRepair = score < 62 || fillerFlags.length >= 2

  const missingTerms = courseTerms.filter((t) => !matchedCourseTerms.includes(t)).slice(0, 6)
  const hints: string[] = []
  if (score < 62 && missingTerms.length > 0) {
    hints.push(`Weave in concrete concepts/terms from the course materials (e.g. ${missingTerms.join(', ')}).`)
  }
  if (fillerFlags.length > 0) {
    hints.push(`Cut vague filler (${fillerFlags.slice(0, 3).join(', ')}) in favor of named actors, readings, and mechanisms.`)
  }
  if (untracedNumbers >= 3 && groundedNumbers === 0) {
    hints.push('Verify every numeric statistic against the course readings or replace uncertain figures with qualitative analysis.')
  }

  return {
    score,
    matchedCourseTerms,
    totalCourseTerms: courseTerms.length,
    matchedSources,
    fillerFlags,
    groundedNumbers,
    untracedNumbers,
    needsGroundingRepair,
    repairHint: hints.join(' ')
  }
}

