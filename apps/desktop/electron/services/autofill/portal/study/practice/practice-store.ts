/**
 * Practice on disk, one file per course: `<baseDir>/study/practice/<course key>.json` holds each unit's
 * written questions (and what became of the model's attempt), every FSRS card, the answer log, and which
 * graded results already moved mastery. A damaged file reads as empty. No `electron` import.
 */
import { join } from 'path'
import { readJsonFile, writeJsonAtomic } from '../../../storage/json-file'
import { courseKeyOf } from '../study-courses'
import type { StoredCard, StudyRating } from './fsrs-schedule'
import type { PracticeFormat, UnitPractice } from './practice-types'

export interface AnswerLog {
  at: number
  itemId: string
  conceptId: string
  format: PracticeFormat
  correct: boolean
  rating: StudyRating
}

export interface CoursePractice {
  version: 1
  units: Record<string, UnitPractice>
  cards: Record<string, StoredCard>
  log: AnswerLog[]
  /** `<result key>|<earned>/<possible>` of each graded result already counted. */
  applied: string[]
}

export const LOG_KEEP = 3000

const empty = (): CoursePractice => ({ version: 1, units: {}, cards: {}, log: [], applied: [] })

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export class PracticeStore {
  constructor(private readonly baseDir: string) {}

  filePath(course: string): string {
    return join(this.baseDir, 'study', 'practice', `${courseKeyOf(course) || 'course'}.json`)
  }

  load(course: string): CoursePractice {
    const raw = readJsonFile(this.filePath(course))
    if (!isObj(raw) || raw.version !== 1 || !isObj(raw.units) || !isObj(raw.cards) || !Array.isArray(raw.log) || !Array.isArray(raw.applied)) return empty()
    return raw as unknown as CoursePractice
  }

  save(course: string, data: CoursePractice): boolean {
    return writeJsonAtomic(this.filePath(course), { ...data, log: data.log.slice(-LOG_KEEP) })
  }
}
