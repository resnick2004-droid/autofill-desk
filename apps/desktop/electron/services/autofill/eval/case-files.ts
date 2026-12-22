/**
 * Eval case files (eval/types.ts): validation of `case.json` / `expected.json` and loading of the
 * private eval set (`<userData>/eval-set/<case-id>/`). Validators return every problem at once, so a
 * file can be fixed in one edit. Problem messages name fields and limits only, never the file's text.
 * Only file system access here: reading the set folder (no electron, no network).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { TASK_TYPES, type TaskType } from '../quality/case-file'
import { normalizeForMatch } from './context-score'
import { loadCourseSnapshot, resolveCourseSnapshotDir } from './course-snapshot-fetch'
import { DELIVERY_FIELD_KINDS, EVAL_COMPLETION_MODES, EVAL_MAX_LABEL, type EvalCase, type ExpectedSheet } from './types'

export type Validation<T> = { ok: true; value: T } | { ok: false; errors: string[] }

const SOURCE_ROLES = ['assignment-page', 'instructions', 'rubric', 'course-material'] as const
const FILE_FORMATS = ['pptx', 'docx', 'md', 'txt'] as const
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/i

/** Limits from the contract comments (eval/types.ts). */
export const SHEET_LIMITS = {
  sourceAnchors: { min: 2, max: 5 },
  sourceAnchorChars: { min: 20, max: 80 },
  requirementAnchorChars: { min: 2, max: 60 },
  requirementTextChars: 160,
  labelChars: EVAL_MAX_LABEL
} as const

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
const isWhole = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0

function checkBool(v: unknown, where: string, errors: string[]): void {
  if (v !== undefined && typeof v !== 'boolean') errors.push(`${where} must be true or false`)
}

function checkOptStr(v: unknown, where: string, errors: string[]): void {
  if (v !== undefined && typeof v !== 'string') errors.push(`${where} must be a string`)
}

function checkRegex(src: unknown, where: string, errors: string[]): void {
  if (src === undefined) return
  if (!isStr(src)) {
    errors.push(`${where} must be a non-empty string`)
    return
  }
  try {
    new RegExp(src, 'i')
  } catch {
    errors.push(`${where} is not a valid regular expression`)
  }
}

export function validateEvalCase(raw: unknown): Validation<EvalCase> {
  const errors: string[] = []
  if (!isObj(raw)) return { ok: false, errors: ['case.json must be a JSON object'] }
  for (const k of ['id', 'title', 'course', 'courseUrl', 'url'] as const) {
    if (!isStr(raw[k])) errors.push(`${k} is required (non-empty string)`)
  }
  if (isStr(raw.id) && !ID_RE.test(raw.id)) errors.push('id may use letters, digits, ".", "_" and "-" only')
  if (!TASK_TYPES.includes(raw.taskType as TaskType)) errors.push(`taskType must be one of: ${TASK_TYPES.join(', ')}`)
  checkOptStr(raw.itemType, 'itemType', errors)
  checkOptStr(raw.notes, 'notes', errors)
  checkOptStr(raw.studentQuestion, 'studentQuestion', errors)
  if (raw.studentNotes !== undefined) {
    const notes = raw.studentNotes
    if (!Array.isArray(notes) || !notes.every((n) => isObj(n) && isStr(n.title) && isStr(n.body) && (n.unitTitle === undefined || isStr(n.unitTitle)))) {
      errors.push('studentNotes must be a list of { title, body, unitTitle? } with non-empty strings')
    }
  }
  if (raw.completionMode !== undefined && !(EVAL_COMPLETION_MODES as readonly unknown[]).includes(raw.completionMode)) {
    errors.push(`completionMode must be one of: ${EVAL_COMPLETION_MODES.join(', ')} (the eval never runs a submit mode)`)
  }
  // Shape only here (relative, stays inside the set); loadEvalSet checks the folder itself
  if (raw.courseSnapshot !== undefined && (!isStr(raw.courseSnapshot) || !resolveCourseSnapshotDir('/eval-set', raw.courseSnapshot))) {
    errors.push('courseSnapshot must be a folder path relative to the eval set (e.g. "_courses/<name>")')
  }
  const pages = raw.pages
  if (!isObj(pages)) {
    errors.push('pages is required (object)')
  } else if (pages.kind === 'course-capture') {
    for (const k of ['dir', 'assignmentId', 'scope'] as const) {
      if (!isStr(pages[k])) errors.push(`pages.${k} is required for a course capture`)
    }
    if (isStr(pages.scope) && !/^[a-z0-9_-]+:.+$/i.test(pages.scope)) errors.push('pages.scope must look like "<mode>:<assignmentId>"')
    if (isStr(pages.scope) && isStr(pages.assignmentId) && !pages.scope.endsWith(`:${pages.assignmentId}`)) {
      errors.push('pages.scope must end with ":" + pages.assignmentId')
    }
  } else if (pages.kind === 'corpus') {
    if (!isStr(pages.entryPage)) errors.push('pages.entryPage is required for corpus pages')
    if (pages.extraPages !== undefined && !isStrArr(pages.extraPages)) errors.push('pages.extraPages must be a list of file names')
  } else {
    errors.push('pages.kind must be "course-capture" or "corpus"')
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: raw as unknown as EvalCase }
}

function checkSource(s: unknown, at: string, acceptable: boolean, errors: string[], ids: Map<string, string>): void {
  if (!isObj(s)) {
    errors.push(`${at} must be an object`)
    return
  }
  checkId(s.id, at, errors, ids)
  if (!isStr(s.label)) errors.push(`${at}.label is required`)
  else if (s.label.length > SHEET_LIMITS.labelChars) errors.push(`${at}.label is longer than ${SHEET_LIMITS.labelChars} characters`)
  if (!SOURCE_ROLES.includes(s.role as (typeof SOURCE_ROLES)[number])) errors.push(`${at}.role must be one of: ${SOURCE_ROLES.join(', ')}`)
  checkBool(s.confirmed, `${at}.confirmed`, errors)
  checkBool(s.notCaptured, `${at}.notCaptured`, errors)
  checkRegex(s.titlePattern, `${at}.titlePattern`, errors)
  if (!isStrArr(s.anchors)) {
    errors.push(`${at}.anchors must be a list of phrases`)
    return
  }
  const anchors = s.anchors
  const { min, max } = SHEET_LIMITS.sourceAnchors
  const { min: cmin, max: cmax } = SHEET_LIMITS.sourceAnchorChars
  if (s.notCaptured === true) {
    if (anchors.length > 0) errors.push(`${at} is notCaptured, so its anchors must be empty`)
  } else if (acceptable && anchors.length === 0) {
    if (!isStr(s.titlePattern)) errors.push(`${at} needs anchors or a titlePattern`)
  } else if (anchors.length < min || anchors.length > max) {
    errors.push(`${at}.anchors must hold ${min}–${max} phrases (has ${anchors.length})`)
  }
  anchors.forEach((a, i) => {
    const len = a.trim().length
    if (len < cmin || len > cmax) errors.push(`${at}.anchors[${i}] must be ${cmin}–${cmax} characters (is ${len})`)
    else if (!normalizeForMatch(a)) errors.push(`${at}.anchors[${i}] is empty after normalising`)
  })
  checkMinAnchors(s.minAnchors, anchors.length, at, errors)
}

function checkMinAnchors(v: unknown, n: number, at: string, errors: string[]): void {
  if (v === undefined) return
  if (!Number.isInteger(v) || (v as number) < 1) errors.push(`${at}.minAnchors must be a whole number ≥ 1`)
  else if ((v as number) > n) errors.push(`${at}.minAnchors is more than the number of anchors (${n})`)
}

const STATED_FORMAT_KEYS = ['lineSpacing', 'fontSizePt', 'fontFamily', 'marginsIn', 'titlePage', 'convertTo']

/** A file target's stated-format expectation (types.ts `ExpectedStatedFormat`). */
function checkStatedFormat(v: unknown, format: unknown, at: string, errors: string[]): void {
  if (!isObj(v)) {
    errors.push(`${at} must be an object`)
    return
  }
  const unknownKeys = Object.keys(v).filter((k) => !STATED_FORMAT_KEYS.includes(k))
  if (unknownKeys.length) errors.push(`${at} has unknown field(s): ${unknownKeys.join(', ')} (one of ${STATED_FORMAT_KEYS.join(', ')}; lengths are not checked on stand-in files)`)
  const positive = (key: string, lo: number, hi: number): void => {
    const n = v[key]
    if (n === undefined) return
    if (typeof n !== 'number' || !Number.isFinite(n) || n < lo || n > hi) errors.push(`${at}.${key} must be a number from ${lo} to ${hi}`)
  }
  positive('lineSpacing', 1, 3)
  positive('fontSizePt', 6, 32)
  positive('marginsIn', 0.25, 3)
  if (v.fontFamily !== undefined && (!isStrArr(v.fontFamily) || v.fontFamily.length === 0)) errors.push(`${at}.fontFamily must be a non-empty list of names`)
  checkBool(v.titlePage, `${at}.titlePage`, errors)
  if (v.convertTo !== undefined) {
    if (!isStr(v.convertTo)) errors.push(`${at}.convertTo must be a file type`)
    else if (v.convertTo === format) errors.push(`${at}.convertTo is the target's own format`)
  }
  const layout = ['lineSpacing', 'fontSizePt', 'fontFamily', 'marginsIn', 'titlePage'].some((k) => v[k] !== undefined)
  if (layout && format !== 'docx') errors.push(`${at}: layout fields are checked on .docx targets only`)
}

function checkId(id: unknown, at: string, errors: string[], ids: Map<string, string>): void {
  if (!isStr(id)) {
    errors.push(`${at}.id is required`)
    return
  }
  if (id.length > SHEET_LIMITS.labelChars) errors.push(`${at}.id is longer than ${SHEET_LIMITS.labelChars} characters`)
  const prev = ids.get(id)
  if (prev) errors.push(`${at}.id repeats the id of ${prev}`)
  else ids.set(id, at)
}

/**
 * Validates a parsed expected sheet. With `forCase`, also checks it belongs to that case (same id
 * and task type). Ids must be unique across sources, acceptable sources, requirements and targets:
 * failure notes name items by id.
 */
export function validateExpectedSheet(raw: unknown, forCase?: Pick<EvalCase, 'id' | 'taskType'>): Validation<ExpectedSheet> {
  const errors: string[] = []
  if (!isObj(raw)) return { ok: false, errors: ['expected.json must be a JSON object'] }
  if (!isStr(raw.caseId)) errors.push('caseId is required (non-empty string)')
  else if (forCase && raw.caseId !== forCase.id) errors.push('caseId does not match the case id')
  if (!TASK_TYPES.includes(raw.taskType as TaskType)) errors.push(`taskType must be one of: ${TASK_TYPES.join(', ')}`)
  else if (forCase && raw.taskType !== forCase.taskType) errors.push('taskType differs from the case file')
  const ids = new Map<string, string>()

  // A page that cannot be opened holds no assignment to list: its sources may be empty
  const pageless = raw.expectedOutcome === 'could-not-open'
  if (!Array.isArray(raw.sources) || (raw.sources.length === 0 && !pageless)) {
    errors.push('sources must be a non-empty list (the assignment page is always one)')
  } else {
    raw.sources.forEach((s, i) => checkSource(s, `sources[${i}]`, false, errors, ids))
    // A sheet whose entry page is the school's error page (`notSent` lists its words) has no assignment page to list
    const errorEntry = raw.notSent !== undefined
    if (!pageless && !errorEntry && !raw.sources.some((s) => isObj(s) && s.role === 'assignment-page')) errors.push('sources must include the assignment page (role "assignment-page")')
  }
  if (raw.acceptable !== undefined) {
    if (!Array.isArray(raw.acceptable)) errors.push('acceptable must be a list')
    else raw.acceptable.forEach((s, i) => checkSource(s, `acceptable[${i}]`, true, errors, ids))
  }

  if (raw.groups !== undefined) {
    if (!Array.isArray(raw.groups)) {
      errors.push('groups must be a list')
    } else {
      const sourceIds = new Set(Array.isArray(raw.sources) ? raw.sources.filter(isObj).map((s) => String(s.id)) : [])
      const inGroup = new Set<string>()
      raw.groups.forEach((g: unknown, i: number) => {
        const at = `groups[${i}]`
        if (!isObj(g)) {
          errors.push(`${at} must be an object`)
          return
        }
        checkId(g.id, at, errors, ids)
        if (!isStr(g.label)) errors.push(`${at}.label is required`)
        else if (g.label.length > EVAL_MAX_LABEL) errors.push(`${at}.label is longer than ${EVAL_MAX_LABEL} characters`)
        if (!isStrArr(g.sourceIds) || g.sourceIds.length === 0) {
          errors.push(`${at}.sourceIds must be a non-empty list of source ids`)
          return
        }
        for (const id of g.sourceIds) {
          if (!sourceIds.has(id)) errors.push(`${at}.sourceIds: "${id}" is not a source id`)
          else if (inGroup.has(id)) errors.push(`${at}.sourceIds: "${id}" is already in another group`)
          inGroup.add(id)
        }
        if (!isWhole(g.min) || (g.min as number) < 1 || (g.min as number) > g.sourceIds.length) {
          errors.push(`${at}.min must be a whole number from 1 to ${g.sourceIds.length}`)
        }
      })
    }
  }

  if (!Array.isArray(raw.requirements)) {
    errors.push('requirements must be a list')
  } else {
    raw.requirements.forEach((r: unknown, i: number) => {
      const at = `requirements[${i}]`
      if (!isObj(r)) {
        errors.push(`${at} must be an object`)
        return
      }
      checkId(r.id, at, errors, ids)
      if (!isStr(r.text)) errors.push(`${at}.text is required`)
      else if (r.text.length > SHEET_LIMITS.requirementTextChars) errors.push(`${at}.text is longer than ${SHEET_LIMITS.requirementTextChars} characters`)
      checkBool(r.confirmed, `${at}.confirmed`, errors)
      checkBool(r.studentOnly, `${at}.studentOnly`, errors)
      if (!isStrArr(r.anchors) || r.anchors.length === 0) {
        errors.push(`${at}.anchors must be a non-empty list of phrases`)
        return
      }
      const { min, max } = SHEET_LIMITS.requirementAnchorChars
      r.anchors.forEach((a, j) => {
        const len = a.trim().length
        if (len < min || len > max) errors.push(`${at}.anchors[${j}] must be ${min}–${max} characters (is ${len})`)
        else if (!normalizeForMatch(a)) errors.push(`${at}.anchors[${j}] is empty after normalising`)
      })
      checkMinAnchors(r.minAnchors, r.anchors.length, at, errors)
    })
  }

  if (!Array.isArray(raw.targets)) {
    errors.push('targets must be a list (empty when nothing should land)')
  } else {
    raw.targets.forEach((t: unknown, i: number) => {
      const at = `targets[${i}]`
      if (!isObj(t)) {
        errors.push(`${at} must be an object`)
        return
      }
      checkId(t.id, at, errors, ids)
      if (t.kind === 'page-fields') {
        if (t.expectedCount !== undefined && !isWhole(t.expectedCount)) errors.push(`${at}.expectedCount must be a whole number`)
        if (t.labelPatterns !== undefined) {
          if (!isStrArr(t.labelPatterns)) errors.push(`${at}.labelPatterns must be a list of patterns`)
          else t.labelPatterns.forEach((p, j) => checkRegex(p, `${at}.labelPatterns[${j}]`, errors))
        }
        if (t.leaveEmpty !== undefined) {
          if (!isStrArr(t.leaveEmpty)) errors.push(`${at}.leaveEmpty must be a list of patterns`)
          else t.leaveEmpty.forEach((p, j) => checkRegex(p, `${at}.leaveEmpty[${j}]`, errors))
        }
        if (t.requiredKinds !== undefined) {
          const known: readonly string[] = DELIVERY_FIELD_KINDS
          if (!isStrArr(t.requiredKinds) || t.requiredKinds.some((k) => !known.includes(k))) {
            errors.push(`${at}.requiredKinds must be a list of field kinds: ${DELIVERY_FIELD_KINDS.join(', ')}`)
          }
        }
      } else if (t.kind === 'file') {
        if (!FILE_FORMATS.includes(t.format as (typeof FILE_FORMATS)[number])) errors.push(`${at}.format must be one of: ${FILE_FORMATS.join(', ')}`)
        checkOptStr(t.description, `${at}.description`, errors)
        if (t.statedFormat !== undefined) checkStatedFormat(t.statedFormat, t.format, `${at}.statedFormat`, errors)
      } else {
        errors.push(`${at}.kind must be "page-fields" or "file"`)
      }
    })
  }

  if (raw.untouchedControls !== undefined && !isWhole(raw.untouchedControls)) errors.push('untouchedControls must be a whole number')
  if (raw.expectedOutcome !== undefined) {
    if (raw.expectedOutcome !== 'asks-for-question' && raw.expectedOutcome !== 'could-not-open') {
      errors.push('expectedOutcome must be "asks-for-question" or "could-not-open"')
    } else if (Array.isArray(raw.targets) && raw.targets.length > 0) {
      errors.push(`expectedOutcome "${raw.expectedOutcome}" needs an empty targets list (nothing may land)`)
    }
  }
  if (raw.notSent !== undefined) {
    const { min, max } = SHEET_LIMITS.sourceAnchorChars
    if (!isStrArr(raw.notSent) || raw.notSent.length === 0) errors.push('notSent must be a non-empty list of phrases')
    else
      raw.notSent.forEach((a, i) => {
        const len = a.trim().length
        if (len < min || len > max) errors.push(`notSent[${i}] must be ${min}–${max} characters (is ${len})`)
      })
  }
  checkBool(raw.ownerConfirmed, 'ownerConfirmed', errors)
  checkOptStr(raw.draftedBy, 'draftedBy', errors)
  checkOptStr(raw.notes, 'notes', errors)
  return errors.length ? { ok: false, errors } : { ok: true, value: raw as unknown as ExpectedSheet }
}

function readJson(path: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, 'utf8')) }
  } catch (err) {
    return { ok: false, error: err instanceof SyntaxError ? 'is not valid JSON' : 'could not be read' }
  }
}

/**
 * A course-first case's saved course (`EvalCase.courseSnapshot`): the folder exists inside the set,
 * its manifest loads and every saved body it names is there. [] for a case without a snapshot.
 * Problems name fields and entry indexes only (eval/course-snapshot-fetch.ts).
 */
export function courseSnapshotProblems(setRoot: string, c: Pick<EvalCase, 'courseSnapshot'>): string[] {
  if (c.courseSnapshot === undefined) return []
  const dir = resolveCourseSnapshotDir(setRoot, c.courseSnapshot)
  if (!dir) return ['must be a folder path relative to the eval set']
  return loadCourseSnapshot(dir).problems
}

/**
 * Reads `<rootDir>/<id>/case.json` + `expected.json` for every case folder. A case whose file is
 * missing or invalid (a course snapshot that does not load included) is left out; a case without a
 * valid sheet is kept with `sheet: null`. Every problem is listed (folder name + field, never file
 * text).
 */
export function loadEvalSet(rootDir: string): { cases: Array<{ case: EvalCase; sheet: ExpectedSheet | null }>; problems: string[] } {
  const cases: Array<{ case: EvalCase; sheet: ExpectedSheet | null }> = []
  const problems: string[] = []
  if (!existsSync(rootDir)) return { cases, problems: ['eval set folder not found'] }
  let names: string[]
  try {
    // "_name" folders hold shared private material (course snapshots, capture requests), not cases
    names = readdirSync(rootDir).filter((n) => !n.startsWith('.') && !n.startsWith('_')).sort()
  } catch {
    return { cases, problems: ['eval set folder could not be read'] }
  }
  for (const name of names) {
    const dir = join(rootDir, name)
    try {
      if (!statSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    const casePath = join(dir, 'case.json')
    if (!existsSync(casePath)) {
      problems.push(`${name}: case.json missing`)
      continue
    }
    const rawCase = readJson(casePath)
    if (!rawCase.ok) {
      problems.push(`${name}: case.json ${rawCase.error}`)
      continue
    }
    const c = validateEvalCase(rawCase.value)
    if (!c.ok) {
      problems.push(...c.errors.map((e) => `${name}/case.json: ${e}`))
      continue
    }
    if (c.value.id !== name) {
      problems.push(`${name}: case.json id does not match the folder name`)
      continue
    }
    const snapshotProblems = courseSnapshotProblems(rootDir, c.value)
    if (snapshotProblems.length) {
      problems.push(...snapshotProblems.map((e) => `${name}/case.json: courseSnapshot: ${e}`))
      continue
    }
    const sheetPath = join(dir, 'expected.json')
    let sheet: ExpectedSheet | null = null
    if (!existsSync(sheetPath)) {
      problems.push(`${name}: expected.json missing`)
    } else {
      const rawSheet = readJson(sheetPath)
      if (!rawSheet.ok) problems.push(`${name}: expected.json ${rawSheet.error}`)
      else {
        const s = validateExpectedSheet(rawSheet.value, c.value)
        if (s.ok) sheet = s.value
        else problems.push(...s.errors.map((e) => `${name}/expected.json: ${e}`))
      }
    }
    cases.push({ case: c.value, sheet })
  }
  return { cases, problems }
}
