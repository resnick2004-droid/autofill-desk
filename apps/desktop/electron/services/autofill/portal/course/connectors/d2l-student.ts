/**
 * What D2L Brightspace says about the signed-in student, read for the dev bench only
 * (bench/past-course-read.ts): the courses they are enrolled in, past ones included, and the words
 * a saved copy of a course must not keep (their own name and sign-in name, classmates' names, their
 * own grades). The product never calls this; the course reader itself is connectors/d2l.ts.
 *
 *   GET /d2l/api/versions/                                       → the `lp` and `le` API versions
 *   GET /d2l/api/lp/{v}/enrollments/myenrollments/?orgUnitTypeId=3 (+ `bookmark` pages) → courses
 *   GET /d2l/api/lp/{v}/users/whoami                             → the student's own names
 *   GET /d2l/api/le/{v}/{ou}/classlist/                          → people in the course and their role
 *   GET /d2l/api/le/{v}/{ou}/discussions/forums/{f}/topics/{t}/posts/ → post authors (those not on
 *                                                                  the class list, or all when it is closed)
 *   GET /d2l/api/le/{v}/{ou}/grades/values/myGradeValues/        → the student's own grade values
 *   GET /d2l/api/le/{v}/{ou}/grades/final/values/myGradeValue    → their final grade, when released
 *   GET /d2l/api/le/{v}/{ou}/dropbox/folders/                    → each assignment's own points possible
 *   and the pages `d2lDueLayoutPages` names, opened in a tab never shown and saved as they are.
 *
 * GET only, like every connector. Names and grades read here are held in memory by the caller and
 * never written anywhere.
 */
import type { CourseSourceContext } from '../course-source'
import { D2L_FALLBACK_LE_VERSION, d2lCourseFromUrl, parsePortalJson } from './d2l'

/** D2L's org unit type id of a course offering (its built-in type, the same on every Brightspace). */
export const D2L_COURSE_OFFERING_TYPE = 3
/** Pages of the enrollment list followed at most (100 courses a page). */
const MAX_ENROLLMENT_PAGES = 20
/** Discussion topics whose post authors are read at most. */
const MAX_TOPICS_FOR_AUTHORS = 200

/**
 * The course's own pages that lay out many due dates at once (the course home, the lists of
 * assignments, quizzes and discussions, the calendar, the table of contents): read as pages, never
 * clicked, so a saved copy shows how the portal lays out its dates.
 */
export function d2lDueLayoutPages(origin: string, ou: string): Array<{ id: string; title: string; url: string }> {
  return [
    { id: 'layout-home', title: 'Course home', url: `${origin}/d2l/home/${ou}` },
    { id: 'layout-assignments', title: 'Assignments list', url: `${origin}/d2l/lms/dropbox/user/folders_list.d2l?ou=${ou}&isprv=0` },
    { id: 'layout-quizzes', title: 'Quizzes list', url: `${origin}/d2l/lms/quizzing/user/quizzes_list.d2l?ou=${ou}` },
    { id: 'layout-discussions', title: 'Discussions list', url: `${origin}/d2l/le/${ou}/discussions/List` },
    { id: 'layout-calendar', title: 'Calendar', url: `${origin}/d2l/le/calendar/${ou}` },
    { id: 'layout-content', title: 'Table of contents', url: `${origin}/d2l/le/content/${ou}/Home` }
  ]
}

/** One course the student is enrolled in, as the enrollment list gives it. */
export interface EnrolledCourse {
  ou: string
  name: string
  code: string
  /** The course home (`/d2l/home/{ou}`) on the portal's own site. */
  courseUrl: string
  startsAt?: string
  endsAt?: string
  /** The course is switched on. */
  active: boolean
  /** The student may open it now. */
  canAccess: boolean
  /** The student's role in the course as the course names it. */
  role?: string
}

/**
 * Keys of D2L answers that hold one of the student's own grades or an instructor's remarks on
 * their work. A saved copy keeps the key with no value (bench/private-scrub.ts).
 */
export const D2L_GRADE_KEYS: ReadonlySet<string> = new Set([
  'PointsNumerator',
  'WeightedNumerator',
  'DisplayedGrade',
  'GradeValue',
  'Score',
  'Comments',
  'PrivateComments',
  'Feedback'
])

/** The private words of one course: whose names and which grade values a saved copy must not keep. */
export interface D2lPrivateWords {
  /** The student's own: first name, last name, sign-in name, student number, email. */
  self: { first: string; last: string; others: string[] }
  classmates: Array<{ first: string; last: string; others: string[] }>
  /** The student's own grade values: points scored with points possible, and the grade as shown. */
  grades: Array<{ points?: number; outOf?: number; shown?: string }>
  /** How classmates were found: the class list, discussion post authors not on it, or not at all. */
  classmatesFrom: 'class list' | 'class list and post authors' | 'post authors' | 'none'
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '')
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const iso = (v: unknown): string | undefined => {
  const t = typeof v === 'string' && v.trim() ? Date.parse(v) : NaN
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined
}

/** The newest version of one D2L product (`lp`, `le`) from `GET /d2l/api/versions/`. */
export function d2lProductVersion(versions: unknown, product: 'lp' | 'le'): string | null {
  if (!Array.isArray(versions)) return null
  const entry = versions.find((e) => isObj(e) && str(e.ProductCode).toLowerCase() === product)
  const v = isObj(entry) ? str(entry.LatestVersion) : ''
  return /^\d+\.\d+$/.test(v) ? v : null
}

/** The courses of one page of `myenrollments` (`{ PagingInfo, Items }`), course offerings only. */
export function d2lCoursesFromEnrollmentPage(page: unknown, origin: string): { courses: EnrolledCourse[]; bookmark: string | null } {
  if (!isObj(page) || !Array.isArray(page.Items)) return { courses: [], bookmark: null }
  const courses: EnrolledCourse[] = []
  for (const item of page.Items) {
    if (!isObj(item) || !isObj(item.OrgUnit)) continue
    const unit = item.OrgUnit
    const type = isObj(unit.Type) ? num(unit.Type.Id) : undefined
    const ou = str(unit.Id)
    if (!/^\d+$/.test(ou) || (type !== undefined && type !== D2L_COURSE_OFFERING_TYPE)) continue
    const access = isObj(item.Access) ? item.Access : {}
    const role = str(access.ClasslistRoleName)
    const startsAt = iso(access.StartDate)
    const endsAt = iso(access.EndDate)
    courses.push({
      ou,
      name: str(unit.Name) || str(unit.Code) || ou,
      code: str(unit.Code),
      courseUrl: `${origin}/d2l/home/${ou}`,
      ...(startsAt ? { startsAt } : {}),
      ...(endsAt ? { endsAt } : {}),
      active: access.IsActive === true,
      canAccess: access.CanAccess === true,
      ...(role ? { role } : {})
    })
  }
  const paging = isObj(page.PagingInfo) ? page.PagingInfo : {}
  const bookmark = paging.HasMoreItems === true ? str(paging.Bookmark) : ''
  return { courses, bookmark: bookmark || null }
}

async function getJson(url: string, ctx: CourseSourceContext): Promise<{ status: number; json: unknown }> {
  if (ctx.signal.aborted) throw new Error('aborted')
  try {
    const res = await ctx.fetch.get(url, ctx.signal)
    return { status: res.status, json: parsePortalJson(res) }
  } catch (e) {
    if (ctx.signal.aborted) throw e
    return { status: 0, json: undefined }
  }
}

async function versions(origin: string, ctx: CourseSourceContext): Promise<{ lp: string | null; le: string }> {
  const { json } = await getJson(`${origin}/d2l/api/versions/`, ctx)
  return { lp: d2lProductVersion(json, 'lp'), le: d2lProductVersion(json, 'le') ?? D2L_FALLBACK_LE_VERSION }
}

/** Every course offering the student is enrolled in, past and current. null when the list is not readable. */
export async function readD2lEnrolledCourses(origin: string, ctx: CourseSourceContext): Promise<EnrolledCourse[] | null> {
  const { lp } = await versions(origin, ctx)
  if (!lp) {
    ctx.onLog?.('warn', 'd2l: API versions not readable, so the enrollment list is not asked')
    return null
  }
  const out: EnrolledCourse[] = []
  let bookmark: string | null = ''
  for (let page = 0; bookmark !== null && page < MAX_ENROLLMENT_PAGES; page++) {
    const q = `orgUnitTypeId=${D2L_COURSE_OFFERING_TYPE}${bookmark ? `&bookmark=${encodeURIComponent(bookmark)}` : ''}`
    const { status, json } = await getJson(`${origin}/d2l/api/lp/${lp}/enrollments/myenrollments/?${q}`, ctx)
    if (json === undefined) {
      ctx.onLog?.('warn', `d2l: enrollment list not readable (status ${status})`)
      return page === 0 ? null : out
    }
    const got = d2lCoursesFromEnrollmentPage(json, origin)
    out.push(...got.courses.filter((c) => !out.some((o) => o.ou === c.ou)))
    bookmark = got.bookmark
  }
  return out
}

function personOf(v: Record<string, unknown>): { first: string; last: string; others: string[] } {
  const first = str(v.FirstName)
  const last = str(v.LastName)
  const display = str(v.DisplayName) || str(v.PostingUserDisplayName)
  const others = [display, str(v.UniqueName), str(v.Username), str(v.OrgDefinedId), str(v.Email)].filter((s) => s && s !== `${first} ${last}`)
  return { first, last, others }
}

/** The student's own name and sign-in name from `whoami`. null when it is not readable. */
export function d2lSelfFromWhoami(json: unknown): D2lPrivateWords['self'] | null {
  if (!isObj(json)) return null
  const self = personOf(json)
  return self.first || self.last || self.others.length ? self : null
}

/**
 * The student's score on each assignment's own scale. An assignment is scored out of its own points
 * and its grade item may count other points (a live course: an assignment out of 10, its grade item
 * out of 15). The assignment list shows the assignment's score ("10 / 10"), which no grade value
 * holds. D2L carries a score to its grade item in proportion, so it is worked back from there.
 */
export function d2lFolderGrades(folders: unknown, gradeValues: unknown): D2lPrivateWords['grades'] {
  if (!Array.isArray(folders) || !Array.isArray(gradeValues)) return []
  const byItem = new Map(gradeValues.filter(isObj).map((g) => [str(g.GradeObjectIdentifier), g]))
  const grades: D2lPrivateWords['grades'] = []
  for (const f of folders.filter(isObj)) {
    const outOf = num(isObj(f.Assessment) ? f.Assessment.ScoreDenominator : undefined)
    const value = str(f.GradeItemId) ? byItem.get(str(f.GradeItemId)) : undefined
    const points = num(value?.PointsNumerator)
    const itemOutOf = num(value?.PointsDenominator)
    if (!outOf || points === undefined || !itemOutOf || itemOutOf === outOf) continue
    // to two places: the grade item keeps the score already rounded, so working back leaves a remainder (7 of 9 kept as 11.67 of 15 gives 7.002)
    grades.push({ points: Math.round((points / itemOutOf) * outOf * 100) / 100, outOf })
  }
  return grades
}

/**
 * Classmates from the class list: everyone on it but the student, teachers too. A course names its
 * roles in its own words (a student may be listed as a Participant), so no role is trusted to mean
 * "not a student": a teacher's name withheld costs less than a classmate's name kept.
 */
export function d2lClassmatesFromClasslist(json: unknown, selfId: string): D2lPrivateWords['classmates'] | null {
  if (!Array.isArray(json)) return null
  return json
    .filter(isObj)
    .filter((p) => str(p.Identifier) !== selfId)
    .map(personOf)
    .filter((p) => p.first || p.last || p.others.length)
}

/** The student's own grade values from `myGradeValues`. */
export function d2lGradesFromValues(json: unknown): D2lPrivateWords['grades'] {
  if (!Array.isArray(json)) return []
  return json
    .filter(isObj)
    .map((g) => ({ points: num(g.PointsNumerator), outOf: num(g.PointsDenominator), shown: str(g.DisplayedGrade) || undefined }))
    .filter((g) => g.points !== undefined || g.shown)
}

/**
 * The private words of one course. The class list gives the other people in it; the authors of
 * discussion posts other than the student are added (a student who left the course, or every
 * classmate when the class list is closed to students).
 */
export async function readD2lPrivateWords(courseUrl: string, ctx: CourseSourceContext): Promise<D2lPrivateWords | null> {
  const where = d2lCourseFromUrl(courseUrl)
  if (!where) return null
  const { lp, le } = await versions(where.origin, ctx)
  const who = lp ? await getJson(`${where.origin}/d2l/api/lp/${lp}/users/whoami`, ctx) : { status: 0, json: undefined }
  const self = d2lSelfFromWhoami(who.json)
  if (!self) {
    ctx.onLog?.('warn', `d2l: the student's own name not readable (status ${who.status})`)
    return null
  }
  const selfId = isObj(who.json) ? str(who.json.Identifier) : ''
  const base = `${where.origin}/d2l/api/le/${le}/${where.ou}`
  const list = await getJson(`${base}/classlist/`, ctx)
  // whoami has no email or student number; the student's own class list entry does
  const mine = Array.isArray(list.json) && selfId ? list.json.filter(isObj).find((p) => str(p.Identifier) === selfId) : undefined
  for (const o of mine ? personOf(mine).others : []) if (!self.others.includes(o)) self.others.push(o)
  const listed = d2lClassmatesFromClasslist(list.json, selfId)
  // post authors too: a student who has left the course is off the class list, not off the posts
  const authors = await postAuthors(base, selfId, ctx)
  const known = new Set((listed ?? []).flatMap((p) => [`${p.first} ${p.last}`, ...p.others]))
  const unlisted = (authors ?? []).filter((a) => !known.has(a.others[0] ?? ''))
  const classmates = [...(listed ?? []), ...unlisted]
  const classmatesFrom: D2lPrivateWords['classmatesFrom'] = listed ? (unlisted.length ? 'class list and post authors' : 'class list') : authors ? 'post authors' : 'none'
  const values = (await getJson(`${base}/grades/values/myGradeValues/`, ctx)).json
  const grades = d2lGradesFromValues(values)
  grades.push(...d2lFolderGrades((await getJson(`${base}/dropbox/folders/`, ctx)).json, values))
  // the course's final grade is not among the grade items: its own value, when released
  const final = (await getJson(`${base}/grades/final/values/myGradeValue`, ctx)).json
  grades.push(...d2lGradesFromValues(isObj(final) ? [final] : []))
  return { self, classmates, grades, classmatesFrom }
}

async function postAuthors(base: string, selfId: string, ctx: CourseSourceContext): Promise<D2lPrivateWords['classmates'] | null> {
  const forums = (await getJson(`${base}/discussions/forums/`, ctx)).json
  if (!Array.isArray(forums)) return null
  const authors = new Map<string, { first: string; last: string; others: string[] }>()
  let topicsRead = 0
  for (const f of forums.filter(isObj)) {
    const topics = (await getJson(`${base}/discussions/forums/${str(f.ForumId)}/topics/`, ctx)).json
    for (const t of Array.isArray(topics) ? topics.filter(isObj) : []) {
      if (topicsRead++ >= MAX_TOPICS_FOR_AUTHORS) return [...authors.values()]
      const posts = (await getJson(`${base}/discussions/forums/${str(f.ForumId)}/topics/${str(t.TopicId)}/posts/`, ctx)).json
      for (const p of Array.isArray(posts) ? posts.filter(isObj) : []) {
        const id = str(p.PostingUserId)
        const name = str(p.PostingUserDisplayName)
        if (!name || id === selfId || authors.has(name)) continue
        const parts = name.split(/\s+/)
        authors.set(name, { first: parts[0] ?? '', last: parts.length > 1 ? (parts[parts.length - 1] as string) : '', others: [name] })
      }
    }
  }
  return [...authors.values()]
}
