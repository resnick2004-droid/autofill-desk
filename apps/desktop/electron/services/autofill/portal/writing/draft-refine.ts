/**
 * Targeted in-place refinement for open-writing & discussion post drafts (`PortalTaskResult.written`).
 * Uses the student's writing voice, tag-aware constraints, and a deterministic regression guard so
 * a student can fix a discussion post or short answer in one click without re-running from scratch.
 */
import { Type, type Schema } from '@google/genai'
import type { PortalTaskWrittenText, RefineCritiqueTag, WritingVoiceProfile } from '@copilot/shared'
import { generateStructuredJson } from '../../llm-router'
import { parseSolverJsonWithRepair } from '../../calc-engine'
import { buildWritingVoiceBlock, detectWritingRegister, polishWithVoiceFidelity } from '../../voice-engine'
import { buildBaselineHumanVoiceBlock } from './baseline-voice'
import {
  analyzeProseMetrics,
  buildMetricPolishInstruction,
  buildStudentProfileFromTexts,
  shouldKeepMetricPolish
} from './prose-metrics'

const WRITING_REFINE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    fields: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          text: { type: Type.STRING }
        },
        required: ['label', 'text']
      }
    }
  },
  required: ['fields']
}

export function countWrittenWords(written: PortalTaskWrittenText[]): number {
  return written
    .map((w) => w.text || '')
    .join(' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length
}

export function buildWritingTagDirectives(tags: RefineCritiqueTag[] | undefined, wordsBefore: number): string {
  if (!tags || tags.length === 0) return ''
  const set = new Set(tags)
  const lines: string[] = ['<targeted_fix_constraints>']
  if (set.has('too-long')) {
    const target = wordsBefore > 0 ? Math.max(40, Math.round(wordsBefore * 0.75)) : 0
    lines.push(
      target > 0
        ? `- LENGTH REDUCTION (required): Cut length by ~20–30% (from ~${wordsBefore} words down to ~${target} words) without losing the core point or course reference.`
        : '- LENGTH REDUCTION (required): Tighten the response by ~20–30% without losing the core point.'
    )
  }
  if (set.has('add-detail')) {
    const target = wordsBefore > 0 ? Math.round(wordsBefore * 1.25) : 0
    lines.push(
      target > 0
        ? `- DEPTH EXPANSION (required): Expand by ~20–30% (from ~${wordsBefore} words to ~${target} words) with sharper reasoning and concrete examples.`
        : '- DEPTH EXPANSION (required): Deepen the response with concrete examples and explanation.'
    )
  }
  if (set.has('too-formal')) {
    lines.push(
      '- NATURAL STUDENT VOICE (required): Replace stiff academic filler ("furthermore", "moreover", "delve into", "it is imperative") with direct, conversational student phrasing and natural contractions.'
    )
  }
  if (set.has('needs-course-material')) {
    lines.push(
      '- COURSE GROUNDING (required): Weave specific concepts, terms, or readings from <course_materials> into the draft without inventing sources.'
    )
  }
  if (set.has('missed-requirement')) {
    lines.push(
      '- COMPLETENESS (required): Explicitly answer every part of the prompt while keeping what already works.'
    )
  }
  if (set.has('fix-formatting')) {
    lines.push(
      '- CLEAN PROSE (required): Use clean, natural paragraphs without awkward bullet lists or markdown artifacts.'
    )
  }
  lines.push('</targeted_fix_constraints>')
  return lines.join('\n')
}

export interface GuardedWritingResult {
  written: PortalTaskWrittenText[]
  changeReceipt: string
  guardNote?: string
  rejectedReason?: string
}

/** Deterministic guard: prevents collapsed/empty writing revisions and emits a plain-English receipt. */
export function guardRefinedWriting(
  existing: PortalTaskWrittenText[],
  candidate: PortalTaskWrittenText[],
  tags?: RefineCritiqueTag[]
): GuardedWritingResult {
  const wordsBefore = countWrittenWords(existing)
  const merged: PortalTaskWrittenText[] = existing.map((orig, idx) => {
    const match = candidate[idx] ?? candidate.find((c) => c.label === orig.label)
    const cleanText = String(match?.text || '').trim()
    return { label: orig.label, text: cleanText || orig.text }
  })
  const wordsAfter = countWrittenWords(merged)

  if (wordsBefore >= 30 && wordsAfter < Math.max(12, Math.round(wordsBefore * 0.25))) {
    return {
      written: existing,
      changeReceipt: 'Kept your previous draft unchanged.',
      rejectedReason: `The revision came back too short (${wordsAfter} words vs ${wordsBefore} before), so your previous draft was kept untouched.`
    }
  }

  const deltaPct = wordsBefore > 0 ? Math.round(((wordsAfter - wordsBefore) / wordsBefore) * 100) : 0
  const tagSet = new Set(tags ?? [])
  let guardNote: string | undefined
  if (tagSet.has('too-long') && deltaPct > 5) {
    guardNote = 'The revision came out slightly longer than before — click Undo or ask for an exact word count.'
  } else if (tagSet.has('add-detail') && deltaPct < -5) {
    guardNote = 'The revision came out shorter than before — click Undo or say which point to expand.'
  }

  let changeReceipt = 'Draft updated'
  if (wordsBefore > 0 && wordsAfter > 0) {
    if (deltaPct <= -5) {
      changeReceipt = `${Math.abs(deltaPct)}% shorter (${wordsBefore} → ${wordsAfter} words)`
    } else if (deltaPct >= 5) {
      changeReceipt = `${deltaPct}% more detailed (${wordsBefore} → ${wordsAfter} words)`
    } else {
      changeReceipt = `Updated (${wordsBefore} → ${wordsAfter} words)`
    }
  }

  return { written: merged, changeReceipt, ...(guardNote ? { guardNote } : {}) }
}

export async function refineWritingDraftText(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  course: string
  title: string
  existing: PortalTaskWrittenText[]
  refinementPrompt: string
  critiqueTags?: RefineCritiqueTag[]
  courseContextBlock?: string
  writingVoice?: WritingVoiceProfile
  signal: AbortSignal
}): Promise<GuardedWritingResult> {
  const {
    apiKey,
    backupApiKey,
    course,
    title,
    existing,
    refinementPrompt,
    critiqueTags,
    courseContextBlock,
    writingVoice,
    signal
  } = params

  const wordsBefore = countWrittenWords(existing)
  const voiceContext = `${title}\n${refinementPrompt}`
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
    'You are revising a student discussion post or short-answer draft in place.',
    'Apply the <refinement_request> and any <targeted_fix_constraints> accurately while preserving every accurate course detail and keeping every field (e.g. Subject + Body) intact.',
    'Write clean plain prose — never output meta-commentary like "Here is the revised version".',
    'Return strict JSON matching the schema with the exact same number of fields in the same order.'
  ].join('\n')

  const promptText = [
    course ? `Course: ${course}` : '',
    `Assignment: ${title}`,
    courseContextBlock?.trim()
      ? `<course_materials>\n${courseContextBlock.trim().slice(0, 16_000)}\n</course_materials>`
      : '',
    voiceBlock,
    buildWritingTagDirectives(critiqueTags, wordsBefore),
    `<current_draft>\n${JSON.stringify(existing, null, 1).slice(0, 24_000)}\n</current_draft>`,
    `<refinement_request>\n${refinementPrompt.slice(0, 2_000)}\n</refinement_request>`,
    'Return the revised fields JSON now.'
  ]
    .filter(Boolean)
    .join('\n\n')

  const res = await generateStructuredJson({
    apiKey,
    backupApiKey,
    tier: 'deep',
    taskRole: 'deliverable',
    systemInstruction,
    promptText,
    geminiSchema: WRITING_REFINE_SCHEMA,
    thinkingLevel: 'LOW',
    maxOutputTokens: 4_000,
    signal
  })
  const { parsed } = parseSolverJsonWithRepair(res.text)
  const rawFields = Array.isArray((parsed as { fields?: unknown })?.fields)
    ? ((parsed as { fields: Array<{ label?: unknown; text?: unknown }> }).fields).map((f, i) => ({
        label: String(f?.label || existing[i]?.label || `Part ${i + 1}`),
        text: String(f?.text || '').trim()
      }))
    : []

  const guarded = guardRefinedWriting(existing, rawFields, critiqueTags)
  if (guarded.rejectedReason) {
    throw new Error(guarded.rejectedReason)
  }
  return guarded
}

/**
 * Zero-token-gated statistical polish for open-writing / discussion posts (`genre: 'discussion'`).
 * Skips immediately (0 extra LLM calls) when the draft already passes all 6 numeric bands, and
 * rolls back cleanly if a polish pass regresses the objective metrics.
 */
export async function polishDiscussionBodyIfNeeded(params: {
  body: string
  apiKey: string
  backupApiKey?: string
  model?: string
  promptContext: string
  writingVoice?: WritingVoiceProfile
  courseContextBlock?: string
  signal: AbortSignal
}): Promise<{ body: string; polished: boolean }> {
  const original = (params.body || '').trim()
  if (!original || original.split(/\s+/).length < 60 || params.signal.aborted) {
    return { body: params.body, polished: false }
  }
  if (params.writingVoice?.strength === 'off') {
    return { body: params.body, polished: false }
  }

  const anchor = { student: buildStudentProfileFromTexts((params.writingVoice?.samples ?? []).map((s) => s.response)) }
  const before = analyzeProseMetrics(original, 'discussion', { anchor })
  if (before.passing) return { body: params.body, polished: false }

  const directive = buildMetricPolishInstruction(before)
  if (!directive) return { body: params.body, polished: false }

  try {
    const revised = await polishWithVoiceFidelity({
      apiKey: params.apiKey,
      backupApiKey: params.backupApiKey,
      model: params.model,
      draftText: original,
      promptContext: `${params.promptContext}\n${directive}`,
      writingVoice: params.writingVoice,
      allowBaselineFallback: true,
      courseContextBlock: params.courseContextBlock,
      kind: 'discussion',
      signal: params.signal
    })
    const clean = (revised || '').trim()
    if (!clean || clean === original) return { body: params.body, polished: false }

    const after = analyzeProseMetrics(clean, 'discussion', { anchor })
    if (!shouldKeepMetricPolish(before, after)) return { body: params.body, polished: false }
    return { body: clean, polished: true }
  } catch {
    return { body: params.body, polished: false }
  }
}

