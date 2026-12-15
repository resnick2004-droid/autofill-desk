/**
 * Pure-JS Academic Prose Quality Linter (<15 ms, 0 LLM tokens).
 *
 * Powered by `write-good` plus structural checks for overused stock phrases, uniform sentence-length
 * monotony, and passive-voice clustering. Used for genuine writing craft & clarity — never for
 * synonym-spinning or detector-evasion tricks.
 */
import writeGood from 'write-good'

export interface ProseLintReport {
  /** Composite 0–100 readability & craft score. */
  score: number
  wordCount: number
  sentenceCount: number
  /** Sentence-length coefficient of variation (std / mean). */
  burstiness: number
  /** Overused stock / formulaic phrases detected in the prose. */
  clichesFound: string[]
  /** Count of passive-voice suggestions from write-good. */
  passiveCount: number
  /** Total write-good craft suggestions. */
  writeGoodIssues: number
  /** True when >= 5 sentences have near-uniform length (burstiness < 0.22). */
  monotonyFlag: boolean
  /** Count of AI-style "A, B, and C" triadic list patterns detected. */
  triadCount: number
  /** True when formulaic First/Second/Third or 1./2./3. prose enumeration appears. */
  sequentialSignpostFlag: boolean
  /** Count of symmetrical contrast crutches ("not just X, but Y", "on the other hand", etc.). */
  contrastFormulaCount: number
  /** True when >= 3 sentences repeat identical structural openers (e.g. "This shows... This highlights..."). */
  parallelOpenerFlag: boolean
  /** True when score < 72 or >= 2 stock clichés or grammatical template flags appear. */
  needsPolish: boolean
  /** Actionable, human-readable craft suggestions. */
  feedback: string[]
}

const STOCK_CLICHES: Array<{ label: string; re: RegExp }> = [
  { label: 'delve / delving', re: /\bdelv(?:e|es|ing|ed)\b/i },
  { label: 'tapestry', re: /\btapestry\b/i },
  { label: 'multifaceted', re: /\bmultifaceted\b/i },
  { label: 'serves as a testament', re: /\b(?:serves as |stands as )?a testament\b/i },
  { label: 'in today’s fast-paced world', re: /\bin today['’]?s (?:fast-paced |modern |rapidly evolving )?world\b/i },
  { label: 'it is worth noting', re: /\bit is (?:worth|important to) not(?:e|ing)\b/i },
  { label: 'underscore(s) the importance', re: /\bunderscores? the (?:importance|significance|need)\b/i },
  { label: 'pivotal / crucial role', re: /\b(?:pivotal|crucial|vital|key) role\b/i },
  { label: 'ever-evolving landscape', re: /\b(?:ever-evolving|rapidly evolving|dynamic) landscape\b/i },
  { label: 'in conclusion,', re: /\bin conclusion,\b/i },
  { label: 'moreover / furthermore overuse', re: /\b(?:furthermore|moreover|additionally)\b/gi },
  { label: 'in the realm of', re: /\bin the realm of\b/i },
  { label: 'navigating the complexities', re: /\bnavigat(?:e|ing) the complexities\b/i },
  { label: 'double-edged sword / cuts both ways', re: /\b(?:double-edged sword|cuts both ways)\b/i }
]

const CONTRAST_FORMULA_RES: RegExp[] = [
  /\bnot (?:just|only|merely) [^.,;!?]{3,55},?\s+but (?:also )?/gi,
  /\bon (?:the )?one hand\b[\s\S]{0,240}\bon the other hand\b/gi,
  /\bthis (?:highlights|underscores|demonstrates|illustrates|reveals) (?:that|how|the)\b/gi
]

function splitWords(text: string): string[] {
  return text.match(/[A-Za-z0-9']+/g) ?? []
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => splitWords(s).length >= 3)
}

export function lintAcademicProse(rawText: string): ProseLintReport {
  const text = String(rawText || '').trim()
  const words = splitWords(text)
  const wordCount = words.length
  const sentences = splitSentences(text)
  const sentenceCount = sentences.length

  if (wordCount < 25) {
    return {
      score: 90,
      wordCount,
      sentenceCount,
      burstiness: 0.5,
      clichesFound: [],
      passiveCount: 0,
      writeGoodIssues: 0,
      monotonyFlag: false,
      triadCount: 0,
      sequentialSignpostFlag: false,
      contrastFormulaCount: 0,
      parallelOpenerFlag: false,
      needsPolish: false,
      feedback: []
    }
  }

  // 1. Check overused stock phrases
  const clichesFound: string[] = []
  for (const item of STOCK_CLICHES) {
    if (item.label === 'moreover / furthermore overuse') {
      const count = (text.match(item.re) ?? []).length
      if (count >= 3) clichesFound.push(`${item.label} (${count}×)`)
    } else if (item.re.test(text)) {
      clichesFound.push(item.label)
    }
  }

  // 2. Check sentence-length burstiness (detect robotic uniform-length paragraphs)
  const lengths = sentences.map((s) => splitWords(s).length)
  const mean = lengths.length > 0 ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0
  const std =
    lengths.length > 1
      ? Math.sqrt(lengths.reduce((acc, n) => acc + Math.pow(n - mean, 2), 0) / lengths.length)
      : 0
  const burstiness = mean > 0 ? Number((std / mean).toFixed(2)) : 0
  const monotonyFlag = sentenceCount >= 5 && burstiness < 0.22

  // 3. Run write-good craft checks (passive voice, weasel words, wordy/cliché constructions)
  let suggestions: Array<{ index: number; offset: number; reason: string }> = []
  try {
    suggestions = writeGood(text, {
      passive: true,
      illusion: true,
      so: false,
      thereIs: false,
      weasel: true,
      adverb: true,
      tooWordy: true,
      cliches: true,
      eprime: false
    })
  } catch {
    suggestions = []
  }

  const passiveCount = suggestions.filter((s) => /passive voice/i.test(s.reason)).length
  const writeGoodIssues = suggestions.length
  const issueDensityPer100 = (writeGoodIssues / Math.max(1, wordCount)) * 100
  const passiveDensityPer100 = (passiveCount / Math.max(1, sentenceCount)) * 100

  // 4. Grammatical AI-template checks (triadic-list addiction, First/Second/Third signposting,
  //    "not just X, but Y" contrast crutches, and repeated identical sentence openers)
  const triadMatches =
    text.match(/\b[A-Za-z][A-Za-z0-9'-]*(?:\s+[A-Za-z0-9'-]+){0,3},\s+[A-Za-z][A-Za-z0-9'-]*(?:\s+[A-Za-z0-9'-]+){0,3},?\s+and\s+[A-Za-z][A-Za-z0-9'-]*(?:\s+[A-Za-z0-9'-]+){0,3}\b/g) ??
    []
  const triadCount = triadMatches.length
  const triadOveruse = triadCount >= 3 && triadCount / Math.max(1, wordCount / 100) >= 1.5

  const hasFirst = /\b(?:first(?:ly)?|to begin with),/i.test(text)
  const hasSecond = /\b(?:second(?:ly)?|next),/i.test(text)
  const hasThird = /\b(?:third(?:ly)?|finally|ultimately),/i.test(text)
  const sequentialSignpostFlag = (hasFirst && hasSecond && hasThird) || /(?:^|\n)\s*1\.\s+[\s\S]{15,240}\n\s*2\.\s+[\s\S]{15,240}\n\s*3\.\s+/.test(text)

  let contrastFormulaCount = 0
  for (const re of CONTRAST_FORMULA_RES) {
    contrastFormulaCount += (text.match(re) ?? []).length
  }

  let maxSameOpenerRun = 1
  let curRun = 1
  let prevOpener = ''
  for (const s of sentences) {
    const opener = splitWords(s).slice(0, 2).join(' ').toLowerCase()
    if (opener && opener === prevOpener) {
      curRun += 1
      maxSameOpenerRun = Math.max(maxSameOpenerRun, curRun)
    } else {
      curRun = 1
      prevOpener = opener
    }
  }
  const parallelOpenerFlag = maxSameOpenerRun >= 3

  let score = 100
  score -= Math.min(35, clichesFound.length * 10)
  if (monotonyFlag) score -= 14
  if (triadOveruse) score -= 8
  if (sequentialSignpostFlag) score -= 10
  if (contrastFormulaCount >= 2) score -= Math.min(14, contrastFormulaCount * 5)
  if (parallelOpenerFlag) score -= 8
  if (passiveDensityPer100 > 35) score -= Math.min(18, Math.round((passiveDensityPer100 - 35) * 0.45))
  if (issueDensityPer100 > 4.5) score -= Math.min(20, Math.round((issueDensityPer100 - 4.5) * 3))
  score = Math.max(15, Math.min(100, Math.round(score)))

  const feedback: string[] = []
  if (clichesFound.length > 0) {
    feedback.push(`Replace formulaic phrases (${clichesFound.slice(0, 4).join(', ')}) with direct, concrete wording.`)
  }
  if (monotonyFlag) {
    feedback.push(
      `Vary sentence cadence (burstiness ${burstiness}): mix short punchy claims with fuller analytical sentences.`
    )
  }
  if (triadOveruse) {
    feedback.push(
      `Break the repetitive "A, B, and C" rule-of-three habit (${triadCount} triads found) — use natural pairs or single sharp specifics.`
    )
  }
  if (sequentialSignpostFlag) {
    feedback.push(
      'Drop mechanical "First / Second / Third" or numbered-list prose transitions; connect ideas through cause and logic instead.'
    )
  }
  if (contrastFormulaCount >= 2) {
    feedback.push(
      `Replace symmetrical contrast crutches ("not just X, but Y", "this highlights…") with plain direct statements (${contrastFormulaCount} found).`
    )
  }
  if (parallelOpenerFlag) {
    feedback.push('Vary consecutive sentence openers so adjacent sentences do not start with the same two words.')
  }
  if (passiveDensityPer100 > 35) {
    feedback.push(`Convert unnecessary passive constructions (${passiveCount} found) to active verbs with clear subjects.`)
  }
  if (issueDensityPer100 > 6) {
    feedback.push(`Tighten wordy/hedged clauses (${writeGoodIssues} craft flags across ${wordCount} words).`)
  }

  const needsPolish =
    score < 72 ||
    clichesFound.length >= 2 ||
    (sequentialSignpostFlag && contrastFormulaCount >= 1)

  return {
    score,
    wordCount,
    sentenceCount,
    burstiness,
    clichesFound,
    passiveCount,
    writeGoodIssues,
    monotonyFlag,
    triadCount,
    sequentialSignpostFlag,
    contrastFormulaCount,
    parallelOpenerFlag,
    needsPolish,
    feedback
  }
}
