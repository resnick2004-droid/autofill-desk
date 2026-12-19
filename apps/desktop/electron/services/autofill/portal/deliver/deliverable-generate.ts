import { type IntegrityFinding } from './output-integrity'
import { buildStatedFormatBlock, type StatedFormat } from './stated-format'
import { type Schema } from '@google/genai'
import { type PortalDeliverableSummary, type WritingVoiceProfile } from '@copilot/shared'
import { type DomPageSnapshot } from '../../browser/types'
import { parseSolverJsonWithRepair } from '../../calc-engine'
import { formatGenreBlueprintBlock, selectGenreBlueprint } from '../writing/genre-blueprints'
import { formatStudentAngleBlock, synthesizeStudentAngle } from '../writing/student-angle'
import { buildTaskSkillPack, computePresentationPacing } from '../writing/skill-packs'
import { buildEvidenceAnchoredOutline, formatEvidenceOutlineBlock } from '../writing/evidence-outline'
import { COURSE_PACKAGE_CHAR_BUDGET } from '../course/course-source'
import { detectProviderFromKey, generateStructuredJson, type LlmJsonRequest } from '../../llm-router'
import { isMockSolverEnabled } from '../../mock-solver'
import { computeRateLimitWaitMs, transientRetryDelayMs, MAX_RATE_LIMIT_WAITS, MAX_TRANSIENT_RETRIES, isRateLimitError, isTransientOverload, waitWithCountdown } from '../../rate-limit'
import { buildWritingVoiceBlock, detectWritingRegister } from '../../voice-engine'
import { buildBaselineHumanVoiceBlock } from '../writing/baseline-voice'
import { withStatedFormat } from './deliverable-docx'
import { StoredGroundingSnapshot, maybeAttachPdfDeliverable, writeDeliverableFiles } from './deliverable-files'
import { DELIVERABLE_SCHEMA, PAPER_STAGE_SCHEMA, PRESENTATION_STAGE_SCHEMA, normalizeSectionSpec, normalizeSlideSpec } from './deliverable-normalize'
import { deliverableModelCascade, isCraftPolishEligible, polishPaperSectionsWithVoice, polishSlideSpeakerNotesIfNeeded } from './deliverable-polish'
import { ASSIGNMENT_PAGE_PROMPT_CHARS, COURSE_MATERIALS_PROMPT_CHARS, SUBSTANCE_RULES_SHARED, buildCourseMaterialsPromptBlock, buildDefaultHumanSteps } from './deliverable-prompts'
import { ReferenceEvidence, applyReferenceCheck, cleanAndDedupeCitations } from './deliverable-references'
import { DeliverableBlueprint, DeliverableDetectionResult, DeliverableSectionSpec, DeliverableSlideSpec } from './deliverable-types'

export async function generateDeliverableFromPage(params: {
  apiKey: string
  backupApiKey?: string
  model?: string
  course: string
  assignmentTitle: string
  detection: DeliverableDetectionResult
  snapshot: DomPageSnapshot
  writingVoice?: WritingVoiceProfile
  userContext?: string
  courseContextBlock?: string
  courseSources?: Array<{ title: string; sourceKind: string }>
  topicHint?: string
  /** `<assignment_requirements>` checklist from spec-coverage.ts (steers the writer; optional). */
  requirementsChecklist?: string
  /** The format the instructions state (spec-coverage.ts `SpecPlan.statedFormat`); absent = today's defaults. */
  statedFormat?: StatedFormat | null
  signal: AbortSignal
  baseDir?: string
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
  /** Local fake model endpoint (tests only). */
  endpointOverride?: LlmJsonRequest['endpointOverride']
}): Promise<PortalDeliverableSummary> {
  const {
    apiKey,
    backupApiKey,
    model,
    course,
    assignmentTitle,
    detection,
    snapshot,
    writingVoice,
    userContext,
    courseContextBlock,
    courseSources,
    topicHint,
    requirementsChecklist,
    statedFormat,
    signal,
    baseDir,
    onRateLimitWait,
    endpointOverride
  } = params

  const voiceContextText = `${assignmentTitle}\n${topicHint || ''}\n${snapshot.documentText.slice(0, 3500)}`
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
  const studentAngle = synthesizeStudentAngle({
    course,
    title: assignmentTitle,
    taskType: detection.kind,
    voiceProfile: writingVoice
  })
  const studentAngleBlock = formatStudentAngleBlock(studentAngle)
  const genreBlock = formatGenreBlueprintBlock(
    selectGenreBlueprint(course, assignmentTitle, snapshot.documentText, detection.kind)
  )
  const topicAngleBlock = topicHint?.trim()
    ? `<student_topic_angle>\n${topicHint.trim()}\n</student_topic_angle>`
    : ''
  const courseMaterialsBlock = buildCourseMaterialsPromptBlock(courseContextBlock, courseSources)
  // Bucket A: anything the model is denied because the prompt caps it (see output-integrity.ts)
  const contextFindings: IntegrityFinding[] = []
  if (snapshot.documentText.length > ASSIGNMENT_PAGE_PROMPT_CHARS) {
    contextFindings.push({
      bucket: 'A',
      where: 'prompt · assignment page',
      problem: 'truncated-input',
      sample: `assignment page cut to ${ASSIGNMENT_PAGE_PROMPT_CHARS.toLocaleString()} of ${snapshot.documentText.length.toLocaleString()} chars`
    })
  }
  if ((courseContextBlock || '').trim().length > COURSE_MATERIALS_PROMPT_CHARS) {
    contextFindings.push({
      bucket: 'A',
      where: 'prompt · course materials',
      problem: 'truncated-input',
      sample: `course material cut to ${COURSE_MATERIALS_PROMPT_CHARS.toLocaleString()} of ${(courseContextBlock || '').trim().length.toLocaleString()} chars`
    })
  }

  // What the writer was sent: each reference must match one of these sources (applyReferenceCheck).
  // `texts` only decide whether the work requires a reference list.
  const referenceEvidence: ReferenceEvidence = {
    texts: [snapshot.documentText, userContext || '', topicHint || '', courseContextBlock || ''],
    sourceTitles: (courseSources || []).map((s) => s.title),
    courseSources,
    courseName: course,
    courseContextBlock
  }

  const isGeminiPrimary = detectProviderFromKey(apiKey) === 'gemini'
  const geminiCascade = deliverableModelCascade(model)

  const callDeliverableStage = async (
    systemInstruction: string,
    promptText: string,
    geminiSchema: Schema,
    maxOutputTokens = 14_000,
    cacheableContext?: string
  ): Promise<Record<string, unknown>> => {
    const MAX_WAITS = MAX_RATE_LIMIT_WAITS
    let rateLimitWaits = 0
    let overloadAttempts = 0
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
          ...(cacheableContext && cacheableContext.trim() ? { cacheableContext } : {}),
          promptText,
          geminiSchema,
          thinkingLevel: 'MEDIUM',
          maxOutputTokens,
          signal,
          endpointOverride
        })
        const { parsed } = parseSolverJsonWithRepair(res.text)
        return (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
      } catch (error) {
        if (signal.aborted) throw error
        if (isRateLimitError(error) && rateLimitWaits < MAX_WAITS) {
          const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
          await waitWithCountdown(waitMs, signal, (sec) =>
            onRateLimitWait?.(sec, rateLimitWaits, MAX_WAITS)
          )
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
  }

  const sharedContextBlocks = [
    `Course: ${course}`,
    `Assignment: ${assignmentTitle}`,
    `Deliverable Kind: ${detection.kind}${detection.requiresRecording ? ' (also requires student recording)' : ''}`,
    studentAngleBlock,
    topicAngleBlock,
    userContext?.trim() ? `<student_notes>\n${userContext.trim()}\n</student_notes>` : '',
    courseMaterialsBlock,
    voiceBlock,
    `<assignment_page_rubric>\n${snapshot.documentText.slice(0, ASSIGNMENT_PAGE_PROMPT_CHARS)}\n</assignment_page_rubric>`,
    requirementsChecklist?.trim() || '',
    buildStatedFormatBlock(statedFormat, detection.kind)
  ]
    .filter(Boolean)
    .join('\n\n')

  // G4: Lightweight cached evidence-anchored outline step (skipped in eval/mock mode; fails soft)
  const evidenceOutline = await buildEvidenceAnchoredOutline({
    apiKey,
    backupApiKey,
    course,
    assignmentTitle,
    kind: detection.kind,
    cacheableContext: sharedContextBlocks,
    signal
  })
  const outlineBlock = formatEvidenceOutlineBlock(evidenceOutline)

  const reqLineCount = (requirementsChecklist || '')
    .split('\n')
    .filter((l) => /^\s*(?:[-*]|\d+\.)\s+\S/.test(l)).length
  const presentationPacing = computePresentationPacing({
    statedFormat,
    requirementCount: reqLineCount,
    pageText: `${snapshot.documentText}\n${requirementsChecklist || ''}`
  })
  const SLIDE_DESIGN_RULES = buildTaskSkillPack({
    kind: detection.kind,
    pacing: presentationPacing
  })

  const SUBSTANCE_RULES = SUBSTANCE_RULES_SHARED

  let blueprint: DeliverableBlueprint

  // Fast deterministic path for MOCK_SOLVER=1 tests
  if (isMockSolverEnabled()) {
    const mockObj = await callDeliverableStage(
      'You are the Academic Deliverable Builder inside AutoFill Desk. Return a complete JSON deliverable blueprint.',
      'Generate the complete JSON blueprint now.',
      DELIVERABLE_SCHEMA,
      12_000,
      sharedContextBlocks
    )
    const slides = Array.isArray(mockObj.slides)
      ? mockObj.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
      : []
    const sections = Array.isArray(mockObj.sections)
      ? mockObj.sections.map(normalizeSectionSpec).filter((s): s is DeliverableSectionSpec => Boolean(s))
      : []
    blueprint = {
      title:
        (typeof mockObj.title === 'string' && mockObj.title.trim()) ||
        assignmentTitle ||
        'Assignment Deliverable',
      subtitle: (typeof mockObj.subtitle === 'string' && mockObj.subtitle.trim()) || course,
      kind: detection.kind,
      slides,
      sections,
      citations: cleanAndDedupeCitations(
        [
          Array.isArray(mockObj.citations)
            ? mockObj.citations.map((c) => String(c || '').trim()).filter(Boolean)
            : []
        ],
        courseSources
      ),
      humanStepsRemaining:
        Array.isArray(mockObj.humanStepsRemaining) && mockObj.humanStepsRemaining.length > 0
          ? mockObj.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
          : buildDefaultHumanSteps(detection)
    }
    const checkedMock = applyReferenceCheck(withStatedFormat(blueprint, statedFormat), referenceEvidence)
    const mockGrounding: StoredGroundingSnapshot = {
      ...(courseContextBlock?.trim() ? { courseContextBlock: courseContextBlock.trim().slice(0, COURSE_PACKAGE_CHAR_BUDGET) } : {}),
      ...(courseSources?.length ? { courseSources: courseSources.map((s) => ({ title: s.title, sourceKind: s.sourceKind })) } : {}),
      ...(requirementsChecklist?.trim() || snapshot.documentText?.trim()
        ? {
            assignmentSpecBlock: [requirementsChecklist?.trim() || '', snapshot.documentText?.trim().slice(0, 10_000) || '']
              .filter(Boolean)
              .join('\n\n')
              .slice(0, 14_000)
          }
        : {})
    }
    const mockSummary = writeDeliverableFiles(checkedMock, course, baseDir, {
      contextFindings,
      assignmentTitle,
      groundingSnapshot: mockGrounding
    })
    return maybeAttachPdfDeliverable(checkedMock, mockSummary)
  }

  // Phase 3 Multi-Stage Grounded Generation for Mixed / Project deliverables
  if (detection.kind === 'mixed' || detection.kind === 'project') {
    // Stage 1: Dedicated Presentation Deck + Timed Teleprompter Script
    const stage1System = [
      'You are the Academic Deliverable Builder inside AutoFill Desk (Stage 1 of 2: Publication-Grade Presentation Deck & Timed Teleprompter Script).',
      'Read the assignment rubric, <student_topic_angle> (if provided), and <course_materials> (if provided) deeply.',
      SLIDE_DESIGN_RULES,
      SUBSTANCE_RULES,
      '- Ground concepts, theories, and terminology directly in <course_materials> whenever provided, and honor <student_topic_angle> as the central thesis direction.',
      '- Match the natural voice inside <writing_voice> in spoken speakerNotes when provided.',
      '- Include credible academic/course citations and a 2-3 item "humanStepsRemaining" checklist covering ONLY what the student must do personally.',
      'Return strict JSON matching the schema.'
    ].join('\n')

    const stage1Obj = await callDeliverableStage(
      stage1System,
      [
        outlineBlock,
        `Generate Stage 1 (${presentationPacing.minSlides}–${presentationPacing.maxSlides} focused content slides + ~${presentationPacing.wordsPerSlideMin}–${presentationPacing.wordsPerSlideMax} word natural speakerNotes per slide) as strict JSON now.`
      ]
        .filter(Boolean)
        .join('\n\n'),
      PRESENTATION_STAGE_SCHEMA,
      16_000,
      sharedContextBlocks
    )

    const deckTitle =
      (typeof stage1Obj.title === 'string' && stage1Obj.title.trim()) ||
      assignmentTitle ||
      'Assignment Deliverable'
    const deckSubtitle =
      (typeof stage1Obj.subtitle === 'string' && stage1Obj.subtitle.trim()) || course
    let slides = Array.isArray(stage1Obj.slides)
      ? stage1Obj.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
      : []
    const stage1Citations = Array.isArray(stage1Obj.citations)
      ? stage1Obj.citations.map((c) => String(c || '').trim()).filter(Boolean)
      : []
    const humanSteps =
      Array.isArray(stage1Obj.humanStepsRemaining) && stage1Obj.humanStepsRemaining.length > 0
        ? stage1Obj.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
        : buildDefaultHumanSteps(detection)

    // Stage 2: Dedicated Full-Depth Academic Paper aligned to Stage 1 deck
    const slideOutlineSummary = slides
      .map((s, idx) => `${idx + 1}. ${s.heading}: ${s.bullets.slice(0, 3).join(' | ')}`)
      .join('\n')

    const stage2System = [
      'You are the Academic Deliverable Builder inside AutoFill Desk (Stage 2 of 2: Full-Depth Academic Paper).',
      'Write a cohesive, publication-grade university paper aligned with the Stage 1 presentation outline, the assignment rubric, <student_topic_angle>, and <course_materials>.',
      genreBlock,
      SUBSTANCE_RULES,
      'PAPER DEPTH STANDARDS:',
      '- Produce 5-7 thorough, logically progressing academic sections (e.g., Introduction & Central Thesis, Course/Theoretical Framework, Deep Empirical/Textual Analysis, Case/Comparative Synthesis, Counterarguments & Limitations, Conclusion & Implications).',
      '- Write 2-3 substantive, well-developed paragraphs per section (~90-150 words per paragraph) — complete analytical prose, NEVER thin bullet stubs.',
      '- Actively integrate specific theories, readings, concepts, and evidence from <course_materials> whenever provided, plus substantive counterarguments and concrete in-text citations.',
      '- Follow <writing_voice> stylometric targets cleanly (sentence-length variation, contraction rules, punctuation rules, banned-cliché list).',
      '- Return a full formatted "citations" array (APA/academic format).',
      'Return strict JSON matching the schema.'
    ].join('\n')

    const stage2Prompt = [
      slideOutlineSummary
        ? `<stage1_presentation_outline>\nTitle: ${deckTitle}\nSubtitle: ${deckSubtitle}\n${slideOutlineSummary}\n</stage1_presentation_outline>`
        : '',
      'Generate Stage 2 (5-7 full-depth academic sections with 2-3 substantive paragraphs each + citations) as strict JSON now.'
    ]
      .filter(Boolean)
      .join('\n\n')

    const stage2Obj = await callDeliverableStage(
      stage2System,
      stage2Prompt,
      PAPER_STAGE_SCHEMA,
      16_000,
      sharedContextBlocks
    )

    let sections = Array.isArray(stage2Obj.sections)
      ? stage2Obj.sections
          .map(normalizeSectionSpec)
          .filter((s): s is DeliverableSectionSpec => Boolean(s))
      : []
    const stage2Citations = Array.isArray(stage2Obj.citations)
      ? stage2Obj.citations.map((c) => String(c || '').trim()).filter(Boolean)
      : []

    // Conditional zero-token-gated craft & voice polish (works even with 0 voice samples)
    if (slides.length > 0 && isCraftPolishEligible(writingVoice) && !signal.aborted) {
      slides = await polishSlideSpeakerNotesIfNeeded({
        apiKey,
        backupApiKey,
        model,
        slides,
        promptContext: `Course: ${course}\nPresentation: ${deckTitle}\n${topicHint || ''}`,
        writingVoice,
        courseContextBlock,
        signal
      })
    }
    if (sections.length > 0 && isCraftPolishEligible(writingVoice) && !signal.aborted) {
      sections = await polishPaperSectionsWithVoice({
        apiKey,
        backupApiKey,
        model,
        sections,
        promptContext: `Course: ${course}\nAssignment: ${deckTitle}\n${topicHint || ''}`,
        writingVoice,
        courseContextBlock,
        signal
      })
    }

    blueprint = {
      title: deckTitle,
      subtitle: deckSubtitle,
      kind: detection.kind,
      slides,
      sections,
      citations: cleanAndDedupeCitations([stage2Citations, stage1Citations], courseSources),
      humanStepsRemaining: humanSteps
    }
  } else {
    // Single-Artifact High-Depth Tailored Generation
    const kindInstructions: Record<Exclude<typeof detection.kind, 'mixed' | 'project'>, string> = {
      presentation: [
        'DELIVERABLE TARGET: Standalone Publication-Grade Presentation Deck & Timed Teleprompter Script.',
        SLIDE_DESIGN_RULES,
        '- You may leave "sections" as an empty array [] and invest full output depth into rich slides and natural speakerNotes per slide.'
      ].join('\n'),
      paper: [
        'DELIVERABLE TARGET: Standalone Full-Depth Academic Paper / Essay / Report.',
        buildTaskSkillPack({ kind: 'paper' }),
        genreBlock,
        '- Produce thorough, logically structured academic sections in "sections" with substantive paragraphs backed by specific course readings and formatted citations.',
        '- You may leave "slides" as an empty array [] and invest full output depth into rich academic prose.'
      ].join('\n'),
      'video-script': [
        'DELIVERABLE TARGET: Timed Spoken Video/Audio Teleprompter Script & Printable Talking-Points Sheet.',
        buildTaskSkillPack({ kind: 'video-script' }),
        '- Produce timed spoken segments in "slides" (crisp visual/delivery bullet cues and natural spoken words in "speakerNotes" ready to read aloud on a teleprompter).',
        '- Produce structured printable outline sections in "sections" covering delivery pacing, core evidence, and transitions.'
      ].join('\n'),
      'study-guide': [
        'DELIVERABLE TARGET: Comprehensive Proctored-Exam Study Guide, Formula Reference & Quick-Review Flash Cards.',
        buildTaskSkillPack({ kind: 'study-guide' }),
        '- Produce thorough exam-prep sections in "sections" covering core concepts, exact formulas, step-by-step worked examples, common exam traps, and a pre-exam readiness checklist.',
        '- Produce crisp flash-review cards in "slides" (varied layouts including comparison "table" where helpful, concise key takeaways, and compact spoken/HUD review cues in "speakerNotes").',
        '- NEVER attempt to answer or submit a proctored exam.'
      ].join('\n')
    }

    const singleSystem = [
      'You are the Academic Deliverable Builder inside AutoFill Desk. Read the assignment rubric, <student_topic_angle> (if provided), and <course_materials> (if provided) carefully and produce a thorough, publication-grade deliverable blueprint as strict JSON.',
      kindInstructions[detection.kind],
      SUBSTANCE_RULES,
      '- Follow <writing_voice> stylometric targets cleanly whenever provided.',
      '- Include credible academic/course citations and a clear 2-3 item "humanStepsRemaining" checklist covering ONLY what the student must do personally.',
      'Return strict JSON matching the schema.'
    ].join('\n')

    const obj = await callDeliverableStage(
      singleSystem,
      [outlineBlock, 'Generate the complete, high-depth JSON blueprint now.'].filter(Boolean).join('\n\n'),
      DELIVERABLE_SCHEMA,
      16_000,
      sharedContextBlocks
    )

    let slides = Array.isArray(obj.slides)
      ? obj.slides.map(normalizeSlideSpec).filter((s): s is DeliverableSlideSpec => Boolean(s))
      : []
    let sections = Array.isArray(obj.sections)
      ? obj.sections.map(normalizeSectionSpec).filter((s): s is DeliverableSectionSpec => Boolean(s))
      : []

    if (
      detection.kind === 'presentation' &&
      slides.length > 0 &&
      isCraftPolishEligible(writingVoice) &&
      !signal.aborted
    ) {
      slides = await polishSlideSpeakerNotesIfNeeded({
        apiKey,
        backupApiKey,
        model,
        slides,
        promptContext: `Course: ${course}\nPresentation: ${assignmentTitle}\n${topicHint || ''}`,
        writingVoice,
        courseContextBlock,
        signal
      })
    }

    if (
      detection.kind === 'paper' &&
      sections.length > 0 &&
      isCraftPolishEligible(writingVoice) &&
      !signal.aborted
    ) {
      sections = await polishPaperSectionsWithVoice({
        apiKey,
        backupApiKey,
        model,
        sections,
        promptContext: `Course: ${course}\nAssignment: ${assignmentTitle}\n${topicHint || ''}`,
        writingVoice,
        courseContextBlock,
        signal
      })
    }

    blueprint = {
      title:
        (typeof obj.title === 'string' && obj.title.trim()) ||
        assignmentTitle ||
        'Assignment Deliverable',
      subtitle: (typeof obj.subtitle === 'string' && obj.subtitle.trim()) || course,
      kind: detection.kind,
      slides,
      sections,
      citations: cleanAndDedupeCitations(
        [
          Array.isArray(obj.citations)
            ? obj.citations.map((c) => String(c || '').trim()).filter(Boolean)
            : []
        ],
        courseSources
      ),
      humanStepsRemaining:
        Array.isArray(obj.humanStepsRemaining) && obj.humanStepsRemaining.length > 0
          ? obj.humanStepsRemaining.map((s) => String(s || '').trim()).filter(Boolean)
          : buildDefaultHumanSteps(detection)
    }
  }

  const finalBlueprint = applyReferenceCheck(withStatedFormat(blueprint, statedFormat), referenceEvidence)
  const persistedGrounding: StoredGroundingSnapshot = {
    ...(courseContextBlock?.trim() ? { courseContextBlock: courseContextBlock.trim().slice(0, COURSE_PACKAGE_CHAR_BUDGET) } : {}),
    ...(courseSources?.length ? { courseSources: courseSources.map((s) => ({ title: s.title, sourceKind: s.sourceKind })) } : {}),
    ...(requirementsChecklist?.trim() || snapshot.documentText?.trim()
      ? {
          assignmentSpecBlock: [requirementsChecklist?.trim() || '', snapshot.documentText?.trim().slice(0, 10_000) || '']
            .filter(Boolean)
            .join('\n\n')
            .slice(0, 14_000)
        }
      : {})
  }
  const finalSummary = writeDeliverableFiles(finalBlueprint, course, baseDir, {
    contextFindings,
    assignmentTitle,
    groundingSnapshot: persistedGrounding
  })
  return maybeAttachPdfDeliverable(finalBlueprint, finalSummary, {
    course,
    themeId: studentAngle.visualAestheticFamily,
    visualLanguage: studentAngle.visualLanguage,
    contextFindings
  })
}
