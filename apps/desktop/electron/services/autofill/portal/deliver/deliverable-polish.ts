import { type WritingVoiceProfile } from '@copilot/shared'
import { lintAcademicProse } from '../writing/prose-linter'
import {
  analyzeProseMetrics,
  buildMetricPolishInstruction,
  buildStudentProfileFromTexts,
  shouldKeepMetricPolish
} from '../writing/prose-metrics'
import { auditBodyGrounding } from '../writing/grounding-audit'
import { computeVoiceFidelityScore } from '../../quality/quality-grader'
import { isMockSolverEnabled } from '../../mock-solver'
import { polishWithVoiceFidelity } from '../../voice-engine'
import { isEvalMode } from '../../eval/eval-mode'
import { DeliverableLog, warnSoftFailure } from './deliverable-files'
import { DeliverableSectionSpec, DeliverableSlideSpec } from './deliverable-types'

export function isCraftPolishEligible(writingVoice?: WritingVoiceProfile): boolean {
  if (isEvalMode() || isMockSolverEnabled()) return false
  if (writingVoice) {
    const legacyEnabled = (writingVoice as WritingVoiceProfile & { enabled?: boolean }).enabled
    if (legacyEnabled === false || writingVoice.strength === 'off') return false
  }
  return true
}

/**
 * Runs one polish pass; if it throws, says why and keeps the unpolished draft. A polish error never
 * stops the deliverable (an aborted run stays quiet).
 */
export async function keepOnPolishFailure<T>(
  what: string,
  original: T,
  signal: AbortSignal,
  onLog: DeliverableLog | undefined,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!signal.aborted) warnSoftFailure(onLog, `${what} skipped; kept the draft as written`, error)
    return original
  }
}

/**
 * Runs a single fast craft + voice-fidelity polish pass across all academic paper sections,
 * preserving exact section headings and paragraph structure with lossless fallback.
 * Works both with explicit `My Voice` samples AND on Day-1 zero-sample installs (only firing
 * when the local zero-token linter, grounding audit, or voice-distance gate flags an issue).
 */
export async function polishPaperSectionsWithVoice(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  sections: DeliverableSectionSpec[]
  promptContext: string
  writingVoice?: WritingVoiceProfile
  courseContextBlock?: string
  signal: AbortSignal
  onLog?: DeliverableLog
}): Promise<DeliverableSectionSpec[]> {
  const { sections, writingVoice, signal } = params
  if (sections.length === 0 || signal.aborted || !isCraftPolishEligible(writingVoice)) {
    return sections
  }

  const serialized = sections
    .map((sec) => `## ${sec.heading}\n\n${sec.paragraphs.join('\n\n')}`)
    .join('\n\n')

  // Global zero-token craft + grounding + 6-signal statistical prose + voice fidelity gate:
  // Skip extra polish call when the draft already clears all bars cleanly.
  const lint = lintAcademicProse(serialized)
  const grounding = auditBodyGrounding({
    bodyText: serialized,
    courseMaterials: params.courseContextBlock
  })
  const voiceSamples = writingVoice?.samples.map((s) => s.response) ?? []
  const anchor = { student: buildStudentProfileFromTexts(voiceSamples) }
  const beforeMetrics = analyzeProseMetrics(serialized, 'paper', {
    courseTerms: grounding.matchedCourseTerms,
    anchor
  })
  const voiceScore = computeVoiceFidelityScore(serialized, voiceSamples)
  const shouldPolish =
    !beforeMetrics.passing ||
    lint.needsPolish ||
    grounding.needsGroundingRepair ||
    (voiceSamples.length > 0 && voiceScore < 76)
  if (!shouldPolish) {
    return sections
  }

  const metricDirective = buildMetricPolishInstruction(beforeMetrics)
  const craftFixes = [
    ...lint.feedback,
    ...(grounding.repairHint ? [grounding.repairHint] : [])
  ]
  const lintGuidance = [
    metricDirective ? `\n${metricDirective}` : '',
    craftFixes.length > 0
      ? `\nLocal craft & grounding fixes to apply in this same pass:\n${craftFixes.map((f) => `- ${f}`).join('\n')}`
      : ''
  ]
    .filter(Boolean)
    .join('\n')

  return keepOnPolishFailure('Paper voice polish', sections, signal, params.onLog, async () => {
    const polished = await polishWithVoiceFidelity({
      apiKey: params.apiKey,
      backupApiKey: params.backupApiKey,
      model: params.model,
      draftText: serialized,
      promptContext: `${params.promptContext}${lintGuidance}\nKeep every "## Heading" line verbatim and keep the exact same ${sections.length} sections.`,
      writingVoice,
      allowBaselineFallback: true,
      courseContextBlock: params.courseContextBlock,
      kind: 'paper',
      signal
    })

    if (!polished || polished === serialized) return sections

    // Rollback guard: only keep the polished text when objective statistical metrics do not regress
    const afterMetrics = analyzeProseMetrics(polished, 'paper', {
      courseTerms: grounding.matchedCourseTerms,
      anchor
    })
    if (!shouldKeepMetricPolish(beforeMetrics, afterMetrics)) {
      return sections
    }

    const blocks = polished
      .split(/\n(?=##\s+)/)
      .map((b) => b.trim())
      .filter(Boolean)
    if (blocks.length !== sections.length) return sections

    const rebuilt: DeliverableSectionSpec[] = []
    for (let i = 0; i < sections.length; i++) {
      const lines = blocks[i].split(/\n+/)
      const bodyLines = lines[0]?.startsWith('## ') ? lines.slice(1) : lines
      const paragraphs = bodyLines
        .join('\n\n')
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
      if (paragraphs.length === 0) return sections
      rebuilt.push({ heading: sections[i].heading, paragraphs })
    }
    return rebuilt
  })
}

/**
 * Zero-token-gated statistical polish for slide speaker notes (`kind: 'script'`).
 * Runs `analyzeProseMetrics` locally (<15 ms); skips completely (0 extra LLM calls) whenever
 * the script already clears all 6 objective spoken-script bands, and rolls back cleanly if a
 * polish pass regresses the statistical score.
 */
export async function polishSlideSpeakerNotesIfNeeded(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  slides: DeliverableSlideSpec[]
  promptContext: string
  writingVoice?: WritingVoiceProfile
  courseContextBlock?: string
  signal: AbortSignal
  onLog?: DeliverableLog
}): Promise<DeliverableSlideSpec[]> {
  const { slides, writingVoice, signal } = params
  if (slides.length === 0 || signal.aborted || !isCraftPolishEligible(writingVoice) || isMockSolverEnabled()) {
    return slides
  }

  const withNotes = slides
    .map((s, idx) => ({ idx, note: (s.speakerNotes || '').trim() }))
    .filter((entry) => entry.note.length > 0)
  if (withNotes.length === 0) return slides

  const serialized = withNotes.map((e) => `## Slide ${e.idx + 1}\n\n${e.note}`).join('\n\n')
  const scriptAnchor = { student: buildStudentProfileFromTexts((writingVoice?.samples ?? []).map((s) => s.response)) }
  const beforeMetrics = analyzeProseMetrics(serialized, 'script', { anchor: scriptAnchor })
  if (beforeMetrics.passing) return slides

  const directive = buildMetricPolishInstruction(beforeMetrics)
  if (!directive) return slides

  return keepOnPolishFailure('Speaker-notes polish', slides, signal, params.onLog, async () => {
    const polished = await polishWithVoiceFidelity({
      apiKey: params.apiKey,
      backupApiKey: params.backupApiKey,
      model: params.model,
      draftText: serialized,
      promptContext: `${params.promptContext}\n${directive}\nKeep every "## Slide N" header verbatim and keep the exact same ${withNotes.length} slide speaker notes.`,
      writingVoice,
      allowBaselineFallback: true,
      courseContextBlock: params.courseContextBlock,
      kind: 'script',
      signal
    })
    if (!polished || polished === serialized) return slides

    const afterMetrics = analyzeProseMetrics(polished, 'script', { anchor: scriptAnchor })
    if (!shouldKeepMetricPolish(beforeMetrics, afterMetrics)) return slides

    const blocks = polished
      .split(/\n(?=##\s+Slide\s+\d+)/i)
      .map((b) => b.trim())
      .filter(Boolean)
    if (blocks.length !== withNotes.length) return slides

    const updated = slides.map((s) => ({ ...s }))
    for (let i = 0; i < withNotes.length; i++) {
      const body = blocks[i].replace(/^##\s+Slide\s+\d+\s*/i, '').trim()
      if (!body) return slides
      updated[withNotes[i].idx].speakerNotes = body
    }
    return updated
  })
}

/**
 * Gemini models a deliverable call tries, in order: the student's selected model first (Turbo picks
 * the lite model), then the defaults as overload fallbacks.
 */
export function deliverableModelCascade(model?: string): string[] {
  return [model, 'gemini-3.5-flash', 'gemini-3.5-flash-lite'].filter(
    (m, i, arr): m is string => Boolean(m) && arr.indexOf(m) === i
  )
}
