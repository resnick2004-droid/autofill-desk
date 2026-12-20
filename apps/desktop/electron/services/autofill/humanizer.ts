/**
 * Upgraded Specialized Humanizer Engine
 * Adds: Placeholder Masking, Dynamic Sampling Params,
 *       Local Burstiness Metrics, Ban-List Enforcement, and Retry Loop.
 */

export type HumanizerStrength = 'light' | 'standard' | 'strong';

export interface AICallParams {
  temperature: number;
  topP?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
}

export type CallAIFn = (prompt: string, params: AICallParams) => Promise<string>;

export interface HumanizerOptions {
  strength?: HumanizerStrength;
  preserveVoice?: boolean;
  academicTone?: boolean;
  /** Optional external/local AI detector callback returning 0 (human) to 1 (AI) */
  scoreAI?: (text: string) => Promise<number>;
  targetAIScore?: number;
  maxRetries?: number;
}

export interface HumanizerMetrics {
  sentenceCount: number;
  avgSentenceLength: number;
  sentenceLengthStdDev: number;
  burstinessScore: number; // Coefficient of variation (higher = more varied)
  wordCountRatio: number;  // humanizedWords / originalWords
  aiScore?: number;
}

export interface HumanizerResult {
  original: string;
  humanized: string;
  applied: boolean;
  strength: HumanizerStrength;
  passesRun: number;
  retriesRun: number;
  metrics: HumanizerMetrics;
}

// Common high-frequency AI transitions/filler to ban explicitly
const BANNED_AI_PHRASES = [
  'furthermore', 'moreover', 'additionally', 'in conclusion', 'ultimately',
  'it is important to note', 'it is worth noting', 'delve into', 'underscore',
  'tapestry', 'landscape', 'pivotal', 'crucial', 'realm', 'leverage',
  'foster', 'multifaceted', 'navigate the complexities'
];

const SAMPLING_BY_STRENGTH: Record<HumanizerStrength, AICallParams> = {
  light:    { temperature: 0.72, topP: 0.90, presencePenalty: 0.2, frequencyPenalty: 0.2 },
  standard: { temperature: 0.88, topP: 0.93, presencePenalty: 0.4, frequencyPenalty: 0.35 },
  strong:   { temperature: 1.02, topP: 0.95, presencePenalty: 0.55, frequencyPenalty: 0.45 },
};

/**
 * 1. Mask citations, numbers, URLs, and quoted strings so LLMs cannot alter them.
 */
function maskProtectedContent(text: string): { masked: string; tokens: Map<string, string> } {
  const tokens = new Map<string, string>();
  let idx = 0;

  // Order matters: URLs -> parenthetical citations -> bracket citations -> percentages/exact quotes
  const pattern = /(https?:\/\/\S+)|(\([^)]*\d{4}[^)]*\))|(\[\d+(?:[\s,-]+\d+)*\])|("[^"]{4,120}")/g;

  const masked = text.replace(pattern, (match) => {
    const key = `[[KEEP_${idx++}]]`;
    tokens.set(key, match);
    return key;
  });

  return { masked, tokens };
}

function restoreProtectedContent(text: string, tokens: Map<string, string>): string {
  let restored = text;
  for (const [key, value] of tokens.entries()) {
    restored = restored.replaceAll(key, value);
  }
  return restored;
}

/**
 * 2. Compute local burstiness (sentence-length variation) with zero API cost.
 */
function computeMetrics(original: string, candidate: string, aiScore?: number): HumanizerMetrics {
  const splitSentences = (t: string) =>
    t.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 0);
  const countWords = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

  const sentences = splitSentences(candidate);
  const lengths = sentences.map(countWords);
  const avg = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0;
  const variance = lengths.length
    ? lengths.reduce((sum, len) => sum + Math.pow(len - avg, 2), 0) / lengths.length
    : 0;
  const stdDev = Math.sqrt(variance);
  const origWords = Math.max(1, countWords(original));

  return {
    sentenceCount: sentences.length,
    avgSentenceLength: Number(avg.toFixed(2)),
    sentenceLengthStdDev: Number(stdDev.toFixed(2)),
    burstinessScore: avg > 0 ? Number((stdDev / avg).toFixed(2)) : 0,
    wordCountRatio: Number((countWords(candidate) / origWords).toFixed(2)),
    aiScore,
  };
}

/**
 * 3. Guardrail: reject rewrites that drop masked tokens or drastically change length.
 */
function isValidRewrite(original: string, candidate: string, tokens: Map<string, string>): boolean {
  if (!candidate || candidate.trim().length < 20) return false;
  const metrics = computeMetrics(original, candidate);
  if (metrics.wordCountRatio < 0.72 || metrics.wordCountRatio > 1.35) return false;

  for (const key of tokens.keys()) {
    if (!candidate.includes(key)) return false;
  }
  return true;
}

function buildRestructurePrompt(text: string, strength: HumanizerStrength, preserveVoice: boolean): string {
  return `
You are an editor breaking up uniform, robotic sentence cadence while keeping every fact intact.

Strength: ${strength.toUpperCase()}

Rules:
- Keep every placeholder token like [[KEEP_0]] EXACTLY as written, in its logical spot.
- ${preserveVoice ? 'Preserve the author\'s existing voice and vocabulary.' : 'Adjust phrasing freely for natural flow.'}
- Force high sentence-length variance: combine some short clauses into one longer sentence (22-32 words), and break others into crisp, direct sentences (5-11 words).
- Never start two consecutive sentences with the same word or grammatical pattern.
- Do NOT add new facts, opinions, or filler.
- Return ONLY the rewritten text. No quotes, no intro, no notes.

Text:
"""
${text}
"""
`.trim();
}

function buildNaturalizePrompt(
  text: string,
  strength: HumanizerStrength,
  preserveVoice: boolean,
  academic: boolean,
  retryHint?: string
): string {
  return `
You are a final-stage human editor polishing text so it reads like a real university student wrote it directly.

Strength: ${strength.toUpperCase()}
${retryHint ? `\nIMPORTANT ADJUSTMENT FOR THIS PASS: ${retryHint}` : ''}

Critical Rules:
- Keep every placeholder token like [[KEEP_0]] EXACTLY unchanged.
- Do not alter meaning, data, or conclusions.
- ${preserveVoice ? 'Stay close to the original voice.' : 'Prioritize natural human phrasing.'}
- ${academic ? 'Keep it clear and suitable for a college paper—not overly stiff or theatrical.' : 'Keep it natural and conversational.'}
- BANNED words/phrases (do not use any of these): ${BANNED_AI_PHRASES.join(', ')}.
- Replace rigid transitions with simpler connectors or start the next sentence directly.
- Avoid symmetrical "not only X, but also Y" or three-part parallel lists.
- Return ONLY the final text. No commentary.

Text:
"""
${text}
"""
`.trim();
}

/** Prompt builders and pure helpers, exported for unit tests. */
export const humanizerPrompts = { buildRestructurePrompt, buildNaturalizePrompt };
export const humanizerInternals = {
  maskProtectedContent,
  restoreProtectedContent,
  computeMetrics,
  isValidRewrite,
  SAMPLING_BY_STRENGTH,
  BANNED_AI_PHRASES,
};

/**
 * Main multi-pass humanizer with validation & retry loop.
 */
export async function humanizeText(
  text: string,
  callAI: CallAIFn,
  options: HumanizerOptions = {}
): Promise<HumanizerResult> {
  const strength = options.strength ?? 'standard';
  const preserveVoice = options.preserveVoice !== false;
  const academicTone = options.academicTone !== false;
  const targetAIScore = options.targetAIScore ?? 0.35;
  const maxRetries = options.maxRetries ?? 1;

  if (!text || text.trim().length < 30) {
    return {
      original: text,
      humanized: text,
      applied: false,
      strength,
      passesRun: 0,
      retriesRun: 0,
      metrics: computeMetrics(text, text),
    };
  }

  const baseParams = SAMPLING_BY_STRENGTH[strength];
  const { masked, tokens } = maskProtectedContent(text.trim());
  let current = masked;
  let passesRun = 0;
  let retriesRun = 0;

  // === Pass 1: Structural & Rhythm Rewrite ===
  if (strength === 'standard' || strength === 'strong') {
    const restructurePrompt = buildRestructurePrompt(current, strength, preserveVoice);
    const restructured = (await callAI(restructurePrompt, baseParams)).trim();
    if (isValidRewrite(masked, restructured, tokens)) {
      current = restructured;
      passesRun++;
    }
  }

  // === Pass 2: Natural Voice & Ban-List Polish ===
  const naturalizePrompt = buildNaturalizePrompt(current, strength, preserveVoice, academicTone);
  const naturalized = (await callAI(naturalizePrompt, baseParams)).trim();
  if (isValidRewrite(masked, naturalized, tokens)) {
    current = naturalized;
    passesRun++;
  }

  // === Pass 3 (Conditional): Burstiness / Detector Feedback Retry ===
  let restored = restoreProtectedContent(current, tokens);
  let aiScore = options.scoreAI ? await options.scoreAI(restored) : undefined;
  let metrics = computeMetrics(text, restored, aiScore);

  while (
    retriesRun < maxRetries &&
    (metrics.burstinessScore < 0.35 || (aiScore !== undefined && aiScore > targetAIScore))
  ) {
    const hint =
      metrics.burstinessScore < 0.35
        ? 'Your sentences are still too uniform in length. Split at least two longer sentences and shorten one into under 8 words.'
        : 'Phrasing still reads too predictable. Rewrite transitions and vary sentence openings more aggressively.';

    const retryParams: AICallParams = {
      ...baseParams,
      temperature: Math.min(1.15, baseParams.temperature + 0.1),
      presencePenalty: Math.min(0.8, (baseParams.presencePenalty ?? 0.3) + 0.15),
    };

    const retried = (
      await callAI(buildNaturalizePrompt(current, strength, preserveVoice, academicTone, hint), retryParams)
    ).trim();

    retriesRun++;
    if (isValidRewrite(masked, retried, tokens)) {
      current = retried;
      restored = restoreProtectedContent(current, tokens);
      passesRun++;
      aiScore = options.scoreAI ? await options.scoreAI(restored) : undefined;
      metrics = computeMetrics(text, restored, aiScore);
    } else {
      break;
    }
  }

  return {
    original: text,
    humanized: restored,
    applied: passesRun > 0,
    strength,
    passesRun,
    retriesRun,
    metrics,
  };
}