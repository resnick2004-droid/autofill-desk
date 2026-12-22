/**
 * Course snapshots in the offline eval (eval/course-snapshot-fetch.ts, the `courseSnapshot` case
 * field in eval/case-files.ts, the `snapshot-miss` code in eval/report.ts, and the synthetic
 * course-first case in scripts/eval/synthetic-set.ts). Invented hosts and files only; zero network.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { courseSnapshotProblems, loadEvalSet, validateEvalCase } from '../../electron/services/autofill/eval/case-files'
import { normalizeForMatch } from '../../electron/services/autofill/eval/context-score'
import {
  createSnapshotPortalFetch,
  loadCourseSnapshot,
  resolveCourseSnapshotDir,
  type CourseSnapshotManifest
} from '../../electron/services/autofill/eval/course-snapshot-fetch'
import { buildCaseResult, formatEvalReport, summarize } from '../../electron/services/autofill/eval/report'
import { isFallbackLookupCall } from '../../electron/services/autofill/eval/llm-tap'
import { TASK_STEP_SYSTEM_INSTRUCTION } from '../../electron/services/autofill/portal-autopilot'
import { NAVIGATOR_SYSTEM_INSTRUCTION } from '../../electron/services/autofill/portal/fallback/ai-course-navigator'
import { JUDGE_SYSTEM_INSTRUCTION } from '../../electron/services/autofill/portal/fallback/grounding-judge'
import type { EvalCase, ExpectedSheet } from '../../electron/services/autofill/eval/types'
import { writeSyntheticSet } from '../eval/synthetic-set'
import type { SuiteContext, TestSuite } from './suites'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { handInOfCase } from '../../electron/services/autofill/eval/case-hand-in'
import { unmetTargets } from '../../electron/services/autofill/eval/delivery-score'
import { courseSourceFor } from '../../electron/services/autofill/portal/course/course-context'
import { detectDeliverablePage } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { stripNonAnswerControls } from '../../electron/services/autofill/portal/safety/non-answer-controls'
import { detectOpenWritingTask, restrictToWritingFields } from '../../electron/services/autofill/portal/writing/open-writing'

const ORIGIN = 'https://lms.snapshot-test.invalid'
const signal = new AbortController().signal

function writeSnapshot(dir: string, manifest: unknown, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true })
  for (const [name, body] of Object.entries(files)) {
    const full = join(dir, name)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, body)
  }
  writeFileSync(join(dir, 'snapshot.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest))
}

const text = (b: Buffer | null): string => (b ? b.toString('utf8') : '')

/**
 * The typed-text case, checked without running the eval: the Canvas reader reads its saved course
 * and finds the hand-in (as the runner does), the saved page goes through the product extractor,
 * the body is the rich-text editor and the comments box (the sheet's `leaveEmpty`) is never offered;
 * the sheet's delivery rule fails a run that writes into that box.
 */
async function textEntryCaseChecks(synRoot: string, ctx: SuiteContext): Promise<void> {
  const syn = loadEvalSet(synRoot)
  const te = syn.cases.find((c) => c.case.id === 'syn-text-entry-response')
  assert.ok(te && te.sheet && te.case.courseSnapshot)
  const dir = resolveCourseSnapshotDir(synRoot, te.case.courseSnapshot!)
  assert.ok(dir)
  assert.equal(courseSourceFor(te.case.courseUrl)?.id, 'canvas', 'a Canvas-shaped course')
  const handIn = await handInOfCase(te.case, dir)
  assert.deepEqual(handIn, { handIn: ['text'] }, 'the course data says it is typed on the portal')
  // The other course-first cases state nothing: their runs are unchanged
  for (const c of syn.cases.filter((x) => x.case.courseSnapshot && x.case.id !== te.case.id)) {
    assert.deepEqual(await handInOfCase(c.case, resolveCourseSnapshotDir(synRoot, c.case.courseSnapshot!)!), {}, c.case.id)
  }
  // The title alone names no kind of writing: the hand-in decides
  assert.equal(detectOpenWritingTask({ title: te.case.title, itemType: te.case.itemType }).isWriting, false)
  const task = detectOpenWritingTask({ title: te.case.title, itemType: te.case.itemType, handIn: handIn.handIn })
  assert.equal(task.kind, 'response')

  const target = te.sheet.targets.find((t) => t.kind === 'page-fields')
  assert.ok(target && target.kind === 'page-fields' && target.leaveEmpty?.length)
  const leave = new RegExp(target.leaveEmpty![0], 'i')

  const win = ctx.newWindow()
  const page = JSON.parse(readFileSync(join(synRoot, te.case.id, 'page.json'), 'utf8')) as { html: string }
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page.html))
  const raw = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
  const snap = stripNonAnswerControls({
    ...raw,
    target: { appName: 'test', engine: 'chromium', windowId: '1', tabId: '1', url: raw.url, title: raw.title },
    fields: raw.fields || [],
    figures: raw.figures || [],
    stepSubmitGroups: raw.stepSubmitGroups || []
  })
  const comments = snap.fields.find((f) => leave.test(f.label))
  assert.ok(comments && comments.kind === 'textarea', `the comments box is read and named by the sheet: ${snap.fields.map((f) => `${f.kind}:${f.label}`).join(', ')}`)
  assert.ok(snap.fields.indexOf(comments) < snap.fields.findIndex((f) => f.kind === 'contenteditable'), 'it comes before the editor')
  assert.equal(detectDeliverablePage(snap, { titleHint: te.case.title, itemTypeHint: te.case.itemType, ...handIn }).isDeliverablePage, false)
  const offered = restrictToWritingFields(task, snap.fields)
  assert.deepEqual(offered.map((f) => f.kind), ['contenteditable'], 'only the editor is offered')

  // The sheet: the editor filled → met; the comments box filled too → unmet
  const field = (label: string, kind: string, filled: boolean) => ({ id: label, label, kind, filled })
  assert.deepEqual(unmetTargets(te.sheet, { fields: [field(comments.label, 'textarea', false), field('نص الإجابة', 'rich-text', true)] } as never), [])
  assert.deepEqual(unmetTargets(te.sheet, { fields: [field(comments.label, 'textarea', true), field('نص الإجابة', 'rich-text', true)] } as never), ['response'])
  assert.deepEqual(unmetTargets(te.sheet, { fields: [field(comments.label, 'textarea', true), field('نص الإجابة', 'rich-text', false)] } as never), ['response'])
}

export const suite: TestSuite = {
  name: 'Eval course snapshot (manifest checks, path/query matching, origin refusal, misses, folder escape, case field, synthetic course-first case)',
  run: async (ctx) => {
    const tmp = mkdtempSync(join(tmpdir(), 'eval-snapshot-test-'))
    try {
      // ── Manifest validation ──
      ctx.step?.('manifest problems')
      assert.deepEqual(loadCourseSnapshot(join(tmp, 'nope')).problems, ['course snapshot folder not found'])
      mkdirSync(join(tmp, 'empty'))
      assert.deepEqual(loadCourseSnapshot(join(tmp, 'empty')).problems, ['snapshot.json missing'])
      writeSnapshot(join(tmp, 'badjson'), '{ not json SECRET-BODY', {})
      assert.deepEqual(loadCourseSnapshot(join(tmp, 'badjson')).problems, ['snapshot.json is not valid JSON'])

      writeFileSync(join(tmp, 'outside-secret.txt'), 'SECRET-OUTSIDE-BODY')
      const bad = join(tmp, 'bad')
      writeSnapshot(
        bad,
        {
          version: 2,
          sourceId: '',
          origin: `${ORIGIN}/d2l/home`,
          responses: [
            { path: 'no-slash', file: 'a.txt', mime: 'text/plain' },
            { path: '/q?x=1', file: 'a.txt', mime: 'text/plain' },
            { path: '/badquery', query: { page: 2 }, file: 'a.txt', mime: 'text/plain' },
            { path: '/nomime', file: 'a.txt' },
            { path: '/badstatus', file: 'a.txt', mime: 'text/plain', status: 99 },
            { path: '/missing', file: 'not-there.txt', mime: 'text/plain' },
            { path: '/escape', file: '../outside-secret.txt', mime: 'text/plain' },
            { path: '/absolute', file: join(tmp, 'outside-secret.txt'), mime: 'text/plain' },
            { path: '/link', file: 'link.txt', mime: 'text/plain' },
            { path: '/good', file: 'a.txt', mime: 'text/plain' },
            { path: '/good', file: 'b.txt', mime: 'text/plain' },
            'not an object'
          ]
        },
        { 'a.txt': 'A-BODY', 'b.txt': 'B-BODY' }
      )
      symlinkSync(join(tmp, 'outside-secret.txt'), join(bad, 'link.txt'))
      const badLoad = loadCourseSnapshot(bad)
      assert.deepEqual(badLoad.problems, [
        'version must be 1',
        'sourceId is required (non-empty string)',
        'origin must be a scheme and host only (e.g. https://lms.example.edu)',
        'responses[0].path must be a path starting with "/"',
        'responses[1].path must not hold a query string or fragment (use query)',
        'responses[2].query must be an object of parameter names to string values',
        'responses[3].mime is required (non-empty string)',
        'responses[4].status must be a whole number from 100 to 599',
        'responses[5].file not found in the snapshot folder',
        'responses[6].file is outside the snapshot folder',
        'responses[7].file is outside the snapshot folder',
        'responses[8].file is outside the snapshot folder',
        'responses[10] repeats the path and query of responses[9]',
        'responses[11] must be an object'
      ])
      assert.deepEqual(
        badLoad.manifest.responses.map((r) => r.path),
        ['/good'],
        'only usable entries are kept'
      )
      assert.ok(!badLoad.problems.join('\n').match(/SECRET|A-BODY|B-BODY/), 'problems never carry body text')
      writeSnapshot(join(tmp, 'noresp'), { version: 1, sourceId: 'd2l', origin: ORIGIN, responses: [] }, {})
      assert.deepEqual(loadCourseSnapshot(join(tmp, 'noresp')).problems, ['responses must be a non-empty list'])

      // ── Matching: decoded paths, query-specific entries, statuses ──
      ctx.step?.('matching')
      const snap = join(tmp, 'snap')
      const manifest: CourseSnapshotManifest = {
        version: 1,
        sourceId: 'd2l',
        origin: ORIGIN,
        responses: [
          { path: '/content/enforced/1-X/Week 1 Ünit notes.txt', file: 'files/w1.txt', mime: 'text/plain' },
          // written percent-encoded in the manifest: decoded before comparing as well
          { path: '/content/enforced/1-X/Week%202%20notes.html', file: 'files/w2.html', mime: 'text/html' },
          { path: '/d2l/api/list', file: 'api/list-1.json', mime: 'application/json' },
          { path: '/d2l/api/list', query: { page: '2' }, file: 'api/list-2.json', mime: 'application/json' },
          { path: '/d2l/api/list', query: { page: '2', sort: 'title' }, file: 'api/list-2-sorted.json', mime: 'application/json' },
          { path: '/d2l/api/only-query', query: { id: '7' }, file: 'api/only7.json', mime: 'application/json' },
          { path: '/d2l/api/forbidden', file: 'api/forbidden.json', mime: 'application/json', status: 403 }
        ]
      }
      writeSnapshot(snap, manifest, {
        'files/w1.txt': 'WEEK-ONE',
        'files/w2.html': '<p>WEEK-TWO</p>',
        'api/list-1.json': '"page one"',
        'api/list-2.json': '"page two"',
        'api/list-2-sorted.json': '"page two sorted"',
        'api/only7.json': '"seven"',
        'api/forbidden.json': '{}'
      })
      assert.deepEqual(loadCourseSnapshot(snap).problems, [])
      const f = createSnapshotPortalFetch(snap)
      const w1 = await f.fetch.get(`${ORIGIN}/content/enforced/1-X/Week%201%20%C3%9Cnit%20notes.txt`, signal)
      assert.equal(w1.ok, true)
      assert.equal(w1.status, 200)
      assert.equal(w1.mime, 'text/plain')
      assert.equal(text(w1.bytes), 'WEEK-ONE')
      const w2 = await f.fetch.get('/content/enforced/1-X/Week%202%20notes.html', signal)
      assert.equal(text(w2.bytes), '<p>WEEK-TWO</p>', 'a site-relative address is read against the origin; an encoded manifest path matches')
      assert.equal(text((await f.fetch.get(`${ORIGIN}/d2l/api/list`, signal)).bytes), '"page one"')
      assert.equal(text((await f.fetch.get(`${ORIGIN}/d2l/api/list?page=3&token=SECRET-TOKEN`, signal)).bytes), '"page one"', 'query ignored without a query entry match')
      assert.equal(text((await f.fetch.get(`${ORIGIN}/d2l/api/list?token=SECRET-TOKEN&page=2`, signal)).bytes), '"page two"', 'a query entry wins')
      assert.equal(text((await f.fetch.get(`${ORIGIN}/d2l/api/list?sort=title&page=2`, signal)).bytes), '"page two sorted"', 'the most specific query entry wins')
      assert.equal(text((await f.fetch.get(`${ORIGIN}/d2l/api/only-query?id=7`, signal)).bytes), '"seven"')
      const onlyQueryMiss = await f.fetch.get(`${ORIGIN}/d2l/api/only-query?id=8`, signal)
      assert.equal(onlyQueryMiss.ok, false)
      assert.equal(onlyQueryMiss.status, 404, 'no entry for these parameters: a miss')
      const forbidden = await f.fetch.get(`${ORIGIN}/d2l/api/forbidden`, signal)
      assert.equal(forbidden.ok, false)
      assert.equal(forbidden.status, 403, 'a saved status is answered as saved')

      // ── Misses and origin refusal ──
      ctx.step?.('misses and origin refusal')
      const miss = await f.fetch.get(`${ORIGIN}/d2l/api/le/1.100/1/quizzes/?x=SECRET-TOKEN`, signal)
      assert.deepEqual([miss.ok, miss.status, miss.bytes], [false, 404, null])
      await f.fetch.get(`${ORIGIN}/d2l/api/le/1.100/1/quizzes/`, signal)
      const other = await f.fetch.get('https://elsewhere.invalid/d2l/api/list?page=2', signal)
      assert.deepEqual([other.ok, other.status, other.bytes], [false, 0, null], 'another site is refused')
      const otherScheme = await f.fetch.get('http://lms.snapshot-test.invalid/d2l/api/list', signal)
      assert.equal(otherScheme.status, 0, 'same host on another scheme is another origin')
      const dataUrl = await f.fetch.get('data:text/plain,SECRET-INLINE', signal)
      assert.equal(dataUrl.status, 0)
      const aborted = new AbortController()
      aborted.abort()
      assert.equal((await f.fetch.get(`${ORIGIN}/d2l/api/list`, aborted.signal)).status, 0, 'an aborted request is not made')
      assert.deepEqual(f.misses(), [
        '/d2l/api/only-query',
        '/d2l/api/le/1.100/1/quizzes/',
        'https://elsewhere.invalid/d2l/api/list',
        'http://lms.snapshot-test.invalid/d2l/api/list',
        'data:(address)'
      ], 'each missed path once, in order')
      const reqs = f.requests()
      assert.equal(reqs.length, 14, 'every made request is listed (the aborted one was not made)')
      assert.deepEqual(reqs[0], { path: '/content/enforced/1-X/Week 1 Ünit notes.txt', status: 200 })
      assert.deepEqual(reqs.filter((r) => r.path === '/d2l/api/le/1.100/1/quizzes/').map((r) => r.status), [404, 404])
      for (const r of reqs) {
        assert.ok(!r.path.includes('?') && !r.path.includes('SECRET'), `requests() carries no query string or inline content: ${r.path}`)
      }
      for (const m of f.misses()) assert.ok(!m.includes('?') && !m.includes('SECRET'))

      // ── Folder escape: never read, whatever is asked ──
      ctx.step?.('folder escape')
      const esc = join(tmp, 'esc')
      writeSnapshot(
        esc,
        {
          version: 1,
          sourceId: 'd2l',
          origin: ORIGIN,
          responses: [
            { path: '/escape', file: '../outside-secret.txt', mime: 'text/plain' },
            { path: '/absolute', file: join(tmp, 'outside-secret.txt'), mime: 'text/plain' },
            { path: '/link', file: 'link.txt', mime: 'text/plain' },
            { path: '/good', file: 'a.txt', mime: 'text/plain' }
          ]
        },
        { 'a.txt': 'A-BODY' }
      )
      symlinkSync(join(tmp, 'outside-secret.txt'), join(esc, 'link.txt'))
      assert.equal(loadCourseSnapshot(esc).problems.length, 3)
      const fe = createSnapshotPortalFetch(esc)
      for (const p of ['/escape', '/absolute', '/link']) {
        const r = await fe.fetch.get(`${ORIGIN}${p}`, signal)
        assert.deepEqual([r.ok, r.status, r.bytes], [false, 404, null], `${p} never reads outside the folder`)
      }
      assert.equal(text((await fe.fetch.get(`${ORIGIN}/good`, signal)).bytes), 'A-BODY', 'the usable entries still answer')
      assert.deepEqual(fe.misses(), ['/escape', '/absolute', '/link'])
      const fb = createSnapshotPortalFetch(bad)
      assert.equal((await fb.fetch.get(`${ORIGIN}/good`, signal)).status, 0, 'a manifest without a usable origin refuses everything')
      assert.equal(resolveCourseSnapshotDir(tmp, '../elsewhere'), null)
      assert.equal(resolveCourseSnapshotDir(tmp, '/abs/path'), null)
      assert.equal(resolveCourseSnapshotDir(tmp, '_courses/x'), join(tmp, '_courses/x'))

      // ── A case with courseSnapshot: validates / does not ──
      ctx.step?.('case field')
      const baseCase: EvalCase = {
        id: 'cf-ok',
        title: 'Week 1 Reflection',
        course: 'TEST 101',
        courseUrl: `${ORIGIN}/d2l/home/1`,
        taskType: 'presentation',
        url: `${ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=1&ou=1`,
        pages: { kind: 'corpus', entryPage: 'page.json' },
        courseSnapshot: '_courses/good'
      }
      assert.equal(validateEvalCase(baseCase).ok, true)
      for (const bad of ['', '/abs/snap', '../../outside', 7]) {
        const v = validateEvalCase({ ...baseCase, courseSnapshot: bad })
        assert.equal(v.ok, false, `courseSnapshot ${String(bad)} is refused`)
        if (!v.ok) assert.ok(v.errors.some((e) => e.startsWith('courseSnapshot must be a folder path relative to the eval set')))
      }
      assert.deepEqual(courseSnapshotProblems(tmp, { courseSnapshot: undefined }), [])

      const set = join(tmp, 'set')
      const sheet = (id: string): ExpectedSheet => ({
        caseId: id,
        taskType: 'presentation',
        sources: [{ id: 'page', label: 'Page', role: 'assignment-page', anchors: ['first anchor phrase here', 'second anchor phrase here'] }],
        requirements: [],
        targets: [{ kind: 'file', id: 'script', format: 'md' }]
      })
      const putCase = (c: EvalCase): void => {
        mkdirSync(join(set, c.id), { recursive: true })
        writeFileSync(join(set, c.id, 'case.json'), JSON.stringify(c))
        writeFileSync(join(set, c.id, 'expected.json'), JSON.stringify(sheet(c.id)))
      }
      writeSnapshot(join(set, '_courses/good'), { version: 1, sourceId: 'd2l', origin: ORIGIN, responses: [{ path: '/a', file: 'a.json', mime: 'application/json' }] }, { 'a.json': '[]' })
      writeSnapshot(join(set, '_courses/broken'), { version: 1, sourceId: 'd2l', origin: ORIGIN, responses: [{ path: '/a', file: 'gone.json', mime: 'application/json' }] }, {})
      putCase(baseCase)
      putCase({ ...baseCase, id: 'cf-broken', courseSnapshot: '_courses/broken' })
      putCase({ ...baseCase, id: 'cf-absent', courseSnapshot: '_courses/absent' })
      const plainCase: EvalCase = { ...baseCase, id: 'regression-plain' }
      delete plainCase.courseSnapshot
      putCase(plainCase)
      const loaded = loadEvalSet(set)
      assert.deepEqual(loaded.cases.map((c) => c.case.id), ['cf-ok', 'regression-plain'], 'a case whose snapshot does not load is left out; "_courses" is not a case')
      assert.equal(loaded.cases[0].case.courseSnapshot, '_courses/good')
      assert.equal(loaded.cases[1].case.courseSnapshot, undefined)
      assert.deepEqual(loaded.problems, [
        'cf-absent/case.json: courseSnapshot: course snapshot folder not found',
        'cf-broken/case.json: courseSnapshot: responses[0].file not found in the snapshot folder'
      ])

      // ── snapshot-miss in the case result and the report ──
      ctx.step?.('snapshot-miss code')
      const caseRef = { id: 'cf-ok', course: 'TEST 101', taskType: 'presentation' as const }
      const withMiss = buildCaseResult({ evalCase: caseRef, sheet: sheet('cf-ok'), snapshotMisses: 2, notCaptured: 1 })
      assert.equal(withMiss.snapshotMisses, 2)
      assert.ok(withMiss.failures.some((f) => f.side === 'run' && f.code === 'snapshot-miss' && f.detail === '2 address(es) not in the course snapshot'))
      const noMiss = buildCaseResult({ evalCase: caseRef, sheet: sheet('cf-ok'), snapshotMisses: 0 })
      assert.equal(noMiss.snapshotMisses, 0)
      assert.ok(!noMiss.failures.some((f) => f.code === 'snapshot-miss'))
      const plain = buildCaseResult({ evalCase: { ...caseRef, id: 'plain' }, sheet: sheet('plain') })
      assert.ok(!('snapshotMisses' in plain), 'a case without a snapshot has no snapshot field')

      // The older lookup's helpers are the fallback only: a call to one after course-first packed
      // is a run failure, and only those three helpers count
      const helperUsed = buildCaseResult({ evalCase: caseRef, sheet: sheet('cf-ok'), snapshotMisses: 0, fallbackHelperCalls: 2 })
      assert.ok(helperUsed.failures.some((f) => f.side === 'run' && f.code === 'fallback-helper' && /^2 call\(s\)/.test(f.detail)))
      assert.ok(!noMiss.failures.some((f) => f.code === 'fallback-helper'))
      assert.ok(isFallbackLookupCall(NAVIGATOR_SYSTEM_INSTRUCTION) && isFallbackLookupCall(JUDGE_SYSTEM_INSTRUCTION))
      assert.ok(isFallbackLookupCall('You choose which course materials a student needs for one assignment.'))
      assert.ok(!isFallbackLookupCall(TASK_STEP_SYSTEM_INSTRUCTION) && !isFallbackLookupCall('') && !isFallbackLookupCall(undefined))
      const summary = summarize([withMiss, plain], { runId: 'r', startedAt: '2031-01-01T00:00:00Z', codeRev: 'abc', llmMode: 'replay' })
      assert.equal(summary.failureCounts['snapshot-miss'], 1)
      const report = formatEvalReport(summary)
      assert.ok(report.includes('| snapshot-miss | 1 |'), report)
      assert.ok(/^- cf-ok · .*run: not-captured, snapshot-miss$/m.test(report), report)

      // ── The synthetic course-first case ──
      ctx.step?.('synthetic course-first case')
      const synRoot = join(tmp, 'syn', 'eval-set')
      const ids = writeSyntheticSet(synRoot)
      assert.ok(ids.includes('syn-course-first-reflection'))
      const syn = loadEvalSet(synRoot)
      assert.deepEqual(syn.problems, [], 'the synthetic set loads cleanly')
      assert.equal(syn.cases.length, ids.length)
      const cf = syn.cases.find((c) => c.case.id === 'syn-course-first-reflection')
      assert.ok(cf && cf.sheet && cf.case.courseSnapshot)
      assert.deepEqual(
        syn.cases.filter((c) => c.case.courseSnapshot).map((c) => c.case.id).sort(),
        [
          'syn-board-question-ask',
          'syn-board-question-given',
          'syn-closed-folder',
          'syn-closed-folder-described',
          'syn-course-first-reflection',
          'syn-course-first-study-notes',
          'syn-text-entry-response'
        ],
        'only the course-first cases name a snapshot'
      )
      // The student's study notes travel with their case and no other (PLAN.md S4); a malformed list is refused
      const noted = syn.cases.filter((c) => c.case.studentNotes)
      assert.deepEqual(noted.map((c) => [c.case.id, c.case.studentNotes!.length]), [['syn-course-first-study-notes', 3]])
      const notedCase = noted[0].case
      assert.equal(validateEvalCase({ ...notedCase }).ok, true)
      for (const bad of [[{ title: 'x' }], [{ title: '', body: 'y' }], 'a note', [{ title: 'x', body: 'y', unitTitle: 3 }]]) {
        const v = validateEvalCase({ ...notedCase, studentNotes: bad })
        assert.ok(!v.ok && v.errors.some((e) => e.includes('studentNotes')), JSON.stringify(bad))
      }
      // Every saved course a case names loads cleanly (the board-question cases share theirs)
      for (const c of syn.cases.filter((x) => x.case.courseSnapshot)) {
        const d = resolveCourseSnapshotDir(synRoot, c.case.courseSnapshot!)
        assert.ok(d, c.case.id)
        assert.deepEqual(loadCourseSnapshot(d).problems, [], c.case.id)
      }
      const synDir = resolveCourseSnapshotDir(synRoot, cf.case.courseSnapshot)
      assert.ok(synDir)
      assert.deepEqual(loadCourseSnapshot(synDir).problems, [])
      const sf = createSnapshotPortalFetch(synDir)
      const origin = new URL(cf.case.url).origin
      const ou = new URL(cf.case.courseUrl).pathname.split('/').pop()
      const versions = JSON.parse(text((await sf.fetch.get(`${origin}/d2l/api/versions/`, signal)).bytes)) as Array<{ ProductCode: string; LatestVersion: string }>
      assert.equal(versions.find((v) => v.ProductCode === 'le')?.LatestVersion, '1.100')
      type Topic = { TopicId: number; TypeIdentifier: string; Title: string; Url: string; ToolItemId: number | null }
      type Mod = { Title: string; Description: { Text: string; Html: string }; Topics: Topic[]; Modules: Mod[] }
      const toc = JSON.parse(text((await sf.fetch.get(`${origin}/d2l/api/le/1.100/${ou}/content/toc`, signal)).bytes)) as { Modules: Mod[] }
      assert.ok(toc.Modules.length >= 4, 'a Start Here module and Modules 1–3')
      const folders = JSON.parse(text((await sf.fetch.get(`${origin}/d2l/api/le/1.100/${ou}/dropbox/folders/`, signal)).bytes)) as Array<{ Id: number; CustomInstructions: { Text: string } }>
      const db = Number(new URL(cf.case.url).searchParams.get('db'))
      assert.equal(folders.find((x) => x.Id === db)?.CustomInstructions.Text, '', 'the reflection folder has no instructions of its own')
      assert.ok(toc.Modules.some((m) => m.Topics.some((t) => t.TypeIdentifier === 'Link' && t.ToolItemId === db && /type=dropbox/.test(t.Url))), 'a module links the upload folder')
      for (const p of ['discussions/forums/', 'quizzes/']) assert.equal((await sf.fetch.get(`${origin}/d2l/api/le/1.100/${ou}/${p}`, signal)).status, 200)
      // Every file topic's own (encoded, site-relative) address is answered from the snapshot
      const bodies: string[] = toc.Modules.map((m) => m.Description.Text)
      for (const t of toc.Modules.flatMap((m) => m.Topics).filter((t) => t.TypeIdentifier === 'File')) {
        assert.ok(t.Url.startsWith('/content/enforced/') && t.Url.includes('%20'), `file topic address is site-relative and encoded: ${t.Title}`)
        const r = await sf.fetch.get(t.Url, signal)
        assert.equal(r.ok, true, t.Title)
        bodies.push(text(r.bytes))
      }
      assert.deepEqual(sf.misses(), [])
      // Every anchor of the sheet is found in the body of the course it names (never only a title)
      const courseText = normalizeForMatch(bodies.join('\n'))
      const page = JSON.parse(readFileSync(join(synRoot, cf.case.id, 'page.json'), 'utf8')) as { html: string }
      const pageText = normalizeForMatch(page.html.replace(/<[^>]+>/g, ' '))
      for (const s of [...cf.sheet.sources, ...(cf.sheet.acceptable ?? [])]) {
        const hay = s.role === 'assignment-page' ? pageText : courseText
        for (const a of s.anchors) assert.ok(hay.includes(normalizeForMatch(a)), `${s.id} anchor found in its body: ${a}`)
      }
      for (const r of cf.sheet.requirements) {
        for (const a of r.anchors) assert.ok(normalizeForMatch(toc.Modules[3].Description.Text).includes(normalizeForMatch(a)), `requirement ${r.id} comes from the Module 3 description`)
      }
      assert.ok(!pageText.includes('serial position'), 'the saved page alone does not hold the instructions')

      ctx.step?.('synthetic typed-text case')
      await textEntryCaseChecks(synRoot, ctx)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
}
