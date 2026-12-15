/**
 * Zero-Sample Humanized Baseline Voice (`portal/writing/baseline-voice.ts`).
 *
 * Ensures Day-1 users with zero `My Voice` samples STILL get genuinely human, natural,
 * consistent collegiate writing across every paper, discussion post, short answer, and
 * speaker script — while different installs automatically receive distinct baseline
 * archetypes so classmates don't converge on one identical AI voice.
 */
import type {
  WritingStylePreferences,
  WritingVoiceLearnedBias,
  WritingVoiceRegister
} from '@copilot/shared'

export type BaselineVoiceArchetypeId =
  | 'clear-direct'
  | 'measured-collegiate'
  | 'concise-analytical'
  | 'conversational-reflective'
  | 'structured-empirical'

export interface BaselineVoiceArchetype {
  id: BaselineVoiceArchetypeId
  label: string
  targetSentenceWords: number
  shortSentenceRange: string
  longSentenceRange: string
  contractionHabit: string
  punctuationHabit: string
  preferredConnectors: string[]
  toneGuidance: string
}

const BASELINE_ARCHETYPES: readonly BaselineVoiceArchetype[] = [
  {
    id: 'clear-direct',
    label: 'Clear & Direct Collegiate',
    targetSentenceWords: 15,
    shortSentenceRange: '7–11',
    longSentenceRange: '20–26',
    contractionHabit:
      'Use light natural contractions (don’t, it’s, doesn’t, can’t) in discussions, reflections, and spoken scripts; keep contractions rare in formal papers or memos.',
    punctuationHabit:
      'Avoid em-dashes (—) and semicolons (;); prefer clean periods, commas, and occasional brief parentheses.',
    preferredConnectors: ['still', 'yet', 'because', 'instead', 'in practice', 'overall'],
    toneGuidance:
      'Write in plain, confident, everyday undergraduate prose — concrete nouns and active verbs, zero pompous thesaurus words.'
  },
  {
    id: 'measured-collegiate',
    label: 'Measured Undergraduate Essayist',
    targetSentenceWords: 18,
    shortSentenceRange: '8–12',
    longSentenceRange: '22–29',
    contractionHabit:
      'Avoid contractions in formal papers and reports; allow sparing natural contractions (it’s, doesn’t) in discussion posts and scripts.',
    punctuationHabit:
      'Avoid em-dashes (—); occasional clean semicolons (at most once per two paragraphs) are fine when pairing tightly linked clauses.',
    preferredConnectors: ['however', 'while', 'since', 'by contrast', 'as a result', 'in particular'],
    toneGuidance:
      'Write in a calm, composed collegiate tone that explains mechanisms step by step without sounding stiff or inflated.'
  },
  {
    id: 'concise-analytical',
    label: 'Concise Evidence-First Student',
    targetSentenceWords: 16,
    shortSentenceRange: '6–10',
    longSentenceRange: '20–26',
    contractionHabit:
      'Keep contractions minimal in papers and technical responses; use occasional natural contractions in discussions and spoken scripts.',
    punctuationHabit:
      'Skip semicolons (;) and limit em-dashes (—) to at most one per page; favor crisp short follow-up sentences after big claims.',
    preferredConnectors: ['specifically', 'even so', 'though', 'instead', 'on the other hand', 'ultimately'],
    toneGuidance:
      'Lead each paragraph with a clear claim, back it immediately with a specific reading, number, or case detail, and cut decorative adjectives.'
  },
  {
    id: 'conversational-reflective',
    label: 'Engaged Seminar Writer',
    targetSentenceWords: 15,
    shortSentenceRange: '7–10',
    longSentenceRange: '19–25',
    contractionHabit:
      'Use natural contractions comfortably in discussions, reflections, and scripts; dial them back in formal reports.',
    punctuationHabit:
      'Avoid semicolons (;) and em-dashes (—); occasional focused framing questions fit naturally in reflections and discussions.',
    preferredConnectors: ['still', 'though', 'for example', 'that said', 'at the same time', 'because'],
    toneGuidance:
      'Sound like an attentive student engaging directly with the assigned reading — thoughtful, grounded, and never preachy or formulaic.'
  },
  {
    id: 'structured-empirical',
    label: 'Direct Policy & Empirical Writer',
    targetSentenceWords: 16,
    shortSentenceRange: '8–11',
    longSentenceRange: '21–27',
    contractionHabit:
      'Keep formal papers and memos uncontracted; allow light contractions in casual discussions and spoken teleprompter scripts.',
    punctuationHabit:
      'Avoid em-dashes (—) and exclamation marks; use tight paragraphs (3–5 sentences) with clear active subjects.',
    preferredConnectors: ['whereas', 'yet', 'for instance', 'in contrast', 'consequently', 'overall'],
    toneGuidance:
      'State trade-offs, incentives, and evidence plainly in crisp active prose with zero filler transitions or sweeping generalizations.'
  }
]

const GLOBAL_BANNED_PHRASES = [
  'delve',
  'tapestry',
  'multifaceted',
  'underscores',
  'serves as a testament',
  'pivotal role',
  'furthermore',
  'moreover',
  'in conclusion',
  'it is worth noting',
  'it is important to note',
  'in today’s world',
  'ever-evolving landscape',
  'navigating the complexities',
  'holistic approach',
  'in the realm of',
  'nuanced'
]

function hashSeed(seed: string): number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function pickBaselineVoiceArchetype(seed?: string): BaselineVoiceArchetype {
  const clean = (seed || '').trim()
  if (!clean) return BASELINE_ARCHETYPES[0]
  return BASELINE_ARCHETYPES[hashSeed(clean) % BASELINE_ARCHETYPES.length]
}

/**
 * Formats explicit My Voice style preferences (`length`, `tone`, `plainProse`) and any
 * repeat-fix auto-learned biases into concise prompt lines usable across all writing surfaces.
 */
export function formatStylePreferencesLines(
  preferences?: WritingStylePreferences,
  learnedBiases?: WritingVoiceLearnedBias[]
): string[] {
  const out: string[] = []
  if (preferences) {
    if (preferences.length === 'shorter') {
      out.push('- Length preference: Keep sentences and paragraphs crisp and concise — cut filler and stay on the tighter side of any target range.')
    } else if (preferences.length === 'detailed') {
      out.push('- Length preference: Develop each point thoroughly with concrete supporting evidence and fuller analytical depth.')
    }
    if (preferences.tone === 'casual') {
      out.push('- Tone preference: Natural, approachable, direct student voice — avoid stiff academic jargon or overly formal phrasing.')
    } else if (preferences.tone === 'formal') {
      out.push('- Tone preference: Composed, formal collegiate tone — minimize contractions and maintain objective analytical precision.')
    }
    if (preferences.plainProse) {
      out.push('- Formatting preference: Write in cohesive plain prose paragraphs (avoid unnecessary bullet lists inside essay/post bodies unless the prompt explicitly asks for bullets).')
    }
  }
  if (learnedBiases && learnedBiases.length > 0) {
    const labels = [...new Set(learnedBiases.map((b) => b.appliedLabel))].slice(0, 4)
    out.push(`- Learned from your recent edits (apply automatically): ${labels.join('; ')}.`)
  }
  return out
}

/**
 * Builds the default `<human_baseline_voice>` guidance block used whenever a student has not yet
 * added personal writing samples. Keeps prose consistently humanized across all classes on this
 * machine while differentiating across installs.
 */
export function buildBaselineHumanVoiceBlock(params: {
  register: WritingVoiceRegister
  seed?: string
  avoidWords?: string[]
  customNotes?: string
  preferences?: WritingStylePreferences
  learnedBiases?: WritingVoiceLearnedBias[]
}): string {
  const arch = pickBaselineVoiceArchetype(params.seed)
  const avoid = [...new Set([...GLOBAL_BANNED_PHRASES, ...(params.avoidWords ?? [])])].slice(0, 24)

  const lines = [
    `<human_baseline_voice archetype="${arch.id}" register="${params.register}">`,
    'SCOPE: Apply to all open-ended written answers, discussion posts, essays, papers, and spoken scripts. NEVER alter numbers, formulas, math expressions, dropdowns, or multiple-choice options.',
    `CONSISTENT STUDENT VOICE (${arch.label}): ${arch.toneGuidance}`,
    `- Sentence rhythm & natural variation: Average ~${arch.targetSentenceWords} words/sentence with real human burstiness — deliberately alternate crisp ${arch.shortSentenceRange}-word claims with fuller ${arch.longSentenceRange}-word analytical sentences. Never write uniform robotic sentence lengths.`,
    `- Contractions: ${arch.contractionHabit}`,
    `- Punctuation: ${arch.punctuationHabit}`,
    `- Preferred natural transitions: ${arch.preferredConnectors.join(', ')} (use organically, never start consecutive paragraphs with identical openers).`,
    '- Openings & endings: Jump straight into the reading, tension, or thesis — NEVER open with "In today’s world", "Throughout history", or "This essay will discuss". Never close with a mechanical "In conclusion," summary.',
    `- Banned stock phrases (unless directly required by the prompt): ${avoid.join(', ')}.`,
    ...formatStylePreferencesLines(params.preferences, params.learnedBiases)
  ]

  if (params.customNotes?.trim()) {
    lines.push(`- Student preferences: ${params.customNotes.trim()}`)
  }

  lines.push('</human_baseline_voice>')
  return lines.join('\n')
}

