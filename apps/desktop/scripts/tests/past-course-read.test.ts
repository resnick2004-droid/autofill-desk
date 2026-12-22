/**
 * A past course read into private test material (bench/past-course-read.ts, bench/private-scrub.ts,
 * portal/course/connectors/d2l-student.ts, browser/hidden-sign-in.ts). An invented Brightspace host,
 * course and people served from an in-memory map, in the shapes D2L's own API answers with: zero
 * network, no model.
 *
 * Intent (the owner's request for this read, December 2026): read the student's past courses on
 * their portal and report which ones were visible; save each course's assignments, instructions and
 * due dates so a test can read it offline; keep the student's own name, other students' names and
 * the student's grades out of everything saved; keep the app's browser off the screen except for
 * the sign-in window.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rememberRealWindowControls, revealSignInWindow } from '../../electron/services/autofill/browser/hidden-sign-in'
import { d2lCourseSource } from '../../electron/services/autofill/portal/course/connectors/d2l'
import {
  D2L_GRADE_KEYS,
  d2lClassmatesFromClasslist,
  d2lCoursesFromEnrollmentPage,
  readD2lEnrolledCourses,
  readD2lPrivateWords
} from '../../electron/services/autofill/portal/course/connectors/d2l-student'
import { createScrubber, type PrivateWords } from '../../electron/services/autofill/bench/private-scrub'
import { snapshotPastCourse } from '../../electron/services/autofill/bench/past-course-read'
import { CourseCaptureStore } from '../../electron/services/autofill/bench/course-capture'
import { buildDocxBuffer, buildPptxBuffer } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { readDocument } from '../../electron/services/autofill/portal/documents/document-reader'
import type { CourseSourceContext, DocumentReader, PortalFetch, PortalFetchResult } from '../../electron/services/autofill/portal/course/course-source'
import type { TestSuite } from './suites'

const ORIGIN = 'https://lms.example.edu'
const OU = '5150'
const LP = '1.47'
const LE = '1.79'
const API = `${ORIGIN}/d2l/api/le/${LE}/${OU}`
const COURSE = { name: 'Invented Ecology 210', courseUrl: `${ORIGIN}/d2l/home/${OU}` }
const FOLDER_PAGE = `${ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=501&ou=${OU}`

type Answer = { status: number; body: unknown; mime?: string }

function fakeFetch(routes: Record<string, Answer>): PortalFetch & { requested: string[] } {
  const requested: string[] = []
  return {
    requested,
    get: async (url: string): Promise<PortalFetchResult> => {
      requested.push(url)
      const a = routes[url]
      if (!a) return { ok: false, status: 404, mime: 'text/html', bytes: Buffer.from('<html>Not found</html>') }
      const isText = typeof a.body === 'string' || Buffer.isBuffer(a.body)
      const bytes = Buffer.isBuffer(a.body) ? a.body : Buffer.from(isText ? (a.body as string) : JSON.stringify(a.body))
      return { ok: a.status >= 200 && a.status < 300, status: a.status, mime: a.mime ?? (isText ? 'text/html' : 'application/json'), bytes, finalUrl: url }
    }
  }
}

function ctxFor(fetch: PortalFetch): CourseSourceContext {
  return { fetch, readDocument: async () => ({ text: '', quality: 'empty', kind: 'unknown', byteLength: 0 }), signal: new AbortController().signal }
}

const rt = (Text: string, Html = ''): { Text: string; Html: string } => ({ Text, Html })

// The invented people: the student, two classmates, a classmate the course lists as a Participant, the instructor
const ME = { Identifier: '3001', FirstName: 'Maile', LastName: 'Kahale', UniqueName: 'mkahale', ProfileIdentifier: 'p3001' }
function classlist(): unknown {
  const person = (Identifier: string, FirstName: string, LastName: string, role: string | null): unknown => ({
    Identifier,
    ProfileIdentifier: `p${Identifier}`,
    DisplayName: `${FirstName} ${LastName}`,
    Username: `${FirstName[0]}${LastName}`.toLowerCase(),
    OrgDefinedId: `2025${Identifier}`,
    Email: `${FirstName[0]}${LastName}@example.edu`.toLowerCase(),
    FirstName,
    LastName,
    RoleId: role === 'Instructor' ? 109 : 110,
    LastAccessed: null,
    IsOnline: false,
    ...(role ? { ClasslistRoleDisplayName: role } : {})
  })
  return [person('3001', 'Maile', 'Kahale', 'Student'), person('3002', 'Noa', 'Kealoha', 'Student'), person('3003', 'Will', 'Tanaka', 'Student'), person('3004', 'Leilani', 'Ozawa', 'Participant'), person('2001', 'Iris', 'Moon', 'Instructor')]
}

function courseRoutes(): Record<string, Answer> {
  return {
    [`${ORIGIN}/d2l/api/versions/`]: {
      status: 200,
      body: [
        { ProductCode: 'lp', LatestVersion: LP, SupportedVersions: [LP] },
        { ProductCode: 'le', LatestVersion: LE, SupportedVersions: [LE] }
      ]
    },
    [`${ORIGIN}/d2l/api/lp/${LP}/users/whoami`]: { status: 200, body: ME },
    [`${API}/classlist/`]: { status: 200, body: classlist() },
    [`${API}/content/toc`]: {
      status: 200,
      body: {
        Modules: [
          {
            ModuleId: 10,
            Title: 'Week 1: Succession',
            SortOrder: 0,
            IsHidden: false,
            IsLocked: false,
            Description: rt('Instructor: Iris Moon. Read the field guide before the lab.\nLAB GROUP 1: Noa K., Kawika P., Will T., Leilani O.\nLAB GROUP 2: Maile K., Pua, Kalena M. S.'),
            Modules: [],
            Topics: [
              {
                TopicId: 102,
                TypeIdentifier: 'Link',
                Title: 'Essay 1 Upload',
                Url: `/d2l/common/dialogs/quickLink/quickLink.d2l?ou=${OU}&type=dropbox&rcode=INV-102&srcou=${OU}`,
                ToolItemId: 501,
                ActivityType: 3,
                SortOrder: 0,
                IsHidden: false,
                Description: rt('')
              },
              { TopicId: 100, TypeIdentifier: 'File', Title: 'Week 1 Notes', Url: '/content/enforced/5150-ECO210/Week%201%20Notes.pdf', SortOrder: 1, IsHidden: false, Description: rt('') },
              { TopicId: 101, TypeIdentifier: 'File', Title: 'Peer Feedback', Url: '/content/enforced/5150-ECO210/Peer%20Feedback.pdf', SortOrder: 2, IsHidden: false, Description: rt('') },
              { TopicId: 103, TypeIdentifier: 'File', Title: 'Quiz #1 Prep', Url: '/content/enforced/5150-ECO210/Quiz #1 Prep (Week 1).html', SortOrder: 3, IsHidden: false, Description: rt('') },
              { TopicId: 104, TypeIdentifier: 'File', Title: 'Plot sketch', Url: '/content/enforced/5150-ECO210/Will%20Tanaka%20plot%20sketch.pdf', SortOrder: 4, IsHidden: false, Description: rt('') },
              // a course links one document from two places (a live course: 72 file topics, 45 documents)
              { TopicId: 105, TypeIdentifier: 'File', Title: 'Peer Feedback (again)', Url: '/content/enforced/5150-ECO210/Peer%20Feedback.pdf', SortOrder: 5, IsHidden: false, Description: rt('') }
            ]
          }
        ]
      }
    },
    [`${API}/dropbox/folders/`]: {
      status: 200,
      body: [
        {
          Id: 501,
          Name: 'Essay 1',
          CustomInstructions: rt("Read Noa Kealoha's field notes from the lab, then write 500 words on succession.", "<p>Read Noa Kealoha's field notes from the lab, then write <b>500</b> words on succession.</p>"),
          Attachments: [],
          LinkAttachments: [],
          DueDate: '2025-09-20T09:59:00.000Z',
          IsHidden: false,
          GradeItemId: 9501,
          Assessment: { ScoreDenominator: 20, Rubrics: [] },
          SubmissionType: 0
        }
      ]
    },
    [`${API}/discussions/forums/`]: { status: 200, body: [{ ForumId: 61, Name: 'Weekly Discussions', Description: rt(''), IsHidden: false }] },
    [`${API}/discussions/forums/61/topics/`]: {
      status: 200,
      body: [{ TopicId: 701, ForumId: 61, Name: 'Week 1 Discussion', Description: rt("Reply to Will Tanaka or another classmate. You will need two replies. Kekoa Lum's summary is pinned."), DueDate: '2025-09-13T09:59:00.000Z', IsHidden: false }]
    },
    // a student who left the course: off the class list, still the author of a post
    [`${API}/discussions/forums/61/topics/701/posts/`]: {
      status: 200,
      body: [
        { PostId: 1, PostingUserId: 3001, PostingUserDisplayName: 'Maile Kahale', Subject: 'Week 1', Message: rt('My post') },
        { PostId: 2, PostingUserId: 3002, PostingUserDisplayName: 'Noa Kealoha', Subject: 'Re: Week 1', Message: rt('A reply') },
        { PostId: 3, PostingUserId: 3009, PostingUserDisplayName: 'Kekoa Lum', Subject: 'Summary', Message: rt('My summary') }
      ]
    },
    [`${API}/quizzes/`]: { status: 200, body: { Objects: [{ QuizId: 801, Name: 'Week 1 Quiz', IsActive: true, Description: { Text: rt('Chapter one. Study group led by Leilani Ozawa.'), IsDisplayed: true }, Instructions: { Text: rt('One attempt.'), IsDisplayed: true }, DueDate: '2025-09-15T09:59:00.000Z', GradeItemId: 9801 }], Next: null } },
    [`${API}/content/myItems/`]: {
      status: 200,
      body: { Objects: [{ ItemId: 501, ItemName: 'Essay 1', ItemUrl: `/d2l/lms/dropbox/user/folder_submit_files.d2l?db=501&ou=${OU}`, DateCompleted: '2025-09-19T20:00:00.000Z', IsExempt: false }], Next: null }
    },
    [`${API}/grades/values/myGradeValues/`]: {
      status: 200,
      body: [
        {
          GradeObjectIdentifier: 9501,
          GradeObjectName: 'Essay 1',
          PointsNumerator: 17.5,
          PointsDenominator: 20,
          DisplayedGrade: '87.5 %',
          Comments: rt('Good work, Maile. Cite the field guide next time.'),
          PrivateComments: rt('Strong writer'),
          LastModified: '2025-09-25T12:00:00.000Z'
        },
        { GradeObjectIdentifier: 9801, GradeObjectName: 'Week 1 Quiz', PointsNumerator: 9, PointsDenominator: 10, DisplayedGrade: '90 %', Comments: rt(''), LastModified: '2025-09-15T12:00:00.000Z' }
      ]
    },
    [`${API}/grades/final/values/myGradeValue`]: { status: 200, body: { GradeObjectIdentifier: 9999, GradeObjectName: 'Final Calculated Grade', PointsNumerator: 91, PointsDenominator: 100, DisplayedGrade: '91 %' } },
    [`${ORIGIN}/content/enforced/5150-ECO210/Week%201%20Notes.pdf`]: { status: 200, body: Buffer.from('%PDF notes'), mime: 'application/pdf' },
    [`${ORIGIN}/content/enforced/5150-ECO210/Peer%20Feedback.pdf`]: { status: 200, body: Buffer.from('%PDF feedback'), mime: 'application/pdf' },
    [`${ORIGIN}/content/enforced/5150-ECO210/Will%20Tanaka%20plot%20sketch.pdf`]: { status: 200, body: Buffer.from('%PDF sketch'), mime: 'application/pdf' },
    [`${ORIGIN}/content/enforced/5150-ECO210/Quiz%20%231%20Prep%20(Week%201).html`]: { status: 200, body: '<h1>Quiz 1 prep</h1><p>Study with Will Tanaka\'s notes.</p>', mime: 'text/html' }
  }
}

/** The documents' text layers, as the app's document reader would give them. */
const pdfText: DocumentReader = async (bytes) => {
  const text = bytes.toString('utf8').includes('feedback') ? 'Peer feedback for Maile Kahale from Noa Kealoha: clear thesis.' : 'Notes on primary and secondary succession.'
  return { text, quality: 'text', kind: 'pdf', pages: 1, byteLength: bytes.length }
}

/** Every word of the invented student's and classmates' records, and the student's grades. */
const PRIVATE = ['Maile', 'Kahale', 'mkahale', '20253001', 'Noa', 'Kealoha', 'nkealoha', 'Tanaka', 'wtanaka', 'Leilani', 'Ozawa', 'Iris', 'Moon', 'Kekoa', 'Kawika', 'Pua', 'Kalena', '17.5', '87.5', '91 %', '90 %', 'Good work', 'Strong writer']

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? filesUnder(join(dir, f)) : [join(dir, f)]))
}

// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Intent: the app's browser stays off the screen in a hidden run, except the sign-in window when asked. */
function signInWindowCases(): void {
  const calls: string[] = []
  const win = { setOpacity: (o: number): void => void calls.push(`opacity ${o}`) }
  const real = { show: (): void => void calls.push('show'), focus: (): void => void calls.push('focus'), focusApp: (): void => void calls.push('app focus') }
  rememberRealWindowControls(null)
  assert.equal(revealSignInWindow(win, { AUTOFILL_HIDDEN_SHOW_SIGN_IN: '1' }), false, 'not a hidden run: the window shows itself as usual')
  try {
    rememberRealWindowControls(real)
    assert.equal(revealSignInWindow(win, {}), false, 'hidden run without the sign-in exception: stays hidden')
    assert.deepEqual(calls, [])
    assert.equal(revealSignInWindow(win, { AUTOFILL_HIDDEN_SHOW_SIGN_IN: '1' }), true)
    assert.deepEqual(calls, ['opacity 1', 'show', 'focus', 'app focus'], 'the sign-in window is made opaque, shown and brought forward')
  } finally {
    rememberRealWindowControls(null)
  }
}

/** Intent: every course the student is enrolled in, past ones included, is listed with its dates. */
async function enrollmentCases(): Promise<void> {
  const page1 = {
    PagingInfo: { Bookmark: '5150', HasMoreItems: true },
    Items: [
      {
        OrgUnit: { Id: 5150, Type: { Id: 3, Code: 'Course Offering', Name: 'Course Offering' }, Name: 'Invented Ecology 210', Code: 'ECO-210-001.202510', HomeUrl: null, ImageUrl: null },
        Access: { IsActive: true, StartDate: '2025-08-20T10:00:00.000Z', EndDate: '2025-12-20T10:00:00.000Z', CanAccess: true, ClasslistRoleName: 'Student', LISRoles: [], LastAccessed: '2025-12-01T03:00:00.000Z' }
      },
      {
        OrgUnit: { Id: 6606, Type: { Id: 2, Code: 'Department', Name: 'Department' }, Name: 'Department of Invented Studies', Code: 'DEPT-INV', HomeUrl: null, ImageUrl: null },
        Access: { IsActive: true, StartDate: null, EndDate: null, CanAccess: true, ClasslistRoleName: null, LISRoles: [], LastAccessed: null }
      }
    ]
  }
  const page2 = {
    PagingInfo: { Bookmark: '7070', HasMoreItems: false },
    Items: [
      {
        OrgUnit: { Id: 7070, Type: { Id: 3, Code: 'Course Offering', Name: 'Course Offering' }, Name: 'Invented Writing 101', Code: 'ENG-101-004.202430', HomeUrl: null, ImageUrl: null },
        Access: { IsActive: false, StartDate: null, EndDate: null, CanAccess: false, ClasslistRoleName: 'Student', LISRoles: [], LastAccessed: null }
      }
    ]
  }
  const ecology = {
    ou: '5150',
    name: 'Invented Ecology 210',
    code: 'ECO-210-001.202510',
    courseUrl: `${ORIGIN}/d2l/home/5150`,
    startsAt: '2025-08-20T10:00:00.000Z',
    endsAt: '2025-12-20T10:00:00.000Z',
    active: true,
    canAccess: true,
    role: 'Student'
  }
  const writing = { ou: '7070', name: 'Invented Writing 101', code: 'ENG-101-004.202430', courseUrl: `${ORIGIN}/d2l/home/7070`, active: false, canAccess: false, role: 'Student' }
  assert.deepEqual(d2lCoursesFromEnrollmentPage(page1, ORIGIN), { courses: [ecology], bookmark: '5150' }, 'a department is not a course; the next page is named')
  assert.deepEqual(d2lCoursesFromEnrollmentPage(page2, ORIGIN), { courses: [writing], bookmark: null }, 'the last page names no next one')

  const list = `${ORIGIN}/d2l/api/lp/${LP}/enrollments/myenrollments/?orgUnitTypeId=3`
  const fetch = fakeFetch({
    [`${ORIGIN}/d2l/api/versions/`]: courseRoutes()[`${ORIGIN}/d2l/api/versions/`],
    [list]: { status: 200, body: page1 },
    [`${list}&bookmark=5150`]: { status: 200, body: page2 }
  })
  assert.deepEqual(await readD2lEnrolledCourses(ORIGIN, ctxFor(fetch)), [ecology, writing], 'both pages read')
  assert.deepEqual(fetch.requested, [`${ORIGIN}/d2l/api/versions/`, list, `${list}&bookmark=5150`])
  assert.equal(await readD2lEnrolledCourses(ORIGIN, ctxFor(fakeFetch({}))), null, 'no versions answer: the list is not readable, not empty')
}

/**
 * Intent: other students' names are withheld whatever role the course lists them under (a live
 * course listed students as Participants), so everyone else on the class list is, the teacher too.
 */
async function privateWordsCases(): Promise<void> {
  const names = (people: Array<{ first: string; last: string }> | null): string[] => (people ?? []).map((p) => `${p.first} ${p.last}`)
  assert.deepEqual(names(d2lClassmatesFromClasslist(classlist(), '3001')), ['Noa Kealoha', 'Will Tanaka', 'Leilani Ozawa', 'Iris Moon'], 'everyone but the student')
  assert.equal(d2lClassmatesFromClasslist({ Message: 'Forbidden' }, '3001'), null)

  const words = await readD2lPrivateWords(COURSE.courseUrl, ctxFor(fakeFetch(courseRoutes())))
  assert.ok(words)
  assert.deepEqual(words.self, { first: 'Maile', last: 'Kahale', others: ['mkahale', '20253001', 'mkahale@example.edu'] }, "whoami's names and the student's own class list entry")
  assert.equal(words.classmatesFrom, 'class list and post authors')
  assert.deepEqual(names(words.classmates), ['Noa Kealoha', 'Will Tanaka', 'Leilani Ozawa', 'Iris Moon', 'Kekoa Lum'], 'the class list, then a post author who is not on it')
  assert.deepEqual(
    words.grades,
    [
      { points: 17.5, outOf: 20, shown: '87.5 %' },
      { points: 9, outOf: 10, shown: '90 %' },
      { points: 91, outOf: 100, shown: '91 %' }
    ],
    'each grade item and the final grade'
  )

  // Intent (a bug a course saved from a live portal showed): an assignment scored out of 10 whose
  // grade item counts 15 kept its "10 / 10" on the assignment list, a score no grade value holds
  const rescaled = fakeFetch({
    ...courseRoutes(),
    [`${API}/dropbox/folders/`]: { status: 200, body: [{ Id: 502, Name: 'Field Journal', GradeItemId: 9502, Assessment: { ScoreDenominator: 10, Rubrics: [] }, SubmissionType: 0 }] },
    [`${API}/grades/values/myGradeValues/`]: {
      status: 200,
      body: [{ GradeObjectIdentifier: 9502, GradeObjectName: 'Field Journal', PointsNumerator: 12, PointsDenominator: 15, DisplayedGrade: '80 %', Comments: rt('') }]
    }
  })
  assert.deepEqual(
    (await readD2lPrivateWords(COURSE.courseUrl, ctxFor(rescaled)))?.grades,
    [
      { points: 12, outOf: 15, shown: '80 %' },
      { points: 8, outOf: 10 },
      { points: 91, outOf: 100, shown: '91 %' }
    ],
    "the grade value, the same score on the assignment's own 10 points, and the final grade"
  )

  // The class list closed to students: the authors of discussion posts stand in, the student left out
  const closed = fakeFetch({
    ...courseRoutes(),
    [`${API}/classlist/`]: { status: 403, body: '<html>Forbidden</html>' },
    [`${API}/discussions/forums/61/topics/701/posts/`]: {
      status: 200,
      body: [
        { PostId: 1, PostingUserId: 3001, PostingUserDisplayName: 'Maile Kahale', Subject: 'Week 1', Message: rt('My post') },
        { PostId: 2, PostingUserId: 3002, PostingUserDisplayName: 'Noa Kealoha', Subject: 'Re: Week 1', Message: rt('A reply') },
        { PostId: 3, PostingUserId: 3002, PostingUserDisplayName: 'Noa Kealoha', Subject: 'Re: Week 1', Message: rt('Another reply') }
      ]
    }
  })
  const fromPosts = await readD2lPrivateWords(COURSE.courseUrl, ctxFor(closed))
  assert.equal(fromPosts?.classmatesFrom, 'post authors')
  assert.deepEqual(fromPosts?.classmates, [{ first: 'Noa', last: 'Kealoha', others: ['Noa Kealoha'] }])
}

const WORDS: PrivateWords = {
  self: { first: 'Maile', last: 'Kahale', others: ['mkahale', '20253001', 'mkahale@example.edu'] },
  classmates: [
    { first: 'Noa', last: 'Kealoha', others: ['nkealoha'] },
    { first: 'Will', last: 'Tanaka', others: [] }
  ],
  grades: [{ points: 8.5, outOf: 10, shown: '85 %' }]
}

/** Intent: names and grades are replaced in text and JSON before anything is written, and the rest kept. */
function scrubberCases(): void {
  const s = createScrubber(WORDS, D2L_GRADE_KEYS)
  const page =
    'Maile Kahale posted. Kahale, Maile replied. MAILE wrote from mkahale@example.edu (ID 20253001). ' +
    'Noa\nKealoha said hi. Will Tanaka: I will go. Score: 8.5 / 10 (85%). Worth 10 points. Mailer daemon.'
  assert.ok(s.residue(page) > 0)
  const out = s.text(page)
  assert.equal(
    out,
    'Student One posted. Student One replied. STUDENT wrote from student1 (ID student1). ' +
      'Peer Classmate1 said hi. Peer Classmate2: I will go. Score: – / 10 (–). Worth 10 points. Mailer daemon.'
  )
  assert.equal(s.residue(out), 0)
  assert.deepEqual({ ...s.counts }, { self: 5, classmates: 2, grades: 2, gradeKeys: 0 })

  const answer = { GradeObjectName: 'Essay 1', PointsNumerator: 8.5, PointsDenominator: 10, DisplayedGrade: '85 %', Comments: rt('Nice, Maile'), Author: { DisplayName: 'Noa Kealoha' } }
  assert.deepEqual(s.json(answer), { GradeObjectName: 'Essay 1', PointsNumerator: null, PointsDenominator: 10, DisplayedGrade: null, Comments: null, Author: { DisplayName: 'Peer Classmate1' } })

  assert.equal(s.body(Buffer.from('<p>Hello Maile</p>'), 'text/html; charset=utf-8')?.toString('utf8'), '<p>Hello Student</p>')
  assert.equal(
    s.body(Buffer.from(JSON.stringify(answer)), 'application/json')?.toString('utf8'),
    '{"GradeObjectName":"Essay 1","PointsNumerator":null,"PointsDenominator":10,"DisplayedGrade":null,"Comments":null,"Author":{"DisplayName":"Peer Classmate1"}}'
  )
  assert.equal(s.body(Buffer.from('%PDF Maile'), 'application/pdf'), null, 'a document that is not text is the caller\'s to check')

  // A roster in markup holds a name no record has (a student who left); menu entries are no list of names
  const html = createScrubber(WORDS, D2L_GRADE_KEYS)
  assert.equal(
    html.text('<nav><a>Home</a><a>Content</a><a>Grades</a></nav><span>Maile Kahale</span><p>GROUP 1: <b>Noa K.</b>, <b>Ana Lee</b>, Ben.</p>\n<p>Due: Friday</p>'),
    '<nav><a>Home</a><a>Content</a><a>Grades</a></nav><span>Student One</span><p>GROUP 1: <b>Peer K.</b>, <b>Peer Classmate</b>, Peer.</p>\n<p>Due: Friday</p>'
  )
  assert.equal(html.text('Readings: Smith, Jones, Lee'), 'Readings: Smith, Jones, Lee', 'a list with no known name in it is left as written')
  // the portal's own menu beside the student's name (a live D2L page): its links' markup holds commas and
  // semicolons, its entries are separated by line ends only, and none of them is a person
  const menu =
    '<span class="d2l-navigation-s-personal-menu-text">Maile Kahale</span><ul>\n' +
    '<li><a href="/d2l/lp/profile/profile_edit.d2l?ou=5150" onclick="D2L.O(&quot;__g1&quot;,0)();">Profile</a></li>\n' +
    '<li><a href="/d2l/lp/preferences/preferences_main.d2l?ou=5150" onclick="D2L.O(&quot;__g1&quot;,1)();">Account Settings</a></li>\n' +
    '<li><a href="/d2l/logout" onclick="D2L.O(&quot;__g1&quot;,2)();">Log Out</a></li>\n</ul>'
  assert.equal(html.text(menu), menu.replace('Maile Kahale', 'Student One'), "the menu's entries stay; only the name is replaced")
}

/** Intent: a course saved privately replays offline the same; nothing saved names a student or shows a grade. */
async function snapshotCases(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'past-course-'))
  try {
    const live = courseRoutes()
    const words = await readD2lPrivateWords(COURSE.courseUrl, ctxFor(fakeFetch(live)))
    assert.ok(words)
    const snap = await snapshotPastCourse({
      source: d2lCourseSource,
      course: COURSE,
      fetch: fakeFetch(live),
      readDocument: pdfText,
      scrubber: createScrubber(words, D2L_GRADE_KEYS),
      dir,
      origin: ORIGIN,
      signal: new AbortController().signal
    })
    assert.ok(snap)
    assert.deepEqual(snap.replay.differences, [], 'the snapshot replays the same course')
    assert.equal(snap.replay.same, true)
    assert.equal(snap.replay.misses, 0)
    assert.equal(snap.leftOutPrivate, 1, 'the document whose text names students is left out, counted once though linked twice')
    assert.equal(snap.leftOutTooLarge, 0)
    assert.deepEqual([snap.live.activities, snap.live.dated, snap.live.files], [3, 3, 5], 'the essay, the discussion and the quiz, all dated; the five file topics')
    assert.equal(snap.replay.files, 3, 'the left-out document, at both its places, is what the replay does not read (a "#" or a name in a file name is no obstacle)')

    const saved = filesUnder(dir).map((f) => readFileSync(f, 'utf8')).join('\n')
    for (const w of PRIVATE) assert.ok(!saved.includes(w), `nothing saved holds "${w}"`)
    for (const kept of [
      'Instructor: Peer Classmate4. Read the field guide',
      "Peer Classmate1's field notes from the lab",
      "Reply to Peer Classmate2 or another classmate. You will need two replies. Peer Classmate5's summary",
      'led by Peer Classmate3',
      // a roster: known names replaced, and so are the names next to them that no record holds
      'LAB GROUP 1: Peer K., Peer P., Peer T., Peer O.',
      'LAB GROUP 2: Student K., Peer, Peer M. S.',
      "Study with Peer Classmate2's notes",
      '2025-09-20T09:59:00.000Z',
      '%PDF notes'
    ]) {
      assert.ok(saved.includes(kept), `the course's own words stay: "${kept}"`)
    }

    const items = JSON.parse(readFileSync(join(dir, 'items.json'), 'utf8')) as Array<{ id: string; title: string; url: string; dueAt?: string }>
    assert.deepEqual(
      items.map((i) => [i.id, i.dueAt]).sort(),
      [
        ['assignment_501', '2025-09-20T09:59:00.000Z'],
        ['discussion_701', '2025-09-13T09:59:00.000Z'],
        ['quiz_801', '2025-09-15T09:59:00.000Z']
      ],
      'every dated activity, ready for the page capture'
    )
    assert.equal(items.find((i) => i.id === 'assignment_501')?.url, FOLDER_PAGE)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

/**
 * Intent (a bug courses saved from a live portal showed): a Word file or a slide deck is saved byte
 * for byte when its text names no one and left out when it does, as a PDF is; an answer that never
 * arrived is not saved as an empty file. Before, every Office type was rewritten as text: decks
 * were saved damaged or empty, and a syllabus naming its teacher was saved instead of left out.
 */
async function officeFileCases(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'past-course-office-'))
  try {
    // real Office files, written by the app's own exporters
    const deck = buildPptxBuffer({
      title: 'Week 2: Primary Succession',
      subtitle: 'Lecture slides',
      kind: 'presentation',
      slides: [
        { heading: 'Pioneer species', bullets: ['Lichens and mosses break down bare rock', 'Soil forms over decades'], speakerNotes: 'Start from the lava flow photo.' },
        { heading: 'Climax community', bullets: ['A stable forest after centuries', 'Disturbance resets the sequence'], speakerNotes: '' }
      ],
      sections: [],
      citations: [],
      humanStepsRemaining: []
    })
    const syllabus = buildDocxBuffer({
      title: 'Invented Ecology 210 Syllabus',
      subtitle: '',
      kind: 'paper',
      slides: [],
      sections: [{ heading: 'Contact', paragraphs: ['Instructor: Iris Moon. Office hours Tuesday 2 to 4 PM in the field station.'] }],
      citations: [],
      humanStepsRemaining: []
    })
    const file = (name: string): string => `/content/enforced/5150-ECO210/${name}`
    const live = courseRoutes()
    live[`${API}/content/toc`] = {
      status: 200,
      body: {
        Modules: [
          {
            ModuleId: 20,
            Title: 'Week 2: Succession',
            SortOrder: 0,
            IsHidden: false,
            IsLocked: false,
            Description: rt(''),
            Modules: [],
            Topics: [
              { TopicId: 201, TypeIdentifier: 'File', Title: 'Week 2 Slides', Url: file('Week%202%20Slides.pptx'), SortOrder: 0, IsHidden: false, Description: rt('') },
              { TopicId: 202, TypeIdentifier: 'File', Title: 'Syllabus', Url: file('Syllabus.docx'), SortOrder: 1, IsHidden: false, Description: rt('') },
              { TopicId: 203, TypeIdentifier: 'File', Title: 'Field Trip Deck', Url: file('Field%20Trip%20Deck.pptx'), SortOrder: 2, IsHidden: false, Description: rt('') }
            ]
          }
        ]
      }
    }
    live[`${ORIGIN}${file('Week%202%20Slides.pptx')}`] = { status: 200, body: deck, mime: PPTX_TYPE }
    live[`${ORIGIN}${file('Syllabus.docx')}`] = { status: 200, body: syllabus, mime: DOCX_TYPE }
    const portal = fakeFetch(live)
    // the session fetch's answer to a file over its size limit: the status, no body
    const refused = `${ORIGIN}${file('Field%20Trip%20Deck.pptx')}`
    const fetch: PortalFetch = {
      get: async (url, signal) => (url === refused ? { ok: false, status: 200, mime: PPTX_TYPE, bytes: null, error: 'too large', finalUrl: url } : portal.get(url, signal))
    }
    const words = await readD2lPrivateWords(COURSE.courseUrl, ctxFor(fakeFetch(live)))
    assert.ok(words)
    const snap = await snapshotPastCourse({ source: d2lCourseSource, course: COURSE, fetch, readDocument, scrubber: createScrubber(words, D2L_GRADE_KEYS), dir, origin: ORIGIN, signal: new AbortController().signal })
    assert.ok(snap)

    const manifest = JSON.parse(readFileSync(join(dir, 'snapshot.json'), 'utf8')) as { responses: Array<{ path: string; file: string }> }
    const savedAt = (name: string): Buffer | null => {
      const hit = manifest.responses.find((r) => r.path === `/content/enforced/5150-ECO210/${name}`)
      return hit ? readFileSync(join(dir, hit.file)) : null
    }
    assert.ok(savedAt('Week 2 Slides.pptx')?.equals(deck), 'the deck that names no one is saved byte for byte')
    assert.equal(savedAt('Syllabus.docx'), null, 'the syllabus naming its teacher is left out')
    assert.equal(snap.leftOutPrivate, 1)
    assert.equal(savedAt('Field Trip Deck.pptx'), null, 'a deck refused as too large is not saved as an empty file')
    assert.equal(snap.notFetched, 1)
    assert.deepEqual([snap.replay.same, snap.replay.misses], [true, 0], 'the replay reads what the live read did, and asks for nothing unsaved but what was left out or never arrived')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Intent: the pages of a past course are saved with the same names and grades taken out, a list
 * page's too: a live assignment list drew the student's score with each part in its own element,
 * and the score was kept (a bug courses saved from a live portal showed).
 */
function captureStoreCases(): void {
  const dir = mkdtempSync(join(tmpdir(), 'past-capture-'))
  try {
    const store = new CourseCaptureStore(dir, { course: COURSE.name, courseUrl: COURSE.courseUrl, assignments: [{ id: 'assignment_501', title: 'Essay 1', url: FOLDER_PAGE, itemType: 'Assignment', isDeliverable: false }] }, createScrubber(WORDS, D2L_GRADE_KEYS))
    store.scope = 'rules:assignment_501'
    const page = {
      url: FOLDER_PAGE,
      title: 'Essay 1 - Maile Kahale',
      html: '<header><d2l-profile-image><template shadowrootmode="open"><div class="initials"><!--?lit$1$-->MK </div></template></d2l-profile-image><span class="d2l-navigation-s-personal-menu">Maile Kahale</span></header><main><h1>Essay 1</h1><p>Read Noa Kealoha\'s notes.</p><p>Score 8.5 / 10</p><p>Due Sep 20</p></main>' +
        '<table><tr><th>Essay 1</th><td><label id="z_j">8.5</label><label id="z_k"> / </label><label id="z_l">10</label><label id="z_m"> - </label><label id="z_n">85 %</label></td></tr>' +
        '<tr><th>Essay 1 (late)</th><td>8.5&nbsp;/&nbsp;10</td></tr></table>',
      frames: [{ i: 0, url: null, html: '<p>Feedback for MAILE: 85 %</p>' }]
    }
    assert.ok(store.putPage(FOLDER_PAGE, JSON.stringify(page)))
    store.save()
    const saved = filesUnder(dir).map((f) => readFileSync(f, 'utf8')).join('\n')
    // a grade is looked for as a number of its own: the index's creation time ("…:28.512Z") holds "8.5"
    const holds = (w: string): boolean => (/^\d/.test(w) ? new RegExp(`(?<![\\d.])${w.replace(/\./g, '\\.')}(?![\\d])`).test(saved) : saved.includes(w))
    for (const w of ['Maile', 'MAILE', 'Kahale', 'MK', 'Noa', 'Kealoha', '8.5', '85 %']) assert.ok(!holds(w), `nothing saved holds "${w}"`)
    for (const kept of ['<!--?lit$1$-->SO </div>', 'Essay 1 - Student One', '<h1>Essay 1</h1>', 'Score – / 10', '<label id="z_j">–</label><label id="z_k"> / </label><label id="z_l">10</label>', '<td>–&nbsp;/&nbsp;10</td>', 'Due Sep 20', 'Feedback for STUDENT: –']) assert.ok(saved.includes(kept), `kept: "${kept}"`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const suite: TestSuite = {
  name: 'past course read',
  run: async (ctx) => {
    ctx.step?.('sign-in window')
    signInWindowCases()
    ctx.step?.('enrollments')
    await enrollmentCases()
    ctx.step?.('private words')
    await privateWordsCases()
    ctx.step?.('scrubber')
    scrubberCases()
    ctx.step?.('snapshot')
    await snapshotCases()
    ctx.step?.('office files')
    await officeFileCases()
    ctx.step?.('capture store')
    captureStoreCases()
  }
}
