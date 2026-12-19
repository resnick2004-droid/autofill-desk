/**
 * The course's own rule on AI tools (the syllabus's "AI policy" paragraph), read from text the app
 * already saved. Local and read only: it only quotes the course, it never decides what is allowed.
 *
 * A paragraph counts when it names an AI tool or says "artificial intelligence". The cue list is the one
 * place wording is matched, in the languages courses are commonly taught in; the rule shown is the
 * paragraph itself, whole, so a student reads what the instructor wrote and where it was found.
 */
import { splitIntoPages } from './concept-distill'

export interface RuleSourceText {
  title: string
  text: string
}

export interface FoundRule {
  text: string
  foundIn: string
  page?: number
}

// "AI" itself is matched case-sensitively (the lower-case "ai" is a word in other languages).
const NAMED_CUE_RE =
  /\b(?:artificial intelligence|generative ai|large language models?|llms?|chat ?gpt|gpt-?\d|copilot|gemini|claude|bard|inteligencia artificial|intelligence artificielle|k[üu]nstliche intelligenz|intelig[êe]ncia artificial|intelligenza artificiale)\b/i
const ABBREVIATION_CUE_RE = /\b(?:AI|IA|KI)\b/
/** A word that makes a paragraph a rule rather than a passing mention: what is allowed, banned or must be said. */
const RULE_WORD_RE = /\b(?:allow(?:ed|s)?|permit(?:ted|s)?|prohibit(?:ed|s)?|ban(?:ned)?|forbid(?:den)?|may|must|cannot|not|policy|cite|disclose|acknowledge|permitid[oa]s?|prohibid[oa]s?|interdit|autoris[ée]|erlaubt|verboten)\b/i

const MAX_CHARS = 520
const MIN_CHARS = 30

const cuesIn = (p: string): number => (p.match(new RegExp(NAMED_CUE_RE.source, 'gi'))?.length ?? 0) + (p.match(new RegExp(ABBREVIATION_CUE_RE.source, 'g'))?.length ?? 0)

/** The paragraph's own words, cut at a sentence end when it is long. */
function clip(p: string): string {
  const one = p.replace(/\s+/g, ' ').trim()
  if (one.length <= MAX_CHARS) return one
  const cut = one.slice(0, MAX_CHARS)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '))
  return end > MIN_CHARS ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`
}

/**
 * The best paragraph about AI across the sources, first source winning a tie (callers list the syllabus
 * first). Null when no paragraph names an AI tool and says what is allowed.
 */
export function findAiRule(sources: readonly RuleSourceText[]): FoundRule | null {
  let best: { score: number; rule: FoundRule } | null = null
  for (const s of sources) {
    for (const pg of splitIntoPages(s.text)) {
      // A heading ("AI policy") sits in its own paragraph: it joins the paragraph that follows it
      const paras = pg.text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
      for (let i = 0; i < paras.length; i++) {
        const heading = paras[i].length < 80 && !/[.!?]$/.test(paras[i]) && i + 1 < paras.length
        const body = heading ? `${paras[i]}: ${paras[i + 1]}` : paras[i]
        const cues = cuesIn(body)
        if (cues === 0 || body.length < MIN_CHARS) continue
        if (!RULE_WORD_RE.test(body)) continue
        const score = cues
        if (!best || score > best.score) best = { score, rule: { text: clip(body), foundIn: s.title, ...(pg.page ? { page: pg.page } : {}) } }
      }
    }
  }
  return best?.rule ?? null
}
