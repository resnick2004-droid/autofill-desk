/**
 * Pure local stylometric fingerprinting over a student's own writing samples (<2 ms, 0 tokens).
 *
 * Extracts measurable cadence, burstiness (sentence-length coefficient of variation), paragraph
 * rhythm, first-person voice rate, lexical richness, punctuation habits, and natural transition
 * words so `My Voice` faithfully reflects how THIS specific student writes.
 */

export interface StylometricFingerprint {
  sampleCount: number
  totalWords: number
  sentenceLengthMean: number
  sentenceLengthStd: number
  /** Coefficient of variation (std / mean). Natural human prose is typically 0.42–0.85; flat prose < 0.28. */
  burstiness: number
  /** Share of sentences <= 10 words (0–100%). */
  shortSentenceRatio: number
  /** Share of sentences >= 24 words (0–100%). */
  longSentenceRatio: number
  /** Average sentences per paragraph. */
  paragraphLengthMean: number
  /** Contractions per 100 words. */
  contractionRate: number
  /** First-person pronouns (I/me/my/we/our) per 100 words. */
  firstPersonRate: number
  /** Length-normalized lexical richness (Guiraud's R = uniqueWords / sqrt(totalWords)). */
  lexicalRichness: number
  /** Parenthetical asides per 100 sentences. */
  parentheticalRate: number
  /** Rhetorical/direct questions per 100 sentences. */
  questionRate: number
  /** Transitions and discourse connectors the student genuinely uses. */
  topTransitions: string[]
}

const CONTRACTION_RE =
  /\b(?:i'm|i've|i'd|i'll|you're|you've|you'd|you'll|he's|she's|it's|we're|we've|we'd|we'll|they're|they've|they'd|they'll|that's|there's|here's|what's|who's|can't|won't|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|haven't|hasn't|hadn't|wouldn't|shouldn't|couldn't|let's)\b/gi

const FIRST_PERSON_RE = /\b(?:i|i'm|i've|i'd|i'll|me|my|mine|myself|we|we're|we've|we'd|we'll|us|our|ours)\b/gi

const NATURAL_TRANSITIONS = [
  'however',
  'still',
  'yet',
  'instead',
  'though',
  'although',
  'because',
  'since',
  'while',
  'meanwhile',
  'for example',
  'for instance',
  'in particular',
  'on the other hand',
  'as a result',
  'in contrast',
  'even so',
  'at the same time',
  'beyond that',
  'that said',
  'specifically',
  'overall',
  'ultimately'
]

function splitWords(text: string): string[] {
  return text.match(/[A-Za-z0-9']+/g) ?? []
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => splitWords(s).length >= 2)
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter((p) => splitWords(p).length >= 5)
}

export function computeStylometricFingerprint(rawSamples: string[]): StylometricFingerprint {
  const samples = rawSamples.map((s) => String(s || '').trim()).filter((s) => splitWords(s).length >= 8)
  if (samples.length === 0) {
    return {
      sampleCount: 0,
      totalWords: 0,
      sentenceLengthMean: 0,
      sentenceLengthStd: 0,
      burstiness: 0,
      shortSentenceRatio: 0,
      longSentenceRatio: 0,
      paragraphLengthMean: 0,
      contractionRate: 0,
      firstPersonRate: 0,
      lexicalRichness: 0,
      parentheticalRate: 0,
      questionRate: 0,
      topTransitions: []
    }
  }

  const combined = samples.join('\n\n')
  const words = combined.match(/[A-Za-z']+/g) ?? []
  const totalWords = words.length
  const sentences = samples.flatMap(splitSentences)
  const sentLengths = sentences.map((s) => splitWords(s).length)
  const paragraphs = samples.flatMap(splitParagraphs)

  const mean =
    sentLengths.length > 0 ? sentLengths.reduce((a, b) => a + b, 0) / sentLengths.length : 0
  const std =
    sentLengths.length > 1
      ? Math.sqrt(sentLengths.reduce((acc, n) => acc + Math.pow(n - mean, 2), 0) / sentLengths.length)
      : 0
  const burstiness = mean > 0 ? Number((std / mean).toFixed(2)) : 0

  const shortCount = sentLengths.filter((n) => n <= 10).length
  const longCount = sentLengths.filter((n) => n >= 24).length
  const shortSentenceRatio =
    sentLengths.length > 0 ? Number(((shortCount / sentLengths.length) * 100).toFixed(1)) : 0
  const longSentenceRatio =
    sentLengths.length > 0 ? Number(((longCount / sentLengths.length) * 100).toFixed(1)) : 0

  const paraSentenceCounts = paragraphs.map((p) => Math.max(1, splitSentences(p).length))
  const paragraphLengthMean =
    paraSentenceCounts.length > 0
      ? Number((paraSentenceCounts.reduce((a, b) => a + b, 0) / paraSentenceCounts.length).toFixed(1))
      : 0

  const contractions = combined.match(CONTRACTION_RE) ?? []
  const firstPerson = combined.match(FIRST_PERSON_RE) ?? []
  const contractionRate = totalWords > 0 ? Number(((contractions.length / totalWords) * 100).toFixed(2)) : 0
  const firstPersonRate = totalWords > 0 ? Number(((firstPerson.length / totalWords) * 100).toFixed(2)) : 0

  const uniqueLower = new Set(words.map((w) => w.toLowerCase().replace(/^'+|'+$/g, '')).filter(Boolean))
  const lexicalRichness = totalWords > 0 ? Number((uniqueLower.size / Math.sqrt(totalWords)).toFixed(2)) : 0

  const parentheticals = (combined.match(/\([^)]{3,120}\)/g) ?? []).length
  const questions = sentences.filter((s) => s.endsWith('?')).length
  const parentheticalRate =
    sentences.length > 0 ? Number(((parentheticals / sentences.length) * 100).toFixed(1)) : 0
  const questionRate =
    sentences.length > 0 ? Number(((questions / sentences.length) * 100).toFixed(1)) : 0

  const lower = combined.toLowerCase()
  const transHits: Array<[string, number]> = []
  for (const phrase of NATURAL_TRANSITIONS) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const count = (lower.match(new RegExp(`\\b${escaped}\\b`, 'g')) ?? []).length
    if (count > 0) transHits.push([phrase, count])
  }
  transHits.sort((a, b) => b[1] - a[1])

  return {
    sampleCount: samples.length,
    totalWords,
    sentenceLengthMean: Number(mean.toFixed(1)),
    sentenceLengthStd: Number(std.toFixed(1)),
    burstiness,
    shortSentenceRatio,
    longSentenceRatio,
    paragraphLengthMean,
    contractionRate,
    firstPersonRate,
    lexicalRichness,
    parentheticalRate,
    questionRate,
    topTransitions: transHits.slice(0, 6).map(([p]) => p)
  }
}

/**
 * Formats a compact, concrete stylometric reinforcement snippet for `<writing_voice>`.
 * Returns empty string if there isn't enough sample data to derive reliable ratios.
 */
export function formatStylometricDirective(fp: StylometricFingerprint): string {
  if (fp.sampleCount === 0 || fp.totalWords < 40) return ''

  const lines: string[] = []
  const rhythmDesc =
    fp.burstiness >= 0.45
      ? `Noticeable rhythm variation (burstiness ${fp.burstiness}): mix crisp short sentences (~${Math.round(fp.shortSentenceRatio)}% under 11 words) with developed longer ones (~${Math.round(fp.longSentenceRatio)}% over 23 words).`
      : `Steady, controlled sentence rhythm (burstiness ${fp.burstiness}) around ${fp.sentenceLengthMean} words/sentence — still vary openings and clause structure so adjacent sentences never sound mechanical.`
  lines.push(`- Rhythm & burstiness: ${rhythmDesc}`)

  if (fp.paragraphLengthMean >= 2) {
    const low = Math.max(2, Math.floor(fp.paragraphLengthMean - 1))
    const high = Math.max(low + 1, Math.ceil(fp.paragraphLengthMean + 1))
    lines.push(`- Paragraph pacing: Typical paragraphs run ${low}–${high} sentences (avg ${fp.paragraphLengthMean}).`)
  }

  if (fp.firstPersonRate >= 2.2) {
    lines.push(
      `- Authorial perspective: Comfortable using direct first-person voice when appropriate (~${fp.firstPersonRate}% of words), unless the prompt explicitly forbids "I".`
    )
  } else if (fp.firstPersonRate <= 0.4) {
    lines.push('- Authorial perspective: Primarily third-person / objective voice; avoid unnecessary "I think" framing unless reflection is requested.')
  }

  if (fp.parentheticalRate >= 6) {
    lines.push('- Asides: Occasional brief parenthetical clarifications match this student’s style.')
  }
  if (fp.questionRate >= 6) {
    lines.push('- Framing questions: Occasional focused rhetorical or analytical questions fit this voice.')
  }
  if (fp.topTransitions.length > 0) {
    lines.push(`- Preferred natural connectors (draw from these instead of stiff stock transitions): ${fp.topTransitions.join(', ')}.`)
  }

  return lines.join('\n')
}
