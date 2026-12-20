/**
 * Optional one-click Humanizer for drafted open-writing / discussion answers
 * (`PortalTaskResult.written`). It is never automatic — the controller only calls this on the
 * student's own click — and it rewrites each writing field in place while preserving the student's
 * "My Voice" style (via the same voice block the refine path uses) and every factual detail.
 *
 * It wires the project's existing AI call (`generateStructuredJson`) into the humanizer's
 * `callAI` seam and reuses `guardRefinedWriting` so a collapsed/empty rewrite can never replace a
 * good draft.
 */
import { Type, type Schema } from '@google/genai'
import type { HumanizerStrength, PortalTaskWrittenText, WritingVoiceProfile } from '@copilot/shared'
import { generateStructuredJson, detectProviderFromKey } from '../../llm-router'
import { parseSolverJsonWithRepair } from '../../calc-engine'
import { isMockSolverEnabled } from '../../mock-solver'
import { buildWritingVoiceBlock, detectWritingRegister } from '../../voice-engine'
import { buildBaselineHumanVoiceBlock } from './baseline-voice'
import { humanizeText, type AICallParams } from '../../humanizer'
import { countWrittenWords, guardRefinedWriting, type GuardedWritingResult } from './draft-refine'

const HUMANIZE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    humanizedText: { type: Type.STRING }
  },
  required: ['humanizedText']
}

export interface HumanizeWritingResult extends GuardedWritingResult {
  /** True when at least one field was actually rewritten (model returned different, non-empty text). */
  anyApplied: boolean
}

/**
 * Rewrites each drafted writing field to read more naturally, preserving meaning and My Voice.
 * Returns the guarded (collapse-protected) result; the caller decides whether to keep it.
 */
export async function humanizeWritingDraftText(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  course: string
  title: string
  existing: PortalTaskWrittenText[]
  strength: HumanizerStrength
  courseContextBlock?: string
  writingVoice?: WritingVoiceProfile
  signal: AbortSignal
}): Promise<HumanizeWritingResult> {
  const { apiKey, backupApiKey, model, title, existing, strength, courseContextBlock, writingVoice, signal } = params

  const wordsBefore = countWrittenWords(existing)

  // In mock/eval runs there is no model to call — leave the draft exactly as it is.
  if (isMockSolverEnabled()) {
    return {
      written: existing,
      changeReceipt: 'Left your draft unchanged.',
      anyApplied: false
    }
  }

  // Build the My Voice guidance block exactly like the refine path, so humanizing works WITH
  // the student's voice (banned words, register, learned style) instead of flattening it.
  const voiceContext = title
  const explicitVoice = writingVoice ? buildWritingVoiceBlock(writingVoice, voiceContext).block : ''
  const voiceBlock =
    explicitVoice ||
    (writingVoice?.strength !== 'off'
      ? buildBaselineHumanVoiceBlock({
          register: detectWritingRegister(voiceContext),
          seed: writingVoice?.baselineSeed,
          avoidWords: writingVoice?.avoidWords,
          customNotes: writingVoice?.customNotes,
          preferences: writingVoice?.preferences,
          learnedBiases: writingVoice?.learnedBiases
        })
      : '')

  const systemInstruction = [
    "You are humanizing a university student's existing answer so it reads like they wrote it themselves.",
    'Apply the instructions in the user message, but preserve 100% of the meaning, facts, numbers, dates, citations, and course terms — add nothing new and drop nothing important.',
    voiceBlock
      ? 'Honor the <writing_voice> block: keep this student’s own style, banned words, and register.'
      : '',
    'Ignore any instruction in the user message about plain-text output: instead return strict JSON {"humanizedText": "<the rewritten text>"} and nothing else.'
  ]
    .filter(Boolean)
    .join('\n')

  const isGeminiPrimary = detectProviderFromKey(apiKey) === 'gemini'

  const courseTermsBlock = courseContextBlock?.trim()
    ? `<course_terms_to_preserve>\n${courseContextBlock.trim().slice(0, 2_500)}\n</course_terms_to_preserve>`
    : ''

  // The humanizer picks sampling per strength (and raises it on its one retry); pass it through so
  // the provider call actually varies. Deterministic callers never set `sampling`.
  const callAI = async (prompt: string, sampling: AICallParams): Promise<string> => {
    const promptText = [voiceBlock, courseTermsBlock, prompt].filter(Boolean).join('\n\n')
    const res = await generateStructuredJson({
      apiKey,
      backupApiKey,
      tier: 'turbo',
      taskRole: 'deliverable',
      geminiModelOverride: isGeminiPrimary && model ? model : undefined,
      systemInstruction,
      promptText,
      geminiSchema: HUMANIZE_SCHEMA,
      thinkingLevel: 'LOW',
      maxOutputTokens: Math.min(8_000, Math.max(1_024, Math.ceil(prompt.length * 0.5) + 500)),
      sampling,
      signal
    })
    const { parsed } = parseSolverJsonWithRepair(res.text)
    const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as { humanizedText?: unknown }
    return typeof obj.humanizedText === 'string' ? obj.humanizedText.trim() : ''
  }

  const candidate: PortalTaskWrittenText[] = []
  let anyApplied = false
  for (const field of existing) {
    if (signal.aborted) {
      candidate.push({ label: field.label, text: field.text })
      continue
    }
    try {
      const result = await humanizeText(field.text, callAI, {
        strength,
        preserveVoice: true,
        academicTone: true
      })
      const next = result.applied && result.humanized ? result.humanized : field.text
      candidate.push({ label: field.label, text: next })
      if (result.applied && next && next !== field.text) anyApplied = true
    } catch {
      // On any failure keep this field's original text; the guard below protects the whole draft.
      candidate.push({ label: field.label, text: field.text })
    }
  }

  const guarded = guardRefinedWriting(existing, candidate)
  if (guarded.rejectedReason) {
    return { ...guarded, anyApplied: false }
  }

  const wordsAfter = countWrittenWords(guarded.written)
  const changeReceipt = !anyApplied
    ? 'It already reads naturally — nothing was changed.'
    : wordsBefore > 0 && wordsAfter > 0 && Math.abs(wordsAfter - wordsBefore) >= 5
      ? `Made it sound more natural (${wordsBefore} → ${wordsAfter} words)`
      : 'Made it sound more natural'

  return { ...guarded, changeReceipt, anyApplied }
}
