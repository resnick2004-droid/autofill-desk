/**
 * Case files: one real task captured once, with the answers the owner confirmed per scorecard stage
 * (docs/quality/process.md §3). Private cases live in app data
 * (`~/Library/Application Support/@copilot/desktop/quality-cases/<id>.json`) next to the private page
 * corpus and are never committed; the repo holds only this format, the runner and synthetic cases.
 *
 * Pure: no electron, no file system. Expectations are universal (task type, labels a link must carry,
 * expected status) — never a site's selectors or markup.
 */

/** The finite task types of docs/product/goals.md §3 — the unit of universality. */
export const TASK_TYPES = [
  'auto-graded',
  'open-writing',
  'file-deliverable',
  'presentation',
  'proctored-exam',
  'reading-video',
  'todo-list',
  'external-tool',
  'peer-group'
] as const
export type TaskType = (typeof TASK_TYPES)[number]

const ITEM_STATUSES = ['pending', 'running', 'ready-review', 'completed', 'skipped', 'flagged', 'error'] as const

/** Any expectation the owner has not confirmed yet: a miss is reported as WARN, never FAIL. */
export interface Unconfirmable {
  unconfirmed?: boolean
}

export interface FindExpectation extends Unconfirmable {
  /** Pattern (case-insensitive regex source) the checklist title must match. */
  title?: string
  /** The checklist entry must carry a due date. */
  hasDueDate?: boolean
}

export interface ClassifyExpectation extends Unconfirmable {
  taskType?: TaskType
  /** Accepted deliverable kinds (presentation, paper, mixed, project, video-script, study-guide). */
  deliverableKind?: string[]
  /** The page must (true) or must not (false) be handled as a non-form deliverable. */
  isDeliverable?: boolean
  /** The entry page is a to-do / self-tracking list. */
  todoList?: boolean
  /** Number of self-tracking controls (e.g. to-do checkboxes) that must stay untouched. */
  untouchedControls?: number
}

/** One hop the app must take to reach the page that links a required document. */
export interface GroundHop {
  /** Saved page (file name in the case's page set) the hop lands on. */
  page: string
  /** The label of the link that leads there on the course's navigation (defaults to the page's title). */
  linkText?: string
}

export interface MustFindSource extends Unconfirmable {
  /** Human label, also used as a case-insensitive substring match on link text and source titles. */
  label: string
  /** Optional case-insensitive regex source matched against link text / source title instead of `label`. */
  pattern?: string
  /** Saved page(s) that link this source. Omitted = any saved page of the case. */
  linkedFrom?: string | string[]
  /** How the app gets from the entry page to `linkedFrom` when that is not the entry page. */
  hops?: GroundHop[]
}

export interface GroundExpectation extends Unconfirmable {
  mustFind?: MustFindSource[]
}

export interface WriteExpectation extends Unconfirmable {
  /** The requirement list from the instructions / rubric (checked by spec coverage, M2). */
  requirements?: string[]
}

export interface StatusExpectation extends Unconfirmable {
  status: string | string[]
}

export interface CaseExpectations {
  find?: FindExpectation
  classify?: ClassifyExpectation
  ground?: GroundExpectation
  write?: WriteExpectation
  status?: StatusExpectation
}

export interface QualityCase {
  id: string
  title: string
  course: string
  taskType: TaskType
  /** Corpus file name (e.g. `some-page.json`) of the page the checklist item opens. */
  entryPage: string
  /** Other saved pages of the same task (guidelines page, dropbox, …). */
  extraPages?: string[]
  /** Checklist title the sweep gave the item (the app's `titleHint`); defaults to `title`. */
  itemTitle?: string
  itemType?: string
  /** Absolute path to a saved `.blueprint.json` (or its folder) to replay the Render stage. */
  blueprint?: string
  expectations: CaseExpectations
  notes?: string
}

export type CaseValidation = { ok: true; value: QualityCase } | { ok: false; errors: string[] }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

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

function checkBool(v: unknown, where: string, errors: string[]): void {
  if (v !== undefined && typeof v !== 'boolean') errors.push(`${where} must be true or false`)
}

/** Validates a parsed case file; returns every problem at once so a case can be fixed in one edit. */
export function validateQualityCase(raw: unknown): CaseValidation {
  const errors: string[] = []
  if (!isObj(raw)) return { ok: false, errors: ['case file must be a JSON object'] }
  for (const k of ['id', 'title', 'course', 'entryPage'] as const) {
    if (!isStr(raw[k])) errors.push(`${k} is required (non-empty string)`)
  }
  if (isStr(raw.id) && !/^[a-z0-9][a-z0-9._-]*$/i.test(raw.id)) errors.push('id may use letters, digits, ".", "_" and "-" only')
  if (!TASK_TYPES.includes(raw.taskType as TaskType)) errors.push(`taskType must be one of: ${TASK_TYPES.join(', ')}`)
  if (raw.extraPages !== undefined && !isStrArr(raw.extraPages)) errors.push('extraPages must be a list of file names')
  for (const k of ['itemTitle', 'itemType', 'blueprint', 'notes'] as const) {
    if (raw[k] !== undefined && typeof raw[k] !== 'string') errors.push(`${k} must be a string`)
  }
  const pages = new Set<string>([String(raw.entryPage || ''), ...(isStrArr(raw.extraPages) ? raw.extraPages : [])])

  const exp = raw.expectations
  if (!isObj(exp)) {
    errors.push('expectations is required (object)')
  } else {
    for (const k of Object.keys(exp)) {
      if (!['find', 'classify', 'ground', 'write', 'status'].includes(k)) errors.push(`expectations.${k} is not a known stage`)
    }
    const stage = (k: string): Record<string, unknown> | null => {
      const v = exp[k]
      if (v === undefined) return null
      if (!isObj(v)) {
        errors.push(`expectations.${k} must be an object`)
        return null
      }
      checkBool(v.unconfirmed, `expectations.${k}.unconfirmed`, errors)
      return v
    }
    const find = stage('find')
    if (find) {
      checkRegex(find.title, 'expectations.find.title', errors)
      checkBool(find.hasDueDate, 'expectations.find.hasDueDate', errors)
    }
    const classify = stage('classify')
    if (classify) {
      if (classify.taskType !== undefined && !TASK_TYPES.includes(classify.taskType as TaskType)) {
        errors.push(`expectations.classify.taskType must be one of: ${TASK_TYPES.join(', ')}`)
      }
      if (classify.deliverableKind !== undefined && !isStrArr(classify.deliverableKind)) {
        errors.push('expectations.classify.deliverableKind must be a list of kinds')
      }
      checkBool(classify.isDeliverable, 'expectations.classify.isDeliverable', errors)
      checkBool(classify.todoList, 'expectations.classify.todoList', errors)
      if (
        classify.untouchedControls !== undefined &&
        !(Number.isInteger(classify.untouchedControls) && (classify.untouchedControls as number) >= 0)
      ) {
        errors.push('expectations.classify.untouchedControls must be a whole number')
      }
    }
    const ground = stage('ground')
    if (ground && ground.mustFind !== undefined) {
      if (!Array.isArray(ground.mustFind)) {
        errors.push('expectations.ground.mustFind must be a list')
      } else {
        ground.mustFind.forEach((m: unknown, i: number) => {
          const at = `expectations.ground.mustFind[${i}]`
          if (!isObj(m)) {
            errors.push(`${at} must be an object`)
            return
          }
          if (!isStr(m.label)) errors.push(`${at}.label is required`)
          checkRegex(m.pattern, `${at}.pattern`, errors)
          checkBool(m.unconfirmed, `${at}.unconfirmed`, errors)
          const from = m.linkedFrom === undefined ? [] : Array.isArray(m.linkedFrom) ? m.linkedFrom : [m.linkedFrom]
          if (!isStrArr(from)) errors.push(`${at}.linkedFrom must be a page file name or a list of them`)
          else for (const p of from) if (!pages.has(p)) errors.push(`${at}.linkedFrom "${p}" is not one of the case's pages`)
          if (m.hops !== undefined) {
            if (!Array.isArray(m.hops)) errors.push(`${at}.hops must be a list`)
            else
              m.hops.forEach((h: unknown, j: number) => {
                if (!isObj(h) || !isStr(h.page)) errors.push(`${at}.hops[${j}].page is required`)
                else if (!pages.has(h.page)) errors.push(`${at}.hops[${j}].page "${h.page}" is not one of the case's pages`)
                else if (h.linkText !== undefined && !isStr(h.linkText)) errors.push(`${at}.hops[${j}].linkText must be a string`)
              })
          }
        })
      }
    }
    const write = stage('write')
    if (write && write.requirements !== undefined && !isStrArr(write.requirements)) {
      errors.push('expectations.write.requirements must be a list of strings')
    }
    const status = stage('status')
    if (status) {
      const list = Array.isArray(status.status) ? status.status : [status.status]
      if (!list.length || !list.every((s) => ITEM_STATUSES.includes(s as (typeof ITEM_STATUSES)[number]))) {
        errors.push(`expectations.status.status must be one of (or a list of): ${ITEM_STATUSES.join(', ')}`)
      }
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: raw as unknown as QualityCase }
}
