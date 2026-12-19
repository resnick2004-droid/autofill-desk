import { Type, type Schema } from '@google/genai'
import type {
  WritingVoiceMetrics,
  WritingVoiceProfile,
  WritingVoiceRegister,
  WritingVoiceSample,
  WritingVoiceTestResult
} from '@copilot/shared'
import { parseSolverJsonWithRepair } from './calc-engine'
import { detectProviderFromKey, generateStructuredJson } from './llm-router'
import { isMockSolverEnabled } from './mock-solver'
import { computeStylometricFingerprint, formatStylometricDirective } from './portal/writing/stylometry'
import { buildBaselineHumanVoiceBlock, formatStylePreferencesLines } from './portal/writing/baseline-voice'

const DEFAULT_AVOID_WORDS = [
  'delve',
  'tapestry',
  'multifaceted',
  'underscores',
  'testament',
  'pivotal',
  'furthermore',
  'moreover',
  'in conclusion',
  'it is worth noting',
  'nuanced',
  'realm'
]

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
  'it', 'its', 'this', 'that', 'these', 'those', 'they', 'them', 'their', 'we', 'our', 'you',
  'your', 'i', 'me', 'my', 'he', 'she', 'his', 'her', 'as', 'not', 'no', 'so', 'if', 'about',
  'into', 'than', 'then', 'when', 'what', 'which', 'who', 'how', 'why', 'can', 'could', 'would',
  'should', 'will', 'just', 'very', 'more', 'most', 'some', 'any', 'all', 'also', 'like', 'just'
])

const CONTRACTION_RE =
  /\b(?:i'm|i've|i'd|i'll|you're|you've|you'd|you'll|he's|she's|it's|we're|we've|we'd|we'll|they're|they've|they'd|they'll|that's|there's|here's|what's|who's|can't|won't|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|haven't|hasn't|hadn't|wouldn't|shouldn't|couldn't|let's)\b/gi

const REGISTER_ADJACENCY: Record<WritingVoiceRegister, Record<WritingVoiceRegister, number>> = {
  casual: { casual: 1.0, discussion: 0.72, academic: 0.35, analytical: 0.25, formal: 0.15 },
  discussion: { casual: 0.7, discussion: 1.0, academic: 0.72, analytical: 0.5, formal: 0.3 },
  academic: { casual: 0.3, discussion: 0.72, academic: 1.0, analytical: 0.85, formal: 0.65 },
  analytical: { casual: 0.2, discussion: 0.5, academic: 0.85, analytical: 1.0, formal: 0.82 },
  formal: { casual: 0.12, discussion: 0.3, academic: 0.7, analytical: 0.84, formal: 1.0 }
}

export function countWords(text: string): number {
  const tokens = text.trim().match(/[A-Za-z0-9']+/g)
  return tokens ? tokens.length : 0
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => countWords(s) >= 2)
}

/**
 * Pure local stylometric analyzer — computes quantitative cadence, contraction rate,
 * punctuation habits, sentence-length burstiness, and reading register in <1ms.
 */
export function computeVoiceMetrics(samples: WritingVoiceSample[]): WritingVoiceMetrics {
  const active = samples.filter((s) => countWords(s.response) >= 5)
  if (active.length === 0) {
    return {
      sampleCount: 0,
      totalWords: 0,
      avgSentenceLength: 0,
      sentenceLengthVariance: 0,
      contractionRate: 0,
      avgWordLength: 0,
      usesSemicolons: false,
      usesEmDashes: false,
      exclamationRate: 0,
      readingTone: 'Not calibrated yet',
      commonStarters: []
    }
  }

  const combined = active.map((s) => s.response).join('\n')
  const words = combined.match(/[A-Za-z']+/g) ?? []
  const totalWords = words.length
  const sentences = active.flatMap((s) => splitSentences(s.response))
  const sentLengths = sentences.map((s) => countWords(s))

  const avgSentenceLength =
    sentLengths.length > 0
      ? Number((sentLengths.reduce((a, b) => a + b, 0) / sentLengths.length).toFixed(1))
      : 0

  const variance =
    sentLengths.length > 1
      ? Math.sqrt(
          sentLengths.reduce((acc, len) => acc + Math.pow(len - avgSentenceLength, 2), 0) /
            sentLengths.length
        )
      : 0
  const sentenceLengthVariance = Number(variance.toFixed(1))

  const contractions = combined.match(CONTRACTION_RE) ?? []
  const contractionRate =
    totalWords > 0 ? Number(((contractions.length / totalWords) * 100).toFixed(1)) : 0

  const avgWordLength =
    totalWords > 0
      ? Number((words.reduce((acc, w) => acc + w.replace(/'/g, '').length, 0) / totalWords).toFixed(2))
      : 0

  const usesSemicolons = /;/.test(combined)
  const usesEmDashes = /[—–]|--/.test(combined)
  const exclamations = (combined.match(/!/g) ?? []).length
  const exclamationRate =
    sentences.length > 0 ? Number(((exclamations / sentences.length) * 100).toFixed(1)) : 0

  // Frequent sentence starters (first 1-2 words)
  const starterCounts = new Map<string, number>()
  for (const s of sentences) {
    const first = s.split(/\s+/)[0]?.replace(/[^A-Za-z']/g, '') ?? ''
    if (first.length >= 2 && !/^(the|a|an|in|on|at|to)$/i.test(first)) {
      const key = first[0].toUpperCase() + first.slice(1).toLowerCase()
      starterCounts.set(key, (starterCounts.get(key) ?? 0) + 1)
    }
  }
  const commonStarters = [...starterCounts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([word]) => word)

  // Derive plain-English reading tone from stylometrics
  let readingTone = 'Conversational Academic'
  if (avgSentenceLength <= 14 && (contractionRate >= 1.5 || avgWordLength < 4.5)) {
    readingTone = 'Direct & Conversational'
  } else if (avgSentenceLength >= 20 && avgWordLength >= 4.9 && contractionRate < 0.8) {
    readingTone = 'Formal Analytical'
  } else if (avgSentenceLength >= 17 && avgWordLength >= 4.7) {
    readingTone = 'Measured Collegiate'
  } else if (contractionRate >= 1.2) {
    readingTone = 'Natural & Approachable'
  }

  return {
    sampleCount: active.length,
    totalWords,
    avgSentenceLength,
    sentenceLengthVariance,
    contractionRate,
    avgWordLength,
    usesSemicolons,
    usesEmDashes,
    exclamationRate,
    readingTone,
    commonStarters
  }
}

/** Classify an incoming question or prompt into the closest writing register */
export function detectWritingRegister(text: string): WritingVoiceRegister {
  const lower = text.toLowerCase()
  if (/\b(memo|executive|formal report|business letter|thesis statement|research paper|policy brief)\b/.test(lower)) {
    return 'formal'
  }
  if (
    /\b(symbolize|symbolism|metaphor|theme|author|narrator|protagonist|passage|excerpt|poem|novel|literary|rhetoric|imagery|quote|tone|character|shakespeare|gatsby|essay|analyze|analysis|argument)\b/.test(
      lower
    )
  ) {
    return 'analytical'
  }
  if (
    /\b(classmate|peer|discussion|reply to|agree or disagree|your opinion|what do you think|respond to|forum|post)\b/.test(
      lower
    )
  ) {
    return 'discussion'
  }
  if (/\b(favorite|weekend|movie|show|music|casual|friend|text message|personal)\b/.test(lower)) {
    return 'casual'
  }
  return 'academic'
}

function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => !STOPWORDS.has(w))
}

function lexicalSimilarity(queryTokens: string[], docTokens: string[]): number {
  if (queryTokens.length === 0 || docTokens.length === 0) return 0
  const qSet = new Set(queryTokens)
  let hits = 0
  for (const tok of new Set(docTokens)) {
    if (qSet.has(tok)) hits += 1
  }
  return hits / Math.sqrt(qSet.size * new Set(docTokens).size)
}

/**
 * Local Register-Aware Style RAG retriever:
 * Pulls the top 2-3 user writing samples matching the question's register + lexical context.
 */
export function retrieveStyleExemplars(
  profile: WritingVoiceProfile,
  queryText: string,
  maxSamples = 3
): { detectedRegister: WritingVoiceRegister; samples: WritingVoiceSample[] } {
  const detectedRegister = detectWritingRegister(queryText)
  const valid = profile.samples.filter((s) => countWords(s.response) >= 8)
  if (valid.length === 0) return { detectedRegister, samples: [] }

  const qTokens = tokenize(queryText)

  const scored = valid.map((sample) => {
    const regScore = REGISTER_ADJACENCY[detectedRegister]?.[sample.register] ?? 0.5
    const lexScore = lexicalSimilarity(qTokens, tokenize(`${sample.promptText} ${sample.response}`))
    const wc = countWords(sample.response)
    // Prefer richer 25-220 word exemplars over very tiny snippets
    const lenScore = Math.min(1, wc / 45)
    const total = regScore * 0.62 + lexScore * 0.23 + lenScore * 0.15
    return { sample, total }
  })

  scored.sort((a, b) => b.total - a.total)
  return {
    detectedRegister,
    samples: scored.slice(0, maxSamples).map((s) => s.sample)
  }
}

function isVoiceProfileEnabled(profile: WritingVoiceProfile | undefined | null): boolean {
  if (!profile) return false
  const legacyEnabled = (profile as WritingVoiceProfile & { enabled?: boolean }).enabled
  if (legacyEnabled === false) return false
  return profile.strength !== 'off' && profile.samples.length > 0
}

/**
 * Compiles the compact <writing_voice> block injected into Assignment Mode solvers
 * and Deliverable generators. Strictly scoped to written / short-answer / essay / script
 * fields (never alters numeric, formula, or multiple-choice answers).
 */
export function buildWritingVoiceBlock(
  profile: WritingVoiceProfile,
  pageOrQuestionText: string
): { block: string; detectedRegister: WritingVoiceRegister; usedSamples: WritingVoiceSample[] } {
  if (!isVoiceProfileEnabled(profile)) {
    return { block: '', detectedRegister: 'academic', usedSamples: [] }
  }

  const { detectedRegister, samples } = retrieveStyleExemplars(profile, pageOrQuestionText, 3)
  if (samples.length === 0) {
    return { block: '', detectedRegister, usedSamples: [] }
  }

  const m = profile.metrics
  const strengthRule =
    profile.strength === 'match'
      ? 'Closely mirror this writer’s natural voice, sentence rhythm and length variation, vocabulary level, and phrasing habits.'
      : 'Gently align tone, cadence, and sentence rhythm with this writer while keeping the response polished.'

  const avoidList = (profile.avoidWords.length > 0 ? profile.avoidWords : DEFAULT_AVOID_WORDS).filter(
    (w) => !samples.some((s) => s.response.toLowerCase().includes(w.toLowerCase()))
  )

  const targetAvg = Math.max(9, Math.round(m.avgSentenceLength || 16))
  const targetVariance = Math.max(4, Math.round(m.sentenceLengthVariance || 6))
  const shortBound = Math.max(6, targetAvg - targetVariance)
  const longBound = targetAvg + targetVariance

  const contractionRule =
    m.contractionRate >= 2.0
      ? `- Contractions (~${m.contractionRate}% rate): Use natural everyday contractions freely (don’t, it’s, doesn’t, can’t, that’s) rather than stiff uncontracted forms.`
      : m.contractionRate >= 0.8
        ? `- Contractions (~${m.contractionRate}% rate): Mix natural contractions occasionally (e.g., it’s, doesn’t, won’t) where they fit the ${detectedRegister} register.`
        : `- Contractions (~${m.contractionRate}% rate): Keep contractions rare/minimal in academic or formal writing unless quoting or writing casually.`

  const vocabRule =
    m.avgWordLength > 0 && m.avgWordLength <= 4.45
      ? `- Vocabulary complexity (avg ${m.avgWordLength} chars/word): Prefer plain, direct, everyday wording over ornate thesaurus words.`
      : m.avgWordLength >= 5.0
        ? `- Vocabulary complexity (avg ${m.avgWordLength} chars/word): Comfortable with precise collegiate/analytical vocabulary, but keep phrasing grounded and human.`
        : `- Vocabulary complexity (avg ${m.avgWordLength || 4.7} chars/word): Natural collegiate vocabulary — clear and specific, never pompous or overly ornate.`

  const cadenceLines = [
    `- Sentence cadence & variation (this student’s own): Target ~${targetAvg} words/sentence on average with natural variation (SD ~${targetVariance} words) — deliberately alternate crisp ${shortBound}-word sentences with fuller ${longBound}-word sentences instead of uniform robotic lengths.`,
    contractionRule,
    vocabRule,
    m.usesEmDashes
      ? '- Em-dashes: Light em-dash (—) usage is okay when natural, at most once per paragraph.'
      : '- Em-dashes: NEVER use em-dashes (—) or double hyphens (--). Use periods, commas, or parentheses instead.',
    m.usesSemicolons
      ? '- Semicolons: Occasional semicolons are fine when joining tightly related clauses.'
      : '- Semicolons: Do NOT use semicolons (;); split into clean periods or simple conjunctions.',
    m.exclamationRate >= 5 && (detectedRegister === 'casual' || detectedRegister === 'discussion')
      ? `- Exclamations: Sparing exclamation marks (~${m.exclamationRate}% of sentences) are okay in casual/discussion posts.`
      : '- Exclamations: Avoid exclamation points in academic, analytical, and formal writing.'
  ]

  if (m.commonStarters.length > 0) {
    cadenceLines.push(
      `- Typical sentence openers/transitions (echo naturally, never force repetitively): ${m.commonStarters.join(', ')}.`
    )
  }

  const stylometricDirective = formatStylometricDirective(
    computeStylometricFingerprint(profile.samples.map((s) => s.response))
  )
  if (stylometricDirective) {
    cadenceLines.push(stylometricDirective)
  }
  const prefLines = formatStylePreferencesLines(profile.preferences, profile.learnedBiases)
  if (prefLines.length > 0) {
    cadenceLines.push(...prefLines)
  }

  const exemplarText = samples
    .map(
      (s, i) =>
        `Sample ${i + 1} [${s.register}, ${s.wordCount}w]:\n"""\n${s.response.trim().slice(0, 750)}\n"""`
    )
    .join('\n\n')

  const parts = [
    '<writing_voice>',
    'SCOPE: Apply this writing voice ONLY to open-ended written answers, short-response boxes, discussion posts, papers, essays, and spoken scripts. NEVER apply it to numbers, math expressions, formulas, journal entry accounts, dropdowns, or multiple-choice options.',
    `GOAL: ${strengthRule}`,
    `TARGET REGISTER: ${detectedRegister} (Author baseline: ${m.readingTone}, calibrated from ${m.sampleCount || samples.length} samples / ${m.totalWords || 0} words)`,
    'QUANTITATIVE STYLOMETRIC TARGETS:',
    ...cadenceLines
  ]

  if (profile.aiSummary.trim()) {
    parts.push(`VOICE BLUEPRINT: ${profile.aiSummary.trim()}`)
  }
  if (profile.customNotes.trim()) {
    parts.push(`AUTHOR PREFERENCES: ${profile.customNotes.trim()}`)
  }
  if (avoidList.length > 0) {
    parts.push(
      `BANNED CLICHÉS & FILLER (not how this student writes): Never use these words/phrases unless directly required by the prompt: ${avoidList.join(', ')}. Also avoid formulaic openers like "In today’s world", "It is important to note", or "This essay will discuss".`
    )
  }

  parts.push(
    'STYLE-ONLY EXEMPLARS (borrow ONLY how this person writes — sentence length, transitions, word choice, and tone; NEVER borrow facts or topics from these samples):',
    exemplarText,
    '</writing_voice>'
  )

  return { block: parts.join('\n'), detectedRegister, usedSamples: samples }
}

const VOICE_ANALYSIS_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    avoidWords: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['summary', 'avoidWords']
}

const VOICE_TEST_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    answer: { type: Type.STRING }
  },
  required: ['answer']
}

const VOICE_POLISH_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    polishedText: { type: Type.STRING }
  },
  required: ['polishedText']
}

/** Synthesize a concise, editable Voice Blueprint from all saved user writing samples */
export async function analyzeVoiceProfile(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  samples: WritingVoiceSample[]
  metrics: WritingVoiceMetrics
  signal?: AbortSignal
}): Promise<{ summary: string; avoidWords: string[] }> {
  const valid = params.samples.filter((s) => countWords(s.response) >= 8)
  if (valid.length === 0) {
    throw new Error('Add at least one writing sample before analyzing your voice.')
  }

  const fallbackSummary = `You write in a ${params.metrics.readingTone.toLowerCase()} style averaging ${params.metrics.avgSentenceLength} words per sentence with natural variation.`

  if (isMockSolverEnabled()) {
    return {
      summary: fallbackSummary,
      avoidWords: [...DEFAULT_AVOID_WORDS]
    }
  }

  const corpus = valid
    .map((s, i) => `Sample ${i + 1} (${s.register}): ${s.response.trim().slice(0, 900)}`)
    .join('\n\n')

  const systemInstruction =
    'You are a computational stylistics analyst. Analyze a student’s authentic writing samples and return strict JSON with keys "summary" (string) and "avoidWords" (string[]).'

  const promptText = [
    'Analyze the following real writing samples from one person.',
    'Write a crisp 2-3 sentence Voice Blueprint describing their natural tone, sentence cadence, vocabulary level, how they open/connect ideas, and punctuation style (in second person, e.g. "You write with...").',
    'Also return 8-12 cliché or overly robotic AI words/phrases that do NOT match this writer’s voice and should be avoided.',
    '',
    `Measured metrics: avg ${params.metrics.avgSentenceLength} words/sentence (SD ${params.metrics.sentenceLengthVariance}), contraction rate ${params.metrics.contractionRate}%, avg word length ${params.metrics.avgWordLength}, semicolons=${params.metrics.usesSemicolons}, em-dashes=${params.metrics.usesEmDashes}, tone "${params.metrics.readingTone}".`,
    '',
    corpus
  ].join('\n')

  const isGeminiPrimary = detectProviderFromKey(params.apiKey) === 'gemini'
  const response = await generateStructuredJson({
    apiKey: params.apiKey,
    backupApiKey: params.backupApiKey,
    tier: 'turbo',
    taskRole: 'deliverable',
    geminiModelOverride: isGeminiPrimary && params.model ? params.model : undefined,
    systemInstruction,
    promptText,
    geminiSchema: VOICE_ANALYSIS_SCHEMA,
    thinkingLevel: 'LOW',
    maxOutputTokens: 1024,
    signal: params.signal ?? AbortSignal.timeout(45_000)
  })

  const { parsed } = parseSolverJsonWithRepair(response.text)
  const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as {
    summary?: unknown
    avoidWords?: unknown
  }
  const summary =
    typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : fallbackSummary
  const avoidWords = Array.isArray(obj.avoidWords)
    ? obj.avoidWords
        .map((w) => String(w).trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 14)
    : [...DEFAULT_AVOID_WORDS]

  return { summary, avoidWords }
}

/** Live sandbox: generate a response to a sample prompt using the user's Writing Voice + Style RAG */
export async function testWritingVoice(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  profile: WritingVoiceProfile
  prompt: string
  signal?: AbortSignal
}): Promise<WritingVoiceTestResult> {
  const question = params.prompt.trim()
  if (!question) {
    return { ok: false, error: 'Enter a sample question or prompt to preview.' }
  }

  const effectiveProfile: WritingVoiceProfile =
    params.profile.strength === 'off'
      ? { ...params.profile, strength: 'match' }
      : params.profile

  const { block, detectedRegister, usedSamples } = buildWritingVoiceBlock(
    effectiveProfile,
    question
  )
  if (!block) {
    return {
      ok: false,
      error: 'Add at least one writing sample above so we can match your voice.'
    }
  }

  if (isMockSolverEnabled()) {
    return {
      ok: true,
      answer:
        'Looking closely at the prompt, the clearest way to frame this is by connecting the core idea directly to concrete evidence rather than relying on broad generalizations.',
      detectedRegister,
      usedSampleIds: usedSamples.map((s) => s.id),
      usedSampleLabels: usedSamples.map(
        (s) => `${s.register[0].toUpperCase() + s.register.slice(1)} (${s.wordCount}w)`
      )
    }
  }

  const isGeminiPrimary = detectProviderFromKey(params.apiKey) === 'gemini'
  const response = await generateStructuredJson({
    apiKey: params.apiKey,
    backupApiKey: params.backupApiKey,
    tier: 'turbo',
    taskRole: 'deliverable',
    geminiModelOverride: isGeminiPrimary && params.model ? params.model : undefined,
    systemInstruction:
      'You are writing a natural response in the exact voice described inside <writing_voice>. Return strict JSON with a single key "answer" containing plain text (no markdown headers or bullet points unless explicitly requested by the prompt).',
    promptText: `${block}\n\nAnswer the following prompt directly in plain text, matching the author's voice and quantitative cadence targets above:\n\n${question}`,
    geminiSchema: VOICE_TEST_SCHEMA,
    thinkingLevel: 'LOW',
    maxOutputTokens: 1500,
    signal: params.signal ?? AbortSignal.timeout(45_000)
  })

  const { parsed } = parseSolverJsonWithRepair(response.text)
  const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as { answer?: unknown }
  const answer = typeof obj.answer === 'string' ? obj.answer.trim() : ''
  if (!answer) return { ok: false, error: 'No preview returned — please try again.' }

  return {
    ok: true,
    answer,
    detectedRegister,
    usedSampleIds: usedSamples.map((s) => s.id),
    usedSampleLabels: usedSamples.map(
      (s) => `${s.register[0].toUpperCase() + s.register.slice(1)} (${s.wordCount}w)`
    )
  }
}

/**
 * Fast, targeted second-pass voice polish via generateStructuredJson (tier: 'turbo', taskRole: 'deliverable').
 * Preserves 100% of factual claims, data, course-material references, citations, and structure
 * while rewriting stiff/formulaic phrasing into the student's authentic rhythm and register.
 * Never throws or blocks — gracefully returns `draftText` unchanged on disabled voice, abort, or error.
 */
export async function polishWithVoiceFidelity(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  draftText: string
  promptContext: string
  writingVoice?: WritingVoiceProfile
  allowBaselineFallback?: boolean
  courseContextBlock?: string
  kind: 'essay' | 'discussion' | 'script' | 'paper'
  signal: AbortSignal
}): Promise<string> {
  const {
    apiKey,
    backupApiKey,
    model,
    draftText,
    promptContext,
    writingVoice,
    allowBaselineFallback,
    courseContextBlock,
    kind,
    signal
  } = params

  const trimmedDraft = (draftText || '').trim()
  if (!trimmedDraft || countWords(trimmedDraft) < 12) return draftText
  if (signal.aborted) return draftText
  if (isMockSolverEnabled()) return draftText

  let voiceBlock = ''
  if (writingVoice && isVoiceProfileEnabled(writingVoice)) {
    voiceBlock = buildWritingVoiceBlock(
      writingVoice,
      `${promptContext}\n${trimmedDraft.slice(0, 1200)}`
    ).block
  } else if (allowBaselineFallback && writingVoice?.strength !== 'off') {
    voiceBlock = buildBaselineHumanVoiceBlock({
      register: detectWritingRegister(`${promptContext}\n${trimmedDraft.slice(0, 800)}`),
      seed: writingVoice?.baselineSeed,
      avoidWords: writingVoice?.avoidWords,
      customNotes: writingVoice?.customNotes,
      preferences: writingVoice?.preferences,
      learnedBiases: writingVoice?.learnedBiases
    })
  }
  if (!voiceBlock) return draftText

  const kindGuidance: Record<typeof kind, string> = {
    essay: 'Preserve the essay argument arc, thesis, evidence, and paragraph breaks while making the prose flow naturally in this student’s voice.',
    discussion: 'Keep a genuine, thoughtful seminar/discussion-board tone without sounding robotic or over-structured.',
    script: 'Keep spoken-word breath cadence and natural transitions suitable for reading aloud on a teleprompter, preserving all timing/cue headers verbatim.',
    paper: 'Preserve full academic rigor, section headings (keep every "## ..." heading line verbatim), paragraph structure, citations, and course-material references while removing stiff AI phrasing.'
  }

  const systemInstruction = [
    'You are a voice-fidelity copy editor. Your ONLY job is to polish the provided draft so it sounds genuinely written by the student described in <writing_voice>, without losing ANY content.',
    'STRICT INVARIANTS:',
    '1. Preserve 100% of factual claims, numbers, dates, author names, citations, technical/course terms, and logical arguments.',
    '2. Preserve exact document structure: keep every heading line (such as "## Heading") verbatim and keep the same number of paragraphs separated by blank lines.',
    '3. Match the student’s sentence-length average and variation, contraction rate, punctuation rules (especially em-dash and semicolon bans), and register.',
    '4. Strip every banned cliché word/phrase listed in <writing_voice> and replace stiff formulaic transitions with natural human phrasing.',
    '5. Keep overall length close to the original draft (~85%–115%); NEVER summarize, delete sections, or omit arguments.',
    `FORMAT GUIDANCE (${kind}): ${kindGuidance[kind]}`,
    'Return strict JSON with a single key "polishedText" containing the revised text.'
  ].join('\n')

  const promptParts = [
    voiceBlock,
    promptContext.trim() ? `\n<task_context>\n${promptContext.trim().slice(0, 1500)}\n</task_context>` : '',
    courseContextBlock?.trim()
      ? `\n<course_terms_to_preserve>\n${courseContextBlock.trim().slice(0, 2500)}\n</course_terms_to_preserve>`
      : '',
    `\n<draft_to_polish>\n${trimmedDraft}\n</draft_to_polish>`,
    '\nReturn JSON {"polishedText": "..."} now.'
  ].filter(Boolean)

  try {
    const isGeminiPrimary = detectProviderFromKey(apiKey) === 'gemini'
    const res = await generateStructuredJson({
      apiKey,
      backupApiKey,
      tier: 'turbo',
      taskRole: 'deliverable',
      geminiModelOverride: isGeminiPrimary && model ? model : undefined,
      systemInstruction,
      promptText: promptParts.join('\n'),
      geminiSchema: VOICE_POLISH_SCHEMA,
      thinkingLevel: 'LOW',
      maxOutputTokens: Math.min(12_000, Math.max(2048, Math.ceil(trimmedDraft.length * 0.55) + 800)),
      signal
    })

    if (signal.aborted) return draftText
    const { parsed } = parseSolverJsonWithRepair(res.text)
    const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as { polishedText?: unknown }
    const polished = typeof obj.polishedText === 'string' ? obj.polishedText.trim() : ''

    // Safety floor: never accept empty or drastically truncated output
    if (!polished || polished.length < Math.floor(trimmedDraft.length * 0.55)) {
      return draftText
    }
    return polished
  } catch {
    return draftText
  }
}

export { DEFAULT_AVOID_WORDS }

