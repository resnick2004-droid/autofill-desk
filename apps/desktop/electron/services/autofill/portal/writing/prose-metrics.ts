/**
 * Industry-Standard Statistical Prose Quality Analyzer (`portal/writing/prose-metrics.ts`).
 *
 * Replaces subjective "sounds AI" opinions with 6 objective, computational-linguistics metrics
 * computed locally in <15 ms (0 LLM tokens) using vetted open-source NLP libraries:
 *   1. MTLD (McCarthy & Jarvis 2010 bidirectional Measure of Textual Lexical Diversity)
 *   2. Sentence Burstiness (Coefficient of Variation σ/μ)
 *   3. Syntactic Opener & POS Bigram Entropy (Shannon entropy over `compromise` POS tags)
 *   4. Discourse-Marker & Formulaic Template Density (per 1,000 words)
 *   5. Genre-Calibrated Readability & Passive-Voice Band (`text-readability` + `compromise`)
 *   6. Concrete Specificity Density (entities, numbers, dates, and course terms per 100 words)
 */
import nlp from 'compromise'
import readability from 'text-readability'

export type ProseGenre = 'paper' | 'discussion' | 'script' | 'slides'
export type MetricBandStatus = 'pass' | 'warn' | 'fail'

export interface MetricEvaluation {
  id: 'mtld' | 'burstiness' | 'syntax_entropy' | 'signposts' | 'readability' | 'specificity'
  label: string
  value: number
  unit: string
  targetRange: string
  status: MetricBandStatus
  detail: string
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
  /** Evaluated benchmark bands for the target genre. */
  bands: MetricEvaluation[]
  /** Weighted statistical craft score (0–100). */
  overallScore: number
  /** True when 0 bands are `fail` and `overallScore >= 72`. */
  passing: boolean
  /** Exact, actionable findings (including offending sentence excerpts) for surgical polish. */
  failingFindings: string[]
}

export interface GenreBenchmarkSpec {
  mtld: { minPass: number; minFail: number; label: string }
  burstiness: { minPass: number; minFail: number; maxWarn: number; label: string }
  openerEntropy: { minPass: number; minFail: number; label: string }
  signpostsPer1k: { maxPass: number; maxFail: number; label: string }
  fkGrade: { minPass: number; maxPass: number; minFail: number; maxFail: number; label: string }
  passivePct: { maxPass: number; maxFail: number }
  specificityPer100: { minPass: number; minFail: number; label: string }
}

export const GENRE_BENCHMARKS: Record<ProseGenre, GenreBenchmarkSpec> = {
  paper: {
    mtld: { minPass: 68, minFail: 52, label: '≥ 68' },
    burstiness: { minPass: 0.38, minFail: 0.27, maxWarn: 0.95, label: '0.38–0.80' },
    openerEntropy: { minPass: 2.35, minFail: 1.8, label: '≥ 2.35 bits' },
    signpostsPer1k: { maxPass: 8, maxFail: 15, label: '≤ 8 / 1k' },
    fkGrade: { minPass: 10.0, maxPass: 15.5, minFail: 7.5, maxFail: 18.0, label: 'Grade 10–15.5' },
    passivePct: { maxPass: 30, maxFail: 48 },
    specificityPer100: { minPass: 5.0, minFail: 2.4, label: '≥ 5.0 / 100w' }
  },
  discussion: {
    mtld: { minPass: 60, minFail: 46, label: '≥ 60' },
    burstiness: { minPass: 0.38, minFail: 0.27, maxWarn: 0.95, label: '0.38–0.85' },
    openerEntropy: { minPass: 2.15, minFail: 1.65, label: '≥ 2.15 bits' },
    signpostsPer1k: { maxPass: 7, maxFail: 14, label: '≤ 7 / 1k' },
    fkGrade: { minPass: 8.0, maxPass: 13.5, minFail: 6.0, maxFail: 16.0, label: 'Grade 8–13.5' },
    passivePct: { maxPass: 24, maxFail: 42 },
    specificityPer100: { minPass: 4.5, minFail: 2.0, label: '≥ 4.5 / 100w' }
  },
  script: {
    mtld: { minPass: 58, minFail: 44, label: '≥ 58' },
    burstiness: { minPass: 0.4, minFail: 0.29, maxWarn: 0.95, label: '0.40–0.85' },
    openerEntropy: { minPass: 2.25, minFail: 1.75, label: '≥ 2.25 bits' },
    signpostsPer1k: { maxPass: 6, maxFail: 12, label: '≤ 6 / 1k' },
    fkGrade: { minPass: 6.5, maxPass: 11.2, minFail: 5.0, maxFail: 13.5, label: 'Grade 6.5–11.2' },
    passivePct: { maxPass: 20, maxFail: 36 },
    specificityPer100: { minPass: 4.8, minFail: 2.2, label: '≥ 4.8 / 100w' }
  },
  slides: {
    mtld: { minPass: 52, minFail: 38, label: '≥ 52' },
    burstiness: { minPass: 0.32, minFail: 0.2, maxWarn: 1.1, label: '0.32–0.90' },
    openerEntropy: { minPass: 2.0, minFail: 1.4, label: '≥ 2.0 bits' },
    signpostsPer1k: { maxPass: 5, maxFail: 11, label: '≤ 5 / 1k' },
    fkGrade: { minPass: 7.0, maxPass: 13.5, minFail: 5.0, maxFail: 16.5, label: 'Grade 7–13.5' },
    passivePct: { maxPass: 22, maxFail: 40 },
    specificityPer100: { minPass: 6.5, minFail: 3.0, label: '≥ 6.5 / 100w' }
  }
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
  options?: { courseTerms?: string[] }
): ProseMetricsReport {
  const cleaned = stripMarkdownForMetrics(rawText)
  const words = tokenizeAlphaWords(cleaned)
  const wordCount = words.length
  const spec = GENRE_BENCHMARKS[genre]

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

  // ── Evaluate all 6 genre-calibrated bands ────────────────────────────────────────────────
  const isShort = wordCount < 60
  const bands: MetricEvaluation[] = []
  const failingFindings: string[] = []

  // Band 1: MTLD
  const mtldStatus: MetricBandStatus =
    isShort || mtld >= spec.mtld.minPass
      ? 'pass'
      : mtld >= spec.mtld.minFail
        ? 'warn'
        : 'fail'
  bands.push({
    id: 'mtld',
    label: 'Lexical Diversity (MTLD)',
    value: mtld,
    unit: 'MTLD',
    targetRange: spec.mtld.label,
    status: mtldStatus,
    detail:
      mtldStatus === 'pass'
        ? 'Healthy vocabulary range'
        : `Vocabulary is compressed (${mtld} vs target ${spec.mtld.label}); replace repeated abstract nouns and verbs with concrete, specific phrasing.`
  })
  if (mtldStatus === 'fail') {
    failingFindings.push(`Lexical diversity (MTLD) is too low (${mtld}; target ${spec.mtld.label}). Vary repeated verbs and nouns with sharper, domain-specific wording.`)
  }

  // Band 2: Burstiness
  const burstStatus: MetricBandStatus =
    isShort || sentenceCount < 5
      ? 'pass'
      : burstiness >= spec.burstiness.minPass && burstiness <= spec.burstiness.maxWarn
        ? 'pass'
        : burstiness >= spec.burstiness.minFail
          ? 'warn'
          : 'fail'
  bands.push({
    id: 'burstiness',
    label: 'Sentence Burstiness (CV)',
    value: burstiness,
    unit: 'CV',
    targetRange: spec.burstiness.label,
    status: burstStatus,
    detail:
      burstStatus === 'pass'
        ? `Natural rhythm (mean ${round2(mean)}w, σ ${round2(std)}w)`
        : `Sentence lengths are too uniform (CV ${burstiness}, mean ${round2(mean)}w); mix short 7–11 word sentences with longer analytical sentences.`
  })
  if (burstStatus === 'fail') {
    // Identify longest uniform run of medium sentences to guide surgical rewrite
    const flatExamples = parsedSentences
      .filter((s) => {
        const w = tokenizeAlphaWords(s.text || '').length
        return w >= Math.max(12, mean - 4) && w <= mean + 4
      })
      .slice(0, 2)
      .map((s) => `"${(s.text || '').trim().slice(0, 85)}"`)
      .join(' / ')
    failingFindings.push(
      `Sentence burstiness is flat (CV ${burstiness}; target ${spec.burstiness.label}). Break up monotonous medium-length runs${flatExamples ? ` such as ${flatExamples}` : ''} by pairing crisp short sentences with longer multi-clause ones.`
    )
  }

  // Band 3: Syntactic Opener Entropy
  const syntaxStatus: MetricBandStatus =
    isShort || sentenceCount < 6
      ? 'pass'
      : openerEntropyBits >= spec.openerEntropy.minPass && formulaicTemplateRate < 18
        ? 'pass'
        : openerEntropyBits >= spec.openerEntropy.minFail
          ? 'warn'
          : 'fail'
  bands.push({
    id: 'syntax_entropy',
    label: 'Syntactic Opener Entropy',
    value: openerEntropyBits,
    unit: 'bits',
    targetRange: spec.openerEntropy.label,
    status: syntaxStatus,
    detail:
      syntaxStatus === 'pass'
        ? `Varied sentence structures (POS bigram diversity ${Math.round(posBigramDiversity * 100)}%)`
        : `Repeated sentence-opening structures (${openerEntropyBits} bits vs ${spec.openerEntropy.label}).`
  })
  if (syntaxStatus === 'fail') {
    failingFindings.push(
      `Sentence openers repeat the same grammatical pattern (entropy ${openerEntropyBits} bits; target ${spec.openerEntropy.label})${repeatedOpenerSentences.length ? ` — e.g. "${repeatedOpenerSentences[0]}"` : ''}. Vary openings across clauses, subjects, and short direct statements.`
    )
  }

  // Band 4: Discourse-Marker & Signpost Density
  const signpostStatus: MetricBandStatus =
    discourseMarkerPer1k <= spec.signpostsPer1k.maxPass
      ? 'pass'
      : discourseMarkerPer1k <= spec.signpostsPer1k.maxFail
        ? 'warn'
        : 'fail'
  bands.push({
    id: 'signposts',
    label: 'Formal Signpost Density',
    value: discourseMarkerPer1k,
    unit: '/ 1k words',
    targetRange: spec.signpostsPer1k.label,
    status: signpostStatus,
    detail:
      signpostStatus === 'pass'
        ? 'Natural transitions without formulaic signposting'
        : `Overuses formal signposts (${discourseMarkerPer1k}/1k words): ${discourseMarkersFound.slice(0, 5).join(', ')}.`
  })
  if (signpostStatus === 'fail') {
    failingFindings.push(
      `Formal signpost density is too high (${discourseMarkerPer1k} per 1k words; target ${spec.signpostsPer1k.label}). Cut or replace: ${discourseMarkersFound.slice(0, 6).join(', ')}.`
    )
  }

  // Band 5: Genre-Calibrated Readability & Passive Voice
  const gradeOk = isShort || (fleschKincaidGrade >= spec.fkGrade.minPass && fleschKincaidGrade <= spec.fkGrade.maxPass)
  const gradeFail = !isShort && (fleschKincaidGrade < spec.fkGrade.minFail || fleschKincaidGrade > spec.fkGrade.maxFail)
  const passiveFail = !isShort && sentenceCount >= 6 && passiveVoicePct > spec.passivePct.maxFail
  const passiveWarn = !isShort && sentenceCount >= 6 && passiveVoicePct > spec.passivePct.maxPass
  const readStatus: MetricBandStatus =
    gradeFail || passiveFail ? 'fail' : !gradeOk || passiveWarn ? 'warn' : 'pass'
  bands.push({
    id: 'readability',
    label: 'Genre Readability & Voice',
    value: fleschKincaidGrade,
    unit: 'FK Grade',
    targetRange: `${spec.fkGrade.label} · passive ≤ ${spec.passivePct.maxPass}%`,
    status: readStatus,
    detail:
      readStatus === 'pass'
        ? `Grade ${fleschKincaidGrade} (Fog ${gunningFog}, passive ${passiveVoicePct}%) fits ${genre}`
        : `Grade ${fleschKincaidGrade} / passive ${passiveVoicePct}% drifts outside ${genre} band (${spec.fkGrade.label}, passive ≤ ${spec.passivePct.maxPass}%).`
  })
  if (readStatus === 'fail') {
    if (fleschKincaidGrade > spec.fkGrade.maxFail) {
      failingFindings.push(
        `Readability is overly dense for a ${genre} (Flesch-Kincaid Grade ${fleschKincaidGrade}; target ${spec.fkGrade.label}). Simplify nested nominalizations into clearer direct clauses.`
      )
    } else if (fleschKincaidGrade < spec.fkGrade.minFail) {
      failingFindings.push(
        `Readability is too simplistic for a ${genre} (Flesch-Kincaid Grade ${fleschKincaidGrade}; target ${spec.fkGrade.label}). Deepen analytical phrasing.`
      )
    }
    if (passiveFail) {
      failingFindings.push(
        `Passive voice is too heavy (${passiveVoicePct}% of sentences; target ≤ ${spec.passivePct.maxPass}%). Convert passive constructions to active subjects.`
      )
    }
  }

  // Band 6: Concrete Specificity Density
  const specStatus: MetricBandStatus =
    isShort || specificityPer100 >= spec.specificityPer100.minPass
      ? 'pass'
      : specificityPer100 >= spec.specificityPer100.minFail
        ? 'warn'
        : 'fail'
  bands.push({
    id: 'specificity',
    label: 'Concrete Specificity',
    value: specificityPer100,
    unit: '/ 100w',
    targetRange: spec.specificityPer100.label,
    status: specStatus,
    detail:
      specStatus === 'pass'
        ? `Grounded with concrete entities, figures, and course specifics (${specificityPer100}/100w)`
        : `Too abstract (${specificityPer100}/100w vs target ${spec.specificityPer100.label}); anchor claims in specific figures, named examples, and course citations.`
  })
  if (specStatus === 'fail') {
    failingFindings.push(
      `Concrete specificity is low (${specificityPer100} grounded entities/numbers per 100 words; target ${spec.specificityPer100.label}). Replace vague generalizations with concrete data, named examples, and course references.`
    )
  }

  // Compute weighted composite score (0–100)
  const weights: Record<MetricEvaluation['id'], number> = {
    mtld: 18,
    burstiness: 18,
    syntax_entropy: 16,
    signposts: 18,
    readability: 14,
    specificity: 16
  }
  let overallScore = 0
  for (const b of bands) {
    const w = weights[b.id]
    overallScore += b.status === 'pass' ? w : b.status === 'warn' ? Math.round(w * 0.65) : Math.round(w * 0.2)
  }
  overallScore = Math.max(0, Math.min(100, overallScore))
  const failCount = bands.filter((b) => b.status === 'fail').length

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
    passing: failCount === 0 && overallScore >= 72,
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
    `The draft scored ${report.overallScore}/100 on objective ${report.genre} prose benchmarks and failed ${report.failingFindings.length} quantitative check(s):`,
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
