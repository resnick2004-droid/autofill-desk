/**
 * Prose measures (`portal/writing/prose-metrics.ts`): six computed measures of a draft, in <15 ms
 * with no LLM call: lexical diversity (MTLD), sentence-length variation, opener variety (POS
 * entropy), signpost density, readability and passive voice, and concrete detail per 100 words.
 *
 * The measures pass or fail a draft only against an anchor (prose-anchor.ts): the rubric's own
 * requirements, or the student's own past writing. With no anchor the report has no bands.
 */
import nlp from 'compromise'
import readability from 'text-readability'
import {
  buildStudentProseProfile,
  evaluateProseAnchors,
  type MetricEvaluation,
  type ProseAnchor,
  type StudentProseProfile
} from './prose-anchor'

export type ProseGenre = 'paper' | 'discussion' | 'script' | 'slides'

export type { MetricBandStatus, MetricEvaluation, ProseAnchor, ProseMeasures, RubricAnchor, StudentProseProfile } from './prose-anchor'
export { buildStudentProseProfile } from './prose-anchor'

/** The student's usual profile, from their own writing given as plain texts (samples under 150 words are ignored). */
export function buildStudentProfileFromTexts(texts: string[]): StudentProseProfile | undefined {
  return buildStudentProseProfile(texts.filter((t) => t.trim()).map((t) => analyzeProseMetrics(t, 'paper')))
}

export interface ProseMetricsReport {
  genre: ProseGenre
  wordCount: number
  sentenceCount: number
  /** Bidirectional MTLD (McCarthy & Jarvis 2010, TTR = 0.72). Higher = richer, less compressed lexicon. */
  mtld: number
  /** Sentence-length coefficient of variation (std / mean). */
  burstiness: number
  sentenceLengthMean: number
  sentenceLengthStd: number
  /** Shannon entropy (bits) of 2-tag POS sentence openers across sentences. */
  openerEntropyBits: number
  /** Unique POS bigrams / total POS bigrams (0–1). */
  posBigramDiversity: number
  /** Formal discourse markers & template signposts per 1,000 words. */
  discourseMarkerPer1k: number
  /** Count of exact discourse-marker hits found. */
  discourseMarkersFound: string[]
  /** Formulaic syntactic templates ("not only... but also", "serves as a", etc.) per 100 sentences. */
  formulaicTemplateRate: number
  /** Flesch-Kincaid Grade Level (`text-readability`). */
  fleschKincaidGrade: number
  /** Gunning Fog Index (`text-readability`). */
  gunningFog: number
  /** Dale-Chall Readability Score (`text-readability`). */
  daleChallScore: number
  /** Share of sentences containing a passive construction (0–100%). */
  passiveVoicePct: number
  /** Concrete entities (people, places, orgs, numbers, dates, course terms) per 100 words. */
  specificityPer100: number
  /** Bands against the anchor; empty when the anchor checks nothing. */
  bands: MetricEvaluation[]
  /** Weighted score (0–100) over the bands; 100 when there are none. */
  overallScore: number
  /** True when no band is `fail` and `overallScore >= 72`. */
  passing: boolean
  /** Actionable findings for each failed band, for surgical polish. */
  failingFindings: string[]
}

const DISCOURSE_SIGNPOST_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'furthermore', re: /\bfurthermore\b/gi },
  { label: 'moreover', re: /\bmoreover\b/gi },
  { label: 'consequently', re: /\bconsequently\b/gi },
  { label: 'additionally', re: /\badditionally\b/gi },
  { label: 'notably', re: /\bnotably\b/gi },
  { label: 'crucially', re: /\bcrucially\b/gi },
  { label: 'importantly', re: /\bimportantly\b/gi },
  { label: 'ultimately', re: /\bultimately\b/gi },
  { label: 'in conclusion', re: /\bin conclusion\b/gi },
  { label: 'in summary', re: /\bin summary\b/gi },
  { label: 'it is important to note', re: /\bit is (?:important|worth|crucial|essential) to note\b/gi },
  { label: 'delve', re: /\bdelv(?:e|es|ed|ing)\b/gi },
  { label: 'underscores', re: /\bunderscor(?:e|es|ed|ing)\b/gi },
  { label: 'testament', re: /\btestament to\b/gi },
  { label: 'tapestry', re: /\btapestry\b/gi },
  { label: 'multifaceted', re: /\bmultifaceted\b/gi },
  { label: 'pivotal', re: /\bpivotal\b/gi },
  { label: 'in today’s world', re: /\bin today['’]?s (?:fast-paced |modern |rapidly |ever-changing )?(?:world|landscape|society|era)\b/gi }
]

const FORMULAIC_TEMPLATE_PATTERNS: RegExp[] = [
  /\bnot only\b[^.!?]{3,90}\bbut also\b/gi,
  /\bserves as a (?:vital|crucial|key|powerful|stark|clear)\b/gi,
  /\bplays a (?:crucial|vital|pivotal|key) role in\b/gi,
  /\bfosters? a (?:sense of|deeper|culture of)\b/gi,
  /\bpaves? the way for\b/gi
]

const POS_PRIORITY = [
  'Pronoun',
  'ProperNoun',
  'Determiner',
  'Preposition',
  'Conjunction',
  'Adverb',
  'Verb',
  'Adjective',
  'Value',
  'Noun'
] as const

interface CompromiseTerm {
  text?: string
  tags?: string[]
}

interface CompromiseSentence {
  text?: string
  terms?: CompromiseTerm[]
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function stripMarkdownForMetrics(raw: string): string {
  return String(raw || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+.*$/gm, '') // strip markdown headers so prose metrics measure real sentences
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/^\s*[-•*]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokenizeAlphaWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z'’-]*/g) ?? []).map((w) => w.replace(/^['’-]+|['’-]+$/g, '')).filter(Boolean)
}

/**
 * Single-direction MTLD factor calculation (McCarthy & Jarvis 2010, threshold = 0.72).
 */
function mtldOneDirection(tokens: string[], threshold = 0.72): number {
  if (tokens.length < 10) return 0
  let factors = 0
  let segmentLen = 0
  const seen = new Set<string>()

  for (let i = 0; i < tokens.length; i++) {
    segmentLen++
    seen.add(tokens[i])
    const ttr = seen.size / segmentLen
    if (ttr <= threshold) {
      factors += 1
      segmentLen = 0
      seen.clear()
    }
  }
  if (segmentLen > 0) {
    const ttr = seen.size / segmentLen
    const partial = ttr >= 1 ? 0 : (1 - ttr) / (1 - threshold)
    factors += Math.min(1, Math.max(0, partial))
  }
  return factors > 0 ? tokens.length / factors : tokens.length
}

/**
 * Bidirectional MTLD (forward + backward average) — the published gold-standard lexical diversity metric.
 */
export function computeMTLD(text: string, threshold = 0.72): number {
  const tokens = tokenizeAlphaWords(text)
  if (tokens.length < 20) return tokens.length === 0 ? 0 : round2((new Set(tokens).size / tokens.length) * 100)
  const forward = mtldOneDirection(tokens, threshold)
  const backward = mtldOneDirection([...tokens].reverse(), threshold)
  return round2((forward + backward) / 2)
}

function primaryPosTag(tags: string[] | undefined): string {
  if (!Array.isArray(tags) || tags.length === 0) return 'Other'
  for (const p of POS_PRIORITY) {
    if (tags.includes(p)) return p
  }
  return tags[0] || 'Other'
}

function shannonEntropy(counts: Map<string, number>): number {
  let total = 0
  for (const c of counts.values()) total += c
  if (total <= 1) return 0
  let h = 0
  for (const c of counts.values()) {
    const p = c / total
    if (p > 0) h -= p * Math.log2(p)
  }
  return round2(h)
}

/**
 * Analyzes prose across all 6 industry-standard linguistic dimensions using `compromise` + `text-readability`.
 */
export function analyzeProseMetrics(
  rawText: string,
  genre: ProseGenre = 'paper',
  options?: { courseTerms?: string[]; anchor?: ProseAnchor }
): ProseMetricsReport {
  const cleaned = stripMarkdownForMetrics(rawText)
  const words = tokenizeAlphaWords(cleaned)
  const wordCount = words.length

  // Parse once with `compromise`
  const doc = nlp(cleaned)
  const parsedSentences = (doc.sentences().json() as CompromiseSentence[]).filter(
    (s) => tokenizeAlphaWords(s.text || '').length >= 2
  )
  const sentenceCount = parsedSentences.length

  // 1. MTLD
  const mtld = computeMTLD(cleaned)

  // 2. Burstiness (Sentence-length CV = std / mean)
  const lengths = parsedSentences.map((s) => tokenizeAlphaWords(s.text || '').length)
  const mean = lengths.length > 0 ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0
  const variance =
    lengths.length > 1 ? lengths.reduce((acc, l) => acc + (l - mean) ** 2, 0) / lengths.length : 0
  const std = Math.sqrt(variance)
  const burstiness = mean > 0 ? round2(std / mean) : 0

  // 3. Syntactic Opener & POS Bigram Entropy (via `compromise` real POS tags)
  const openerCounts = new Map<string, number>()
  const posBigrams = new Set<string>()
  let totalBigrams = 0
  const repeatedOpenerSentences: string[] = []
  const openerFirstSeen = new Map<string, number>()

  for (const sent of parsedSentences) {
    const terms = (sent.terms ?? []).filter((t) => /[a-z0-9]/i.test(t.text || ''))
    if (terms.length >= 2) {
      const openerKey = `${primaryPosTag(terms[0].tags)}->${primaryPosTag(terms[1].tags)}`
      const nextCount = (openerCounts.get(openerKey) ?? 0) + 1
      openerCounts.set(openerKey, nextCount)
      openerFirstSeen.set(openerKey, nextCount)
      if (nextCount >= 4 && repeatedOpenerSentences.length < 3) {
        repeatedOpenerSentences.push((sent.text || '').trim().slice(0, 95))
      }
    }
    for (let i = 0; i < terms.length - 1; i++) {
      posBigrams.add(`${primaryPosTag(terms[i].tags)}->${primaryPosTag(terms[i + 1].tags)}`)
      totalBigrams++
    }
  }
  const openerEntropyBits = shannonEntropy(openerCounts)
  const posBigramDiversity = totalBigrams > 0 ? round2(posBigrams.size / totalBigrams) : 0

  // 4. Discourse-Marker & Formulaic Template Density
  let discourseHits = 0
  const discourseMarkersFound: string[] = []
  for (const { label, re } of DISCOURSE_SIGNPOST_PATTERNS) {
    const matches = cleaned.match(re)
    if (matches && matches.length > 0) {
      discourseHits += matches.length
      discourseMarkersFound.push(matches.length > 1 ? `${label} (×${matches.length})` : label)
    }
  }
  const discourseMarkerPer1k = wordCount > 0 ? round2((discourseHits / wordCount) * 1000) : 0

  let formulaicHits = 0
  for (const re of FORMULAIC_TEMPLATE_PATTERNS) {
    const m = cleaned.match(re)
    if (m) formulaicHits += m.length
  }
  const formulaicTemplateRate = sentenceCount > 0 ? round2((formulaicHits / sentenceCount) * 100) : 0

  // 5. Readability (`text-readability`) + Passive Voice (`compromise`)
  const fleschKincaidGrade = wordCount >= 15 ? round2(Number(readability.fleschKincaidGrade(cleaned)) || 0) : 0
  const gunningFog = wordCount >= 15 ? round2(Number(readability.gunningFog(cleaned)) || 0) : 0
  const daleChallScore = wordCount >= 15 ? round2(Number(readability.daleChallReadabilityScore(cleaned)) || 0) : 0

  let passiveSentences = 0
  for (const sent of parsedSentences) {
    const sDoc = nlp(sent.text || '')
    if (sDoc.match('(was|were|is|are|been|be|being|got) #Adverb? (#Participle|#PastTense)').found) {
      // Exclude common predicate-adjective false positives ("is important", "was able", "are ready")
      if (!sDoc.match('(was|were|is|are) #Adverb? (able|ready|clear|important|common|possible|likely|necessary)').found) {
        passiveSentences++
      }
    }
  }
  const passiveVoicePct = sentenceCount > 0 ? round2((passiveSentences / sentenceCount) * 100) : 0

  // 6. Concrete Specificity Density (people, places, orgs, proper nouns, numbers, dates, course terms)
  const entityHits =
    doc.people().length +
    doc.places().length +
    doc.organizations().length +
    doc.match('#Value').length +
    doc.match('#Date').length
  // Deduplicate approximate overlap by also counting distinct proper-noun phrases & course terms
  let courseTermHits = 0
  if (options?.courseTerms && options.courseTerms.length > 0) {
    const lower = cleaned.toLowerCase()
    for (const term of options.courseTerms) {
      const cleanTerm = term.trim().toLowerCase()
      if (cleanTerm.length >= 4 && lower.includes(cleanTerm)) courseTermHits++
    }
  }
  const specificityPer100 =
    wordCount > 0 ? round2(((entityHits + courseTermHits * 1.5) / wordCount) * 100) : 0

  const { bands, failingFindings, overallScore } = evaluateProseAnchors(
    { wordCount, sentenceCount, mtld, burstiness, openerEntropyBits, discourseMarkerPer1k, fleschKincaidGrade, specificityPer100 },
    options?.anchor
  )
  const passing = bands.every((b) => b.status !== 'fail') && overallScore >= 72

  return {
    genre,
    wordCount,
    sentenceCount,
    mtld,
    burstiness,
    sentenceLengthMean: round2(mean),
    sentenceLengthStd: round2(std),
    openerEntropyBits,
    posBigramDiversity,
    discourseMarkerPer1k,
    discourseMarkersFound,
    formulaicTemplateRate,
    fleschKincaidGrade,
    gunningFog,
    daleChallScore,
    passiveVoicePct,
    specificityPer100,
    bands,
    overallScore,
    passing,
    failingFindings
  }
}

/**
 * Formats a concise, actionable surgical polish directive when (and only when) a draft fails
 * one or more statistical prose benchmarks. Returns empty string when the draft already passes.
 */
export function buildMetricPolishInstruction(report: ProseMetricsReport): string {
  if (report.passing || report.failingFindings.length === 0) return ''
  return [
    `The draft scored ${report.overallScore}/100 against its rubric and the student's own writing, and failed ${report.failingFindings.length} check(s):`,
    ...report.failingFindings.map((f, i) => `${i + 1}. ${f}`),
    'Revise ONLY what is needed to fix those exact metrics while preserving every factual claim, course citation, number, and rubric requirement. Do not invent facts or shorten/bloat the piece outside its target length.'
  ].join('\n')
}

/**
 * Rollback guard for metric-triggered polish passes: keeps a revised draft only when it
 * improves (or maintains without introducing new band failures) the objective prose metrics.
 */
export function shouldKeepMetricPolish(before: ProseMetricsReport, after: ProseMetricsReport): boolean {
  const beforeFails = before.bands.filter((b) => b.status === 'fail').length
  const afterFails = after.bands.filter((b) => b.status === 'fail').length
  if (afterFails > beforeFails) return false
  if (!before.passing) {
    return after.overallScore >= before.overallScore && (after.overallScore > before.overallScore || afterFails < beforeFails)
  }
  // If the original already passed all bands (e.g. polish ran for voice/grounding), never accept a regression below passing
  return after.passing && after.overallScore >= before.overallScore - 4
}
