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
  /** True when score < 72 or >= 2 stock clichés appear. */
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
  { label: 'pivotal role', re: /\bpivotal role\b/i },
  { label: 'ever-evolving landscape', re: /\b(?:ever-evolving|rapidly evolving|dynamic) landscape\b/i },
  { label: 'in conclusion,', re: /\bin conclusion,\b/i },
  { label: 'moreover / furthermore overuse', re: /\b(?:furthermore|moreover)\b/gi },
  { label: 'in the realm of', re: /\bin the realm of\b/i },
  { label: 'navigating the complexities', re: /\bnavigat(?:e|ing) the complexities\b/i }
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

  let score = 100
  score -= Math.min(35, clichesFound.length * 10)
  if (monotonyFlag) score -= 14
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
  if (passiveDensityPer100 > 35) {
    feedback.push(`Convert unnecessary passive constructions (${passiveCount} found) to active verbs with clear subjects.`)
  }
  if (issueDensityPer100 > 6) {
    feedback.push(`Tighten wordy/hedged clauses (${writeGoodIssues} craft flags across ${wordCount} words).`)
  }

  const needsPolish = score < 72 || clichesFound.length >= 2

  return {
    score,
    wordCount,
    sentenceCount,
    burstiness,
    clichesFound,
    passiveCount,
    writeGoodIssues,
    monotonyFlag,
    needsPolish,
    feedback
  }
}
