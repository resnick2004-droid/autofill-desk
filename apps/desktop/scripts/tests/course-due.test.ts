/**
 * The checklist from course data (portal/course/course-due-list.ts, portal/mission/course-due.ts,
 * the D2L connector's `listDue`, mission-dedup.ts merge rules). An invented host and course served
 * from an in-memory map: zero network, no model (the annotation call is a fake).
 *
 * Checks: the generic list from a tree; the D2L per-student refinement (done, exempt, closed,
 * unknown, pagination, topic-id join, 403 and odd shapes → no information, GET-only request set);
 * the selection window; self-tracking lists never listed and scouted ones dropped; the merge of a
 * scouted and a course-data item; annotation that tries to drop, rename or re-date is ignored;
 * a failed load is retried once and becomes an alert, never "nothing due".
 */
import assert from 'node:assert/strict'
import type { PortalMissionItem, PortalMissionPlan } from '@copilot/shared'
import { d2lCourseSource, applyD2lScheduledItems, applyD2lGradeValues, d2lHandedIn } from '../../electron/services/autofill/portal/course/connectors/d2l'
import { courseDueState, dueItemsFromTree, listCourseDue } from '../../electron/services/autofill/portal/course/course-due-list'
import type {
  CourseDueItem,
  CourseSource,
  CourseSourceContext,
  CourseTree,
  PortalFetch,
  PortalFetchResult
} from '../../electron/services/autofill/portal/course/course-source'
import {
  annotateCourseDueItems,
  reuseJudgements,
  applyCourseDueAnnotations,
  buildAnnotationPrompt,
  courseDuePlan,
  courseDueToMissionItem,
  checklistAddressesOf,
  dropSelfTrackingItems,
  dropSettledItems,
  isListedOnChecklist,
  loadWithOneRetry,
  localDueAt,
  OVERDUE_GRACE_MS,
  readClassDue,
  stopLoadFailed,
  uncheckedClassAlert,
  UNCHECKED_ITEM_TYPE
} from '../../electron/services/autofill/portal/mission/course-due'
import { deduplicatePortalItems, mergeMissionPlans } from '../../electron/services/autofill/portal/mission/mission-dedup'
import type { PortalScoutSnapshot } from '../../electron/services/autofill/portal/types'
import type { TestSuite } from './suites'

const ORIGIN = 'https://lms.example.edu'
const OU = '4242'
const V = '1.82'
const API = `${ORIGIN}/d2l/api/le/${V}/${OU}`
const COURSE = { name: 'Invented Studies 101', courseUrl: `${ORIGIN}/d2l/home/${OU}` }
const DAY = 24 * 60 * 60 * 1000

type Answer = { status: number; body: unknown; mime?: string }

function fakeFetch(routes: Record<string, Answer>): PortalFetch & { requested: string[] } {
  const requested: string[] = []
  return {
    requested,
    get: async (url: string): Promise<PortalFetchResult> => {
      requested.push(url)
      const a = routes[url]
      if (!a) return { ok: false, status: 404, mime: 'text/html', bytes: Buffer.from('<html>Not found</html>') }
      const isText = typeof a.body === 'string'
      const bytes = Buffer.from(isText ? (a.body as string) : JSON.stringify(a.body))
      return { ok: a.status >= 200 && a.status < 300, status: a.status, mime: a.mime ?? (isText ? 'text/html' : 'application/json'), bytes, finalUrl: url }
    }
  }
}

function ctxFor(fetch: PortalFetch, logs: string[] = []): CourseSourceContext {
  return {
    fetch,
    readDocument: async () => {
      throw new Error('no document is read for a due list')
    },
    signal: new AbortController().signal,
    onLog: (level, msg) => logs.push(`${level} ${msg}`)
  }
}

const iso = (offsetMs: number): string => new Date(Date.now() + offsetMs).toISOString()
const ql = (type: string, topic: number): string => `/d2l/common/dialogs/quickLink/quickLink.d2l?ou=${OU}&type=${type}&rcode=R-${topic}&srcou=${OU}`
const folderUrl = (id: number): string => `${ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=${id}&ou=${OU}`
const viewUrl = (topic: number): string => `${ORIGIN}/d2l/le/content/${OU}/viewContent/${topic}/View`

function toc(): unknown {
  const t = (TopicId: number, Title: string, type: string, ToolItemId: number, SortOrder: number): unknown => ({
    TopicId,
    TypeIdentifier: 'Link',
    Title,
    Url: ql(type, TopicId),
    ToolItemId,
    SortOrder,
    IsHidden: false,
    Description: { Text: '', Html: '' }
  })
  return {
    Modules: [
      {
        ModuleId: 10,
        Title: 'Week 1',
        SortOrder: 0,
        IsHidden: false,
        Description: { Text: '', Html: '' },
        Modules: [],
        Topics: [
          t(102, 'Essay 1', 'dropbox', 501, 0),
          t(110, 'Week 1 Discussion', 'discuss', 701, 1),
          t(111, 'Week 1 Quiz', 'quiz', 801, 2),
          t(113, 'Week 1 To-Do', 'checklist', 66, 3),
          t(115, 'Lab Report', 'dropbox', 504, 4)
        ]
      }
    ]
  }
}

function routes(myItems: Record<string, Answer>): Record<string, Answer> {
  const folder = (Id: number, Name: string, due: string | null, IsHidden = false): unknown => ({ Id, Name, DueDate: due, IsHidden, Attachments: [], LinkAttachments: [] })
  return {
    [`${ORIGIN}/d2l/api/versions/`]: { status: 200, body: [{ ProductCode: 'le', LatestVersion: V }] },
    [`${API}/content/toc`]: { status: 200, body: toc() },
    [`${API}/dropbox/folders/`]: {
      status: 200,
      body: [
        folder(501, 'Essay 1', iso(2 * DAY)),
        folder(502, 'Reflection', iso(3 * DAY)),
        folder(503, 'Draft (hidden)', iso(3 * DAY), true),
        folder(504, 'Lab Report', iso(1 * DAY)),
        folder(505, 'Late Essay', iso(-3 * DAY)),
        folder(506, 'Old Essay', iso(-20 * DAY)),
        folder(507, 'Closed Late', iso(-2 * DAY)),
        folder(508, 'Undated Folder', null)
      ]
    },
    [`${API}/discussions/forums/`]: { status: 200, body: [{ ForumId: 61, Name: 'Discussions', IsHidden: false }] },
    [`${API}/discussions/forums/61/topics/`]: {
      status: 200,
      body: [
        { TopicId: 701, ForumId: 61, Name: 'Week 1 Discussion', DueDate: iso(4 * DAY), IsHidden: false },
        { TopicId: 702, ForumId: 61, Name: 'Week 2 Discussion', DueDate: iso(5 * DAY), IsHidden: false }
      ]
    },
    [`${API}/quizzes/`]: {
      status: 200,
      body: {
        Objects: [
          { QuizId: 801, Name: 'Week 1 Quiz', IsActive: true, DueDate: iso(6 * DAY) },
          { QuizId: 802, Name: 'Week 2 Quiz', IsActive: true, DueDate: iso(6 * DAY) }
        ],
        Next: null
      }
    },
    ...myItems
  }
}

const MY_ITEMS = `${API}/content/myItems/`
const MY_ITEMS_2 = `${API}/content/myItems/?bookmark=2`

function fullMyItems(): Record<string, Answer> {
  return {
    [MY_ITEMS]: {
      status: 200,
      body: {
        Objects: [
          // address carries more parameters than the tree's: same item
          { ItemId: 501, ItemName: 'Essay 1', ItemUrl: `/d2l/lms/dropbox/user/folder_submit_files.d2l?db=501&grpid=0&isprv=0&bp=0&ou=${OU}`, DateCompleted: null, EndDate: null, IsExempt: false, ItemType: 1, ActivityType: 3 },
          // an address of no shape the tree knows: joined by the content topic id it was linked from
          { ItemId: 115, ItemName: 'Lab Report', ItemUrl: '/d2l/le/somewhere/else?x=1', DateCompleted: null, EndDate: iso(10 * DAY), IsExempt: false },
          { ItemId: 702, ItemName: 'Week 2 Discussion', ItemUrl: `/d2l/le/${OU}/discussions/topics/702/View`, DateCompleted: null, IsExempt: true },
          // the undated folder gets its date from the per-student list
          { ItemId: 508, ItemUrl: `/d2l/lms/dropbox/user/folder_submit_files.d2l?db=508&ou=${OU}`, DueDate: iso(8 * DAY), DateCompleted: null }
        ],
        Next: `/d2l/api/le/${V}/${OU}/content/myItems/?bookmark=2`
      }
    },
    [MY_ITEMS_2]: {
      status: 200,
      body: {
        Objects: [
          { ItemId: 801, ItemUrl: `/d2l/le/content/${OU}/viewContent/111/View`, DateCompleted: iso(-1 * DAY), IsExempt: false },
          { ItemId: 505, ItemUrl: `/d2l/lms/dropbox/user/folder_submit_files.d2l?db=505&ou=${OU}`, DateCompleted: null, EndDate: iso(5 * DAY) },
          { ItemId: 507, ItemUrl: `/d2l/lms/dropbox/user/folder_submit_files.d2l?db=507&ou=${OU}`, DateCompleted: null, EndDate: iso(-1 * DAY) },
          { ItemId: 506, ItemUrl: `/d2l/lms/dropbox/user/folder_submit_files.d2l?db=506&ou=${OU}`, DateCompleted: null, EndDate: null },
          'junk',
          null,
          { ItemId: 99999, ItemUrl: 'javascript:alert(1)' }
        ],
        // a "next page" somewhere else is never followed
        Next: 'https://elsewhere.example.com/steal'
      }
    }
  }
}

function byId(items: CourseDueItem[], id: string): CourseDueItem {
  const i = items.find((x) => x.id === id)
  assert.ok(i, `item ${id} present (have: ${items.map((x) => x.id).join(', ')})`)
  return i
}

// ─────────────────────────────────────────────────────────────────────────────────────────────

async function genericListCases(): Promise<CourseTree> {
  const tree = await d2lCourseSource.listCourse(COURSE, ctxFor(fakeFetch(routes({}))))
  assert.ok(tree, 'tree read')
  const items = dueItemsFromTree(tree)
  // dated activities only; no module, file or self-tracking list
  assert.ok(items.every((i) => i.dueAt), 'dated only')
  assert.ok(!items.some((i) => i.kind === 'checklist'), 'a self-tracking list is never a due item')
  assert.ok(!items.some((i) => i.id === 'assignment:508'), 'undated folder left out by default')
  assert.equal(byId(items, 'assignment:503').hidden, true, 'hidden flagged')
  assert.equal(courseDueState(byId(items, 'assignment:501')), 'unknown', 'generic list knows no state')
  assert.ok(dueItemsFromTree(tree, { includeUndated: true }).some((i) => i.id === 'assignment:508'), 'undated kept on request')

  // A tree whose hidden module hides what it holds
  const t2: CourseTree = {
    version: 1,
    sourceId: 'x',
    courseName: 'X',
    courseUrl: 'https://x.example/c/1',
    readAt: 0,
    nodes: [
      { id: 'module:1', parentId: null, kind: 'module', title: 'Later', order: 0, readable: false, hidden: true },
      { id: 'assignment:9', parentId: 'module:1', kind: 'assignment', title: 'Inside', order: 0, readable: false, dueAt: iso(DAY) },
      { id: 'checklist:2', parentId: null, kind: 'checklist', title: 'To-Do', order: 1, readable: false, dueAt: iso(DAY) },
      { id: 'tool:3', parentId: null, kind: 'tool', title: 'Homework Tool', order: 2, readable: false, dueAt: iso(DAY) }
    ]
  }
  const l2 = dueItemsFromTree(t2)
  assert.deepEqual(l2.map((i) => i.id), ['assignment:9', 'tool:3'])
  assert.equal(l2[0].hidden, true, 'inside a hidden module is hidden')
  return tree
}

async function d2lGradeCases(): Promise<void> {
  const MY = `${API}/grades/values/myGradeValues/`
  const grade = (id: number, name: string, earned: number | null, possible: number | null, comment = '', html = ''): unknown => ({
    GradeObjectIdentifier: id,
    GradeObjectName: name,
    PointsNumerator: earned,
    PointsDenominator: possible,
    Comments: { Text: comment, Html: html },
    PrivateComments: { Text: 'instructor eyes only', Html: '' },
    LastModified: '2031-03-05T12:00:00.000Z'
  })
  const base = routes(fullMyItems())
  const withGrades = (values: unknown, extra: Record<string, Answer> = {}): Record<string, Answer> => ({
    ...base,
    [`${API}/dropbox/folders/`]: { status: 200, body: (base[`${API}/dropbox/folders/`].body as Array<Record<string, unknown>>).map((f) => (f.Id === 501 ? { ...f, GradeItemId: 9501 } : f)) },
    [`${API}/quizzes/`]: { status: 200, body: { Objects: [{ QuizId: 801, Name: 'Week 1 Quiz', IsActive: true, DueDate: iso(6 * DAY), GradeItemId: 9801 }, { QuizId: 802, Name: 'Week 2 Quiz', IsActive: true, DueDate: iso(6 * DAY) }], Next: null } },
    [MY]: { status: 200, body: values },
    ...extra
  })
  const f = fakeFetch(
    withGrades([
      grade(9501, 'Essay 1 (gradebook name differs)', 17, 20, 'Strong thesis.', ''),
      grade(9801, 'Quiz 1 gradebook', 8, 10, '', '<p>Review <b>supply</b> shifts.</p>'),
      grade(9900, 'Lab Report', 30, 40),
      grade(9901, 'Reflection', null, null),
      grade(9902, 'Late Essay', 5, 0)
    ])
  )
  const items = await d2lCourseSource.listDue!(COURSE, ctxFor(f))
  assert.ok(items)
  assert.deepEqual(byId(items, 'assignment:501').result, { earned: 17, possible: 20, gradedAt: '2031-03-05T12:00:00.000Z', feedback: 'Strong thesis.' }, 'joined by the folder’s grade item, comment kept')
  assert.equal(byId(items, 'quiz:801').result?.feedback, 'Review supply shifts.', 'the comment’s Html becomes plain text; joined by the quiz’s grade item')
  assert.deepEqual([byId(items, 'assignment:504').result?.earned, byId(items, 'assignment:504').result?.possible], [30, 40], 'no grade item link: joined by an exact name')
  assert.equal(byId(items, 'assignment:502').result, undefined, 'a grade entry with no points is not a result')
  assert.equal(byId(items, 'assignment:505').result, undefined, 'zero possible points is not a result')
  assert.ok(!JSON.stringify(items).includes('instructor eyes only'), 'private comments are never read')
  assert.ok(f.requested.includes(MY) && f.requested.every((u) => u.startsWith(`${ORIGIN}/d2l/api/`)), 'GET on the data interface only')

  // Grades hidden from students (403) or an odd shape: items still listed, none graded
  for (const answer of [{ status: 403, body: '<html>Forbidden</html>' }, { status: 200, body: { Objects: [] } }]) {
    const r = await d2lCourseSource.listDue!(COURSE, ctxFor(fakeFetch(withGrades(null, { [MY]: answer }))))
    assert.ok(r && r.length > 0 && r.every((i) => i.result === undefined))
  }

  // A name carried by two grade entries joins nothing
  const twin = applyD2lGradeValues([{ id: 'assignment:1', kind: 'assignment', title: 'Quiz A' }], [{ GradeObjectIdentifier: 1, GradeObjectName: 'quiz a', PointsNumerator: 1, PointsDenominator: 2 }, { GradeObjectIdentifier: 2, GradeObjectName: 'Quiz A', PointsNumerator: 2, PointsDenominator: 2 }], new Map())
  assert.equal(twin[0].result, undefined)
}

async function d2lRefinementCases(): Promise<void> {
  const fetch = fakeFetch(routes(fullMyItems()))
  const logs: string[] = []
  const items = await d2lCourseSource.listDue!(COURSE, ctxFor(fetch, logs))
  assert.ok(items, 'due list read')
  assert.ok(!items.some((i) => i.kind === 'checklist'), 'listDue never returns a self-tracking list')
  assert.equal(courseDueState(byId(items, 'assignment:501')), 'open')
  assert.equal(byId(items, 'assignment:501').canSubmit, true, 'no end date: still taken')
  assert.equal(courseDueState(byId(items, 'assignment:504')), 'open', 'joined by topic id')
  assert.equal(byId(items, 'assignment:504').closesAt?.slice(0, 10), iso(10 * DAY).slice(0, 10))
  assert.equal(courseDueState(byId(items, 'discussion:702')), 'exempt')
  assert.equal(courseDueState(byId(items, 'quiz:801')), 'done', 'joined through the content address it was linked from')
  assert.equal(byId(items, 'assignment:507').canSubmit, false, 'end date past: closed')
  assert.equal(courseDueState(byId(items, 'assignment:502')), 'unknown', 'no entry: unknown')
  assert.equal(courseDueState(byId(items, 'discussion:701')), 'unknown')
  assert.equal(courseDueState(byId(items, 'quiz:802')), 'unknown')
  assert.ok(byId(items, 'assignment:508').dueAt, 'dated by the per-student list')
  assert.equal(byId(items, 'assignment:501').stateFrom, 'd2l')

  // Requests: GET only (by construction), the course's own site, the documented paths, the second page,
  // never the outside "next" page, never anything that opens a quiz or an attempt.
  assert.ok(fetch.requested.includes(MY_ITEMS_2), 'second page followed')
  assert.ok(fetch.requested.every((u) => u.startsWith(`${ORIGIN}/d2l/api/`)), `only the data interface: ${fetch.requested.join(', ')}`)
  assert.ok(!fetch.requested.some((u) => /attempt|quiz_summary|elsewhere/i.test(u)))
  assert.equal(fetch.requested.filter((u) => u.endsWith('/d2l/api/versions/')).length, 1, 'version read once')

  // The selection window over this course
  const now = Date.now()
  const listed = items.filter((i) => isListedOnChecklist(i, now)).map((i) => i.id).sort()
  assert.deepEqual(listed, ['assignment:501', 'assignment:502', 'assignment:504', 'assignment:505', 'assignment:508', 'discussion:701', 'quiz:802'].sort())

  // 403 on the per-student list: no information (dates only), logged once, never a failure
  const logs403: string[] = []
  const r403 = await d2lCourseSource.listDue!(COURSE, ctxFor(fakeFetch(routes({ [MY_ITEMS]: { status: 403, body: '<html>Forbidden</html>' } })), logs403))
  assert.ok(r403 && r403.length > 0, 'dates still listed')
  assert.ok(r403.every((i) => courseDueState(i) === 'unknown' && i.stateFrom === undefined), 'no state')
  assert.equal(logs403.filter((l) => /per-student items not available/.test(l)).length, 1, 'logged once')

  // Odd shapes: Objects not a list; a bare object; a sign-in page instead of JSON
  for (const body of [{ Objects: 'nope' }, { Items: [] }, '<html><form><input type="password"></form></html>']) {
    const r = await d2lCourseSource.listDue!(COURSE, ctxFor(fakeFetch(routes({ [MY_ITEMS]: { status: 200, body } }))))
    assert.ok(r && r.every((i) => courseDueState(i) === 'unknown'), `odd shape is no information: ${JSON.stringify(body).slice(0, 30)}`)
  }

  // A given tree is used as is (no second course read)
  const tree = await d2lCourseSource.listCourse(COURSE, ctxFor(fakeFetch(routes({}))))
  const f2 = fakeFetch(routes(fullMyItems()))
  await d2lCourseSource.listDue!(COURSE, ctxFor(f2), tree!)
  assert.ok(!f2.requested.some((u) => u.endsWith('/content/toc')), 'tree not read again')

  // A self-tracking list is known at its tool's own address too (a portal home page links it there)
  assert.ok(
    checklistAddressesOf(tree).includes(`${ORIGIN}/d2l/lms/checklist/checklist.d2l?ou=${OU}&checklistId=66`),
    `the list's own address is among: ${checklistAddressesOf(tree).join(', ')}`
  )

  // An upload folder the per-student list is silent on: its own record of the student's hand-ins settles it
  const OWN_502 = `${API}/dropbox/folders/502/submissions/mysubmissions/`
  const dueWith = async (extra: Record<string, Answer>): Promise<{ items: CourseDueItem[]; requested: string[] }> => {
    const f = fakeFetch({ ...routes(fullMyItems()), ...extra })
    const r = await d2lCourseSource.listDue!(COURSE, ctxFor(f))
    assert.ok(r)
    return { items: r, requested: f.requested }
  }
  const handedIn = await dueWith({ [OWN_502]: { status: 200, body: [{ Entity: {}, Status: 1, Submissions: [{ Id: 1 }], CompletionDate: null }] } })
  assert.equal(courseDueState(byId(handedIn.items, 'assignment:502')), 'done', 'a hand-in of the student in the folder: done')
  assert.equal(courseDueState(byId(handedIn.items, 'assignment:501')), 'open', 'listed open, its own record not readable: still open')
  assert.equal(byId(handedIn.items, 'assignment:501').canSubmit, true, "the list's end date stands")

  // The completion record lags a hand-in (D-2): a folder the list shows as open is asked too, and a hand-in there wins
  const OWN_501 = `${API}/dropbox/folders/501/submissions/mysubmissions/`
  const lagging = await dueWith({ [OWN_501]: { status: 200, body: [{ Entity: {}, Status: 1, Submissions: [{ Id: 9 }], CompletionDate: null }] } })
  assert.equal(courseDueState(byId(lagging.items, 'assignment:501')), 'done', 'handed in per the folder, open per the list: done')
  const notYet = await dueWith({ [OWN_501]: { status: 200, body: [] } })
  assert.equal(courseDueState(byId(notYet.items, 'assignment:501')), 'open', 'nothing handed in: the list stands')
  assert.ok(!notYet.requested.includes(`${API}/dropbox/folders/501`), "a folder the list already dated is not read again for its end date")
  const doneList = fullMyItems()
  const page1 = doneList[MY_ITEMS].body as { Objects: Array<Record<string, unknown>> }
  page1.Objects[0] = { ...page1.Objects[0], DateCompleted: iso(-DAY) }
  const fDone = fakeFetch({ ...routes(doneList) })
  const rDone = await d2lCourseSource.listDue!(COURSE, ctxFor(fDone))
  assert.equal(courseDueState(byId(rDone!, 'assignment:501')), 'done')
  assert.ok(!fDone.requested.includes(OWN_501), 'a folder the list shows as done is not asked')
  assert.ok(!handedIn.requested.some((u) => /\/folders\/\d+\/submissions\/(?!mysubmissions\/)/.test(u)), "only the student's own hand-ins are ever asked for")
  const closed = await dueWith({
    [OWN_502]: { status: 200, body: [{ Entity: {}, Status: 0, Submissions: [], CompletionDate: null }] },
    [`${API}/dropbox/folders/502`]: { status: 200, body: { Id: 502, Availability: { EndDate: iso(-DAY) } } }
  })
  assert.equal(courseDueState(byId(closed.items, 'assignment:502')), 'open', 'nothing handed in: open')
  assert.equal(byId(closed.items, 'assignment:502').canSubmit, false, "the folder's end date has passed: no longer taken")
  const stillTaken = await dueWith({ [OWN_502]: { status: 200, body: [] }, [`${API}/dropbox/folders/502`]: { status: 200, body: { Id: 502, Availability: null } } })
  assert.equal(courseDueState(byId(stillTaken.items, 'assignment:502')), 'open')
  assert.equal(byId(stillTaken.items, 'assignment:502').canSubmit, true, 'no end date: still taken')
  const noFolder = await dueWith({ [OWN_502]: { status: 200, body: [] } })
  assert.equal(byId(noFolder.items, 'assignment:502').canSubmit, undefined, 'folder not readable: whether it is still taken stays unknown')
  const wall = await dueWith({ [OWN_502]: { status: 200, body: '<html><form><input type="password"></form></html>' } })
  assert.equal(courseDueState(byId(wall.items, 'assignment:502')), 'unknown', 'a page instead of data is no information')
  assert.equal(d2lHandedIn([{ Submissions: [], CompletionDate: '2026-12-01T10:00:00.000Z' }]), true, 'a completion date counts')
  assert.equal(d2lHandedIn({ Objects: [] }), null)

  // The pure join: an entry whose address names a non-activity item of the tree is not joined by id
  const joined = applyD2lScheduledItems(dueItemsFromTree(tree!, { includeUndated: true }), [{ ItemId: 115, ItemUrl: `/d2l/le/content/${OU}/viewContent/113/View`, DateCompleted: iso(-DAY) }], tree!)
  assert.equal(joined.joined, 0, 'an address naming the self-tracking list joins nothing, not even by id')
}

function windowCases(): void {
  const now = Date.parse('2026-12-12T12:00:00Z')
  const base: CourseDueItem = { id: 'assignment:1', kind: 'assignment', title: 'A' }
  const at = (ms: number): string => new Date(now + ms).toISOString()
  assert.equal(isListedOnChecklist({ ...base, dueAt: at(DAY) }, now), true, 'future, unknown state')
  assert.equal(isListedOnChecklist({ ...base, dueAt: at(DAY), done: true }, now), false, 'done')
  assert.equal(isListedOnChecklist({ ...base, dueAt: at(DAY), exempt: true }, now), false, 'exempt')
  assert.equal(isListedOnChecklist({ ...base, dueAt: at(DAY), hidden: true }, now), false, 'hidden')
  assert.equal(isListedOnChecklist({ ...base }, now), false, 'undated')
  assert.equal(isListedOnChecklist({ ...base, dueAt: at(-DAY) }, now), false, 'overdue with no state: not listed')
  assert.equal(isListedOnChecklist({ ...base, dueAt: at(-DAY), done: false, canSubmit: true }, now), true, 'overdue, open, still taken')
  assert.equal(isListedOnChecklist({ ...base, dueAt: at(-DAY), done: false, canSubmit: false }, now), false, 'overdue and closed')
  assert.equal(isListedOnChecklist({ ...base, dueAt: at(-OVERDUE_GRACE_MS + 60_000), done: false, canSubmit: true }, now), true, 'inside the grace window')
  assert.equal(isListedOnChecklist({ ...base, dueAt: at(-OVERDUE_GRACE_MS - 60_000), done: false, canSubmit: true }, now), false, 'past the grace window')
}

async function selfTrackingCases(tree: CourseTree): Promise<void> {
  // (1) whatever a connector returns, a self-tracking list is never listed
  const leaky: CourseSource = {
    id: 'leaky',
    canServe: () => true,
    listCourse: async () => tree,
    readItem: async () => null,
    listDue: async () => [{ id: 'checklist:113', kind: 'checklist', title: 'Week 1 To-Do', dueAt: iso(DAY), url: viewUrl(113) }]
  }
  const read = await listCourseDue(leaky, COURSE, ctxFor(fakeFetch({})))
  assert.deepEqual(read.items, [], 'listCourseDue drops it')
  const cls = await readClassDue(leaky, COURSE, ctxFor(fakeFetch({})))
  assert.equal(cls.listed.length, 0)
  assert.ok(cls.checklistAddresses.some((a) => a === viewUrl(113)), 'its addresses are known')

  // (2) a scouted item that is the same item as the class's self-tracking list is dropped
  const scouted = (title: string, url: string): PortalMissionItem => ({
    id: `pm_${title}`,
    title,
    course: COURSE.name,
    importance: 'standard',
    importanceReason: '',
    bucket: 'task',
    itemType: 'Assignment',
    dueLabel: 'Dec 14',
    summary: '',
    url,
    selected: true,
    completionMode: 'fill-and-review',
    status: 'pending',
    filledCount: 0,
    totalFields: 0
  })
  const list = scouted(COURSE.name, `${ORIGIN}${ql('checklist', 113)}&extra=1`)
  const other = scouted('Essay 1', folderUrl(501))
  const { items, dropped } = dropSelfTrackingItems([list, other], cls.checklistAddresses)
  assert.deepEqual(items.map((i) => i.title), ['Essay 1'])
  assert.deepEqual(dropped.map((i) => i.title), [COURSE.name])
  // a class with no connector has no addresses: nothing is dropped
  assert.equal(dropSelfTrackingItems([list, other], []).items.length, 2)

  // (3) the portal's home page still shows an activity the course data says is handed in or closed:
  // the same item read off that page is not work (decided by its address, whatever it is called)
  const states: CourseSource = {
    id: 'states',
    canServe: () => true,
    listCourse: async () => tree,
    readItem: async () => null,
    listDue: async () => [
      { id: 'quiz:7', kind: 'quiz', title: 'Quiz 1', dueAt: iso(DAY), url: `${ORIGIN}/quiz/view?id=7`, done: true },
      { id: 'assignment:8', kind: 'assignment', title: 'Notes', dueAt: iso(-3 * DAY), url: `${ORIGIN}/assign/view?id=8`, canSubmit: false },
      { id: 'assignment:9', kind: 'assignment', title: 'Essay 2', dueAt: iso(2 * DAY), url: `${ORIGIN}/assign/view?id=9`, altUrls: [`${ORIGIN}/go?item=9`] }
    ]
  }
  const st = await readClassDue(states, COURSE, ctxFor(fakeFetch({})))
  assert.deepEqual(st.listed.map((i) => i.id), ['assignment:9'])
  assert.deepEqual(st.settledAddresses, [`${ORIGIN}/quiz/view?id=7`, `${ORIGIN}/assign/view?id=8`], 'the addresses of what the data holds and does not list')
  const fromHome = [
    scouted('Prueba 1', `${ORIGIN}/quiz/view?id=7`),
    scouted('Notes', `${ORIGIN}/assign/view?id=8&action=edit`),
    scouted('Essay 2', `${ORIGIN}/assign/view?id=9`),
    scouted('Something else', `${ORIGIN}/assign/view?id=10`)
  ]
  const kept = dropSettledItems(fromHome, st.settledAddresses)
  assert.deepEqual(kept.items.map((i) => i.title), ['Essay 2', 'Something else'], 'a listed item and an item the data does not hold stay')
  assert.deepEqual(kept.dropped.map((i) => i.title), ['Prueba 1', 'Notes'])
  // an item that came from the course data itself is never dropped here
  assert.equal(dropSettledItems([{ ...fromHome[0], courseDataId: 'quiz:7' }], st.settledAddresses).items.length, 1)
  assert.equal(dropSettledItems(fromHome, []).items.length, 4)
}

function mergeCases(): void {
  const now = Date.now()
  const cdItem: CourseDueItem = {
    id: 'assignment:501',
    kind: 'assignment',
    title: 'Essay 1',
    url: folderUrl(501),
    altUrls: [viewUrl(102), `${ORIGIN}/d2l/common/dialogs/quickLink/quickLink.d2l?ou=${OU}&type=dropbox&rcode=R-102`],
    dueAt: new Date(now + 5 * DAY).toISOString()
  }
  const cd = courseDueToMissionItem(cdItem, { courseName: COURSE.name, missionId: 7, index: 0, nowMs: now })
  assert.equal(cd.courseDataId, 'assignment:501')
  assert.equal(cd.dueAt, localDueAt(cdItem.dueAt))
  assert.equal(cd.itemType, 'Assignment')
  assert.equal(cd.bucket, 'task')
  assert.equal(cd.selected, true)

  // The scout read the class's name as the title and a wrong date, through the quick-link address
  const scout: PortalMissionItem = {
    id: 'pm_1_1',
    title: COURSE.name,
    course: COURSE.name,
    importance: 'high',
    importanceReason: 'Major paper · 20% of grade',
    bucket: 'task',
    itemType: 'Homework',
    dueLabel: 'Tomorrow',
    dueAt: '2026-01-01T23:59',
    summary: 'Write the first essay.',
    url: `${ORIGIN}/d2l/common/dialogs/quickLink/quickLink.d2l?ou=${OU}&type=dropbox&rcode=R-102&srcou=${OU}`,
    selected: true,
    completionMode: 'fill-and-review',
    status: 'pending',
    filledCount: 0,
    totalFields: 0
  }
  for (const order of [[scout, cd], [cd, scout]]) {
    const merged = deduplicatePortalItems(order)
    assert.equal(merged.length, 1, 'one activity, one item')
    const m = merged[0]
    assert.equal(m.title, 'Essay 1', 'course data title wins')
    assert.equal(m.dueAt, cd.dueAt, 'course data date wins')
    assert.equal(m.itemType, 'Assignment', 'course data kind wins')
    assert.equal(m.url, folderUrl(501))
    assert.equal(m.courseDataId, 'assignment:501')
    assert.equal(m.importanceReason, 'Major paper · 20% of grade', 'scout judgement survives')
    assert.ok(m.summary.includes('Write the first essay.'))
  }
  // "Upcoming" follows the course data's date: a reading of the home page cannot set aside work
  // due within two weeks (local Moodle 2026-12-12: a paper due in 11 days could not be run)
  const cdDueMs = new Date(cdItem.dueAt as string).getTime()
  const DAY_MS = 24 * 60 * 60 * 1000
  for (const order of [[{ ...scout, bucket: 'upcoming' as const }, cd], [cd, { ...scout, bucket: 'upcoming' as const }]]) {
    assert.equal(deduplicatePortalItems(order, cdDueMs - 11 * DAY_MS)[0].bucket, 'task', 'due in 11 days: open work')
    assert.equal(deduplicatePortalItems(order, cdDueMs - 20 * DAY_MS)[0].bucket, 'upcoming', 'due in 20 days: upcoming stands')
  }
  assert.equal(deduplicatePortalItems([{ ...scout, bucket: 'action_needed' }, cd], cdDueMs - 11 * DAY_MS)[0].bucket, 'action_needed', 'another judgement is kept')

  // Two course-data items with the same title in one class are two activities
  const twin = courseDueToMissionItem({ ...cdItem, id: 'assignment:999', url: folderUrl(999), altUrls: [] }, { courseName: COURSE.name, missionId: 7, index: 1, nowMs: now })
  assert.equal(deduplicatePortalItems([cd, twin]).length, 2)
  // The same activity read twice (a new sweep over an old list) is one
  assert.equal(deduplicatePortalItems([cd, { ...cd, id: 'cd_8_1' }]).length, 1)

  // An alert never merges with work, even at the same address
  const alert = uncheckedClassAlert({ courseName: COURSE.name, label: 'Invented Studies 101 (Course Page)', url: folderUrl(501), why: 'the page did not open', missionId: 7, index: 0 })
  assert.equal(deduplicatePortalItems([cd, alert]).length, 2)
  assert.equal(deduplicatePortalItems([alert, { ...alert, id: 'uc_9_1' }]).length, 1)

  // Entries of a numbered series are separate work, whatever the number's length (local Canvas
  // 2026-12-13: "Week 1 Response" and "Week 4 Response (not open yet)" were listed as one)
  const read = (id: string, title: string, n: number): PortalMissionItem => ({ ...scout, id, title, url: `${ORIGIN}/elsewhere/${n}`, summary: `About ${title}.` })
  const apart: Array<[string, string]> = [
    ['Week 1 Response', 'Week 4 Response (not open yet)'],
    ['Week 1 Response', 'Week 2 Response'],
    ['Quiz 1', 'Quiz 2'],
    ['Homework 3', 'Homework 5'],
    ['Quiz 04', 'Quiz 5'],
    ['Chapter 10 Homework', 'Chapter 11 Homework'],
    ['Tarea 2', 'Tarea 3']
  ]
  for (const [one, other] of apart) {
    assert.equal(deduplicatePortalItems([read('pm_1_1', one, 1), read('pm_1_2', other, 2)]).length, 2, `"${one}" and "${other}" are two pieces of work`)
    assert.equal(deduplicatePortalItems([read('pm_1_2', other, 2), read('pm_1_1', one, 1)]).length, 2, `"${other}" and "${one}" are two pieces of work`)
  }
  // A course-data item and a home-page reading of another entry of its series stay apart too
  const week4 = read('pm_1_9', 'Essay 4', 9)
  assert.equal(deduplicatePortalItems([cd, week4]).length, 2, 'Essay 1 (course data) and a read Essay 4 are two')
  // The same number still merges a reminder with its work, and a number on one side only keeps
  // nothing apart
  const together: Array<[string, string]> = [
    ['Quiz 3', 'Reminder: Quiz 3'],
    ['Week 2 Response', 'Week 2 Response reminder'],
    ['Final Project Presentation', 'Final Project Presentation Announcement 2']
  ]
  for (const [one, other] of together) {
    assert.equal(deduplicatePortalItems([read('pm_1_1', one, 1), read('pm_1_2', other, 2)]).length, 1, `"${one}" and "${other}" are one piece of work`)
  }
  // The class's own number is not a series number
  const inClass = (id: string, title: string, n: number): PortalMissionItem => ({ ...read(id, title, n), course: 'ECON 321' })
  assert.equal(deduplicatePortalItems([inClass('pm_1_1', 'ECON 321 Problem Set', 1), inClass('pm_1_2', 'Problem Set 321 reminder', 2)]).length, 1)
}

/** How the work is handed in rides from the course data onto the checklist item and survives a merge and a save. */
function handInCases(): void {
  const now = Date.now()
  const text: CourseDueItem = {
    id: 'assignment:601',
    kind: 'assignment',
    title: 'Week 3 response',
    url: folderUrl(601),
    dueAt: new Date(now + 3 * DAY).toISOString(),
    handIn: ['text']
  }
  const cdText = courseDueToMissionItem(text, { courseName: COURSE.name, missionId: 7, index: 0, nowMs: now })
  assert.deepEqual(cdText.handIn, ['text'])
  assert.equal(cdText.handInFileTypes, undefined)
  assert.equal(cdText.workLane, 'fillable', 'a text hand-in is written in the page')

  const file: CourseDueItem = { ...text, id: 'assignment:602', title: 'Week 3 response', url: folderUrl(602), handIn: ['file'], handInFileTypes: ['pptx'] }
  const cdFile = courseDueToMissionItem(file, { courseName: COURSE.name, missionId: 7, index: 1, nowMs: now })
  assert.deepEqual(cdFile.handIn, ['file'])
  assert.deepEqual(cdFile.handInFileTypes, ['pptx'])
  assert.equal(cdFile.workLane, 'copilot-prep', 'a file hand-in is a file the app prepares, whatever the title says')

  const quiz: CourseDueItem = { id: 'quiz:801', kind: 'quiz', title: 'Unit 2 check', url: `${ORIGIN}/d2l/lms/quizzing/user/quiz_summary.d2l?qi=801&ou=${OU}`, dueAt: new Date(now + 2 * DAY).toISOString(), handIn: ['quiz'] }
  const cdQuiz = courseDueToMissionItem(quiz, { courseName: COURSE.name, missionId: 7, index: 2, nowMs: now })
  assert.equal(cdQuiz.itemType, 'Quiz')

  // The scout saw the same activity, called it something else and read a lane from its words
  const scout: PortalMissionItem = {
    id: 'pm_1_2',
    title: 'Unit 2 check',
    course: COURSE.name,
    importance: 'medium',
    importanceReason: 'Counts toward the quiz grade',
    bucket: 'task',
    itemType: 'Homework',
    dueLabel: 'Soon',
    summary: 'Short check on unit 2.',
    url: quiz.url,
    selected: true,
    completionMode: 'fill-and-review',
    status: 'pending',
    filledCount: 0,
    totalFields: 0,
    workLane: 'copilot-prep',
    appPartHint: 'Builds slides'
  }
  for (const order of [[scout, cdQuiz], [cdQuiz, scout]]) {
    const merged = deduplicatePortalItems(order)
    assert.equal(merged.length, 1)
    assert.equal(merged[0].itemType, 'Quiz', 'the course data kind survives the merge')
    assert.deepEqual(merged[0].handIn, ['quiz'], 'the hand-in survives the merge')
    assert.equal(merged[0].workLane, cdQuiz.workLane, 'the lane the hand-in decided is not replaced by the scout')
    assert.equal(merged[0].importanceReason, 'Counts toward the quiz grade')
  }
  // A scouted item with no course data keeps today's lane from words, and no hand-in
  const scoutOnly = deduplicatePortalItems([{ ...scout, id: 'pm_1_3', url: `${ORIGIN}/elsewhere/1` }])
  assert.equal(scoutOnly[0].handIn, undefined)
  assert.equal(scoutOnly[0].workLane, 'copilot-prep')

  // Two course-data reads of one activity: the newer facts win, the hand-in included
  const newer = { ...cdText, id: 'cd_9_1', handIn: ['text', 'file'] as PortalMissionItem['handIn'], handInFileTypes: ['pdf'] }
  const twice = deduplicatePortalItems([cdText, newer])
  assert.equal(twice.length, 1)
  assert.deepEqual(twice[0].handIn, ['text', 'file'])
  assert.deepEqual(twice[0].handInFileTypes, ['pdf'])
  // A newer read with no hand-in drops the old one (facts are the facts' own, or none)
  const bare = { ...cdText, id: 'cd_9_2' }
  delete bare.handIn
  assert.equal(deduplicatePortalItems([cdText, bare])[0].handIn, undefined)

  // A save and a load (the mission store writes JSON) keep the fields
  const plan = { items: [cdText, cdFile, cdQuiz] }
  const loaded = JSON.parse(JSON.stringify(plan)) as { items: PortalMissionItem[] }
  assert.deepEqual(loaded.items.map((i) => i.handIn), [['text'], ['file'], ['quiz']])
  assert.deepEqual(loaded.items[1].handInFileTypes, ['pptx'])
}

async function annotationCases(): Promise<void> {
  const now = Date.now()
  const mk = (id: string, title: string, days: number, index: number): PortalMissionItem =>
    courseDueToMissionItem({ id, kind: 'assignment', title, url: folderUrl(600 + index), dueAt: new Date(now + days * DAY).toISOString() }, { courseName: COURSE.name, missionId: 3, index, nowMs: now })
  const items = [mk('assignment:1', 'Reading Response', 10, 0), mk('assignment:2', 'Final Project', 20, 1), mk('assignment:3', 'Lab 4', 9, 2)]
  const { promptText, keyToId } = buildAnnotationPrompt(items, now)
  assert.ok(promptText.includes('D1') && promptText.includes('Final Project') && promptText.includes(COURSE.name))
  assert.ok(!promptText.includes(ORIGIN), 'no addresses are sent')

  const reply = {
    items: [
      { id: 'D1', importance: 'fyi', importanceReason: 'Short response', bucket: 'note', summary: 'Respond to the reading.', title: 'RENAMED', dueAt: '2099-01-01T00:00', course: 'Other' },
      { id: 'D9', importance: 'critical', importanceReason: 'invented', bucket: 'task', title: 'Invented item' },
      { id: 'D1', importance: 'critical', importanceReason: 'second entry' },
      { id: 'D2', importance: 'critical', importanceReason: 'Final project · 30% of grade', bucket: 'upcoming', summary: 'Build and present the project.' }
    ]
  }
  const { items: out, annotated } = applyCourseDueAnnotations(items, reply, keyToId, now)
  assert.equal(annotated, 2)
  assert.equal(out.length, 3, 'nothing added, nothing dropped')
  assert.deepEqual(out.map((i) => i.title), ['Reading Response', 'Final Project', 'Lab 4'], 'nothing renamed')
  assert.deepEqual(out.map((i) => i.dueAt), items.map((i) => i.dueAt), 'nothing re-dated')
  assert.deepEqual(out.map((i) => i.course), items.map((i) => i.course))
  assert.equal(out[0].importance, 'fyi')
  assert.equal(out[0].bucket, 'task', 'a course-data item is never filed as a note')
  assert.equal(out[0].importanceReason, 'Short response')
  assert.equal(out[1].importance, 'critical')
  assert.equal(out[1].bucket, 'upcoming')
  assert.equal(out[2], items[2], 'a skipped item keeps its defaults')
  // "Upcoming" follows the date: a reply cannot set aside work due within two weeks
  const soon = [mk('assignment:4', 'Final Paper', 11, 0), mk('assignment:5', 'Exam', 11, 1)]
  const soonKeys = buildAnnotationPrompt(soon, now).keyToId
  const filed = applyCourseDueAnnotations(
    soon,
    { items: [{ id: 'D1', importance: 'critical', importanceReason: 'r', bucket: 'upcoming' }, { id: 'D2', importance: 'critical', importanceReason: 'r', bucket: 'action_needed' }] },
    soonKeys,
    now
  ).items
  assert.equal(filed[0].bucket, 'task', 'due in 11 days is work to do now, whatever the reply says')
  assert.equal(filed[1].bucket, 'action_needed', 'the judgement that only the student can do it is kept')

  // Through the call: the reply is applied; a failed call or a non-JSON reply keeps defaults
  let req: { systemInstruction: string; promptText: string } | null = null
  const ok = await annotateCourseDueItems(items, {
    apiKey: 'AIza-test',
    model: 'test-model',
    signal: new AbortController().signal,
    nowMs: now,
    generate: async (r) => {
      req = r
      return { text: JSON.stringify(reply), provider: 'gemini', model: 'test-model', usedBackup: false }
    }
  })
  assert.equal(ok.annotated, 2)
  assert.ok(req && (req as { promptText: string }).promptText === promptText, 'one request with the listed facts only')
  const failed = await annotateCourseDueItems(items, {
    apiKey: 'AIza-test',
    model: 'test-model',
    signal: new AbortController().signal,
    generate: async () => {
      throw new Error('400 bad request')
    }
  })
  assert.equal(failed.items, items, 'defaults kept')
  assert.ok(failed.error)
  const junk = await annotateCourseDueItems(items, {
    apiKey: 'AIza-test',
    model: 'test-model',
    signal: new AbortController().signal,
    generate: async () => ({ text: 'sorry, cannot help', provider: 'gemini', model: 'm', usedBackup: false })
  })
  assert.equal(junk.items.length, 3)
  assert.equal(junk.annotated, 0)

  // The next check (source: NOT-77 "daily check labels only new or changed items"): items the last
  // check judged are not sent again; a new item and an item whose due date moved are
  const judged = applyCourseDueAnnotations(items, reply, keyToId, now).items
  const firstTwo = judged.slice(0, 2) // D1 and D2 were judged by the reply, Lab 4 was skipped
  const next = [
    mk('assignment:1', 'Reading Response', 10, 0),
    mk('assignment:2', 'Final Project', 21, 1), // due date moved
    mk('assignment:3', 'Lab 4', 9, 2), // was never judged
    mk('assignment:9', 'Brand New Quiz', 5, 3)
  ]
  const sent: string[] = []
  const second = await annotateCourseDueItems(next, {
    apiKey: 'AIza-test',
    model: 'test-model',
    signal: new AbortController().signal,
    nowMs: now,
    previous: { items: firstTwo.concat(judged.slice(2)), atMs: now },
    generate: async (r) => {
      sent.push(r.promptText)
      return { text: JSON.stringify({ items: [{ id: 'D1', importance: 'high', importanceReason: 'Fresh', bucket: 'task', summary: 'Fresh one.' }] }), provider: 'gemini', model: 'm', usedBackup: false }
    }
  })
  assert.equal(sent.length, 1, 'one call, for what is new or changed')
  assert.ok(sent[0].includes('Final Project') && sent[0].includes('Lab 4') && sent[0].includes('Brand New Quiz'))
  assert.ok(!sent[0].includes('Reading Response'), 'an unchanged, judged item is not sent again')
  assert.deepEqual(second.items.map((i) => i.title), ['Reading Response', 'Final Project', 'Lab 4', 'Brand New Quiz'], 'same list, same order')
  assert.equal(second.items[0].importance, 'fyi', 'the last judgement is kept')
  assert.equal(second.items[0].importanceReason, 'Short response')
  assert.equal(second.items[0].summary, 'Respond to the reading.')
  assert.equal(second.items[1].summary, 'Fresh one.', 'the first item sent is the moved one')
  // A later day keeps the judgement but not a reason that names the time left; nothing to send: no call
  const allSame = [courseDueToMissionItem({ id: 'assignment:1', kind: 'assignment', title: 'Reading Response', url: folderUrl(600), dueAt: new Date(now + 10 * DAY).toISOString() }, { courseName: COURSE.name, missionId: 3, index: 0, nowMs: now + DAY })]
  let calls = 0
  const nextDay = await annotateCourseDueItems(allSame, {
    apiKey: 'AIza-test',
    model: 'test-model',
    signal: new AbortController().signal,
    nowMs: now + DAY,
    previous: { items: judged, atMs: now },
    generate: async () => {
      calls++
      throw new Error('must not be called')
    }
  })
  assert.equal(calls, 0, 'nothing new: no model call')
  assert.equal(nextDay.items[0].summary, 'Respond to the reading.')
  assert.equal(nextDay.items[0].importanceReason, 'Due in 9 days', 'time-left reason, not yesterday\'s')
  assert.equal(reuseJudgements(allSame, undefined, now).fresh.length, 1, 'no earlier check: everything is sent')

  // The plan: every listed item of a served class appears, annotation or not
  const base: PortalMissionPlan = { id: 1, portalTitle: 'Portal', portalUrl: `${ORIGIN}/d2l/home`, scannedAt: 0, pacingMode: 'balanced', status: 'scanning', summary: '', currentItemId: null, items: [] }
  const plan = await courseDuePlan(
    [
      { name: COURSE.name, courseUrl: COURSE.courseUrl, sourceId: 'd2l', read: { tree: null, items: [], activities: 2 }, served: true, checklistAddresses: [], listed: [{ id: 'quiz:5', kind: 'quiz', title: 'Quiz 5', dueAt: new Date(now + 2 * DAY).toISOString(), url: `${ORIGIN}/q/5` }] },
      { name: 'Unserved', courseUrl: 'x', sourceId: 'd2l', read: { tree: null, items: null, activities: 0 }, served: false, checklistAddresses: [], listed: [] }
    ],
    base,
    11,
    { apiKey: 'k', model: 'm', signal: new AbortController().signal, generate: async () => { throw new Error('offline') } }
  )
  assert.ok(plan)
  assert.equal(plan.portalUrl, base.portalUrl)
  assert.deepEqual(plan.items.map((i) => [i.title, i.itemType, i.importance]), [['Quiz 5', 'Quiz', 'high']], 'defaults: importance by time left')
}

async function failedLoadCases(): Promise<void> {
  const scout = (url: string, text: string, links = 1): PortalScoutSnapshot => ({
    url,
    title: 't',
    pageText: text,
    links: Array.from({ length: links }, (_, i) => ({ text: `l${i}`, href: `${ORIGIN}/x/${i}`, context: '' })),
    formControlCount: 0
  })
  assert.equal(stopLoadFailed({ navigated: false, scout: null }).failed, true, 'no navigation')
  assert.equal(stopLoadFailed({ navigated: true, scout: null }).failed, true, 'not readable')
  assert.equal(stopLoadFailed({ navigated: true, scout: scout('chrome-error://chromewebdata/', 'This site cannot be reached') }).failed, true, 'the browser error page, by its address')
  assert.equal(stopLoadFailed({ navigated: true, scout: scout(`${ORIGIN}/d2l/home/1`, '   ', 0) }).failed, true, 'empty document')
  assert.equal(stopLoadFailed({ navigated: true, scout: scout(`${ORIGIN}/d2l/home/1`, 'Nothing due this week', 0) }).failed, false, 'a real page that lists nothing is a page')

  // Retry once: failed then loaded → loaded; failed twice → failed (an alert)
  let n = 0
  const flaky = await loadWithOneRetry(async () => {
    n++
    const s = n === 1 ? scout('chrome-error://chromewebdata/', '') : scout(`${ORIGIN}/ok`, 'Homework 3 due Friday')
    return { value: s, ...stopLoadFailed({ navigated: true, scout: s }) }
  }, new AbortController().signal)
  assert.equal(flaky.failed, false)
  assert.equal(flaky.attempts, 2)
  const dead = await loadWithOneRetry(async () => ({ value: null, ...stopLoadFailed({ navigated: false, scout: null }) }), new AbortController().signal)
  assert.equal(dead.failed, true)
  assert.equal(dead.attempts, 2)

  // The alert is on the checklist (an alert, not a task, never selected), not "0 items"
  const alert = uncheckedClassAlert({ courseName: 'Chem 161', label: 'Chem 161 (Homework Tool)', url: 'https://tool.example.org/c/1', why: dead.why, missionId: 4, index: 2 })
  assert.equal(alert.itemType, UNCHECKED_ITEM_TYPE)
  assert.equal(alert.bucket, 'action_needed')
  assert.equal(alert.selected, false)
  const base: PortalMissionPlan = { id: 4, portalTitle: 'Portal', portalUrl: ORIGIN, scannedAt: 0, pacingMode: 'balanced', status: 'scanning', summary: '', currentItemId: null, items: [] }
  const withWork = mergeMissionPlans({ ...base, items: [] }, { ...base, items: [alert] })
  assert.equal(withWork.items.length, 1)
  const task = { ...alert, id: 'pm_1', title: 'Homework 3', itemType: 'Homework', bucket: 'task' as const, url: 'https://tool.example.org/hw/3' }
  const merged = mergeMissionPlans({ ...base, items: [task] }, { ...base, items: [alert] })
  assert.equal(merged.items.length, 2, 'the alert stands beside the work, never merged into it')
  assert.match(merged.summary, /1 assignment · 1 alert/)
}

export const suite: TestSuite = {
  name: 'Checklist from course data (due list, D2L state, window, merge, annotation, failed loads)',
  run: async () => {
    const tree = await genericListCases()
    await d2lRefinementCases()
    await d2lGradeCases()
    windowCases()
    await selfTrackingCases(tree)
    mergeCases()
    handInCases()
    await annotationCases()
    await failedLoadCases()
    console.log('  ✓ course due list: generic list, D2L per-student state (done/exempt/closed/unknown, paging, topic join, 403/odd shapes), window, self-tracking lists, merge, hand-in through merge and save, annotation-only judgement, failed load → alert')
  }
}
