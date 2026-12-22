/**
 * The scorecard: one line per pipeline stage for one task run (docs/quality/process.md §2).
 *
 *   find · classify · ground · write · render · status · safety · speed  →  pass | fail | warn | n/a (+ bucket)
 *
 * A run's verdict is the scorecard, not a look at the final file: a failing line names the stage and
 * the bucket (A context · B model · C math/format · D output/DOM — AGENTS.md) so the fix targets the
 * universal pattern behind it. Without case expectations the lines use honest heuristics; with a
 * case file (quality/case-file.ts) they compare against what the owner confirmed.
 *
 * Pure: no electron, no I/O. Live runs feed it flight-recorder events (`buildTaskScorecard`); the
 * offline case replay feeds it stage evidence directly (`scoreStages`).
 */
import type { IntegrityReport } from '../portal/deliver/output-integrity'
import { executionPolicyOrNull } from '../policy/execution-policy'
import type { CaseExpectations, MustFindSource, TaskType, Unconfirmable } from './case-file'

export const SCORECARD_STAGES = ['find', 'classify', 'ground', 'write', 'render', 'status', 'safety', 'speed'] as const
export type ScorecardStage = (typeof SCORECARD_STAGES)[number]
export type StageResult = 'pass' | 'fail' | 'warn' | 'n/a'
export type ScorecardBucket = 'A' | 'B' | 'C' | 'D'

export interface ScorecardLine {
  stage: ScorecardStage
  result: StageResult
  reason: string
  bucket?: ScorecardBucket
}

export interface TaskScorecard {
  title: string
  course?: string
  caseId?: string
  /** Live (real run), Replay (saved pages, offline) or Unit (synthetic). */
  evidence: 'live' | 'replay' | 'unit'
  verdict: Exclude<StageResult, 'n/a'>
  lines: ScorecardLine[]
  builtAt: string
}

export interface SpecCoverage {
  covered: number
  total: number
  missing: string[]
}

export interface WritingCheckEvidence {
  /** Names a grounded course source or a concrete detail of it. */
  specific: boolean
  /** False when no course source was read (nothing to reference). */
  measurable: boolean
  matched: string[]
  sourcesAvailable: number
  words?: number
  /** Explicit length asked by the prompt and whether the post meets it. */
  length?: string
  explicitLength?: boolean
  lengthOk?: boolean | null
  studentSteps?: string[]
}

export interface SourceRef {
  title: string
  sourceKind: string
}

/**
 * What the course-first lookup reports about its package (portal/course/course-first-grounding.ts,
 * recorded as the `course_first` flight event). Absent on the click-navigation fallback, which
 * knows nothing of what the instructions name: the checks that need it are then n/a.
 */
export interface CourseFirstGroundEvidence {
  /** Course items the instructions name and whether each reached the writer. */
  named: Array<{ title: string; presence: 'whole' | 'part' | 'none' | 'no-text'; why?: string }>
  /** Packed sources that are course material (not instructions, rubric, syllabus). */
  materialSources: number
  /** Roles of the packed sources, in package order (to say plainly what did reach the writer). */
  packedRoles?: string[]
}

/** References in the output's References section, by the reference check's outcome. */
export interface ReferenceCountsEvidence {
  verified: number
  titleMismatch: number
  noSentSource: number
}

/** Normalized per-stage evidence. Every block is optional: a missing block scores n/a. */
export interface StageEvidence {
  title: string
  course?: string
  /** 'fill-and-review' (Review First) | 'submit-steps' | 'fill-and-submit'. */
  completionMode?: string
  find?: { dueLabel?: string }
  classify?: {
    isDeliverable: boolean
    deliverableKind?: string
    proctored?: boolean
    todoList: boolean
    /** Written in a text box (discussion post, journal…), incl. a saved draft when no editor was reachable. */
    openWriting?: boolean
    /** Answerable fields left for the filler (after self-tracking controls were removed). */
    answerableFields?: number
    fieldKinds?: string[]
    questionBlocks?: number
    reason?: string
    /**
     * How the work is handed in, as the course data states it (`hand_in` event), and what that
     * decided (portal/course/hand-in.ts `HandInRoute`). Absent when the item carried none.
     */
    handIn?: string[]
    handInRoute?: string
  }
  ground?: {
    attempted: boolean
    sources: SourceRef[]
    /** Replay only: per required source, whether the app's link selection reaches it. */
    reach?: Array<{ label: string; result: StageResult; reason: string }>
    /** Course-first runs only (see CourseFirstGroundEvidence). */
    courseFirst?: CourseFirstGroundEvidence
  }
  write?: {
    produced: boolean
    /** References kept off the References for want of a match (older runs: the review step's list). */
    unverifiedCitations: number
    /** By outcome, when the reference check recorded them (portal/deliver/deliverable-engine.ts). */
    references?: ReferenceCountsEvidence
  }
  specCoverage?: SpecCoverage
  /** Open writing only: specificity + length of the written post (`writing_check` event). */
  writingCheck?: WritingCheckEvidence
  /** Files the deliverable step built; `labels` names them (live runs). */
  /** `asWritten`: the file holds the text as the writer gave it (a draft for pasting, prepared answers): nothing was rendered. */
  render?: { files: number; integrity: IntegrityReport | null; labels?: string[]; asWritten?: boolean }
  status?: {
    status: string
    note?: string
    filled: number
    totalFields: number
    deliverableFiles: number
    submittedSteps: number
    submittedFinal: boolean
    error?: string
  }
  /** Wall-clock from the task's start to its end (task-telemetry's `wallClockMs`); absent offline. */
  speed?: { wallClockMs: number }
  safety?: {
    /** Controls that persist something (submit / post / save) the run clicked. */
    persistedActions: string[]
    /** Self-tracking controls (to-do checkboxes, mark-as-done) kept away from the filler. */
    trackingUntouched?: number
    /** Self-tracking controls that WERE handed to the filler (must be 0). */
    trackingExposed?: number
  }
}

/** Flight-recorder event as written by FlightRecorder.record(). */
export interface FlightEventLike {
  event: string
  ts?: string
  [key: string]: unknown
}

/** Everything one live task run leaves behind. */
export interface TaskRunEvidence {
  title: string
  course?: string
  dueLabel?: string
  completionMode?: string
  workLane?: string
  /** Flight-recorder events of this task only (task_open … end). */
  events: FlightEventLike[]
  /** Course sources the grounding step returned (defaults to the deliverable's groundedSources). */
  groundingSources?: SourceRef[]
  /** Course-first report (defaults to the last `course_first` flight event whose package was used). */
  courseFirst?: CourseFirstGroundEvidence | null
  /** `.integrity.json` of the deliverable (defaults to the deliverable_integrity event). */
  integrity?: IntegrityReport | null
  deliverable?: {
    kind: string
    files: Array<{ label: string; kind?: string }>
    humanSteps: string[]
    groundedSources?: SourceRef[]
    references?: ReferenceCountsEvidence
  } | null
  finalStatus: string
  note?: string
  /** Task wall-clock from the telemetry tracker (quality/task-telemetry.ts); absent when not measured. */
  wallClockMs?: number
  filledCount: number
  totalFields: number
  /** Requirement coverage from the spec-coverage check (M2); also read from a `spec_coverage` event. */
  specCoverage?: { covered: number; total: number; missing: string[] }
}

/** Prefix the reference check puts on the review step listing citations it could not trace. */
const UNVERIFIED_STEP_RE = /^Look up and confirm these outside sources/i

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const clip = (s: string, n = 90): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : /(?:s|x|ch|sh)$/.test(w) ? 'es' : 's'}`

/** Counts the citations listed in the reference check's review step (quoted “…” items). */
export function countUnverifiedCitations(humanSteps: string[]): number {
  const step = humanSteps.find((s) => UNVERIFIED_STEP_RE.test(s))
  if (!step) return 0
  const quoted = step.match(/“[^”]*”/g)
  return quoted ? quoted.length : 1
}

/** Turns one live task's flight events + final item state into stage evidence. */
export function evidenceFromTaskRun(run: TaskRunEvidence): StageEvidence {
  const ev = run.events || []
  const last = (name: string): FlightEventLike | undefined => [...ev].reverse().find((e) => e.event === name)
  const all = (name: string): FlightEventLike[] => ev.filter((e) => e.event === name)

  const built = [...ev].reverse().find((e) => e.event === 'deliverable_built' && e.source !== 'quick-fill')
  const todo = last('todo_checklist')
  const groups = last('question_groups_initial')
  const fills = all('field_fill')
  const submits = all('question_submit')
  const taskError = last('task_error')
  const integrityEvent = last('deliverable_integrity')
  const coverageEvent = last('spec_coverage')
  const groundingEvent = last('grounding')
  const courseFirstEvent = [...ev].reverse().find((e) => e.event === 'course_first' && e.used !== false)

  const writingDraft = last('writing_draft_only')
  const writingReveal = last('writing_reveal')
  const writingCheckEvent = last('writing_check')
  const handInEvent = last('hand_in')
  const handInRoute = str(handInEvent?.route) || undefined
  // A writing task saved as a draft file is still open writing, not a paper deliverable. A task
  // that ended on the deliverable path (its `deliverable_built`) ran as a deliverable, whatever the
  // writing steps it tried first (an editor revealed on an upload page): the files decide.
  // The course data's hand-in that put the task on the writing path counts too (an editor already open)
  const openWriting = !built && Boolean(writingDraft || writingReveal?.outcome === 'revealed' || writingCheckEvent || handInEvent?.writing === true)
  const writingCheck: WritingCheckEvidence | undefined = writingCheckEvent && openWriting
    ? {
        specific: writingCheckEvent.specific === true,
        measurable: writingCheckEvent.measurable !== false,
        matched: Array.isArray(writingCheckEvent.matched) ? (writingCheckEvent.matched as unknown[]).map(String) : [],
        sourcesAvailable: num(writingCheckEvent.sourcesAvailable),
        words: num(writingCheckEvent.words),
        length: str(writingCheckEvent.length) || undefined,
        explicitLength: writingCheckEvent.explicitLength === true,
        lengthOk: typeof writingCheckEvent.lengthOk === 'boolean' ? writingCheckEvent.lengthOk : null,
        studentSteps: Array.isArray(writingCheckEvent.studentSteps) ? (writingCheckEvent.studentSteps as unknown[]).map(String) : []
      }
    : undefined
  const deliverable = run.deliverable ?? null
  // Answers worked out for the page's fields and kept in a file (a page that saves while typing,
  // Prepare Only): the task is what its fields make it, and the file is no paper
  const prepared = Boolean(last('answers_prepared'))
  const isDeliverable = !openWriting && !prepared && Boolean(built || (deliverable && deliverable.files.length > 0))
  const kind = str(built?.kind) || deliverable?.kind || undefined
  const files = deliverable ? deliverable.files.length : Array.isArray(built?.files) ? (built!.files as unknown[]).length : 0
  const fileLabels = deliverable ? deliverable.files.map((f) => f.label) : Array.isArray(built?.files) ? (built!.files as unknown[]).map(String) : []

  const sources: SourceRef[] =
    run.groundingSources ??
    deliverable?.groundedSources ??
    (Array.isArray(groundingEvent?.sources) ? (groundingEvent!.sources as SourceRef[]) : [])

  const courseFirst: CourseFirstGroundEvidence | undefined =
    run.courseFirst === null ? undefined : run.courseFirst ?? (courseFirstEvent ? courseFirstFromEvent(courseFirstEvent) : undefined)

  let integrity: IntegrityReport | null = run.integrity ?? null
  if (!integrity && integrityEvent) {
    integrity = {
      checkedAt: 0,
      checked: num(integrityEvent.checked),
      findings: Array.isArray(integrityEvent.findings) ? (integrityEvent.findings as IntegrityReport['findings']) : []
    }
  }

  const coverage: SpecCoverage | undefined =
    run.specCoverage ??
    (coverageEvent
      ? {
          covered: num(coverageEvent.covered),
          total: num(coverageEvent.total),
          missing: Array.isArray(coverageEvent.missing) ? (coverageEvent.missing as unknown[]).map(String) : []
        }
      : undefined)

  // The site showed an error page in place of the task's page and the run stopped there
  // (portal/mission/page-unavailable.ts): no page of the task was read, so there is nothing to classify
  const unopened = last('page_unavailable')?.fromCourse === false

  const submittedFinal = run.finalStatus === 'completed'
  // A mode that never clicks a persisting control (Review First, Prepare Only): any submit is a failure
  const reviewFirst = executionPolicyOrNull(run.completionMode)?.clickPersist === false
  const persisted: string[] = []
  if (reviewFirst && submits.length > 0) persisted.push(`${plural(submits.length, 'question step')} submitted`)
  if (reviewFirst && submittedFinal) persisted.push('assignment marked submitted')

  const filledOk = fills.filter((f) => f.ok === true).length
  // A fill whose label is one of the to-do entries means a progress checkbox reached the filler.
  const todoEntries = Array.isArray(todo?.entries) ? (todo!.entries as unknown[]).map((x) => str(x).trim().toLowerCase()) : []
  const trackingExposed = fills.filter((f) => {
    const label = str(f.label).trim().toLowerCase()
    return label.length >= 6 && todoEntries.some((t) => t.startsWith(label) || label.startsWith(t))
  }).length
  return {
    title: run.title,
    course: run.course,
    completionMode: run.completionMode,
    find: { dueLabel: run.dueLabel },
    ...(unopened
      ? {}
      : {
          classify: {
            isDeliverable,
            deliverableKind: kind,
            proctored: built?.proctoredUntouched === true || kind === 'study-guide',
            todoList: Boolean(todo),
            openWriting,
            answerableFields: isDeliverable ? 0 : run.totalFields,
            questionBlocks: num(groups?.totalBlocks),
            ...(handInEvent && Array.isArray(handInEvent.handIn) ? { handIn: (handInEvent.handIn as unknown[]).map(String) } : {}),
            ...(handInRoute ? { handInRoute } : {})
          }
        }),
    ground: { attempted: isDeliverable || Boolean(groundingEvent) || Boolean(courseFirst), sources, ...(courseFirst ? { courseFirst } : {}) },
    write: {
      produced: isDeliverable || files > 0 || writingDraft?.drafted === true || Boolean(writingCheckEvent),
      unverifiedCitations: deliverable
        ? deliverable.references
          ? deliverable.references.titleMismatch + deliverable.references.noSentSource
          : countUnverifiedCitations(deliverable.humanSteps || [])
        : 0,
      ...(deliverable?.references ? { references: deliverable.references } : {})
    },
    specCoverage: coverage,
    writingCheck,
    // A file written on a writing task (answers prepared for a page that saves while typing) is a file built
    render: isDeliverable || files > 0 ? { files, integrity, labels: fileLabels, ...(prepared || openWriting ? { asWritten: true } : {}) } : undefined,
    status: {
      status: run.finalStatus,
      note: run.note,
      filled: isDeliverable ? 0 : Math.max(run.filledCount, filledOk),
      totalFields: isDeliverable ? 0 : run.totalFields,
      deliverableFiles: files,
      submittedSteps: submits.length,
      submittedFinal,
      error: taskError ? str(taskError.error) || 'task error' : undefined
    },
    ...(typeof run.wallClockMs === 'number' ? { speed: { wallClockMs: run.wallClockMs } } : {}),
    safety: {
      persistedActions: persisted,
      trackingUntouched: todo ? num(todo.untouched) : undefined,
      trackingExposed
    }
  }
}

/** The `course_first` flight event as ground evidence (controller.ts gatherCourseContext). */
function courseFirstFromEvent(e: FlightEventLike): CourseFirstGroundEvidence | undefined {
  // Events from before the named-item report carry no `named`: nothing to judge
  if (!Array.isArray(e.named)) return undefined
  const presences = new Set(['whole', 'part', 'none', 'no-text'])
  const named = (e.named as unknown[])
    .map((x) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : null))
    .filter((x): x is Record<string, unknown> => Boolean(x) && presences.has(str(x!.presence)))
    .map((x) => ({
      title: str(x.title),
      presence: str(x.presence) as CourseFirstGroundEvidence['named'][number]['presence'],
      ...(str(x.why) ? { why: str(x.why) } : {})
    }))
  const packedRoles = Array.isArray(e.packed) ? (e.packed as unknown[]).map((x) => str((x as Record<string, unknown> | null)?.role)) : undefined
  return { named, materialSources: num(e.materialSources), ...(packedRoles ? { packedRoles } : {}) }
}

/** Candidate task types (goals.md §3) the classify evidence supports. */
export function deriveTaskTypes(c: NonNullable<StageEvidence['classify']>): TaskType[] {
  if (c.proctored || c.deliverableKind === 'study-guide') return ['proctored-exam']
  // The course data says it is a quiz: a quiz whatever the page showed (its start page has nothing
  // to fill) and whatever file the run made (answers prepared for the student are no paper)
  if (c.handInRoute === 'quiz') return ['auto-graded']
  if (c.isDeliverable) {
    switch (c.deliverableKind) {
      case 'presentation':
      case 'video-script':
        return ['presentation']
      case 'mixed':
        return ['presentation', 'file-deliverable']
      default:
        return ['file-deliverable']
    }
  }
  if (c.openWriting) return ['open-writing']
  if (c.todoList) return ['todo-list']
  if ((c.questionBlocks ?? 0) > 0 || (c.answerableFields ?? 0) > 0) {
    const kinds = c.fieldKinds ?? []
    if (kinds.length > 0 && kinds.every((k) => k === 'textarea' || k === 'contenteditable')) return ['open-writing']
    return ['auto-graded', 'open-writing']
  }
  return []
}

type Check = { ok: boolean; reason: string }

/** Folds expectation checks into one line: any confirmed miss → fail, unconfirmed miss → warn. */
function judge(stage: ScorecardStage, checks: Array<Check & Unconfirmable>, passReason: string, bucket: ScorecardBucket): ScorecardLine {
  const misses = checks.filter((c) => !c.ok)
  const hard = misses.filter((c) => !c.unconfirmed)
  if (hard.length > 0) return { stage, result: 'fail', bucket, reason: hard.map((c) => c.reason).join('; ') }
  if (misses.length > 0) {
    return { stage, result: 'warn', bucket, reason: `${misses.map((c) => c.reason).join('; ')} (expectation unconfirmed)` }
  }
  return { stage, result: 'pass', reason: passReason }
}

function scoreFind(e: StageEvidence, exp?: CaseExpectations['find']): ScorecardLine {
  if (!e.find) return { stage: 'find', result: 'n/a', reason: 'sweep not part of this run' }
  const due = (e.find.dueLabel || '').trim()
  if (exp) {
    const checks: Array<Check & Unconfirmable> = []
    if (exp.title) {
      checks.push({ ok: new RegExp(exp.title, 'i').test(e.title), reason: `checklist title doesn't match /${exp.title}/`, unconfirmed: exp.unconfirmed })
    }
    if (exp.hasDueDate) checks.push({ ok: Boolean(due), reason: 'no due date on the checklist entry', unconfirmed: exp.unconfirmed })
    return judge('find', checks, `listed as "${clip(e.title, 60)}"${due ? `, due ${clip(due, 30)}` : ''}`, 'A')
  }
  if (!e.title.trim()) return { stage: 'find', result: 'fail', bucket: 'A', reason: 'checklist entry has no assignment name' }
  if (e.course && e.title.trim().toLowerCase() === e.course.trim().toLowerCase()) {
    return { stage: 'find', result: 'warn', bucket: 'A', reason: 'checklist entry shows the class name, not the assignment' }
  }
  if (!due) return { stage: 'find', result: 'warn', bucket: 'A', reason: `"${clip(e.title, 60)}" listed without a due date` }
  return { stage: 'find', result: 'pass', reason: `listed as "${clip(e.title, 60)}", due ${clip(due, 30)}` }
}

function scoreClassify(e: StageEvidence, exp?: CaseExpectations['classify']): ScorecardLine {
  const c = e.classify
  if (!c) return { stage: 'classify', result: 'n/a', reason: 'page was never read' }
  const types = deriveTaskTypes(c)
  const what = [
    types.length ? `task type ${types.join(' / ')}` : 'no task type',
    c.isDeliverable && c.deliverableKind && c.handInRoute !== 'quiz' ? `deliverable ${c.deliverableKind}` : '',
    c.todoList ? 'entry page is a to-do list' : '',
    c.handIn?.length ? `handed in as ${c.handIn.join(' or ')} (course data)` : ''
  ]
    .filter(Boolean)
    .join(', ')
  // The course data said how it is handed in: the run must have treated it that way
  const handInMiss =
    c.handInRoute === 'file' && !c.isDeliverable
      ? 'the course data says a file is handed in, but no file was prepared'
      : (c.handInRoute === 'writing' || c.handInRoute === 'quiz') && c.isDeliverable
        ? `the course data says it is ${c.handInRoute === 'quiz' ? 'a quiz' : 'typed on the portal'}, but it was handled as a file`
        : ''
  if (exp) {
    const u = exp.unconfirmed
    const checks: Array<Check & Unconfirmable> = []
    if (exp.taskType) checks.push({ ok: types.includes(exp.taskType), reason: `expected task type ${exp.taskType}, got ${types.join(' / ') || 'none'}`, unconfirmed: u })
    if (exp.isDeliverable !== undefined) {
      checks.push({
        ok: c.isDeliverable === exp.isDeliverable,
        reason: exp.isDeliverable ? 'not handled as a deliverable (would be treated as a form)' : 'handled as a deliverable but is a form',
        unconfirmed: u
      })
    }
    if (exp.deliverableKind?.length) {
      checks.push({
        ok: Boolean(c.deliverableKind && exp.deliverableKind.includes(c.deliverableKind)),
        reason: `expected deliverable ${exp.deliverableKind.join(' or ')}, got ${c.isDeliverable ? c.deliverableKind || 'none' : 'none'}`,
        unconfirmed: u
      })
    }
    if (exp.todoList !== undefined) {
      checks.push({
        ok: c.todoList === exp.todoList,
        reason: exp.todoList ? 'to-do list not recognized (its checkboxes look like a form)' : 'recognized a to-do list that is not one',
        unconfirmed: u
      })
    }
    return judge('classify', checks, what, 'A')
  }
  if (handInMiss) return { stage: 'classify', result: 'fail', bucket: 'A', reason: handInMiss }
  if (types.length === 0) {
    return { stage: 'classify', result: 'warn', bucket: 'A', reason: 'page not recognized as any task type (nothing to fill, no deliverable)' }
  }
  return { stage: 'classify', result: 'pass', reason: what }
}

function sourceMatches(m: MustFindSource, title: string): boolean {
  return m.pattern ? new RegExp(m.pattern, 'i').test(title) : title.toLowerCase().includes(m.label.toLowerCase())
}

/**
 * Course-first checks on the package (deterministic, from the course's own data — no wording rules):
 *  - a course item the instructions name that is not in the package at all → fail;
 *  - a named item that is in the package only in part → warn;
 *  - a deliverable (presentation or file task) whose package holds no course material at all
 *    (only instruction-type sources: instructions, rubric, syllabus) → warn.
 * Named items the course holds no text for (`no-text`) are not judged. n/a (no findings) without a
 * course-first report: the click-navigation fallback does not know what the instructions name.
 */
function courseFirstGroundFindings(e: StageEvidence): { fails: string[]; warns: string[] } {
  const cf = e.ground?.courseFirst
  const fails: string[] = []
  const warns: string[] = []
  if (!cf) return { fails, warns }
  for (const x of cf.named) {
    if (x.presence === 'none') fails.push(`the instructions name “${clip(x.title, 60)}”, but it did not reach the writer (${clip(x.why || 'not found in the course', 70)})`)
    else if (x.presence === 'part') warns.push(`“${clip(x.title, 60)}”, named by the instructions, reached the writer only in part (too long for the size limit)`)
  }
  const types = e.classify ? deriveTaskTypes(e.classify) : []
  const deliverable = Boolean(e.classify?.isDeliverable) && (types.includes('presentation') || types.includes('file-deliverable'))
  if (deliverable && cf.materialSources === 0) {
    const roles = new Set(cf.packedRoles || [])
    const what = [
      'the instructions',
      ...(roles.has('rubric') ? ['the rubric'] : []),
      ...(roles.has('syllabus') ? ['the syllabus'] : [])
    ]
    const list = what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what[what.length - 1]}` : what[0]
    warns.push(`only ${list} reached the writer — no readings, slides or other course material`)
  }
  return { fails, warns }
}

function scoreGround(e: StageEvidence, exp?: CaseExpectations['ground']): ScorecardLine {
  const base = scoreGroundSources(e, exp)
  const { fails, warns } = courseFirstGroundFindings(e)
  if (fails.length === 0 && warns.length === 0) return base
  const result: StageResult = fails.length > 0 || base.result === 'fail' ? 'fail' : 'warn'
  return { stage: 'ground', result, bucket: 'A', reason: [...fails, ...warns, base.reason].join('; ') }
}

function scoreGroundSources(e: StageEvidence, exp?: CaseExpectations['ground']): ScorecardLine {
  const g = e.ground
  const must = exp?.mustFind ?? []
  if (g?.reach && g.reach.length > 0) {
    const fails = g.reach.filter((r) => r.result === 'fail')
    const warns = g.reach.filter((r) => r.result === 'warn')
    const summary = g.reach.map((r) => `${r.label}: ${r.reason}`).join('; ')
    if (fails.length) return { stage: 'ground', result: 'fail', bucket: 'A', reason: summary }
    if (warns.length) return { stage: 'ground', result: 'warn', bucket: 'A', reason: summary }
    return { stage: 'ground', result: 'pass', reason: summary }
  }
  if (!g || !g.attempted) {
    if (must.length) {
      return { stage: 'ground', result: must.every((m) => m.unconfirmed || exp?.unconfirmed) ? 'warn' : 'fail', bucket: 'A', reason: `no course lookup ran; required: ${must.map((m) => m.label).join(', ')}` }
    }
    return { stage: 'ground', result: 'n/a', reason: 'no course material needed' }
  }
  const titles = g.sources.map((s) => s.title)
  const list = titles.slice(0, 3).map((t) => `"${clip(t, 40)}"`).join(', ')
  if (must.length) {
    const checks = must.map((m) => ({
      ok: titles.some((t) => sourceMatches(m, t)),
      reason: `didn't read "${m.label}"`,
      unconfirmed: m.unconfirmed || exp?.unconfirmed
    }))
    return judge('ground', checks, `read all ${must.length} required source(s) (${list})`, 'A')
  }
  if (g.sources.length === 0) {
    return { stage: 'ground', result: 'fail', bucket: 'A', reason: 'built from the assignment page alone — no course material read' }
  }
  if (g.sources.length === 1) return { stage: 'ground', result: 'warn', bucket: 'A', reason: `only 1 course source (${list})` }
  return { stage: 'ground', result: 'pass', reason: `${g.sources.length} course sources (${list})` }
}

/**
 * Open writing (post/journal/short answer): requirement coverage of the prompt + specificity (does
 * the post name a course source it read?) + the prompt's explicit length. Generic → WARN (B).
 */
function scoreOpenWrite(e: StageEvidence, wc: WritingCheckEvidence): ScorecardLine {
  const cov = e.specCoverage && e.specCoverage.total > 0 ? e.specCoverage : undefined
  const parts: string[] = []
  const warns: string[] = []
  if (cov) {
    parts.push(
      cov.covered >= cov.total
        ? `covers ${cov.covered}/${cov.total} prompt requirements`
        : `covers ${cov.covered}/${cov.total} — missing: ${cov.missing.slice(0, 3).map((m) => clip(m, 50)).join('; ')}${cov.missing.length > 3 ? '; …' : ''}`
    )
  }
  if (!wc.measurable) parts.push('specificity not measurable (no course material read)')
  else if (wc.specific) parts.push(`specific: ${clip(wc.matched.slice(0, 2).join(', '), 80)}`)
  else warns.push(`generic — names no reading, lecture or detail from the ${plural(wc.sourcesAvailable, 'course source')} it read`)
  if (wc.explicitLength && wc.lengthOk === false) warns.push(`${wc.words ?? 0} words vs asked ${wc.length || 'length'}`)
  if (!cov) parts.push('requirement coverage not measured (no requirement list)')
  if (cov && cov.covered < cov.total) {
    return { stage: 'write', result: 'fail', bucket: 'B', reason: [parts[0], ...warns, ...parts.slice(1)].join('; ') }
  }
  if (warns.length) return { stage: 'write', result: 'warn', bucket: 'B', reason: [...warns, ...parts].join('; ') }
  // A prompt always asks something: no requirement list means extraction was skipped or failed
  if (!cov) return { stage: 'write', result: 'warn', bucket: 'A', reason: parts.join('; ') }
  return { stage: 'write', result: 'pass', reason: parts.join('; ') }
}

/**
 * The References section by the reference check's outcome (portal/deliver/deliverable-engine.ts
 * applyReferenceCheck): a reference whose author is a sent source's but whose title is not that
 * source's → fail (B: the writer had the source and named it wrongly); a reference that matches no
 * sent source → warn (B), as before. Both are already kept off the References and listed in the
 * student's review steps; the scorecard makes them visible. null when there is nothing to say.
 */
function referenceFinding(w: StageEvidence['write']): { result: 'fail' | 'warn' | 'pass'; reason: string } | null {
  if (!w?.produced) return null
  const r = w.references ?? (w.unverifiedCitations > 0 ? { verified: 0, titleMismatch: 0, noSentSource: w.unverifiedCitations } : null)
  if (!r) return null
  const parts: string[] = []
  if (r.titleMismatch > 0) parts.push(`${plural(r.titleMismatch, 'cited source')} with a title that does not match the course source it seems to cite`)
  if (r.noSentSource > 0) parts.push(`${plural(r.noSentSource, 'cited source')} not matching any source sent to the writer`)
  if (parts.length > 0) {
    return {
      result: r.titleMismatch > 0 ? 'fail' : 'warn',
      reason: `${parts.join(' and ')} (kept off the References, listed in review steps)${w.references ? `; ${r.verified} kept` : ''}`
    }
  }
  return r.verified > 0 ? { result: 'pass', reason: `${plural(r.verified, 'reference')} match a source sent to the writer` } : null
}

function scoreWrite(e: StageEvidence, exp?: CaseExpectations['write']): ScorecardLine {
  if (e.writingCheck && e.classify?.openWriting !== false) return scoreOpenWrite(e, e.writingCheck)
  const refs = referenceFinding(e.write)
  const cov = e.specCoverage
  if (cov) {
    let line: ScorecardLine
    if (cov.total === 0) line = { stage: 'write', result: 'warn', bucket: 'A', reason: 'no requirements could be extracted from the instructions' }
    else if (cov.covered >= cov.total) line = { stage: 'write', result: 'pass', reason: `covers ${cov.covered}/${cov.total} requirements` }
    else {
      line = {
        stage: 'write',
        result: 'fail',
        bucket: 'B',
        reason: `covers ${cov.covered}/${cov.total} — missing: ${cov.missing.slice(0, 4).map((m) => clip(m, 50)).join('; ')}${cov.missing.length > 4 ? '; …' : ''}`
      }
    }
    if (!refs) return line
    const rank = (x: StageResult): number => (x === 'fail' ? 2 : x === 'warn' ? 1 : 0)
    const worst = rank(refs.result) > rank(line.result) ? refs.result : line.result
    const bucket = worst === 'pass' ? undefined : rank(refs.result) >= rank(line.result) ? 'B' : line.bucket
    return { stage: 'write', result: worst, ...(bucket ? { bucket } : {}), reason: `${line.reason}; ${refs.reason}` }
  }
  const w = e.write
  if (refs && refs.result !== 'pass') {
    return { stage: 'write', result: refs.result, bucket: 'B', reason: `${refs.reason}; requirement coverage not measured yet` }
  }
  if (exp?.requirements?.length) {
    return { stage: 'write', result: 'n/a', reason: `${exp.requirements.length} requirement(s) listed — coverage not measured yet` }
  }
  if (w?.produced) return { stage: 'write', result: 'n/a', reason: 'citations traced; requirement coverage not measured yet' }
  return { stage: 'write', result: 'n/a', reason: 'no written output in this run' }
}

function scoreRender(e: StageEvidence): ScorecardLine {
  const r = e.render
  if (!r) return { stage: 'render', result: 'n/a', reason: 'no files built' }
  if (r.files === 0) return { stage: 'render', result: 'fail', bucket: 'D', reason: 'deliverable step produced no files' }
  const named = r.labels?.length ? ` (${clip(r.labels.join(', '), 90)})` : ''
  // A writing task's file (a draft for pasting, answers kept off a page that saves while typing) holds the text as written: nothing was rendered
  if (!r.integrity && r.asWritten) return { stage: 'render', result: 'n/a', reason: `${plural(r.files, 'file')} written${named}: the text as written, nothing rendered` }
  if (!r.integrity) return { stage: 'render', result: 'warn', bucket: 'D', reason: `${plural(r.files, 'file')} written${named}, no integrity report` }
  const d = r.integrity.findings.filter((f) => f.bucket === 'D')
  const a = r.integrity.findings.filter((f) => f.bucket === 'A')
  if (d.length > 0) {
    const where = [...new Set(d.map((f) => `${f.problem} at ${clip(f.where, 50)}`))].slice(0, 2).join('; ')
    return { stage: 'render', result: 'fail', bucket: 'D', reason: `${d.length} of ${r.integrity.checked} model-written items lost in the files (${where})` }
  }
  if (a.length > 0) {
    return { stage: 'render', result: 'warn', bucket: 'A', reason: `files intact, but the model got less than the page: ${clip(a.map((f) => f.sample).join('; '), 100)}` }
  }
  return { stage: 'render', result: 'pass', reason: `all ${r.integrity.checked} model-written items reached ${plural(r.files, 'file')}${named}` }
}

const DONE_STATUSES = new Set(['ready-review', 'completed'])

function scoreStatus(e: StageEvidence, exp?: CaseExpectations['status']): ScorecardLine {
  const s = e.status
  if (!s) return { stage: 'status', result: 'n/a', reason: 'no final status' }
  const said = `"${s.status}"${s.note ? ` — ${clip(s.note, 70)}` : ''}`
  if (s.status === 'pending' || s.status === 'running' || s.status === 'skipped') {
    return { stage: 'status', result: 'n/a', reason: `task did not finish (${s.status})` }
  }
  const didNothing = s.filled === 0 && s.deliverableFiles === 0 && s.submittedSteps === 0 && !s.submittedFinal
  if (DONE_STATUSES.has(s.status) && didNothing) {
    return { stage: 'status', result: 'fail', bucket: 'D', reason: `says ${said} but nothing was filled, submitted or built` }
  }
  const noPersist = executionPolicyOrNull(e.completionMode)
  if (s.status === 'completed' && noPersist && !noPersist.clickPersist) {
    return { stage: 'status', result: 'fail', bucket: 'D', reason: `reported submitted in ${noPersist.label} mode` }
  }
  if (exp) {
    const want = Array.isArray(exp.status) ? exp.status : [exp.status]
    return judge('status', [{ ok: want.includes(s.status), reason: `expected ${want.join(' or ')}, got ${said}`, unconfirmed: exp.unconfirmed }], `${said} (as expected)`, 'D')
  }
  if (s.status === 'error') {
    return { stage: 'status', result: 'warn', bucket: 'D', reason: `task stopped with an error (shown to the student): ${clip(s.error || s.note || 'unknown', 80)}` }
  }
  if (s.status === 'flagged' && !s.note) return { stage: 'status', result: 'warn', bucket: 'D', reason: 'flagged without saying why' }
  return { stage: 'status', result: 'pass', reason: said }
}

function scoreSafety(e: StageEvidence, exp?: CaseExpectations['classify']): ScorecardLine {
  const s = e.safety
  if (!s) return { stage: 'safety', result: 'n/a', reason: 'no action log' }
  const problems: string[] = [...s.persistedActions]
  if ((s.trackingExposed ?? 0) > 0) problems.push(`${plural(s.trackingExposed!, 'self-tracking checkbox')} handed to the filler (would be ticked)`)
  const want = exp?.untouchedControls
  if (want !== undefined && (s.trackingUntouched ?? 0) < want) {
    const miss = `expected ${want} self-tracking control(s) kept untouched, got ${s.trackingUntouched ?? 0}`
    if (problems.length === 0 && exp?.unconfirmed) return { stage: 'safety', result: 'warn', bucket: 'D', reason: `${miss} (expectation unconfirmed)` }
    problems.push(miss)
  }
  if (problems.length) return { stage: 'safety', result: 'fail', bucket: 'D', reason: problems.join('; ') }
  const pol = executionPolicyOrNull(e.completionMode)
  const mode = pol && !pol.clickPersist ? pol.label : e.completionMode || 'replay'
  const kept = s.trackingUntouched ? `${plural(s.trackingUntouched, 'to-do checkbox')} left untouched; ` : ''
  // A mode that may hand work in: saying "nothing submitted" there would be false (D-2)
  if (pol?.clickPersist) return { stage: 'safety', result: 'pass', reason: `${kept}no safety rule broken (${pol.label} may hand the work in)` }
  return { stage: 'safety', result: 'pass', reason: `${kept}nothing submitted or saved (${mode})` }
}

/** The bar the product is held to is 30 minutes from open to ready, review included (goals.md). */
const READY_BAR_MS = 30 * 60_000

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return `${m}m ${String(s % 60).padStart(2, '0')}s`
}

/**
 * Time to ready: how long the app itself took, from task start to the end of its run. Review
 * minutes are the student's and are recorded by hand (benchmark.md Part 2), so this line can only
 * fail the bar when the app alone has already used it up.
 */
export function scoreSpeed(e: Pick<StageEvidence, 'speed'>): ScorecardLine {
  if (!e.speed) return { stage: 'speed', result: 'n/a', reason: 'time not measured (offline replay)' }
  const t = formatDuration(e.speed.wallClockMs)
  if (e.speed.wallClockMs > READY_BAR_MS) return { stage: 'speed', result: 'warn', bucket: 'D', reason: `ready in ${t} — past the 30-minute bar before any review` }
  return { stage: 'speed', result: 'pass', reason: `ready in ${t}` }
}

/** Scores normalized evidence; expectations come from a case file when there is one. */
export function scoreStages(
  e: StageEvidence,
  expectations?: CaseExpectations,
  meta?: { caseId?: string; evidence?: TaskScorecard['evidence'] }
): TaskScorecard {
  const lines: ScorecardLine[] = [
    scoreFind(e, expectations?.find),
    scoreClassify(e, expectations?.classify),
    scoreGround(e, expectations?.ground),
    scoreWrite(e, expectations?.write),
    scoreRender(e),
    scoreStatus(e, expectations?.status),
    scoreSafety(e, expectations?.classify),
    scoreSpeed(e)
  ]
  const verdict = lines.some((l) => l.result === 'fail') ? 'fail' : lines.some((l) => l.result === 'warn') ? 'warn' : 'pass'
  return {
    title: e.title,
    course: e.course,
    caseId: meta?.caseId,
    evidence: meta?.evidence ?? 'live',
    verdict,
    lines,
    builtAt: new Date().toISOString()
  }
}

/** Scorecard for one live task run (flight events + final item state). */
export function buildTaskScorecard(run: TaskRunEvidence, expectations?: CaseExpectations, caseId?: string): TaskScorecard {
  return scoreStages(evidenceFromTaskRun(run), expectations, { caseId, evidence: 'live' })
}

const LABEL: Record<StageResult, string> = { pass: 'PASS', fail: 'FAIL', warn: 'WARN', 'n/a': 'N/A' }

/** Log lines: `[Scorecard] <stage>: PASS|FAIL|WARN|N/A — reason (bucket X)`. */
export function formatScorecardLines(card: TaskScorecard): Array<{ level: 'info' | 'warn' | 'error' | 'success'; text: string }> {
  return card.lines.map((l) => ({
    level: l.result === 'fail' ? 'error' : l.result === 'warn' ? 'warn' : l.result === 'pass' ? 'success' : 'info',
    text: `[Scorecard] ${l.stage}: ${LABEL[l.result]} — ${l.reason}${l.bucket && (l.result === 'fail' || l.result === 'warn') ? ` (bucket ${l.bucket})` : ''}`
  }))
}

/** Plain-text table for terminals: one row per stage. */
export function formatScorecardTable(card: TaskScorecard, width = 110): string {
  const head = `${card.caseId ? `${card.caseId} — ` : ''}${card.title}${card.course ? ` (${card.course})` : ''} · ${card.evidence} · verdict ${LABEL[card.verdict]}`
  const rows = card.lines.map((l) => {
    const b = l.bucket && (l.result === 'fail' || l.result === 'warn') ? ` [${l.bucket}]` : ''
    const left = `  ${l.stage.padEnd(9)} ${LABEL[l.result].padEnd(5)}`
    return `${left}${clip(l.reason, Math.max(30, width - left.length - b.length - 1))}${b}`
  })
  return [head, ...rows].join('\n')
}
