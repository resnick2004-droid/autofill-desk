import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai'
import type {
  WritingVoiceMetrics,
  WritingVoiceProfile,
  WritingVoiceRegister,
  WritingVoiceSample,
  WritingVoiceTestResult
} from '@copilot/shared'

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

/**
 * Compiles the compact <writing_voice> block injected into Assignment Mode solvers.
 * Strictly scoped to written / short-answer / essay fields (never alters numeric or MC answers).
 */
export function buildWritingVoiceBlock(
  profile: WritingVoiceProfile,
  pageOrQuestionText: string
): { block: string; detectedRegister: WritingVoiceRegister; usedSamples: WritingVoiceSample[] } {
  if (profile.strength === 'off' || profile.samples.length === 0) {
    return { block: '', detectedRegister: 'academic', usedSamples: [] }
  }

  const { detectedRegister, samples } = retrieveStyleExemplars(profile, pageOrQuestionText, 3)
  if (samples.length === 0) {
    return { block: '', detectedRegister, usedSamples: [] }
  }

  const m = profile.metrics
  const strengthRule =
    profile.strength === 'match'
      ? 'Closely mirror this writer’s natural voice, sentence rhythm, vocabulary level, and phrasing habits.'
      : 'Gently align tone and sentence rhythm with this writer while keeping the response polished.'

  const avoidList = (profile.avoidWords.length > 0 ? profile.avoidWords : DEFAULT_AVOID_WORDS).filter(
    (w) => !samples.some((s) => s.response.toLowerCase().includes(w.toLowerCase()))
  )

  const cadenceLines = [
    `- Target rhythm: ~${Math.max(10, Math.round(m.avgSentenceLength || 16))} words per sentence on average, naturally mixing shorter and longer sentences (variation ~${Math.max(4, Math.round(m.sentenceLengthVariance || 6))} words).`,
    m.contractionRate >= 1.0
      ? '- Contractions: Use everyday contractions naturally (e.g., don’t, it’s, doesn’t, that’s).'
      : '- Contractions: Keep contractions minimal/rare unless the question is explicitly casual.',
    m.usesEmDashes
      ? '- Punctuation: Light em-dash usage is okay if natural.'
      : '- Punctuation: Do NOT use em-dashes (—). Stick to periods and commas.',
    m.usesSemicolons
      ? '- Semicolons: Occasional semicolons are fine.'
      : '- Semicolons: Avoid semicolons; use clean periods or simple conjunctions instead.'
  ]

  const exemplarText = samples
    .map(
      (s, i) =>
        `Sample ${i + 1} [${s.register}]:\n"""\n${s.response.trim().slice(0, 750)}\n"""`
    )
    .join('\n\n')

  const parts = [
    '<writing_voice>',
    'SCOPE: Apply this writing voice ONLY to open-ended written answers, short-response boxes, discussion posts, memos, and essays. NEVER apply it to numbers, math expressions, formulas, journal entry accounts, dropdowns, or multiple-choice options.',
    `GOAL: ${strengthRule}`,
    `DETECTED REGISTER: ${detectedRegister} (Author baseline: ${m.readingTone})`,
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
      `AVOID OVERUSED CLICHÉS: Never use these words/phrases unless required by the prompt: ${avoidList.join(', ')}.`
    )
  }

  parts.push(
    'STYLE-ONLY EXEMPLARS (borrow ONLY how this person writes — sentence length, transitions, word choice, and tone; NEVER borrow facts or topics from these samples):',
    exemplarText,
    '</writing_voice>'
  )

  return { block: parts.join('\n'), detectedRegister, usedSamples: samples }
}

/** Synthesize a concise, editable Voice Blueprint from all saved user writing samples */
export async function analyzeVoiceProfile(params: {
  apiKey: string
  model: string
  samples: WritingVoiceSample[]
  metrics: WritingVoiceMetrics
}): Promise<{ summary: string; avoidWords: string[] }> {
  const valid = params.samples.filter((s) => countWords(s.response) >= 8)
  if (valid.length === 0) {
    throw new Error('Add at least one writing sample before analyzing your voice.')
  }

  const client = new GoogleGenAI({ apiKey: params.apiKey })
  const corpus = valid
    .map((s, i) => `Sample ${i + 1} (${s.register}): ${s.response.trim().slice(0, 900)}`)
    .join('\n\n')

  const prompt = [
    'Analyze the following real writing samples from one person.',
    'Write a crisp 2-3 sentence Voice Blueprint describing their natural tone, sentence cadence, vocabulary level, how they open/connect ideas, and punctuation style (in second person, e.g. "You write with...").',
    'Also return 8-12 cliché or overly robotic AI words/phrases that do NOT match this writer’s voice and should be avoided.',
    '',
    `Measured metrics: avg ${params.metrics.avgSentenceLength} words/sentence, contraction rate ${params.metrics.contractionRate}%, tone "${params.metrics.readingTone}".`,
    '',
    corpus
  ].join('\n')

  const response = await client.models.generateContent({
    model: params.model,
    contents: prompt,
    config: {
      temperature: 0.3,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING },
          avoidWords: { type: Type.ARRAY, items: { type: Type.STRING } }
        },
        required: ['summary', 'avoidWords']
      },
      ...(/gemini-(?:[3-9]|\d{2,})/.test(params.model)
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {})
    }
  })

  const raw = response.text?.trim()
  if (!raw) throw new Error('Could not analyze writing samples right now.')
  const parsed = JSON.parse(raw) as { summary?: string; avoidWords?: string[] }
  const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
    ? parsed.summary.trim()
    : `You write in a ${params.metrics.readingTone.toLowerCase()} style averaging ${params.metrics.avgSentenceLength} words per sentence.`
  const avoidWords = Array.isArray(parsed.avoidWords)
    ? parsed.avoidWords.map((w) => String(w).trim().toLowerCase()).filter(Boolean).slice(0, 14)
    : [...DEFAULT_AVOID_WORDS]

  return { summary, avoidWords }
}

/** Live sandbox: generate a response to a sample prompt using the user's Writing Voice + Style RAG */
export async function testWritingVoice(params: {
  apiKey: string
  model: string
  profile: WritingVoiceProfile
  prompt: string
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

  const client = new GoogleGenAI({ apiKey: params.apiKey })
  const response = await client.models.generateContent({
    model: params.model,
    contents: `${block}\n\nAnswer the following prompt directly in plain text (no markdown headers or bullet points unless requested), matching the author's voice above:\n\n${question}`,
    config: {
      temperature: 0.45,
      ...(/gemini-(?:[3-9]|\d{2,})/.test(params.model)
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {})
    }
  })

  const answer = response.text?.trim()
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

export { DEFAULT_AVOID_WORDS }

