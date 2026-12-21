/**
 * The model tap of an eval run (docs/quality/process.md §0, eval/types.ts). Installed with
 * `setLlmInterceptor(tap.intercept)` (llm-router.ts), it sees every model request of the case run,
 * records it (the "package"), and answers it:
 *
 *   - purpose `answer`            → the fixed stand-in (eval/stand-in.ts), never a model; only a real-AI
 *                                   replay (`writer`, eval/real-ai.ts) sends it to the real writer
 *   - a purpose in the record list → the cassette entry for the request hash; else in `record` mode
 *     the real model (`live`) and the answer is stored; else (replay) a neutral stand-in, counted as
 *     a cassette miss
 *   - any other purpose           → the neutral stand-in in every mode (not a miss)
 *
 * The record list defaults to `requirements` and `stated-format`: saved course captures are
 * path-dependent, and a recorded ranking/navigation answer would change which pages the lookup opens
 * (orchestrator, 2026-12-11). `stated-format` is asked only with the requirement list's own format
 * lines, so its request is fixed once the requirement reply is saved; with no saved reply it gets
 * the neutral "nothing stated" (today's defaults) and counts as a miss. `material-reader` answers
 * are replayed from the cassette when present even when not listed (a missing one is then not a
 * miss). A cassette's `byPurpose` answers (the synthetic set only) stand in for any request of that
 * purpose the hash entries do not hold.
 *
 * One navigation call is answered from the case's saved material instead: the task chooser asked for
 * the control that opens a writing editor (`isOpenWritingEditorStep`) on a page whose capture saved
 * the state after a control the chooser picked live (`ItemAct.by: 'task-chooser'`). `savedChooserClick`
 * finds that control's element in the request's own action map, and the answer is a click on it
 * (`savedChooserClickText`), so the run reaches the saved editor. No such act: the neutral answer.
 */
import { createHash } from 'node:crypto'
import { DOM_SYSTEM_INSTRUCTION } from '../dom-solver'
import type { LlmJsonRequest, LlmJsonResponse, LlmWebSource } from '../llm-router'
import { isOpenWritingEditorStep, PORTAL_SYSTEM_PROMPT, DISCOVERY_SYSTEM_INSTRUCTION, TASK_STEP_SYSTEM_INSTRUCTION } from '../portal-autopilot'
import { NAVIGATOR_SYSTEM_INSTRUCTION } from '../portal/fallback/ai-course-navigator'
import {
  COURSE_INVENTORY_SYSTEM_INSTRUCTION,
  COURSE_WORKSPACE_SYSTEM_INSTRUCTION,
  EXTERNAL_LAUNCH_SYSTEM_INSTRUCTION,
  SYLLABUS_RADAR_SYSTEM_INSTRUCTION
} from '../portal/course/course-discovery'
import { JUDGE_SYSTEM_INSTRUCTION as GROUNDING_JUDGE_SYSTEM } from '../portal/fallback/grounding-judge'
import {
  BRIEF_INSTRUCTION as SCANNED_BRIEF_SYSTEM,
  SYSTEM_INSTRUCTION as SCANNED_NOTES_SYSTEM
} from '../portal/documents/scanned-document-reader'
import { EXTRACTION_SYSTEM, JUDGE_SYSTEM as COVERAGE_JUDGE_SYSTEM } from '../portal/deliver/spec-coverage'
import { STATED_FORMAT_SYSTEM } from '../portal/deliver/stated-format'
import { SYSTEM_INSTRUCTION as VISION_SYSTEM } from '../vision'
import { buildStandInResponse, savedChooserClickText, type StandInPartDetail } from './stand-in'
import type { EvalLlmMode, LlmCallPurpose, LlmCassette, RecordedLlmCall, StandInAnswer, StandInStyle } from './types'

/** Purposes recorded (and replayed from the cassette) when the caller names none. */
export const DEFAULT_RECORD_PURPOSES: LlmCallPurpose[] = ['requirements', 'stated-format']
/** Purposes whose cassette entry is used when present, even when not in the record list. */
const CASSETTE_IF_PRESENT: LlmCallPurpose[] = ['material-reader']

const startsWith = (s: string, prefix: string): boolean => s.startsWith(prefix)

/**
 * What a call is for, from the caller's own system instruction (identity, or prefix where the caller
 * composes it), then `webSearch`. Every `generateStructuredJson` call site in the app is covered:
 *
 *   answer          dom-solver (solveDomSnapshot), deliverable-engine (generateDeliverableFromPage
 *                   stages + refineDeliverableFromFeedback), vision.ts (screenshot fill, not on the
 *                   checklist item path)
 *   requirements    spec-coverage prepareSpecPlan (also via writing-coverage prepareWritingPlan)
 *   stated-format   stated-format extractStatedFormat (via prepareSpecPlan, deliverables only)
 *   coverage-judge  spec-coverage checkSpecCoverage (also via writing-coverage checkWrittenPost)
 *   navigation      portal-autopilot decideUniversalTaskStep / decideDiscoveryTargets /
 *                   scoutPortalDashboard, ai-course-navigator, course-discovery decideExternalLaunchStep
 *   ranking         relevance-ranker, grounding-judge
 *   material-reader scanned-document-reader (both instructions)
 *   research        outside-research (webSearch), open-research (query planning, source choice)
 *   voice-polish    voice-engine polishWithVoiceFidelity
 *   other           voice-engine analyzeVoiceProfile / testWritingVoice, course-discovery
 *                   extractCoursesFromActionMap / analyzeCourseWorkspace /
 *                   detectExternalToolFromSyllabus, controller runBenchmarkBaseline, anything unknown
 */
export function classifyLlmCall(req: Pick<LlmJsonRequest, 'systemInstruction' | 'webSearch' | 'taskRole'>): LlmCallPurpose {
  const sys = req.systemInstruction || ''
  if (req.webSearch) return 'research'
  if (sys === DOM_SYSTEM_INSTRUCTION) return 'answer'
  if (startsWith(sys, 'You are the Academic Deliverable Builder inside AutoFill Desk')) return 'answer'
  if (sys === VISION_SYSTEM) return 'answer'
  if (sys === EXTRACTION_SYSTEM) return 'requirements'
  if (sys === STATED_FORMAT_SYSTEM) return 'stated-format'
  if (sys === COVERAGE_JUDGE_SYSTEM) return 'coverage-judge'
  if (
    sys === TASK_STEP_SYSTEM_INSTRUCTION ||
    sys === NAVIGATOR_SYSTEM_INSTRUCTION ||
    sys === DISCOVERY_SYSTEM_INSTRUCTION ||
    sys === PORTAL_SYSTEM_PROMPT ||
    sys === EXTERNAL_LAUNCH_SYSTEM_INSTRUCTION
  ) {
    return 'navigation'
  }
  if (sys === GROUNDING_JUDGE_SYSTEM || startsWith(sys, 'You choose which course materials a student needs')) return 'ranking'
  if (sys === SCANNED_NOTES_SYSTEM || sys === SCANNED_BRIEF_SYSTEM) return 'material-reader'
  if (
    startsWith(sys, "You plan searches for a university student's assignment") ||
    startsWith(sys, "You choose sources for a university student's assignment") ||
    startsWith(sys, "You research outside sources for a university student's assignment")
  ) {
    return 'research'
  }
  if (startsWith(sys, 'You are a voice-fidelity copy editor')) return 'voice-polish'
  if (
    sys === COURSE_INVENTORY_SYSTEM_INSTRUCTION ||
    sys === COURSE_WORKSPACE_SYSTEM_INSTRUCTION ||
    sys === SYLLABUS_RADAR_SYSTEM_INSTRUCTION
  ) {
    return 'other'
  }
  return 'other'
}

/**
 * A call made by the older course lookup (portal/fallback/reactive-grounding.ts): the relevance ranker, the
 * grounding judge or the course navigator. They are the fallback for portals with no connector; a
 * run whose course-first step handed over a package must make none of them (process.md §0, roadmap
 * R2 exit).
 */
export function isFallbackLookupCall(systemInstruction: string | undefined): boolean {
  const sys = systemInstruction || ''
  return sys === NAVIGATOR_SYSTEM_INSTRUCTION || sys === GROUNDING_JUDGE_SYSTEM || startsWith(sys, 'You choose which course materials a student needs')
}

/** sha256 of system instruction + prompt + schema + image bytes: the cassette key. */
export function requestHash(req: Pick<LlmJsonRequest, 'systemInstruction' | 'promptText' | 'geminiSchema' | 'images'>): string {
  const h = createHash('sha256')
  h.update(req.systemInstruction || '')
  h.update('\u0000')
  h.update(req.promptText || '')
  h.update('\u0000')
  h.update(JSON.stringify(req.geminiSchema ?? null))
  for (const img of req.images ?? []) {
    h.update('\u0000')
    h.update(img.dataBase64 || '')
  }
  return h.digest('hex')
}

export interface EvalTapOptions {
  caseId: string
  cassette?: LlmCassette | null
  mode: EvalLlmMode
  /** The real router path (record mode only). Never called in replay mode. */
  live?: (req: LlmJsonRequest) => Promise<LlmJsonResponse>
  /** Helper purposes that are recorded / replayed from the cassette. Default: DEFAULT_RECORD_PURPOSES. */
  recordPurposes?: LlmCallPurpose[]
  onLog?: (msg: string) => void
  /**
   * Asked right before a page-field answer is handed back, while the page still carries the ids the
   * request was built from: maps a field / option id to its page control (`<state>|k<n>`).
   */
  resolveSlots?: (req: LlmJsonRequest) => Promise<SlotResolver | null>
  /** Which stand-in answers `answer` calls (default 'plain'). Helper calls are not affected. */
  standInStyle?: StandInStyle
  /**
   * Asked for a task-chooser request that looks for the control opening a writing editor: the
   * element id (from the request's action map) of the control whose after-click state the case's
   * capture saved as the chooser's pick, or null (then the call is answered as any other).
   */
  savedChooserClick?: (req: LlmJsonRequest) => Promise<string | null>
  /**
   * Real-AI replay (eval/real-ai.ts): the real writer answers `answer` calls instead of the stand-in.
   * A throw (the daily limit) leaves the tap and the app's own error path; helper calls are unchanged.
   */
  writer?: (req: LlmJsonRequest) => Promise<LlmJsonResponse>
}

/** Field / option id → page control, as read from the page when the solver was asked. */
export type SlotResolver = (id: string) => string | undefined

/** Draft fields the app invents itself (portal/writing/open-writing.ts): no page control behind them. */
const VIRTUAL_FIELD_IDS = new Set(['af_draft_body', 'af_draft_subject'])

export interface EvalTap {
  intercept: (req: LlmJsonRequest) => Promise<LlmJsonResponse | null>
  calls(): RecordedLlmCall[]
  standIns(): StandInAnswer[]
  /** Stand-in parts with the runner's extra detail (option labels, field kinds). */
  partDetails(): StandInPartDetail[]
  cassette(): LlmCassette
  misses(): number
}

export function createEvalTap(opts: EvalTapOptions): EvalTap {
  const listed = new Set<LlmCallPurpose>((opts.recordPurposes?.length ? opts.recordPurposes : DEFAULT_RECORD_PURPOSES).filter((p) => p !== 'answer'))
  const cassette: LlmCassette = {
    version: 1,
    entries: { ...(opts.cassette?.entries ?? {}) },
    ...(opts.cassette?.byPurpose ? { byPurpose: { ...opts.cassette.byPurpose } } : {})
  }
  const calls: RecordedLlmCall[] = []
  const standIns: StandInAnswer[] = []
  const details: StandInPartDetail[] = []
  let seq = 0
  let misses = 0

  const intercept = async (req: LlmJsonRequest): Promise<LlmJsonResponse | null> => {
    const n = ++seq
    const combinedPrompt = req.cacheableContext?.trim()
      ? `${req.cacheableContext}\n\n${req.promptText}`
      : req.promptText
    const evalReq = req.cacheableContext?.trim() ? { ...req, promptText: combinedPrompt } : req
    const purpose = classifyLlmCall(evalReq)
    const hash = requestHash(evalReq)
    let text = ''
    let answeredBy: RecordedLlmCall['answeredBy'] = 'stand-in'
    let model = 'eval-stand-in'
    let webSources: LlmWebSource[] | undefined = req.webSearch ? [] : undefined

    if (purpose === 'answer' && opts.writer) {
      const res = await opts.writer(req)
      text = res.text
      model = res.model
      answeredBy = 'live'
    } else if (purpose === 'answer') {
      const s = buildStandInResponse(evalReq, purpose, n, opts.standInStyle ?? 'plain')
      text = s.text
      const slotOf = s.parts.some((p) => p.fieldId) && opts.resolveSlots ? await opts.resolveSlots(evalReq).catch(() => null) : null
      if (slotOf) {
        for (const p of s.parts) {
          if (!p.fieldId || VIRTUAL_FIELD_IDS.has(p.fieldId)) continue
          p.slot = slotOf(p.fieldId)
          if (p.role === 'choice' && p.optionLabel !== undefined && p.marker !== p.optionLabel) p.optionSlot = slotOf(p.marker)
        }
      }
      for (const note of s.notes ?? []) opts.onLog?.(`[Eval] ${opts.caseId} call ${n}: ${note}`)
      standIns.push({ seq: n, parts: s.parts.map(({ fieldKind: _k, optionLabel: _o, slot: _s, optionSlot: _os, ...p }) => p) })
      details.push(...s.parts)
    } else {
      const savedPick =
        purpose === 'navigation' && opts.savedChooserClick && isOpenWritingEditorStep(evalReq) ? await opts.savedChooserClick(evalReq).catch(() => null) : null
      const usesCassette = !savedPick && (listed.has(purpose) || CASSETTE_IF_PRESENT.includes(purpose))
      const entry = usesCassette ? cassette.entries[hash] : undefined
      const fixed = usesCassette ? cassette.byPurpose?.[purpose] : undefined
      if (savedPick) {
        text = savedChooserClickText(savedPick)
        opts.onLog?.(`${opts.caseId} call ${n}: the task chooser's saved pick answers it (a click the capture saved)`)
      } else if (entry) {
        text = entry.responseText
        answeredBy = 'cassette'
      } else if (fixed !== undefined) {
        text = fixed
        answeredBy = 'cassette'
      } else if (listed.has(purpose) && opts.mode === 'record' && opts.live) {
        try {
          const res = await opts.live(req)
          text = res.text
          model = res.model
          webSources = res.webSources ?? webSources
          answeredBy = 'live'
          cassette.entries[hash] = { purpose, responseText: text, recordedAt: new Date().toISOString() }
        } catch (err) {
          if (req.signal?.aborted) throw err
          opts.onLog?.(`[Eval] live ${purpose} call failed (${err instanceof Error ? err.message.slice(0, 80) : 'error'}) — neutral stand-in used`)
          text = buildStandInResponse(evalReq, purpose, n).text
          misses += 1
        }
      } else {
        text = buildStandInResponse(evalReq, purpose, n).text
        if (listed.has(purpose)) misses += 1
      }
    }

    calls.push({
      seq: n,
      purpose,
      ...(req.taskRole ? { taskRole: req.taskRole } : {}),
      tier: req.tier,
      systemInstruction: req.systemInstruction,
      promptText: combinedPrompt,
      imageCount: req.images?.length ?? 0,
      imageCaptions: (req.images ?? []).map((i) => i.caption || '').filter(Boolean),
      webSearch: Boolean(req.webSearch),
      requestHash: hash,
      answeredBy,
      model,
      responseText: text
    })
    return {
      text,
      provider: 'gemini',
      model,
      finishReason: 'STOP',
      usedBackup: false,
      ...(webSources ? { webSources } : {})
    }
  }

  return {
    intercept,
    calls: () => [...calls].sort((a, b) => a.seq - b.seq),
    standIns: () => [...standIns].sort((a, b) => a.seq - b.seq),
    partDetails: () => [...details],
    cassette: () => cassette,
    misses: () => misses
  }
}
