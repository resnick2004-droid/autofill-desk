/**
 * D2L Brightspace read-only course connector (portal/course/connectors/d2l.ts, R2 contract).
 * An invented host and an invented course served from an in-memory map: zero network. Checks the
 * tree it builds (ordering, kinds, activity merge, groups, descriptions, hidden flags), quiz paging,
 * tools turned off, a sign-in page instead of data, reading files, and the exact set of requests.
 */
import assert from 'node:assert/strict'
import {
  d2lCourseFromUrl,
  d2lFolderHandIn,
  d2lStoredFileUrl,
  d2lCourseSource,
  extractHtmlLinks,
  htmlToPlainText,
  parseD2lQuickLink
} from '../../electron/services/autofill/portal/course/connectors/d2l'
import type {
  CourseNode,
  CourseSourceContext,
  CourseTree,
  DocumentReader,
  PortalFetch,
  PortalFetchResult
} from '../../electron/services/autofill/portal/course/course-source'
import { dueItemsFromTree } from '../../electron/services/autofill/portal/course/course-due-list'
import type { TestSuite } from './suites'

const ORIGIN = 'https://lms.example.edu'
const OU = '4242'
const COURSE = { name: 'Invented Studies 101', courseUrl: `${ORIGIN}/d2l/home/${OU}` }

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

const readCalls: Array<{ name: string; baseUrl?: string; text: string }> = []
const fakeReader: DocumentReader = async (bytes, nameOrMime, opts) => {
  readCalls.push({ name: nameOrMime, baseUrl: opts?.baseUrl, text: bytes.toString('utf8') })
  return { text: `TEXT OF ${nameOrMime}: ${bytes.toString('utf8')}`, quality: 'text', kind: 'pdf', pages: 1, byteLength: bytes.length }
}

function ctxFor(fetch: PortalFetch, logs: string[] = [], signal = new AbortController().signal): CourseSourceContext {
  return { fetch, readDocument: fakeReader, signal, onLog: (level, msg) => logs.push(`${level} ${msg}`) }
}

const ql = (type: string, rcodeKey = 'rcode'): string =>
  `/d2l/common/dialogs/quickLink/quickLink.d2l?ou=${OU}&type=${type}&${rcodeKey}=INV-${type}-1&srcou=${OU}`

const rt = (Text: string, Html = ''): { Text: string; Html: string } => ({ Text, Html })

function toc(): unknown {
  return {
    Modules: [
      {
        ModuleId: 10,
        Title: 'Week 1: Foundations',
        SortOrder: 2,
        IsHidden: false,
        IsLocked: false,
        Description: rt('Read the chapter before class.'),
        Modules: [
          {
            ModuleId: 11,
            Title: 'Readings and Activities',
            SortOrder: 0,
            IsHidden: false,
            Description: rt(''),
            Modules: [
              {
                ModuleId: 12,
                Title: 'Deep Dive',
                SortOrder: 0,
                IsHidden: false,
                Description: rt(''),
                Modules: [],
                Topics: [{ TopicId: 120, TypeIdentifier: 'File', Title: 'Case Study', Url: '/content/enforced/4242-INV101/case%20study.docx', SortOrder: 0, IsHidden: false, Description: rt('') }]
              }
            ],
            Topics: [
              { TopicId: 110, TypeIdentifier: 'Link', Title: 'Week 1 Discussion', Url: ql('discuss', 'rCode'), ToolItemId: 701, ActivityType: 9, SortOrder: 1, IsHidden: false, Description: rt('') },
              { TopicId: 111, TypeIdentifier: 'Link', Title: 'Week 1 Quiz', Url: ql('quiz'), ToolItemId: 801, SortOrder: 2, IsHidden: false, Description: rt('') },
              { TopicId: 112, TypeIdentifier: 'Link', Title: 'Publisher Homework', Url: ql('lti'), ToolItemId: 55, SortOrder: 3, IsHidden: false, Description: rt('') },
              { TopicId: 113, TypeIdentifier: 'Link', Title: 'Week 1 To-Do', Url: ql('checklist'), ToolItemId: 66, SortOrder: 4, IsHidden: false, Description: rt('') },
              { TopicId: 114, TypeIdentifier: 'Link', Title: 'Course Survey', Url: ql('survey'), ToolItemId: 77, SortOrder: 5, IsHidden: false, Description: rt('') }
            ]
          }
        ],
        Topics: [
          { TopicId: 100, TypeIdentifier: 'File', Title: 'Week 1 Notes', Url: '/content/enforced/4242-INV101/Week%201%20Notes.pdf', SortOrder: 1, IsHidden: false, IsBroken: false, Description: rt('') },
          { TopicId: 101, TypeIdentifier: 'Link', Title: 'Intro Video', Url: 'https://video.example.org/watch?v=abc', SortOrder: 3, IsHidden: false, Description: rt('') },
          { TopicId: 102, TypeIdentifier: 'Link', Title: 'Essay 1 Upload', Url: ql('dropbox'), ToolItemId: 501, ActivityType: 3, SortOrder: 2, IsHidden: false, Description: rt('Topic text that the folder replaces') },
          { TopicId: 103, TypeIdentifier: 'File', Title: 'Lecture Recording', Url: '/content/enforced/4242-INV101/lecture.mp4', SortOrder: 4, IsHidden: false, Description: rt('') },
          { TopicId: 104, TypeIdentifier: 'Link', Title: 'Essay 1 Upload (again)', Url: ql('dropbox'), ToolItemId: 501, SortOrder: 5, IsHidden: false, Description: rt('') }
        ]
      },
      {
        ModuleId: 20,
        Title: 'Start Here',
        SortOrder: 1,
        IsHidden: false,
        Description: rt(
          '',
          '<p>Welcome&nbsp;to <b>class</b></p><ul><li>One</li><li>Two &amp; three</li></ul><script>alert(1)</script><style>p{}</style>' +
            '<a href="/d2l/le/content/4242/viewContent/100/View">Week 1 Notes</a> <a href="https://board.example.org/b/xyz">Class Board</a> ' +
            '<a href="javascript:void(0)">x</a><a href="mailto:prof@example.edu">mail</a><a href="">empty</a>'
        ),
        Modules: [],
        Topics: []
      },
      {
        ModuleId: 30,
        Title: 'Week 9 (not yet released)',
        SortOrder: 3,
        IsHidden: true,
        Description: rt(''),
        Modules: [],
        Topics: [{ TopicId: 300, TypeIdentifier: 'File', Title: 'Future Slides', Url: '/content/enforced/4242-INV101/future.pptx', SortOrder: 0, IsHidden: false, Description: rt('') }]
      }
    ]
  }
}

function folders(): unknown {
  return [
    {
      Id: 501,
      Name: 'Essay 1 (list name)',
      CustomInstructions: rt('', '<p>Write <i>500</i> words. See <a href="https://docs.example.org/d/prompt">the prompt doc</a>.</p>'),
      Attachments: [{ FileId: 9001, FileName: 'Essay Prompt.pdf', Size: 1200 }],
      LinkAttachments: [{ LinkId: 1, LinkName: 'Style guide', Href: 'https://style.example.org/guide' }],
      DueDate: '2027-02-01T05:59:00.000Z',
      IsHidden: false,
      ActivityId: 'x',
      Assessment: { ScoreDenominator: 100, Rubrics: [] },
      SubmissionType: 1
    },
    {
      Id: 502,
      Name: 'Final Paper',
      CustomInstructions: rt('Submit the final paper as a PDF.'),
      Attachments: [],
      LinkAttachments: [],
      DueDate: null,
      IsHidden: false,
      SubmissionType: 0,
      AllowableFileType: 5,
      CustomAllowableFileTypes: ['.PDF', 'docx'],
      Assessment: {
        ScoreDenominator: 50,
        Rubrics: [
          {
            RubricId: 3,
            Name: 'Paper Rubric',
            CriteriaGroups: [
              {
                Levels: [{ Name: 'Excellent', Points: 10 }, { Name: 'Weak', Points: 2 }],
                Criteria: [{ Name: 'Thesis', Cells: [{ Description: rt('Clear, arguable thesis') }, { Description: rt('No thesis') }] }]
              }
            ]
          }
        ]
      }
    },
    { Id: 503, Name: 'Draft folder (hidden)', CustomInstructions: rt(''), Attachments: [], IsHidden: true, DueDate: null }
  ]
}

function forums(): unknown {
  return [
    { ForumId: 61, Name: 'Weekly Discussions', Description: rt('Post weekly.'), IsHidden: false },
    { ForumId: 62, Name: 'Staff Only', Description: rt(''), IsHidden: true },
    { ForumId: 63, Name: 'Closed Forum', Description: rt(''), IsHidden: false }
  ]
}

function quizPage1(next: string | null): unknown {
  return {
    Objects: [
      {
        QuizId: 801,
        Name: 'Week 1 Quiz',
        IsActive: true,
        Description: { Text: rt('About chapter one.'), IsDisplayed: true },
        Instructions: { Text: rt('', '<p>You have <b>one</b> attempt.</p>'), IsDisplayed: true },
        DueDate: '2027-01-20T12:00:00Z'
      },
      { QuizId: 802, Name: 'Practice Quiz', IsActive: true, Description: { Text: rt('Hidden text'), IsDisplayed: false }, Instructions: { Text: rt('Practice only.'), IsDisplayed: true }, DueDate: null }
    ],
    Next: next
  }
}

function fullRoutes(): Record<string, Answer> {
  const v = '1.82'
  const api = `${ORIGIN}/d2l/api/le/${v}/${OU}`
  return {
    [`${ORIGIN}/d2l/api/versions/`]: {
      status: 200,
      body: [
        { ProductCode: 'lp', LatestVersion: '1.50', SupportedVersions: ['1.50'] },
        { ProductCode: 'le', LatestVersion: v, SupportedVersions: ['1.80', v] }
      ]
    },
    [`${api}/content/toc`]: { status: 200, body: toc() },
    [`${api}/dropbox/folders/`]: { status: 200, body: folders() },
    [`${api}/discussions/forums/`]: { status: 200, body: forums() },
    [`${api}/discussions/forums/61/topics/`]: {
      status: 200,
      body: [
        { TopicId: 701, ForumId: 61, Name: 'Week 1 Discussion (list)', Description: rt('Respond to two classmates.'), DueDate: '2027-01-15T06:00:00.000Z', IsHidden: false },
        { TopicId: 702, ForumId: 61, Name: 'Week 2 Discussion', Description: rt('', '<div>Share an example.</div>'), DueDate: null, IsHidden: false }
      ]
    },
    [`${api}/discussions/forums/62/topics/`]: { status: 200, body: [{ TopicId: 703, ForumId: 62, Name: 'Staff Thread', Description: rt(''), IsHidden: false }] },
    [`${api}/discussions/forums/63/topics/`]: { status: 403, body: '<html>Forbidden</html>' },
    [`${api}/quizzes/`]: { status: 200, body: quizPage1(`/d2l/api/le/${v}/${OU}/quizzes/?bookmark=802`) },
    [`${api}/quizzes/?bookmark=802`]: {
      status: 200,
      body: { Objects: [{ QuizId: 803, Name: 'Closed Quiz', IsActive: false, Description: { Text: rt(''), IsDisplayed: true }, Instructions: { Text: rt(''), IsDisplayed: true } }], Next: null }
    },
    [`${ORIGIN}/content/enforced/4242-INV101/Week%201%20Notes.pdf`]: { status: 200, body: Buffer.from('notes-bytes'), mime: 'application/pdf' },
    [`${api}/dropbox/folders/501/attachments/9001`]: { status: 200, body: Buffer.from('prompt-bytes'), mime: 'application/pdf' }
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

function canServeCases(): void {
  for (const u of [
    `${ORIGIN}/d2l/home/${OU}`,
    `${ORIGIN}/d2l/le/content/${OU}/Home`,
    `${ORIGIN}/d2l/lms/dropbox/user/folders_list.d2l?ou=${OU}&isprv=0`,
    `${ORIGIN}/d2l/le/${OU}/discussions/List`
  ]) {
    assert.equal(d2lCourseSource.canServe(u), true, `serves ${u}`)
    assert.equal(d2lCourseFromUrl(u)?.ou, OU, `ou of ${u}`)
  }
  assert.equal(d2lCourseFromUrl(`${ORIGIN}/d2l/lms/x.d2l?db=9&ou=${OU}`)?.ou, OU, '?ou= wins over other numbers')

  // A stored file's name can hold "#", "?" or "%": all of it is path, none of it address syntax.
  const hash = d2lStoredFileUrl('/content/enforced/9-C/Unit 2 Slides - #3, part 1.pdf', ORIGIN)
  assert.equal(hash?.hash, '')
  assert.equal(decodeURIComponent(hash!.pathname), '/content/enforced/9-C/Unit 2 Slides - #3, part 1.pdf')
  assert.equal(decodeURIComponent(d2lStoredFileUrl('/content/enforced/9-C/Why now?.pdf', ORIGIN)!.pathname), '/content/enforced/9-C/Why now?.pdf')
  assert.equal(d2lStoredFileUrl('/content/enforced/9-C/Why now?.pdf', ORIGIN)!.search, '')
  assert.equal(decodeURIComponent(d2lStoredFileUrl('/content/enforced/9-C/100% done.pdf', ORIGIN)!.pathname), '/content/enforced/9-C/100% done.pdf')
  // Already encoded: not encoded twice.
  assert.equal(d2lStoredFileUrl('/content/enforced/9-C/Week%201%20%231.pdf', ORIGIN)!.pathname, '/content/enforced/9-C/Week%201%20%231.pdf')
  assert.equal(d2lStoredFileUrl('https://elsewhere.example.test/a.pdf', ORIGIN), null)
  for (const u of [`${ORIGIN}/courses/12/modules`, `${ORIGIN}/d2l/home`, `${ORIGIN}/d2l/le/content/Home`, 'not an address', `${ORIGIN}/home/${OU}`]) {
    assert.equal(d2lCourseSource.canServe(u), false, `does not serve ${u}`)
  }
}

function helperCases(): void {
  const text = htmlToPlainText('<p>Hi&nbsp;there</p><script>bad()</script><style>.x{}</style><ul><li>A &amp; B</li><li>C&#39;s &#x2013; D</li></ul><div>End</div>')
  assert.equal(text, "Hi there\n\n- A & B\n- C's – D\n\nEnd")
  assert.ok(!/bad\(\)|\.x\{/.test(text), 'scripts and styles dropped')
  const links = extractHtmlLinks('<a href="/a?b=1&amp;c=2">One</a><a href="#top">t</a><a href=\'https://x.example.org/\'><img alt=""></a>', ORIGIN)
  assert.deepEqual(links, [
    { text: 'One', href: `${ORIGIN}/a?b=1&c=2` },
    { text: 'https://x.example.org/', href: 'https://x.example.org/' }
  ])
  // An embedded frame is a link to what it shows (instructions that only embed their board)
  assert.deepEqual(
    extractHtmlLinks('<p>Post below.</p><iframe title="Class board" src="https://board.example.org/embed/abc" width="100%"></iframe><iframe src="about:blank"></iframe>', ORIGIN),
    [{ text: 'Class board', href: 'https://board.example.org/embed/abc' }]
  )
  assert.equal(
    extractHtmlLinks('<a href="https://board.example.org/embed/abc">The board</a><iframe src="https://board.example.org/embed/abc"></iframe>', ORIGIN).length,
    1,
    'a frame showing an address already linked is not listed twice'
  )
  const q = parseD2lQuickLink(`/d2l/common/dialogs/quickLink/quickLink.d2l?ou=${OU}&type=dropbox&rCode=R-1&srcou=${OU}`, ORIGIN)
  assert.deepEqual(q, { type: 'dropbox', url: `${ORIGIN}/d2l/common/dialogs/quickLink/quickLink.d2l?ou=${OU}&type=dropbox&rCode=R-1` })
  assert.equal(parseD2lQuickLink('https://elsewhere.example.org/d2l/common/dialogs/quickLink/quickLink.d2l?type=quiz', ORIGIN), null)
}

async function fullCourseCase(): Promise<CourseTree> {
  const fetch = fakeFetch(fullRoutes())
  const logs: string[] = []
  const tree = await d2lCourseSource.listCourse(COURSE, ctxFor(fetch, logs))
  assert.ok(tree, 'tree read')
  assert.equal(tree.sourceId, 'd2l')
  assert.equal(tree.version, 1)
  assert.equal(tree.courseName, COURSE.name)
  assert.equal(tree.courseUrl, COURSE.courseUrl)

  // Exact set of requests: only the listed GET-able addresses, with the discovered version.
  const api = `${ORIGIN}/d2l/api/le/1.82/${OU}`
  assert.deepEqual(
    [...fetch.requested].sort(),
    [
      `${ORIGIN}/d2l/api/versions/`,
      `${api}/content/toc`,
      `${api}/dropbox/folders/`,
      `${api}/discussions/forums/`,
      `${api}/discussions/forums/61/topics/`,
      `${api}/discussions/forums/62/topics/`,
      `${api}/discussions/forums/63/topics/`,
      `${api}/quizzes/`,
      `${api}/quizzes/?bookmark=802`
    ].sort()
  )

  // Parents before children; ids unique; orders dense from 0 per parent.
  const seen = new Set<string>()
  for (const n of tree.nodes) {
    assert.ok(!seen.has(n.id), `unique id ${n.id}`)
    if (n.parentId) assert.ok(seen.has(n.parentId), `parent before child: ${n.id}`)
    seen.add(n.id)
  }
  for (const p of [null, ...tree.nodes.map((n) => n.id)]) {
    const orders: number[] = tree.nodes.filter((n) => n.parentId === p).map((n) => n.order)
    assert.deepEqual(orders, orders.map((_, i) => i), `siblings of ${p} listed in order from 0`)
  }

  // Ordering: top level by SortOrder, then the groups; modules and topics interleave.
  assert.deepEqual(childrenIds(tree, null), ['module:20', 'module:10', 'module:30', 'module:assignments', 'module:discussions', 'module:quizzes'])
  assert.deepEqual(childrenIds(tree, 'module:10'), ['module:11', 'file:100', 'assignment:501', 'link:101', 'file:103'])
  assert.deepEqual(childrenIds(tree, 'module:11'), ['module:12', 'discussion:701', 'quiz:801', 'tool:112', 'checklist:113', 'other:114'])
  assert.deepEqual(childrenIds(tree, 'module:12'), ['file:120'])

  // Files
  const notes = byId(tree, 'file:100')
  assert.equal(notes.kind, 'file')
  assert.equal(notes.readable, true)
  assert.equal(notes.fileName, 'Week 1 Notes.pdf')
  assert.equal(notes.url, `${ORIGIN}/d2l/le/content/${OU}/viewContent/100/View`)
  assert.deepEqual(notes.altUrls, [`${ORIGIN}/content/enforced/4242-INV101/Week%201%20Notes.pdf`])
  assert.equal(byId(tree, 'file:120').fileName, 'case study.docx')
  assert.equal(byId(tree, 'file:103').readable, false, 'media file is not readable')

  // Outside link
  const video = byId(tree, 'link:101')
  assert.equal(video.kind, 'link')
  assert.equal(video.url, 'https://video.example.org/watch?v=abc')
  assert.equal(video.readable, false)

  // Activity kinds by quickLink type
  assert.equal(byId(tree, 'tool:112').kind, 'tool')
  assert.equal(byId(tree, 'checklist:113').kind, 'checklist')
  assert.equal(byId(tree, 'other:114').kind, 'other')
  assert.ok(byId(tree, 'tool:112').altUrls?.[0].includes('type=lti'))
  assert.ok(!byId(tree, 'tool:112').altUrls?.[0].includes('srcou'), 'only identifying parameters kept')

  // Activity merge by ToolItemId: list's description, due date, attachments; duplicate link dropped
  const essay = byId(tree, 'assignment:501')
  assert.equal(essay.parentId, 'module:10')
  assert.equal(essay.title, 'Essay 1 Upload')
  assert.equal(essay.kind, 'assignment')
  assert.equal(essay.readable, false)
  assert.equal(essay.description, 'Write 500 words. See the prompt doc.')
  assert.deepEqual(essay.descriptionLinks, [
    { text: 'the prompt doc', href: 'https://docs.example.org/d/prompt' },
    { text: 'Style guide', href: 'https://style.example.org/guide' }
  ])
  assert.equal(essay.dueAt, '2027-02-01T05:59:00.000Z')
  assert.equal(essay.url, `${ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=501&ou=${OU}`)
  assert.ok(essay.altUrls?.includes(`${ORIGIN}/d2l/le/content/${OU}/viewContent/102/View`))
  assert.equal(tree.nodes.filter((n) => n.id === 'assignment:501').length, 1)
  assert.ok(!tree.nodes.some((n) => n.title === 'Essay 1 Upload (again)'), 'second link to the same activity dropped')
  const att = byId(tree, 'file:att-501-9001')
  assert.equal(att.parentId, 'assignment:501')
  assert.equal(att.readable, true)
  assert.equal(att.fileName, 'Essay Prompt.pdf')

  const disc = byId(tree, 'discussion:701')
  assert.equal(disc.description, 'Respond to two classmates.')
  assert.equal(disc.dueAt, '2027-01-15T06:00:00.000Z')
  assert.equal(disc.url, `${ORIGIN}/d2l/le/${OU}/discussions/topics/701/View`)

  const quiz = byId(tree, 'quiz:801')
  assert.equal(quiz.readable, false)
  assert.equal(quiz.description, 'About chapter one.\n\nYou have one attempt.')
  assert.equal(quiz.url, `${ORIGIN}/d2l/lms/quizzing/user/quiz_summary.d2l?qi=801&ou=${OU}`)
  assert.equal(quiz.dueAt, '2027-01-20T12:00:00.000Z')

  // Unlinked activities land in groups
  assert.deepEqual(childrenIds(tree, 'module:assignments'), ['assignment:502', 'assignment:503'])
  const paper = byId(tree, 'assignment:502')
  assert.equal(paper.title, 'Final Paper')
  assert.match(paper.description ?? '', /^Submit the final paper as a PDF\.\n\nRubric: Paper Rubric\n- Thesis\n {2}Excellent, 10 pts: Clear, arguable thesis/)
  assert.equal(byId(tree, 'assignment:503').hidden, true)
  assert.deepEqual(childrenIds(tree, 'module:discussions'), ['module:forum-61', 'module:forum-62'])
  assert.equal(byId(tree, 'module:forum-61').description, 'Post weekly.')
  assert.deepEqual(childrenIds(tree, 'module:forum-61'), ['discussion:702'])
  assert.equal(byId(tree, 'discussion:702').description, 'Share an example.')
  assert.equal(byId(tree, 'module:forum-62').hidden, true)
  assert.equal(byId(tree, 'discussion:703').hidden, true, 'topic of a hidden forum is hidden')
  assert.deepEqual(childrenIds(tree, 'module:quizzes'), ['quiz:802', 'quiz:803'], 'quiz Next page followed')
  assert.equal(byId(tree, 'quiz:802').description, 'Practice only.', 'undisplayed description left out')
  assert.equal(byId(tree, 'quiz:803').hidden, true, 'inactive quiz is hidden')

  // Html-only description converted, links extracted
  const start = byId(tree, 'module:20')
  assert.equal(start.description, 'Welcome to class\n\n- One\n- Two & three\nWeek 1 Notes Class Board xmailempty')
  assert.deepEqual(start.descriptionLinks, [
    { text: 'Week 1 Notes', href: `${ORIGIN}/d2l/le/content/${OU}/viewContent/100/View` },
    { text: 'Class Board', href: 'https://board.example.org/b/xyz' }
  ])
  assert.equal(byId(tree, 'module:10').description, 'Read the chapter before class.')

  // Hidden
  assert.equal(byId(tree, 'module:30').hidden, true)
  assert.equal(byId(tree, 'file:300').hidden, true, 'content of a hidden module is hidden')
  assert.ok(!byId(tree, 'module:10').hidden)
  assert.ok(!byId(tree, 'file:100').hidden)

  // The 403 forum is logged once, without a query string or body text
  const forbidden = logs.filter((l) => l.includes('Closed Forum'))
  assert.equal(forbidden.length, 1, logs.join('\n'))
  assert.match(forbidden[0], /status 403/)
  assert.ok(!logs.some((l) => l.includes('?') || l.includes('Forbidden')), `no query strings/body in logs: ${logs.join(' | ')}`)
  return tree
}

async function fallbackVersionCase(): Promise<void> {
  const api = `${ORIGIN}/d2l/api/le/1.100/${OU}`
  const fetch = fakeFetch({
    [`${ORIGIN}/d2l/api/versions/`]: { status: 500, body: '<html>error</html>' },
    [`${api}/content/toc`]: { status: 200, body: { Modules: [{ ModuleId: 1, Title: 'Only Module', SortOrder: 0, IsHidden: false, Description: rt(''), Modules: [], Topics: [] }] } },
    [`${api}/dropbox/folders/`]: { status: 403, body: '<html>Forbidden</html>' },
    [`${api}/discussions/forums/`]: { status: 404, body: '' },
    [`${api}/quizzes/`]: { status: 403, body: '' }
  })
  const logs: string[] = []
  const tree = await d2lCourseSource.listCourse({ ...COURSE, courseUrl: `${ORIGIN}/d2l/le/content/${OU}/Home` }, ctxFor(fetch, logs))
  assert.ok(tree, 'falls back to the known version')
  assert.deepEqual(tree.nodes.map((n) => n.id), ['module:1'], 'tools turned off: no groups')
  assert.deepEqual(
    [...fetch.requested].sort(),
    [`${ORIGIN}/d2l/api/versions/`, `${api}/content/toc`, `${api}/dropbox/folders/`, `${api}/discussions/forums/`, `${api}/quizzes/`].sort()
  )
  assert.equal(logs.filter((l) => /upload folders not available \(status 403\)/.test(l)).length, 1)

  // Versions answering JSON without an `le` entry also falls back
  const noLe = fakeFetch({ [`${ORIGIN}/d2l/api/versions/`]: { status: 200, body: [{ ProductCode: 'lp', LatestVersion: '1.50' }] } })
  assert.equal(await d2lCourseSource.listCourse(COURSE, ctxFor(noLe)), null, 'toc missing at the fallback version → null')
  assert.ok(noLe.requested.includes(`${api}/content/toc`), 'tried the fallback version')
  assert.equal(noLe.requested.length, 2, 'gave up after the fallback toc')
}

async function tocFailureCases(): Promise<void> {
  const api = `${ORIGIN}/d2l/api/le/1.82/${OU}`
  const versions = { status: 200, body: [{ ProductCode: 'le', LatestVersion: '1.82' }] }
  const signIn = fakeFetch({
    [`${ORIGIN}/d2l/api/versions/`]: versions,
    [`${api}/content/toc`]: { status: 200, body: '<!DOCTYPE html><html><body><form action="/d2l/lp/auth/login">Sign in</form></body></html>' }
  })
  assert.equal(await d2lCourseSource.listCourse(COURSE, ctxFor(signIn)), null, 'sign-in page → null')
  assert.equal(signIn.requested.length, 2, 'no list requests after a failed toc')
  const unauthorized = fakeFetch({ [`${ORIGIN}/d2l/api/versions/`]: versions, [`${api}/content/toc`]: { status: 401, body: { Errors: [] } } })
  assert.equal(await d2lCourseSource.listCourse(COURSE, ctxFor(unauthorized)), null, '401 → null')
  const throwing: PortalFetch = { get: async () => { throw new Error('tab closed') } }
  assert.equal(await d2lCourseSource.listCourse(COURSE, ctxFor(throwing)), null, 'a throwing fetch never escapes')
  assert.equal(await d2lCourseSource.listCourse({ ...COURSE, courseUrl: `${ORIGIN}/courses/1` }, ctxFor(signIn)), null, 'not a D2L address → null')
  const ac = new AbortController()
  ac.abort()
  const none = fakeFetch(fullRoutes())
  assert.equal(await d2lCourseSource.listCourse(COURSE, ctxFor(none, [], ac.signal)), null, 'aborted → null')
  assert.equal(none.requested.length, 0, 'aborted → no requests')
}

async function readItemCases(tree: CourseTree): Promise<void> {
  const fetch = fakeFetch(fullRoutes())
  readCalls.length = 0
  const notes = await d2lCourseSource.readItem(tree, byId(tree, 'file:100'), ctxFor(fetch))
  assert.ok(notes)
  assert.equal(notes.nodeId, 'file:100')
  assert.equal(notes.doc.text, 'TEXT OF Week 1 Notes.pdf: notes-bytes')
  assert.equal(readCalls[0].baseUrl, `${ORIGIN}/content/enforced/4242-INV101/Week%201%20Notes.pdf`)

  const att = await d2lCourseSource.readItem(tree, byId(tree, 'file:att-501-9001'), ctxFor(fetch))
  assert.ok(att)
  assert.equal(att.doc.text, 'TEXT OF Essay Prompt.pdf: prompt-bytes')
  assert.deepEqual(fetch.requested, [
    `${ORIGIN}/content/enforced/4242-INV101/Week%201%20Notes.pdf`,
    `${ORIGIN}/d2l/api/le/1.82/${OU}/dropbox/folders/501/attachments/9001`
  ])

  // Not found → null; non-file kinds and a quiz are never fetched
  assert.equal(await d2lCourseSource.readItem(tree, byId(tree, 'file:120'), ctxFor(fetch)), null, '404 → null')
  const before = fetch.requested.length
  for (const id of ['quiz:801', 'assignment:501', 'discussion:701', 'module:10', 'link:101']) {
    assert.equal(await d2lCourseSource.readItem(tree, byId(tree, id), ctxFor(fetch)), null, `${id} → null`)
  }
  assert.equal(fetch.requested.length, before, 'no request for non-file nodes')
  // A content address on another origin is refused
  const foreign: CourseNode = { ...byId(tree, 'file:100'), altUrls: ['https://elsewhere.example.org/x.pdf'] }
  assert.equal(await d2lCourseSource.readItem(tree, foreign, ctxFor(fetch)), null)
  assert.equal(fetch.requested.length, before, 'no request to another origin')
}

/** How each upload folder is handed in (`SubmissionType`, `CustomAllowableFileTypes`); discussions and quizzes by kind. */
function handInCases(tree: CourseTree): void {
  assert.deepEqual(byId(tree, 'assignment:501').handIn, ['text'], 'SubmissionType 1: typed text')
  assert.equal(byId(tree, 'assignment:501').handInFileTypes, undefined)
  assert.deepEqual([byId(tree, 'assignment:502').handIn, byId(tree, 'assignment:502').handInFileTypes], [['file'], ['pdf', 'docx']], 'SubmissionType 0: a file, with its listed types')
  assert.equal(byId(tree, 'assignment:503').handIn, undefined, 'no SubmissionType: the data says nothing')
  assert.equal(byId(tree, 'discussion:701').handIn, undefined, 'the tree keeps only what a record states')
  const due = dueItemsFromTree(tree, { includeUndated: true })
  assert.deepEqual(due.find((d) => d.id === 'discussion:701')?.handIn, ['post'], 'a discussion is a post by its kind')
  assert.deepEqual(due.find((d) => d.id === 'quiz:801')?.handIn, ['quiz'], 'a quiz by its kind')
  assert.deepEqual(due.find((d) => d.id === 'assignment:502')?.handInFileTypes, ['pdf', 'docx'])
  assert.equal(due.find((d) => d.id === 'assignment:503')?.handIn, undefined)
  // On paper and observed in person: nothing handed in on the portal; an unknown number says nothing
  assert.deepEqual(d2lFolderHandIn({ SubmissionType: 2 }), { handIn: ['none'] })
  assert.deepEqual(d2lFolderHandIn({ SubmissionType: 3 }), { handIn: ['none'] })
  assert.deepEqual(d2lFolderHandIn({ SubmissionType: 9 }), {})
  assert.deepEqual(d2lFolderHandIn({ SubmissionType: 1, CustomAllowableFileTypes: ['pdf'] }), { handIn: ['text'] }, 'file types only with a file hand-in')
}

export const suite: TestSuite = {
  name: 'D2L course connector (read-only tree + items)',
  run: async () => {
    canServeCases()
    helperCases()
    const tree = await fullCourseCase()
    await fallbackVersionCase()
    await tocFailureCases()
    await readItemCases(tree)
    handInCases(tree)
    console.log('  ✓ d2l connector: version discovery + fallback, nested/ordered tree, topic kinds, activity merge, groups, Html descriptions + links, hidden, quiz paging, 403 lists, sign-in → null, readItem, exact request set, hand-in from upload folders')
  }
}
