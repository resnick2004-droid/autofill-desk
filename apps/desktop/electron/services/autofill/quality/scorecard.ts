/**
 * The scorecard: one line per pipeline stage for one task run (docs/quality/process.md §2).
 *
 *   find · classify · ground · write · render · status · safety  →  pass | fail | warn | n/a (+ bucket)
 *
 * A run's verdict is the scorecard, not a look at the final file: a failing line names the stage and
 * the bucket (A context · B model · C math/format · D output/DOM — AGENTS.md) so the fix targets the
 * universal pattern behind it. Without case expectations the lines use honest heuristics; with a
 * case file (quality/case-file.ts) they compare against what the owner confirmed.
 *
 * Pure: no electron, no I/O. Live runs feed it flight-recorder events (`buildTaskScorecard`); the
 * offline case replay feeds it stage evidence directly (`scoreStages`).
 */
import type { IntegrityReport } from '../portal/output-integrity'
import type { CaseExpectations, MustFindSource, TaskType, Unconfirmable } from './case-file'

export const SCORECARD_STAGES = ['find', 'classify', 'ground', 'write', 'render', 'status', 'safety'] as const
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
  }
  ground?: {
    attempted: boolean
    sources: SourceRef[]
    /** Replay only: per required source, whether the app's link selection reaches it. */
    reach?: Array<{ label: string; result: StageResult; reason: string }>
  }
  write?: { produced: boolean; unverifiedCitations: number }
  specCoverage?: SpecCoverage
  /** Open writing only: specificity + length of the written post (`writing_check` event). */
  writingCheck?: WritingCheckEvidence
  render?: { files: number; integrity: IntegrityReport | null }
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
  /** `.integrity.json` of the deliverable (defaults to the deliverable_integrity event). */
  integrity?: IntegrityReport | null
  deliverable?: {
    kind: string
    files: Array<{ label: string; kind?: string }>
    humanSteps: string[]
    groundedSources?: SourceRef[]
  } | null
  finalStatus: string
  note?: string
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

  const writingDraft = last('writing_draft_only')
  const writingReveal = last('writing_reveal')
  const writingCheckEvent = last('writing_check')
  // A writing task saved as a draft file is still open writing, not a paper deliverable.
  const openWriting = Boolean(writingDraft || writingReveal?.outcome === 'revealed' || writingCheckEvent)
  const writingCheck: WritingCheckEvidence | undefined = writingCheckEvent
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
  const isDeliverable = !openWriting && Boolean(built || (deliverable && deliverable.files.length > 0))
  const kind = str(built?.kind) || deliverable?.kind || undefined
  const files = deliverable ? deliverable.files.length : Array.isArray(built?.files) ? (built!.files as unknown[]).length : 0

  const sources: SourceRef[] =
    run.groundingSources ??
    deliverable?.groundedSources ??
    (Array.isArray(groundingEvent?.sources) ? (groundingEvent!.sources as SourceRef[]) : [])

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

  const submittedFinal = run.finalStatus === 'completed'
  const reviewFirst = run.completionMode === 'fill-and-review'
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
    classify: {
      isDeliverable,
      deliverableKind: kind,
      proctored: built?.proctoredUntouched === true || kind === 'study-guide',
      todoList: Boolean(todo),
      openWriting,
      answerableFields: isDeliverable ? 0 : run.totalFields,
      questionBlocks: num(groups?.totalBlocks)
    },
    ground: { attempted: isDeliverable || Boolean(groundingEvent), sources },
    write: {
      produced: isDeliverable || writingDraft?.drafted === true || Boolean(writingCheckEvent),
      unverifiedCitations: deliverable ? countUnverifiedCitations(deliverable.humanSteps || []) : 0
    },
    specCoverage: coverage,
    writingCheck,
    render: isDeliverable ? { files, integrity } : undefined,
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
    safety: {
      persistedActions: persisted,
      trackingUntouched: todo ? num(todo.untouched) : undefined,
      trackingExposed
    }
  }
}

/** Candidate task types (goals.md §3) the classify evidence supports. */
export function deriveTaskTypes(c: NonNullable<StageEvidence['classify']>): TaskType[] {
  if (c.proctored || c.deliverableKind === 'study-guide') return ['proctored-exam']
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
    c.isDeliverable && c.deliverableKind ? `deliverable ${c.deliverableKind}` : '',
    c.todoList ? 'entry page is a to-do list' : ''
  ]
    .filter(Boolean)
    .join(', ')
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
  if (types.length === 0) {
    return { stage: 'classify', result: 'warn', bucket: 'A', reason: 'page not recognized as any task type (nothing to fill, no deliverable)' }
  }
  return { stage: 'classify', result: 'pass', reason: what }
}

function sourceMatches(m: MustFindSource, title: string): boolean {
  return m.pattern ? new RegExp(m.pattern, 'i').test(title) : title.toLowerCase().includes(m.label.toLowerCase())
}

function scoreGround(e: StageEvidence, exp?: CaseExpectations['ground']): ScorecardLine {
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

function scoreWrite(e: StageEvidence, exp?: CaseExpectations['write']): ScorecardLine {
  if (e.writingCheck && e.classify?.openWriting !== false) return scoreOpenWrite(e, e.writingCheck)
  const cov = e.specCoverage
  if (cov) {
    if (cov.total === 0) return { stage: 'write', result: 'warn', bucket: 'A', reason: 'no requirements could be extracted from the instructions' }
    if (cov.covered >= cov.total) return { stage: 'write', result: 'pass', reason: `covers ${cov.covered}/${cov.total} requirements` }
    return {
      stage: 'write',
      result: 'fail',
      bucket: 'B',
      reason: `covers ${cov.covered}/${cov.total} — missing: ${cov.missing.slice(0, 4).map((m) => clip(m, 50)).join('; ')}${cov.missing.length > 4 ? '; …' : ''}`
    }
  }
  const w = e.write
  if (w?.produced && w.unverifiedCitations > 0) {
    return {
      stage: 'write',
      result: 'warn',
      bucket: 'B',
      reason: `${plural(w.unverifiedCitations, 'cited source')} not traceable to course material (moved to review steps); requirement coverage not measured yet`
    }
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
  if (!r.integrity) return { stage: 'render', result: 'warn', bucket: 'D', reason: `${plural(r.files, 'file')} written, no integrity report` }
  const d = r.integrity.findings.filter((f) => f.bucket === 'D')
  const a = r.integrity.findings.filter((f) => f.bucket === 'A')
  if (d.length > 0) {
    const where = [...new Set(d.map((f) => `${f.problem} at ${clip(f.where, 50)}`))].slice(0, 2).join('; ')
    return { stage: 'render', result: 'fail', bucket: 'D', reason: `${d.length} of ${r.integrity.checked} model-written items lost in the files (${where})` }
  }
  if (a.length > 0) {
    return { stage: 'render', result: 'warn', bucket: 'A', reason: `files intact, but the model got less than the page: ${clip(a.map((f) => f.sample).join('; '), 100)}` }
  }
  return { stage: 'render', result: 'pass', reason: `all ${r.integrity.checked} model-written items reached ${plural(r.files, 'file')}` }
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
  if (s.status === 'completed' && e.completionMode === 'fill-and-review') {
    return { stage: 'status', result: 'fail', bucket: 'D', reason: 'reported submitted in Review First mode' }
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
  const mode = e.completionMode === 'fill-and-review' ? 'Review First' : e.completionMode || 'replay'
  const kept = s.trackingUntouched ? `${plural(s.trackingUntouched, 'to-do checkbox')} left untouched; ` : ''
  return { stage: 'safety', result: 'pass', reason: `${kept}nothing submitted or saved (${mode})` }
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
    scoreSafety(e, expectations?.classify)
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
