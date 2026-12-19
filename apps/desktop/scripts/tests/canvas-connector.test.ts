/**
 * Canvas LMS read-only course connector (portal/course/connectors/canvas.ts, R2 contract, roadmap A5).
 * An invented host and an invented course served from an in-memory map: zero network. Checks the
 * tree it builds (order, kinds, stable ids, merges of module items with the lists, groups for what
 * no module holds, descriptions + links, due dates, hidden), paging, the `while(1);` prefix, a site
 * that only looks like Canvas, reading files / pages / the syllabus, and the exact set of requests
 * (GET only, never an address that marks progress, posts or starts an attempt).
 */
import assert from 'node:assert/strict'
import { applyCanvasSubmissions, canvasCourseFromUrl, canvasCourseSource, canvasHandIn } from '../../electron/services/autofill/portal/course/connectors/canvas'
import { dueItemsFromTree } from '../../electron/services/autofill/portal/course/course-due-list'
import { d2lCourseSource } from '../../electron/services/autofill/portal/course/connectors/d2l'
import { courseSourceFor } from '../../electron/services/autofill/portal/course/course-context'
import { selectForAssignment } from '../../electron/services/autofill/portal/course/course-select'
import type {
  CourseDueItem,
  CourseNode,
  CourseSourceContext,
  CourseTree,
  DocumentReader,
  PortalFetch,
  PortalFetchResult
} from '../../electron/services/autofill/portal/course/course-source'
import type { TestSuite } from './suites'

const ORIGIN = 'https://learn.example.edu'
const CID = '77'
const COURSE = { name: 'Invented Ecology 210', courseUrl: `${ORIGIN}/courses/${CID}` }
const API = `${ORIGIN}/api/v1/courses/${CID}`
const P1 = 'per_page=100&page=1'
const P2 = 'per_page=100&page=2'

type Answer = { status: number; body: unknown; mime?: string; prefix?: string }

function fakeFetch(routes: Record<string, Answer>): PortalFetch & { requested: string[] } {
  const requested: string[] = []
  return {
    requested,
    get: async (url: string): Promise<PortalFetchResult> => {
      requested.push(url)
      const a = routes[url]
      if (!a) return { ok: false, status: 404, mime: 'text/html', bytes: Buffer.from('<html>Page Not Found</html>') }
      const isText = typeof a.body === 'string' || Buffer.isBuffer(a.body)
      const raw = Buffer.isBuffer(a.body) ? a.body : Buffer.from((a.prefix ?? '') + (isText ? (a.body as string) : JSON.stringify(a.body)))
      return { ok: a.status >= 200 && a.status < 300, status: a.status, mime: a.mime ?? (isText ? 'text/html' : 'application/json'), bytes: raw, finalUrl: url }
    }
  }
}

const readCalls: Array<{ name: string; baseUrl?: string; text: string }> = []
const fakeReader: DocumentReader = async (bytes, nameOrMime, opts) => {
  readCalls.push({ name: nameOrMime, baseUrl: opts?.baseUrl, text: bytes.toString('utf8') })
  return { text: `TEXT OF ${nameOrMime}: ${bytes.toString('utf8')}`, quality: 'text', kind: nameOrMime === 'text/html' ? 'html' : 'pdf', byteLength: bytes.length }
}

function ctxFor(fetch: PortalFetch, logs: string[] = [], signal = new AbortController().signal): CourseSourceContext {
  return { fetch, readDocument: fakeReader, signal, onLog: (level, msg) => logs.push(`${level} ${msg}`) }
}

// ── The invented course ──────────────────────────────────────────────────────────────────────

const courseInfo = {
  id: 77,
  name: 'Invented Ecology 210',
  course_code: 'ECO-210',
  syllabus_body: '<h2>Course syllabus</h2><p>Grading: two essays and a final paper.</p>'
}

function modules(): unknown {
  return [
    // Listed out of order on purpose: position decides
    { id: 12, position: 2, name: 'Week 2: Populations (opens later)', unlock_at: '2099-01-01T00:00:00Z', items_count: 120 },
    {
      id: 11,
      position: 1,
      name: 'Week 1: Getting Started',
      unlock_at: null,
      items_count: 9,
      items: [
        { id: 105, position: 5, type: 'Assignment', title: 'Essay 1', content_id: 301, html_url: `${ORIGIN}/courses/${CID}/modules/items/105`, url: `${API}/assignments/301`, content_details: { due_at: '2027-02-01T05:59:00Z', locked_for_user: false } },
        { id: 101, position: 1, type: 'SubHeader', title: 'Readings', indent: 0 },
        { id: 102, position: 2, type: 'File', title: 'Week 1 Notes', content_id: 501, html_url: `${ORIGIN}/courses/${CID}/modules/items/102`, url: `${API}/files/501`, content_details: { locked_for_user: false } },
        { id: 103, position: 3, type: 'Page', title: 'Welcome Letter', page_url: 'welcome-letter', html_url: `${ORIGIN}/courses/${CID}/modules/items/103`, url: `${API}/pages/welcome-letter` },
        { id: 104, position: 4, type: 'ExternalUrl', title: 'Intro Video', external_url: 'https://video.example.org/watch?v=abc', html_url: `${ORIGIN}/api/v1/courses/${CID}/module_item_redirect/104` },
        { id: 106, position: 6, type: 'Discussion', title: 'Week 1 Discussion', content_id: 401, html_url: `${ORIGIN}/courses/${CID}/modules/items/106` },
        { id: 107, position: 7, type: 'Quiz', title: 'Week 1 Quiz', content_id: 601, html_url: `${ORIGIN}/courses/${CID}/modules/items/107`, content_details: { due_at: '2027-01-20T12:00:00Z' } },
        { id: 108, position: 8, type: 'ExternalTool', title: 'Publisher Homework', content_id: 9, external_url: 'https://tool.example.com/launch', html_url: `${ORIGIN}/courses/${CID}/modules/items/108` },
        { id: 109, position: 9, type: 'File', title: 'Lecture Recording', content_id: 502, html_url: `${ORIGIN}/courses/${CID}/modules/items/109` },
        { id: 110, position: 10, type: 'File', title: 'Week 1 Notes (again)', content_id: 501, html_url: `${ORIGIN}/courses/${CID}/modules/items/110` }
      ]
    }
  ]
}

function assignmentsPage1(): unknown[] {
  const list: unknown[] = [
    {
      id: 301,
      name: 'Essay 1 (list name)',
      description:
        '<p>Write <i>500</i> words on a local habitat. See <a href="https://docs.example.org/d/prompt">the prompt doc</a>.</p>' +
        '<iframe title="Class board" src="https://board.example.org/embed/xyz"></iframe>',
      due_at: '2027-02-01T05:59:00Z',
      html_url: `${ORIGIN}/courses/${CID}/assignments/301`,
      published: true,
      locked_for_user: false,
      submission_types: ['online_upload'],
      rubric_settings: { title: 'Essay Rubric' },
      rubric: [
        {
          description: 'Thesis',
          long_description: 'States a clear claim',
          points: 10,
          ratings: [
            { description: 'Excellent', points: 10, long_description: 'Clear, arguable thesis' },
            { description: 'Weak', points: 2, long_description: 'No thesis' }
          ]
        }
      ]
    },
    { id: 302, name: 'Final Paper', description: '<p>Submit the final paper as a PDF.</p>', due_at: '2027-05-10T23:59:00Z', html_url: `${ORIGIN}/courses/${CID}/assignments/302`, published: true, submission_types: ['online_upload'], allowed_extensions: ['PDF', '.pdf', 'not a type!'] },
    { id: 303, name: 'Week 1 Discussion', description: '<p>Respond to two classmates.</p>', due_at: '2027-01-15T06:00:00Z', html_url: `${ORIGIN}/courses/${CID}/assignments/303`, published: true, submission_types: ['discussion_topic'], discussion_topic: { id: 401 } },
    { id: 304, name: 'Week 1 Quiz', description: '', due_at: '2027-01-20T12:00:00Z', html_url: `${ORIGIN}/courses/${CID}/assignments/304`, published: true, submission_types: ['online_quiz'], quiz_id: 601 },
    { id: 305, name: 'Checkpoint Quiz', description: '<p>Ten questions on chapter two.</p>', due_at: null, html_url: `${ORIGIN}/courses/${CID}/assignments/305`, published: true, submission_types: ['external_tool'], is_quiz_lti_assignment: true },
    { id: 306, name: 'Locked Lab', description: null, html_url: `${ORIGIN}/courses/${CID}/assignments/306`, published: true, locked_for_user: true, submission_types: ['online_upload'] }
  ]
  for (let i = 0; list.length < 100; i++) {
    list.push({ id: 1000 + i, name: `Practice Set ${i + 1}`, description: '', html_url: `${ORIGIN}/courses/${CID}/assignments/${1000 + i}`, published: true, submission_types: ['online_text_entry'] })
  }
  return list
}

function fullRoutes(): Record<string, Answer> {
  return {
    [`${API}?include[]=syllabus_body`]: { status: 200, body: courseInfo, prefix: 'while(1);' },
    [`${API}/modules?include[]=items&include[]=content_details&${P1}`]: { status: 200, body: modules(), prefix: 'while(1);' },
    [`${API}/modules/12/items?include[]=content_details&${P1}`]: {
      status: 200,
      body: [{ id: 120, position: 1, type: 'Page', title: 'Future Slides', page_url: 'future-slides', content_details: { locked_for_user: true } }]
    },
    [`${API}/assignments?${P1}`]: { status: 200, body: assignmentsPage1() },
    [`${API}/assignments?${P2}`]: {
      status: 200,
      body: [{ id: 999, name: 'Late Addition Reflection', description: '<p>One page.</p>', due_at: '2027-04-01T12:00:00Z', html_url: `${ORIGIN}/courses/${CID}/assignments/999`, published: true, submission_types: ['online_text_entry'] }]
    },
    [`${API}/discussion_topics?${P1}`]: {
      status: 200,
      body: [
        {
          id: 401,
          title: 'Week 1 Discussion (list)',
          message: '<p>Respond to <b>two</b> classmates. Use <a href="https://board.example.org/b/abc">the board</a>.</p>',
          html_url: `${ORIGIN}/courses/${CID}/discussion_topics/401`,
          assignment_id: 303,
          published: true,
          locked_for_user: false,
          attachments: [{ id: 503, display_name: 'Prompt Sheet.docx', filename: 'Prompt+Sheet.docx', 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }]
        },
        { id: 402, title: 'Introductions', message: '<p>Say hello.</p>', html_url: `${ORIGIN}/courses/${CID}/discussion_topics/402`, assignment_id: null, published: true }
      ]
    },
    [`${API}/quizzes?${P1}`]: {
      status: 200,
      body: [
        { id: 601, title: 'Week 1 Quiz', description: '<p>You have <b>one</b> attempt.</p>', html_url: `${ORIGIN}/courses/${CID}/quizzes/601`, due_at: '2027-01-20T12:00:00Z', published: true, locked_for_user: false },
        { id: 602, title: 'Closed Practice Quiz', description: '', html_url: `${ORIGIN}/courses/${CID}/quizzes/602`, published: true, locked_for_user: true }
      ]
    },
    [`${API}/pages?${P1}`]: {
      status: 200,
      body: [
        { page_id: 1, url: 'welcome-letter', title: 'Welcome Letter', published: true, front_page: true },
        { page_id: 2, url: 'course-policies', title: 'Course Policies', published: true, front_page: false }
      ]
    },
    [`${API}/files?${P1}`]: {
      status: 200,
      body: [
        { id: 501, display_name: 'Week 1 Notes.pdf', filename: 'Week+1+Notes.pdf', 'content-type': 'application/pdf', locked: false, locked_for_user: false },
        { id: 502, display_name: 'lecture.mp4', filename: 'lecture.mp4', 'content-type': 'video/mp4' },
        { id: 503, display_name: 'Prompt Sheet.docx', filename: 'Prompt+Sheet.docx', 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
        { id: 504, display_name: 'Reading Packet', filename: 'Reading+Packet.pdf', 'content-type': 'application/pdf' }
      ]
    },
    // readItem
    [`${ORIGIN}/courses/${CID}/files/501/download?download_frd=1&preview=1`]: { status: 200, body: Buffer.from('notes-bytes'), mime: 'application/pdf' },
    [`${ORIGIN}/courses/${CID}/files/504/download?download_frd=1&preview=1`]: { status: 200, body: '<html><form>Log in</form></html>', mime: 'text/html' },
    [`${API}/pages/welcome-letter`]: { status: 200, body: { page_id: 1, url: 'welcome-letter', title: 'Welcome Letter', body: '<p>Welcome! See <a href="/courses/77/files/501">the notes</a>.</p>' }, prefix: 'while(1);' }
  }
}

function byId(tree: CourseTree, id: string): CourseNode {
  const n = tree.nodes.find((x) => x.id === id)
  assert.ok(n, `node ${id} present (have: ${tree.nodes.map((x) => x.id).join(', ')})`)
  return n
}

function childrenIds(tree: CourseTree, parentId: string | null): string[] {
  return tree.nodes.filter((n) => n.parentId === parentId).sort((a, b) => a.order - b.order).map((n) => n.id)
}

/** Every request is a read of the course API or one file's bytes; none marks, posts or starts anything. */
function assertReadOnly(requested: string[]): void {
  for (const url of requested) {
    const u = new URL(url)
    assert.equal(u.origin, ORIGIN, `same site: ${url}`)
    assert.ok(
      u.pathname.startsWith(`/api/v1/courses/${CID}`) || new RegExp(`^/courses/${CID}/files/\\d+/download$`).test(u.pathname),
      `only the course API or a file's bytes: ${url}`
    )
    assert.ok(!/\/(done|mark_read|read|read_all|submissions|quiz_submissions|module_item_redirect|preview_url|take|start)(\/|$)/.test(u.pathname), `no marking/attempt address: ${url}`)
    assert.ok(!/\/modules\/items\//.test(u.pathname), `a module item's own address is never requested: ${url}`)
    if (/\/files\/\d+\/download$/.test(u.pathname)) assert.equal(u.searchParams.get('preview'), '1', 'a file is fetched without counting as a view')
  }
}

// ── Cases ────────────────────────────────────────────────────────────────────────────────────

function canServeCases(): void {
  for (const u of [`${ORIGIN}/courses/${CID}`, `${ORIGIN}/courses/${CID}/modules`, `${ORIGIN}/courses/${CID}/assignments/301?module_item_id=105`]) {
    assert.equal(canvasCourseSource.canServe(u), true, `serves ${u}`)
    assert.equal(canvasCourseFromUrl(u)?.courseId, CID)
  }
  for (const u of [
    `${ORIGIN}/d2l/home/4242`,
    `${ORIGIN}/d2l/le/content/4242/Home`,
    `${ORIGIN}/courses`,
    `${ORIGIN}/courses/abc`,
    `${ORIGIN}/my/courses/5`,
    `${ORIGIN}/courses/12abc`,
    'not an address',
    'ftp://learn.example.edu/courses/5'
  ]) {
    assert.equal(canvasCourseSource.canServe(u), false, `does not serve ${u}`)
  }
  // Registered after D2L; a D2L address still goes to D2L, a Canvas one to Canvas
  assert.equal(courseSourceFor(`${ORIGIN}/d2l/home/4242`), d2lCourseSource)
  assert.equal(courseSourceFor(`${ORIGIN}/courses/${CID}/modules`), canvasCourseSource)
}

async function fullCourseCase(): Promise<CourseTree> {
  const fetch = fakeFetch(fullRoutes())
  const logs: string[] = []
  const tree = await canvasCourseSource.listCourse(COURSE, ctxFor(fetch, logs))
  assert.ok(tree, `tree read: ${logs.join(' | ')}`)
  assert.equal(tree.sourceId, 'canvas')
  assert.equal(tree.version, 1)
  assert.equal(tree.courseName, COURSE.name)
  assert.equal(tree.courseUrl, COURSE.courseUrl)

  // Exact set of requests, every one a GET of a read address (PortalFetch has no other method)
  assert.deepEqual(
    [...fetch.requested].sort(),
    [
      `${API}?include[]=syllabus_body`,
      `${API}/modules?include[]=items&include[]=content_details&${P1}`,
      `${API}/modules/12/items?include[]=content_details&${P1}`,
      `${API}/assignments?${P1}`,
      `${API}/assignments?${P2}`,
      `${API}/discussion_topics?${P1}`,
      `${API}/quizzes?${P1}`,
      `${API}/pages?${P1}`,
      `${API}/files?${P1}`
    ].sort()
  )
  assertReadOnly(fetch.requested)

  // Parents before children; ids unique; orders dense from 0 per parent
  const seen = new Set<string>()
  for (const n of tree.nodes) {
    assert.ok(!seen.has(n.id), `unique id ${n.id}`)
    if (n.parentId) assert.ok(seen.has(n.parentId), `parent before child: ${n.id}`)
    seen.add(n.id)
  }
  for (const p of [null, ...tree.nodes.map((n) => n.id)]) {
    const orders = tree.nodes.filter((n) => n.parentId === p).map((n) => n.order)
    assert.deepEqual(orders, orders.map((_, i) => i), `siblings of ${p} listed in order from 0`)
  }

  // Shape and order: syllabus, modules by position, then the groups for what no module holds
  assert.deepEqual(childrenIds(tree, null), [
    'file:syllabus',
    'module:11',
    'module:12',
    'module:assignments',
    'module:discussions',
    'module:quizzes',
    'module:pages',
    'module:files'
  ])
  assert.deepEqual(childrenIds(tree, 'module:11'), [
    'other:101',
    'file:501',
    'file:page-welcome-letter',
    'link:104',
    'assignment:301',
    'discussion:401',
    'quiz:601',
    'tool:108',
    'file:502'
  ])
  assert.ok(!tree.nodes.some((n) => n.title === 'Week 1 Notes (again)'), 'the same file placed twice keeps its first place')
  assert.deepEqual(childrenIds(tree, 'module:12'), ['file:page-future-slides'], 'items of a large module read from its own list')

  // Syllabus: a plain title, readable
  const syl = byId(tree, 'file:syllabus')
  assert.equal(syl.kind, 'file')
  assert.equal(syl.title, 'Syllabus')
  assert.equal(syl.readable, true)

  // Kinds and readability
  const sub = byId(tree, 'other:101')
  assert.equal(sub.kind, 'other')
  assert.equal(sub.readable, false)
  assert.equal(sub.url, undefined, 'a sub-header has no address')
  const notes = byId(tree, 'file:501')
  assert.equal(notes.kind, 'file')
  assert.equal(notes.title, 'Week 1 Notes')
  assert.equal(notes.fileName, 'Week 1 Notes.pdf')
  assert.equal(notes.readable, true)
  assert.equal(notes.url, `${ORIGIN}/courses/${CID}/files/501`)
  assert.ok(notes.altUrls?.includes(`${ORIGIN}/courses/${CID}/modules/items/102`))
  assert.ok(notes.altUrls?.includes(`${ORIGIN}/courses/${CID}/files/501/download`))
  const page = byId(tree, 'file:page-welcome-letter')
  assert.equal(page.kind, 'file')
  assert.equal(page.readable, true, 'a page is read as an HTML document')
  assert.equal(page.url, `${ORIGIN}/courses/${CID}/pages/welcome-letter`)
  const video = byId(tree, 'link:104')
  assert.equal(video.kind, 'link')
  assert.equal(video.url, 'https://video.example.org/watch?v=abc', 'the outside address, never the redirect that marks the item read')
  assert.ok(!JSON.stringify(tree).includes('module_item_redirect'), 'no redirect address anywhere in the tree')
  assert.equal(video.readable, false)
  const tool = byId(tree, 'tool:108')
  assert.equal(tool.kind, 'tool')
  assert.deepEqual(tool.altUrls, ['https://tool.example.com/launch'])
  assert.equal(byId(tree, 'file:502').readable, false, 'a video is not readable')
  assert.equal(byId(tree, 'file:502').fileName, 'lecture.mp4')

  // Assignment merged with its list record: description whole + links, rubric, due date, addresses
  const essay = byId(tree, 'assignment:301')
  assert.equal(essay.title, 'Essay 1', 'module item title kept')
  assert.equal(essay.readable, false)
  assert.equal(
    essay.description,
    'Write 500 words on a local habitat. See the prompt doc.\n\nRubric: Essay Rubric\n- Thesis (10 pts): States a clear claim\n  Excellent, 10 pts: Clear, arguable thesis\n  Weak, 2 pts: No thesis'
  )
  assert.deepEqual(essay.descriptionLinks, [
    { text: 'the prompt doc', href: 'https://docs.example.org/d/prompt' },
    { text: 'Class board', href: 'https://board.example.org/embed/xyz' }
  ])
  assert.equal(essay.dueAt, '2027-02-01T05:59:00.000Z')
  assert.equal(essay.url, `${ORIGIN}/courses/${CID}/assignments/301`)
  assert.deepEqual(essay.altUrls, [`${ORIGIN}/courses/${CID}/modules/items/105`])
  assert.ok(!essay.hidden)

  // Graded discussion: one node, the topic's prompt, the assignment's due date, its attachment
  const disc = byId(tree, 'discussion:401')
  assert.equal(disc.kind, 'discussion')
  assert.equal(disc.description, 'Respond to two classmates. Use the board.')
  assert.deepEqual(disc.descriptionLinks, [{ text: 'the board', href: 'https://board.example.org/b/abc' }])
  assert.equal(disc.dueAt, '2027-01-15T06:00:00.000Z')
  assert.equal(disc.url, `${ORIGIN}/courses/${CID}/discussion_topics/401`)
  assert.ok(disc.altUrls?.includes(`${ORIGIN}/courses/${CID}/assignments/303`), 'its assignment address opens the same item')
  assert.ok(!tree.nodes.some((n) => n.id === 'assignment:303'), 'the graded discussion is not also an assignment')
  assert.deepEqual(childrenIds(tree, 'discussion:401'), ['file:503'])
  assert.equal(byId(tree, 'file:503').fileName, 'Prompt Sheet.docx')
  assert.equal(byId(tree, 'file:503').readable, true)

  // Classic quiz: one node, its description, due date; the quiz's assignment is not listed again
  const quiz = byId(tree, 'quiz:601')
  assert.equal(quiz.kind, 'quiz')
  assert.equal(quiz.readable, false)
  assert.equal(quiz.description, 'You have one attempt.')
  assert.equal(quiz.dueAt, '2027-01-20T12:00:00.000Z')
  assert.equal(quiz.url, `${ORIGIN}/courses/${CID}/quizzes/601`)
  assert.ok(!tree.nodes.some((n) => n.id === 'assignment:304'))

  // Outside every module: still in the tree, under groups
  const groupA = childrenIds(tree, 'module:assignments')
  assert.equal(groupA[0], 'assignment:302')
  assert.ok(groupA.includes('assignment:306'))
  assert.equal(groupA[groupA.length - 1], 'assignment:999', 'second page of the assignments list read')
  assert.equal(groupA.length, 100 - 4 + 1, 'every assignment not placed by a module, across both pages')
  const paper = byId(tree, 'assignment:302')
  assert.equal(paper.title, 'Final Paper')
  assert.equal(paper.description, 'Submit the final paper as a PDF.')
  assert.equal(paper.dueAt, '2027-05-10T23:59:00.000Z')
  assert.equal(paper.url, `${ORIGIN}/courses/${CID}/assignments/302`)
  assert.equal(byId(tree, 'assignment:306').hidden, true, 'locked for the student → hidden')
  assert.deepEqual(childrenIds(tree, 'module:discussions'), ['discussion:402'])
  assert.deepEqual(childrenIds(tree, 'module:quizzes'), ['quiz:602', 'quiz:assignment-305'])
  assert.equal(byId(tree, 'quiz:602').hidden, true)
  assert.equal(byId(tree, 'quiz:assignment-305').description, 'Ten questions on chapter two.')
  assert.equal(byId(tree, 'quiz:assignment-305').url, `${ORIGIN}/courses/${CID}/assignments/305`)
  assert.deepEqual(childrenIds(tree, 'module:pages'), ['file:page-course-policies'])
  assert.deepEqual(childrenIds(tree, 'module:files'), ['file:504'], 'files placed elsewhere are not listed again')
  assert.equal(byId(tree, 'file:504').fileName, 'Reading Packet.pdf', 'name with extension from the stored file name')

  // Hidden: a module not yet open and what is in it
  assert.equal(byId(tree, 'module:12').hidden, true)
  assert.equal(byId(tree, 'file:page-future-slides').hidden, true)
  assert.ok(!byId(tree, 'module:11').hidden)

  // Logs: counts and titles only, no query string
  assert.ok(logs.some((l) => /^info canvas: read "Invented Ecology 210": 4 modules|^info canvas: read "Invented Ecology 210"/.test(l)), logs.join('\n'))
  assert.ok(!logs.some((l) => l.includes('?')), `no query strings in logs: ${logs.join(' | ')}`)

  // Ids are the same on a second read
  const again = await canvasCourseSource.listCourse(COURSE, ctxFor(fakeFetch(fullRoutes())))
  assert.deepEqual(again?.nodes.map((n) => n.id), tree.nodes.map((n) => n.id), 'stable ids')

  // The selection works on this tree: an assignment outside every module is placed by its address,
  // and the syllabus is found by its plain title
  const sel = selectForAssignment(tree, {
    title: 'Final Paper',
    url: `${ORIGIN}/courses/${CID}/assignments/302`,
    pageText: 'Submit the final paper as a PDF.',
    isDeliverable: true
  })
  assert.equal(sel.placement.nodeId, 'assignment:302')
  assert.equal(sel.placement.how, 'address')
  assert.ok(sel.picks.some((p) => p.nodeId === 'file:syllabus' && p.role === 'syllabus'), JSON.stringify(sel.picks))
  return tree
}

async function pagingCases(): Promise<void> {
  // A page that repeats the first (a server that ignores `page`) ends the read with a warning
  const hundred = Array.from({ length: 100 }, (_, i) => ({ id: 5000 + i, name: `Item ${i}`, submission_types: ['none'] }))
  const logs: string[] = []
  const fetch = fakeFetch({
    [`${API}?include[]=syllabus_body`]: { status: 200, body: { id: 77, name: 'x' } },
    [`${API}/assignments?${P1}`]: { status: 200, body: hundred },
    [`${API}/assignments?${P2}`]: { status: 200, body: hundred }
  })
  const tree = await canvasCourseSource.listCourse(COURSE, ctxFor(fetch, logs))
  assert.ok(tree)
  assert.equal(childrenIds(tree, 'module:assignments').length, 100)
  assert.ok(!fetch.requested.includes(`${API}/assignments?per_page=100&page=3`), 'stopped at the repeated page')
  assert.ok(logs.some((l) => /assignments: page 2 repeated earlier entries/.test(l)), logs.join('\n'))
  assert.equal(logs.filter((l) => /modules not available \(status 404\)/.test(l)).length, 1, 'a list turned off is logged once')
  assertReadOnly(fetch.requested)

  // The page cap is logged, not silent
  let n = 0
  const endless: PortalFetch = {
    get: async (url) => {
      if (url === `${API}?include[]=syllabus_body`) return { ok: true, status: 200, mime: 'application/json', bytes: Buffer.from('{"id":77}') }
      if (!url.startsWith(`${API}/files?`)) return { ok: false, status: 404, mime: 'text/html', bytes: Buffer.from('') }
      const body = Array.from({ length: 100 }, () => ({ id: ++n, display_name: `f${n}.pdf`, 'content-type': 'application/pdf' }))
      return { ok: true, status: 200, mime: 'application/json', bytes: Buffer.from(JSON.stringify(body)) }
    }
  }
  const capLogs: string[] = []
  const capped = await canvasCourseSource.listCourse(COURSE, ctxFor(endless, capLogs))
  assert.ok(capped)
  assert.ok(capLogs.some((l) => /files: stopped after 100 pages \(10000 entries\)/.test(l)), capLogs.join('\n'))
}

async function notCanvasCases(): Promise<void> {
  const other = { ...COURSE, courseUrl: `${ORIGIN}/courses/5` }
  const probe = `${ORIGIN}/api/v1/courses/5?include[]=syllabus_body`
  // An HTML page (another site, or a sign-in page) at the API address
  const htmlSite = fakeFetch({ [probe]: { status: 200, body: '<!DOCTYPE html><html><body>Our courses</body></html>' } })
  const logs: string[] = []
  assert.equal(await canvasCourseSource.listCourse(other, ctxFor(htmlSite, logs)), null, 'HTML → null')
  assert.deepEqual(htmlSite.requested, [probe], 'nothing more is asked of a site that is not Canvas')
  assert.ok(!logs.some((l) => l.startsWith('warn')), 'quietly')
  // Nothing there
  const missing = fakeFetch({})
  assert.equal(await canvasCourseSource.listCourse(other, ctxFor(missing)), null, '404 → null')
  assert.equal(missing.requested.length, 1)
  // JSON, but not this course's record
  const wrongJson = fakeFetch({ [probe]: { status: 200, body: { courses: [] } } })
  assert.equal(await canvasCourseSource.listCourse(other, ctxFor(wrongJson)), null, 'other JSON → null')
  const wrongId = fakeFetch({ [probe]: { status: 200, body: { id: 6, name: 'Another' } } })
  assert.equal(await canvasCourseSource.listCourse(other, ctxFor(wrongId)), null, 'another id → null')
  const unauthorized = fakeFetch({ [probe]: { status: 401, body: { errors: [{ message: 'user authorization required' }] } } })
  assert.equal(await canvasCourseSource.listCourse(other, ctxFor(unauthorized)), null, '401 → null')
  // A fetch that throws never escapes; an aborted read asks nothing
  const throwing: PortalFetch = { get: async () => { throw new Error('tab closed') } }
  assert.equal(await canvasCourseSource.listCourse(other, ctxFor(throwing)), null)
  const ac = new AbortController()
  ac.abort()
  const none = fakeFetch(fullRoutes())
  assert.equal(await canvasCourseSource.listCourse(COURSE, ctxFor(none, [], ac.signal)), null)
  assert.equal(none.requested.length, 0)
  // Not a course address at all
  assert.equal(await canvasCourseSource.listCourse({ ...COURSE, courseUrl: `${ORIGIN}/d2l/home/4242` }, ctxFor(none)), null)
  assert.equal(none.requested.length, 0)
}

async function readItemCases(tree: CourseTree): Promise<void> {
  const fetch = fakeFetch(fullRoutes())
  const logs: string[] = []
  readCalls.length = 0

  const notes = await canvasCourseSource.readItem(tree, byId(tree, 'file:501'), ctxFor(fetch, logs))
  assert.ok(notes)
  assert.equal(notes.nodeId, 'file:501')
  assert.equal(notes.doc.text, 'TEXT OF Week 1 Notes.pdf: notes-bytes')
  assert.equal(readCalls[0].baseUrl, `${ORIGIN}/courses/${CID}/files/501`)

  const page = await canvasCourseSource.readItem(tree, byId(tree, 'file:page-welcome-letter'), ctxFor(fetch, logs))
  assert.ok(page)
  assert.equal(readCalls[1].name, 'text/html')
  assert.equal(readCalls[1].text, '<p>Welcome! See <a href="/courses/77/files/501">the notes</a>.</p>', 'the page body whole, as HTML')
  assert.equal(readCalls[1].baseUrl, `${ORIGIN}/courses/${CID}/pages/welcome-letter`, 'links come back absolute')

  const syl = await canvasCourseSource.readItem(tree, byId(tree, 'file:syllabus'), ctxFor(fetch, logs))
  assert.ok(syl)
  assert.equal(readCalls[2].text, courseInfo.syllabus_body)
  assert.equal(readCalls[2].name, 'text/html')

  // A sign-in page instead of a PDF is not the file; a missing file is null
  assert.equal(await canvasCourseSource.readItem(tree, byId(tree, 'file:504'), ctxFor(fetch, logs)), null)
  assert.equal(await canvasCourseSource.readItem(tree, byId(tree, 'file:503'), ctxFor(fetch, logs)), null, '404 → null')
  assert.equal(readCalls.length, 3, 'neither reached the document reader')

  assert.deepEqual(fetch.requested, [
    `${ORIGIN}/courses/${CID}/files/501/download?download_frd=1&preview=1`,
    `${API}/pages/welcome-letter`,
    `${API}?include[]=syllabus_body`,
    `${ORIGIN}/courses/${CID}/files/504/download?download_frd=1&preview=1`,
    `${ORIGIN}/courses/${CID}/files/503/download?download_frd=1&preview=1`
  ])
  assertReadOnly(fetch.requested)

  // Nodes whose whole content is their description, and media, are never fetched
  const before = fetch.requested.length
  for (const id of ['assignment:301', 'discussion:401', 'quiz:601', 'module:11', 'link:104', 'tool:108', 'other:101', 'file:502']) {
    assert.equal(await canvasCourseSource.readItem(tree, byId(tree, id), ctxFor(fetch, logs)), null, `${id} → null`)
  }
  assert.equal(fetch.requested.length, before, 'no request for nodes with nothing to fetch')
  assert.ok(!logs.some((l) => l.includes('?') || l.includes('Log in')), `no query strings or bodies in logs: ${logs.join(' | ')}`)
}

/**
 * What is due with the student's own state: the assignment list read with the student's hand-ins
 * speaks for assignments, graded discussions and quizzes alike. Done, excused, locked, not yet open,
 * the last date for hand-ins; an activity with no record keeps what the tree says.
 */
async function dueCases(tree: CourseTree): Promise<void> {
  const NOW = Date.parse('2027-01-10T00:00:00Z')
  const item = (id: string, kind: CourseDueItem['kind'], dueAt?: string): CourseDueItem => ({ id, kind, title: id, ...(dueAt ? { dueAt } : {}) })
  const activities = [
    item('assignment:1', 'assignment', '2027-01-05T00:00:00.000Z'),
    item('assignment:2', 'assignment', '2027-01-12T00:00:00.000Z'),
    item('discussion:40', 'discussion', '2027-01-13T00:00:00.000Z'),
    item('quiz:60', 'quiz', '2027-01-14T00:00:00.000Z'),
    item('assignment:5', 'assignment', '2027-01-15T00:00:00.000Z'),
    item('assignment:6', 'assignment', '2027-01-02T00:00:00.000Z'),
    item('assignment:7', 'assignment', '2027-03-01T00:00:00.000Z'),
    item('assignment:8', 'assignment'),
    item('assignment:9', 'assignment', '2027-01-20T00:00:00.000Z')
  ]
  const { items, joined } = applyCanvasSubmissions(
    activities,
    [
      { id: 1, submission: { workflow_state: 'submitted', submitted_at: '2027-01-04T10:00:00Z' } },
      { id: 2, lock_at: '2027-01-14T00:00:00Z', submission: { workflow_state: 'unsubmitted', submitted_at: null } },
      { id: 30, submission_types: ['discussion_topic'], discussion_topic: { id: 40 }, submission: { workflow_state: 'graded', submitted_at: '2027-01-09T08:00:00Z' } },
      { id: 31, quiz_id: 60, submission: { workflow_state: 'graded', submitted_at: null, missing: true } },
      { id: 5, submission: { workflow_state: 'unsubmitted', excused: true } },
      { id: 6, lock_at: '2027-01-03T00:00:00Z', locked_for_user: true, submission: { workflow_state: 'unsubmitted' } },
      { id: 7, unlock_at: '2027-02-20T00:00:00Z', submission: { workflow_state: 'unsubmitted' } },
      { id: 8, due_at: '2027-01-18T05:00:00Z', submission: { workflow_state: 'pending_review' } }
    ],
    NOW
  )
  const of = (id: string): CourseDueItem => items.find((i) => i.id === id)!
  assert.equal(joined, 8, 'eight activities have a record; the ninth keeps what the tree says')
  assert.deepEqual([of('assignment:1').done, of('assignment:1').canSubmit, of('assignment:1').stateFrom], [true, true, 'canvas'], 'handed in')
  assert.deepEqual([of('assignment:2').done, of('assignment:2').canSubmit, of('assignment:2').closesAt], [false, true, '2027-01-14T00:00:00.000Z'], 'open, with its last date')
  assert.equal(of('discussion:40').done, true, 'a graded discussion is found by its topic')
  assert.equal(of('quiz:60').done, false, 'graded as missing is not done: the work was never handed in')
  assert.deepEqual([of('assignment:5').exempt, of('assignment:5').done], [true, undefined], 'excused')
  assert.deepEqual([of('assignment:6').done, of('assignment:6').canSubmit], [false, false], 'locked for this student: no longer taken')
  assert.equal(of('assignment:7').hidden, true, 'not open yet')
  assert.deepEqual([of('assignment:8').done, of('assignment:8').dueAt], [true, '2027-01-18T05:00:00.000Z'], 'a date the tree lacked comes from the record')
  assert.deepEqual(of('assignment:9'), activities[8], 'no record: untouched, no state')
  assert.equal(applyCanvasSubmissions(activities, [{ id: 1 }], NOW).items[0].done, undefined, 'a record without the student’s hand-in says nothing about done')

  // Through the reader: one more GET of the assignment list, nothing that marks or starts anything
  const routes = fullRoutes()
  routes[`${API}/assignments?include[]=submission&include[]=submission_comments&${P1}`] = {
    status: 200,
    body: [
      { id: 301, due_at: '2027-02-01T05:59:00Z', submission: { workflow_state: 'submitted', submitted_at: '2027-01-30T01:00:00Z' } },
      { id: 302, due_at: '2027-05-10T23:59:00Z', submission: { workflow_state: 'unsubmitted' } }
    ]
  }
  const fetch = fakeFetch(routes)
  const logs: string[] = []
  const due = await canvasCourseSource.listDue!(COURSE, ctxFor(fetch, logs), tree)
  assert.ok(due, 'the due list is read')
  assert.equal(due!.find((d) => d.id === 'assignment:301')?.done, true)
  assert.equal(due!.find((d) => d.id === 'assignment:302')?.done, false)
  assert.ok(due!.every((d) => d.dueAt), 'only dated activities are listed')
  assert.deepEqual(fetch.requested, [`${API}/assignments?include[]=submission&include[]=submission_comments&${P1}`], 'with a tree in hand: one request')
  assertReadOnly(fetch.requested)

  // The list not available (turned off, signed out): dates only, no state, no failure
  const bare = await canvasCourseSource.listDue!(COURSE, ctxFor(fakeFetch({}), logs), tree)
  assert.ok(bare && bare.length > 0 && bare.every((d) => d.done === undefined && d.stateFrom === undefined), 'dates only when the hand-ins cannot be read')
}

/**
 * How each activity is handed in (`handIn`), from the assignment records' `submission_types` and
 * `allowed_extensions`; a discussion or quiz with no record of its own by its kind. Facts only.
 */
function handInCases(tree: CourseTree): void {
  assert.deepEqual(byId(tree, 'assignment:301').handIn, ['file'], 'online_upload → a file')
  assert.equal(byId(tree, 'assignment:301').handInFileTypes, undefined, 'no limit on file types: none listed')
  assert.deepEqual([byId(tree, 'assignment:302').handIn, byId(tree, 'assignment:302').handInFileTypes], [['file'], ['pdf']], 'allowed types, lower case, no dot, no repeats, nothing that is not a type')
  assert.deepEqual(byId(tree, 'discussion:401').handIn, ['post'], 'a graded discussion: a post')
  assert.deepEqual(byId(tree, 'quiz:601').handIn, ['quiz'], 'a quiz')
  assert.deepEqual(byId(tree, 'quiz:assignment-305').handIn, ['tool'], 'its record says an outside tool: the record, not the kind')
  assert.deepEqual(byId(tree, 'assignment:1000').handIn, ['text'], 'online_text_entry → typed text')
  // The due list carries it; a discussion or quiz with no record states it by its kind
  const due = dueItemsFromTree(tree, { includeUndated: true })
  assert.deepEqual(due.find((d) => d.id === 'assignment:301')?.handIn, ['file'])
  assert.deepEqual(due.find((d) => d.id === 'assignment:302')?.handInFileTypes, ['pdf'])
  assert.deepEqual(due.find((d) => d.id === 'quiz:602')?.handIn, ['quiz'], 'a quiz with no assignment record: by its kind')
  // Several ways allowed; kinds with no place in the closed list are left out; nothing known → nothing
  assert.deepEqual(canvasHandIn({ submission_types: ['online_text_entry', 'online_upload', 'online_url'], allowed_extensions: ['docx'] }), { handIn: ['text', 'file'], handInFileTypes: ['docx'] })
  assert.deepEqual(canvasHandIn({ submission_types: ['on_paper'] }), { handIn: ['none'] })
  assert.deepEqual(canvasHandIn({ submission_types: ['media_recording'] }), {}, 'no place in the list: the data says nothing that decides')
  assert.deepEqual(canvasHandIn({ submission_types: ['online_text_entry'], allowed_extensions: ['pdf'] }), { handIn: ['text'] }, 'file types only with a file hand-in')
  assert.deepEqual(canvasHandIn(null), {})
  // The due list's own read of the records fills a hand-in the tree lacked
  const { items } = applyCanvasSubmissions([{ id: 'assignment:9', kind: 'assignment', title: 'x' }], [{ id: 9, submission_types: ['online_text_entry'] }])
  assert.deepEqual(items[0].handIn, ['text'])
}

export const suite: TestSuite = {
  name: 'Canvas course connector (read-only tree + items)',
  run: async () => {
    canServeCases()
    const tree = await fullCourseCase()
    await pagingCases()
    await notCanvasCases()
    await readItemCases(tree)
    await dueCases(tree)
    handInCases(tree)
    console.log('  ✓ canvas connector: course probe (+ while(1); prefix), ordered modules, item kinds, list merges, groups outside modules, descriptions + rubric + links, due dates, hidden, paging + cap, not-Canvas → null, readItem file/page/syllabus, read-only request set, hand-in from submission types')
  }
}
