/**
 * Global Per-Student Angle, Structure & Visual Aesthetic Synthesizer (`portal/writing/student-angle.ts`).
 *
 * Runs before EVERY open-ended generation (discussions, essays, papers, scripts, short answers,
 * and slide decks) with 0 LLM tokens. Combines the student's `My Voice` stylometric profile with a
 * deterministic per-student seed so two students running the exact same assignment never get
 * identical outlines, headlines, opening moves, or visual themes.
 */
import type { WritingVoiceProfile } from '@copilot/shared'
import type { DeckThemeId } from '../deliver/pptx-themes'
import { computeStylometricFingerprint } from './stylometry'

export type VisualLanguageId =
  | 'swiss-editorial'
  | 'consulting-brief'
  | 'whiteboard-sketch'
  | 'photo-editorial'
  | 'modern-studio'

export interface StudentAnglePlan {
  seedId: string
  openingStrategy: string
  argumentArc: string
  evidenceLens: string
  headlineStyle: string
  caseFocusGuidance: string
  grammarStyle: string
  visualLanguage: VisualLanguageId
  visualAestheticFamily: DeckThemeId
  rhetoricalCadence: string
}

const OPENING_STRATEGIES = [
  'Open immediately with a sharp, concrete empirical detail, number, or real-world tension from the course material — zero throat-clearing.',
  'Open with the bottom-line verdict or counterintuitive claim in sentence one, then unpack the mechanism behind it.',
  'Open by pinpointing a specific tension or limitation inside one assigned reading before contrasting it with real-world evidence.',
  'Open with a tightly focused framing question raised by the prompt, answered directly by the end of the opening paragraph.',
  'Open inside a concrete local or institutional scenario from the readings so the reader sees who bears the cost or benefit right away.'
]

const ARGUMENT_ARCS = [
  'Deductive verdict-first arc: state the main claim up front, support it with two distinct mechanisms, weigh the strongest objection, and close with a concrete implication.',
  'Mechanism-then-evidence arc: trace the cause-and-effect chain step by step first, test it against course numbers/cases, and finish with a candid verdict.',
  'Comparative contrast arc: put two competing explanations or policy options side by side on the same criteria before resolving which holds up better.',
  'Inductive case-to-theory arc: walk through a concrete course case first, extract the broader course framework it illustrates, and end with scope limits.',
  'Stakeholder trade-off arc: examine who gains, who absorbs the cost, and where the market or institutional friction sits before weighing the overall net effect.'
]

const EVIDENCE_LENSES = [
  'Prioritize concrete incentives, constraints, and step-by-step causal mechanisms over broad background summaries.',
  'Prioritize distributional impacts — who specifically gains or loses, and what shifts when elasticities or constraints tighten.',
  'Prioritize empirical numbers, timelines, and observed outcomes from the course readings, explicitly flagging where theory diverges from practice.',
  'Prioritize institutional frictions (permitting, rules, market structure, information gaps) that mediate headline effects.',
  'Prioritize primary-source claims and direct dialogue between two course readings rather than summarizing one source at a time.'
]

const HEADLINE_STYLES = [
  'Use direct, claim-driven headlines of 4–8 words with an active verb (e.g., "Import leakage trims visitor spending gains"). NEVER use "Topic: Long Subtitle" colons.',
  'Use crisp, concrete contrast headlines of 4–7 words (e.g., "Rising nominal wages vs. tighter rents"). NEVER use colons or ALL-CAPS kickers.',
  'Use plain, specific takeaway headlines of 4–8 words that name the real actor or mechanism (e.g., "Why small eco-tours outprice bus chains"). NEVER use colons.',
  'Use sharp analytical headlines mixing plain claims and occasional focused questions (e.g., "How far does a $2,000 stimulus travel?"). NEVER use "Topic: Subtitle" colons.'
]

const THEME_POOL: readonly DeckThemeId[] = [
  'coastal-ocean',
  'econ-brief',
  'sage-policy',
  'swiss-grid',
  'minimal-case',
  'editorial-humanities',
  'stem-lab',
  'dark-keynote',
  'midnight-slate',
  'seminar-warm'
]

const CASE_UNIQUENESS_LENSES = [
  'Choose a concrete, grounded real-world focus that feels specific and distinct — avoid the single most generic textbook cliché unless the prompt mandates it.',
  'Anchor your analysis on a smaller, realistic local operator or community-level example rather than a vague national conglomerate.',
  'Frame your example around a measurable real-world tradeoff (pricing vs. capacity, short-run cost vs. long-run resilience, or local vs. external stakeholders).',
  'Spotlight a realistic niche segment or institutional constraint from the course materials so your perspective clearly stands apart from a generic summary.',
  'Build around a specific operational decision a real practitioner would face, connecting each course framework back to that decision.'
]

const GRAMMAR_STYLES = [
  'Direct seminar prose: vary sentence length sharply (mix 6-word blunt claims with 20-word reasoned explanations). Embed caveats mid-paragraph instead of using "On the other hand" blocks. Never use First/Second/Third enumeration or "A, B, and C" triads.',
  'Narrative-anchored prose: start paragraphs with a real actor, date, or event before naming the theory. Skip mechanical transition adverbs ("Furthermore", "Moreover", "Additionally") and let causal logic connect consecutive sentences.',
  'Crisp analytical voice: lead with a plain assertion, back it with one concrete figure or reading, and drop "not just X, but Y" or "this underscores" phrasing completely. Use natural two-item pairs or single specifics instead of rule-of-three lists.',
  'Conversational collegiate register: write the way an articulate student actually talks in office hours — clear active verbs, occasional focused rhetorical question, uneven organic paragraph lengths, zero numbered-list boilerplate unless the prompt asks for numbers.',
  'Sparse editorial prose: cut every throat-clearing phrase and throat-closing "Overall / In conclusion" wrapper. End directly on the sharpest concrete implication or scope limit from the evidence.'
]

const VISUAL_LANGUAGES: readonly VisualLanguageId[] = [
  'swiss-editorial',
  'consulting-brief',
  'whiteboard-sketch',
  'photo-editorial',
  'modern-studio'
]

function pickVisualLanguage(course: string, title: string, studentHash: number): VisualLanguageId {
  const hay = `${course} ${title}`.toLowerCase()
  let pool: VisualLanguageId[]
  if (/\b(econ|fin|acct|bus|mkt|mgmt|policy|macro|micro|trade|gdp|market|finance|strategy)\b/.test(hay)) {
    pool = ['swiss-editorial', 'consulting-brief', 'whiteboard-sketch', 'photo-editorial', 'modern-studio']
  } else if (/\b(cs|comp|phys|chem|bio|math|stat|engr|data|algorithm|lab|medicine)\b/.test(hay)) {
    pool = ['whiteboard-sketch', 'consulting-brief', 'swiss-editorial', 'modern-studio']
  } else if (/\b(hist|engl|lit|phil|art|rel|hum|film|music|culture|tourism|soc|anth)\b/.test(hay)) {
    pool = ['photo-editorial', 'swiss-editorial', 'whiteboard-sketch', 'modern-studio']
  } else {
    pool = [...VISUAL_LANGUAGES]
  }
  return pool[(studentHash >>> 5) % pool.length]
}

function fnv1a(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** Derive a stable, secret-free student identity key from their `My Voice` profile or explicit id. */
export function deriveStudentIdentityKey(
  voiceProfile?: WritingVoiceProfile | null,
  explicitStudentId?: string
): string {
  if (explicitStudentId && explicitStudentId.trim()) return explicitStudentId.trim()
  if (voiceProfile && voiceProfile.samples.length > 0) {
    const sampleSig = voiceProfile.samples
      .map((s) => `${s.register}:${s.wordCount}:${s.response.slice(0, 48)}`)
      .join('|')
    return `voice-${fnv1a(sampleSig).toString(36)}`
  }
  if (voiceProfile?.customNotes?.trim()) {
    return `notes-${fnv1a(voiceProfile.customNotes.trim()).toString(36)}`
  }
  if (voiceProfile?.baselineSeed?.trim()) {
    return `install-${voiceProfile.baselineSeed.trim()}`
  }
  return 'default-student'
}

/** Pick a discipline-appropriate theme pool that still varies cleanly across students. */
function pickVisualAestheticFamily(
  course: string,
  title: string,
  studentHash: number
): DeckThemeId {
  const hay = `${course} ${title}`.toLowerCase()
  let candidates: DeckThemeId[]
  if (/\b(econ|fin|acct|bus|mkt|mgmt|policy|macro|micro|trade|gdp|market|finance|tourism)\b/.test(hay)) {
    candidates = ['coastal-ocean', 'econ-brief', 'sage-policy', 'swiss-grid', 'midnight-slate', 'minimal-case']
  } else if (/\b(cs|comp|phys|chem|bio|math|stat|engr|data|algorithm|lab|climate|medicine)\b/.test(hay)) {
    candidates = ['stem-lab', 'dark-keynote', 'midnight-slate', 'swiss-grid', 'coastal-ocean']
  } else if (/\b(hist|engl|lit|phil|art|rel|classics|hum|ethics|film|music)\b/.test(hay)) {
    candidates = ['editorial-humanities', 'seminar-warm', 'sage-policy', 'swiss-grid', 'minimal-case']
  } else if (/\b(soc|psyc|anth|wgss|pols|comm|edu|law|crim|urban|sust)\b/.test(hay)) {
    candidates = ['seminar-warm', 'coastal-ocean', 'sage-policy', 'editorial-humanities', 'minimal-case']
  } else {
    candidates = [...THEME_POOL]
  }
  return candidates[studentHash % candidates.length]
}

export function synthesizeStudentAngle(params: {
  course: string
  title: string
  taskType: string
  voiceProfile?: WritingVoiceProfile | null
  studentId?: string
}): StudentAnglePlan {
  const studentKey = deriveStudentIdentityKey(params.voiceProfile, params.studentId)
  const studentHash = fnv1a(`${studentKey}::${params.course.toLowerCase().trim()}`)
  const taskHash = fnv1a(`${studentKey}::${params.course}::${params.title}::${params.taskType}`)

  // Align rhetorical cadence with the student's actual stylometrics when samples exist
  let rhetoricalCadence =
    'Write in a direct, natural collegiate voice with varied sentence lengths (mix brief 7–11 word points with developed 18–26 word sentences).'
  if (params.voiceProfile && params.voiceProfile.samples.length > 0) {
    const fp = computeStylometricFingerprint(params.voiceProfile.samples.map((s) => s.response))
    if (fp.totalWords >= 40) {
      if (fp.contractionRate >= 1.2 || fp.firstPersonRate >= 2.0) {
        rhetoricalCadence = `Direct, grounded student voice (~${fp.sentenceLengthMean} words/sentence, natural contractions and active verbs, burstiness ${fp.burstiness}).`
      } else if (fp.sentenceLengthMean >= 19) {
        rhetoricalCadence = `Measured, analytical collegiate voice (~${fp.sentenceLengthMean} words/sentence, precise connectors, low contraction rate, burstiness ${fp.burstiness}).`
      } else {
        rhetoricalCadence = `Crisp, balanced collegiate voice (~${fp.sentenceLengthMean} words/sentence, clear transitions, burstiness ${fp.burstiness}).`
      }
    }
  }

  return {
    seedId: taskHash.toString(36).slice(0, 8),
    openingStrategy: OPENING_STRATEGIES[taskHash % OPENING_STRATEGIES.length],
    argumentArc: ARGUMENT_ARCS[(taskHash >>> 3) % ARGUMENT_ARCS.length],
    evidenceLens: EVIDENCE_LENSES[(taskHash >>> 6) % EVIDENCE_LENSES.length],
    headlineStyle: HEADLINE_STYLES[(taskHash >>> 9) % HEADLINE_STYLES.length],
    caseFocusGuidance: CASE_UNIQUENESS_LENSES[(taskHash >>> 12) % CASE_UNIQUENESS_LENSES.length],
    grammarStyle: GRAMMAR_STYLES[(taskHash >>> 15) % GRAMMAR_STYLES.length],
    visualLanguage: pickVisualLanguage(params.course, params.title, studentHash),
    visualAestheticFamily: pickVisualAestheticFamily(params.course, params.title, studentHash),
    rhetoricalCadence
  }
}

export function formatStudentAngleBlock(plan: StudentAnglePlan): string {
  return [
    `<student_angle seed="${plan.seedId}" visual_language="${plan.visualLanguage}">`,
    'PURPOSE: Ensure this work reflects an independent, authentic student voice and structure — never a recognizable AI template.',
    `- UNIQUE FOCUS: ${plan.caseFocusGuidance}`,
    `- OPENING: ${plan.openingStrategy}`,
    `- STRUCTURE: ${plan.argumentArc}`,
    `- ANALYTICAL LENS: ${plan.evidenceLens}`,
    `- GRAMMAR & SYNTAX: ${plan.grammarStyle}`,
    `- HEADLINES & SECTION TITLES: ${plan.headlineStyle}`,
    `- CADENCE: ${plan.rhetoricalCadence}`,
    '- ANTI-TEMPLATE GUARD: Never default to numbered "1. / 2. / 3." or "First / Second / Third" scaffolding unless explicitly asked; avoid repetitive "A, B, and C" rule-of-three phrasing, "not just X, but Y", and symmetrical cookie-cutter paragraphs.',
    '</student_angle>'
  ].join('\n')
}

