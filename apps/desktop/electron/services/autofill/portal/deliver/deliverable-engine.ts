export * from './deliverable-detect'
export * from './deliverable-docx'
export * from './deliverable-files'
export * from './deliverable-generate'
export * from './deliverable-normalize'
export * from './deliverable-polish'
export * from './deliverable-pptx'
export * from './deliverable-pptx-shapes'
export * from './deliverable-pptx-slides'
export * from './deliverable-prompts'
export * from './deliverable-references'
export * from './deliverable-refine'
export * from './deliverable-types'

import { buildStatedFormatBlock } from './stated-format'
import { type PortalDeliverableSummary, type RefineCritiqueTag, type WritingVoiceProfile } from '@copilot/shared'
import { parseSolverJsonWithRepair } from '../../calc-engine'
import { synthesizeStudentAngle } from '../writing/student-angle'
import { detectProviderFromKey, generateStructuredJson, type LlmJsonRequest } from '../../llm-router'
import { computeRateLimitWaitMs, transientRetryDelayMs, MAX_TRANSIENT_RETRIES, isRateLimitError, isTransientOverload, waitWithCountdown } from '../../rate-limit'
import { buildWritingVoiceBlock, detectWritingRegister } from '../../voice-engine'
import { buildBaselineHumanVoiceBlock } from '../writing/baseline-voice'
import { countBlueprintTotalWords, loadStoredBlueprint, maybeAttachPdfDeliverable, saveDeliverableUndoSnapshot, writeDeliverableFiles } from './deliverable-files'
import { DELIVERABLE_SCHEMA, normalizeSectionSpec, normalizeSlideSpec } from './deliverable-normalize'
import { deliverableModelCascade, isCraftPolishEligible, polishPaperSectionsWithVoice } from './deliverable-polish'
import { SUBSTANCE_RULES_SHARED, buildCourseMaterialsPromptBlock } from './deliverable-prompts'
import { applyReferenceCheck, cleanAndDedupeCitations } from './deliverable-references'
import { buildTagAwareRefineDirectives, guardRefinedBlueprint } from './deliverable-refine'
import { DeliverableBlueprint, DeliverableSectionSpec, DeliverableSlideSpec } from './deliverable-types'

/**
 * Instant in-app refinement: re-generates an already-produced deliverable in place from a single
 * one-line student tweak (e.g. "make it shorter", "focus more on the ethics section"),
 * reusing the persisted `.blueprint.json` so grounded course material & rubric alignment are kept.
 * Overwrites the .pptx/.docx/.md files in the SAME folder — zero tab-switching, zero copy-paste.
 */
export async function refineDeliverableFromFeedback(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  folderPath: string
  course: string
  assignmentTitle: string
  refinementPrompt: string
  critiqueTags?: RefineCritiqueTag[]
  courseContextBlock?: string
  courseSources?: Array<{ title: string; sourceKind: string }>
  writingVoice?: WritingVoiceProfile
  /** When true (user-initiated Refine), saves `.undo-snapshot/` and enforces the regression guard. */
  saveUndoBackup?: boolean
  onReceipt?: (receipt: { changeReceipt: string; canUndo: boolean; guardNote?: string }) => void
  signal: AbortSignal
  onRateLimitWait?: (sec: number, idx: number, max: number) => void
  /** Local fake model endpoint (tests only). */
  endpointOverride?: LlmJsonRequest['endpointOverride']
}): Promise<PortalDeliverableSummary> {
  const {
    apiKey,
    backupApiKey,
    model,
    folderPath,
    course,
    assignmentTitle,
    refinementPrompt,
    critiqueTags,
    courseContextBlock,
    courseSources,
    writingVoice,
    saveUndoBackup,
    onReceipt,
    signal,
    onRateLimitWait,
    endpointOverride
  } = params

  const stored = loadStoredBlueprint(folderPath)
  if (!stored) {
    throw new Error(
      'No saved blueprint was found for this deliverable, so it cannot be refined. Regenerate it first, then try Refine.'
    )
  }
  const existing = stored.blueprint
  const effectiveCourse = course || stored.courseName || ''
  const effectiveCourseContext = courseContextBlock || stored.groundingSnapshot?.courseContextBlock || ''
  const effectiveCourseSources =
    courseSources && courseSources.length > 0 ? courseSources : stored.groundingSnapshot?.courseSources
  const effectiveSpecBlock = stored.groundingSnapshot?.assignmentSpecBlock || ''

  const refineInstruction = String(refinementPrompt || '').trim()
  if (!refineInstruction) {
    const existingSummary = writeDeliverableFiles(existing, effectiveCourse, undefined, { exactFolderPath: folderPath })
    return maybeAttachPdfDeliverable(existing, existingSummary)
  }

  const courseMaterialsBlock = buildCourseMaterialsPromptBlock(effectiveCourseContext || undefined, effectiveCourseSources)
  const tagDirectivesBlock = buildTagAwareRefineDirectives(
    critiqueTags,
    countBlueprintTotalWords(existing),
    existing.slides.length,
    existing.sections.length
  )
  const specBlock = effectiveSpecBlock
    ? `<assignment_requirements>\n${effectiveSpecBlock}\n</assignment_requirements>`
    : ''
  const voiceContextText = `${assignmentTitle}\n${refineInstruction}`
  const explicitVoiceBlock = writingVoice ? buildWritingVoiceBlock(writingVoice, voiceContextText).block : ''
  const voiceBlock =
    explicitVoiceBlock ||
    (writingVoice?.strength !== 'off'
      ? buildBaselineHumanVoiceBlock({
          register: detectWritingRegister(voiceContextText),
          seed: writingVoice?.baselineSeed,
          avoidWords: writingVoice?.avoidWords,
          customNotes: writingVoice?.customNotes,
          preferences: writingVoice?.preferences,
          learnedBiases: writingVoice?.learnedBiases
        })
      : '')

  const isGeminiPrimary = detectProviderFromKey(apiKey) === 'gemini'
  const geminiCascade = deliverableModelCascade(model)

  const systemInstruction = [
    'You are the Academic Deliverable Builder inside AutoFill Desk performing a TARGETED in-place REFINEMENT of an existing deliverable blueprint.',
    'Apply the <refinement_request> and any <targeted_fix_constraints> precisely while PRESERVING everything the student did not ask to change: keep the overall structure, rubric alignment, grounded course-material references, and citations intact unless the request explicitly asks to change them.',
    'Return the COMPLETE updated blueprint as strict JSON matching the schema (not a diff) — re-emit all slides and sections, with the requested edits applied.',
    SUBSTANCE_RULES_SHARED,
    '- Keep "speakerNotes" rich and conversational (~110-150 spoken words per slide). Keep each slide\'s "layout" and dynamic headings designer-grade and varied.',
    'Return strict JSON matching the schema.'
  ].join('\n')

  const promptText = [
    effectiveCourse ? `Course: ${effectiveCourse}` : '',
    `Assignment: ${assignmentTitle || existing.title}`,
    `Deliverable Kind: ${existing.kind}`,
    specBlock,
    courseMaterialsBlock,
    voiceBlock,
    // The instructions' stated length and counts still hold for the revised version ('' when none)
    buildStatedFormatBlock(existing.statedFormat, existing.kind),
    tagDirectivesBlock,
    `<current_blueprint>\n${JSON.stringify(
      {
        title: existing.title,
        subtitle: existing.subtitle,
        slides: existing.slides,
        sections: existing.sections,
        citations: existing.citations,
        humanStepsRemaining: existing.humanStepsRemaining
      },
      null,
      1
    ).slice(0, 48_000)}\n</current_blueprint>`,
    `<refinement_request>\n${refineInstruction.slice(0, 4_000)}\n</refinement_request>`,
    'Return the full refined JSON blueprint now.'
  ]
    .filter(Boolean)
    .join('\n\n')

  const MAX_WAITS = 3
  let rateLimitWaits = 0
  let overloadAttempts = 0
  let refined: Record<string, unknown> = {}
  while (true) {
    const activeGeminiModel = geminiCascade[Math.min(overloadAttempts, geminiCascade.length - 1)]
    try {
      const res = await generateStructuredJson({
        apiKey,
        backupApiKey,
        tier: 'deep',
        taskRole: 'deliverable',
        geminiModelOverride: isGeminiPrimary ? activeGeminiModel : undefined,
        systemInstruction,
        promptText,
        geminiSchema: DELIVERABLE_SCHEMA,
        thinkingLevel: 'MEDIUM',
        maxOutputTokens: 16_000,
        signal,
        endpointOverride
      })
      const { parsed } = parseSolverJsonWithRepair(res.text)
      refined = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
      break
    } catch (error) {
      if (signal.aborted) throw error
      if (isRateLimitError(error) && rateLimitWaits < MAX_WAITS) {
        const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
        await waitWithCountdown(waitMs, signal, (sec) => onRateLimitWait?.(sec, rateLimitWaits, MAX_WAITS))
        if (signal.aborted) throw error
        continue
      }
      if (isTransientOverload(error) && overloadAttempts < MAX_TRANSIENT_RETRIES) {
        overloadAttempts += 1
        // Busy model / dropped connection: show the same paused countdown as a rate limit
          await waitWithCountdown(transientRetryDelayMs(error, overloadAttempts), signal, (sec) =>
            onRateLimitWait?.(sec, overloadAttempts, MAX_TRANSIENT_RETRIES)
          )
        if (signal.aborted) throw error
        continue
      }
      throw error
    }
  }

  const refinedSlides = Array.isArray(refined.slides)
    ? refined.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
    : []
  let refinedSections = Array.isArray(refined.sections)
    ? refined.sections.map(normalizeSectionSpec).filter((s): s is DeliverableSectionSpec => Boolean(s))
    : []
  const refinedCitations = Array.isArray(refined.citations)
    ? refined.citations.map((c) => String(c || '').trim()).filter(Boolean)
    : []

  // Preserve voice fidelity & human craft on refined prose (even on zero-sample baseline)
  if (refinedSections.length > 0 && isCraftPolishEligible(writingVoice) && !signal.aborted) {
    refinedSections = await polishPaperSectionsWithVoice({
      apiKey,
      backupApiKey,
      model,
      sections: refinedSections,
      promptContext: `Course: ${effectiveCourse}\nAssignment: ${assignmentTitle || existing.title}\n${refineInstruction}`,
      writingVoice,
      courseContextBlock: effectiveCourseContext || undefined,
      signal
    })
  }

  const candidateBlueprint: DeliverableBlueprint = {
    title:
      (typeof refined.title === 'string' && refined.title.trim()) || existing.title || assignmentTitle,
    subtitle: (typeof refined.subtitle === 'string' && refined.subtitle.trim()) || existing.subtitle,
    kind: existing.kind,
    slides: refinedSlides.length > 0 ? refinedSlides : existing.slides,
    sections: refinedSections.length > 0 ? refinedSections : existing.sections,
    citations: cleanAndDedupeCitations([refinedCitations, existing.citations], effectiveCourseSources),
    humanStepsRemaining:
      Array.isArray(refined.humanStepsRemaining) && refined.humanStepsRemaining.length > 0
        ? refined.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
        : existing.humanStepsRemaining,
    // References an earlier check kept off the References stay listed and counted
    ...(existing.referenceCheck ? { referenceCheck: existing.referenceCheck } : {}),
    // The stated format stays applied to the rebuilt file
    ...(existing.statedFormat ? { statedFormat: existing.statedFormat } : {})
  }

  // Deterministic post-refine regression guard: prevents broken/collapsed revisions from overwriting good files
  const guarded = guardRefinedBlueprint(existing, candidateBlueprint, refineInstruction, critiqueTags)
  if (guarded.rejectedReason) {
    throw new Error(guarded.rejectedReason)
  }

  // References must match a source sent to the writer. The refine request is not a source: it can
  // be the app's own coverage-repair instruction quoting the assignment's reading list.
  const checkedBlueprint = applyReferenceCheck(guarded.blueprint, {
    texts: [refineInstruction, effectiveCourseContext],
    sourceTitles: (effectiveCourseSources || []).map((s) => s.title),
    courseSources: effectiveCourseSources,
    courseName: effectiveCourse,
    courseContextBlock: effectiveCourseContext || undefined,
    // Already matched by the first check (the student's Refine is not given the material again)
    ...(existing.referenceCheck ? { alreadyVerified: existing.citations } : {})
  })

  // Save a point-in-time backup right before overwriting so the student always has 1-click Undo
  const canUndo = saveUndoBackup ? saveDeliverableUndoSnapshot(folderPath) : false

  const refinedSummary = writeDeliverableFiles(checkedBlueprint, effectiveCourse, undefined, {
    exactFolderPath: folderPath
  })
  const refineAngle = synthesizeStudentAngle({
    course: effectiveCourse,
    title: checkedBlueprint.title,
    taskType: checkedBlueprint.kind,
    voiceProfile: writingVoice
  })
  const finalRefined = await maybeAttachPdfDeliverable(checkedBlueprint, refinedSummary, {
    course: effectiveCourse,
    themeId: refineAngle.visualAestheticFamily,
    visualLanguage: refineAngle.visualLanguage
  })
  onReceipt?.({
    changeReceipt: guarded.changeReceipt,
    canUndo,
    guardNote: guarded.guardNote
  })
  return finalRefined
}
