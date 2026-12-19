/**
 * Course grounding benchmark plumbing (bench/course-capture.ts, bench/grounding-batch.ts,
 * bench/replay-session.ts): the rules-only grounding score, the recorder → replay round trip
 * (pages, clicks, fetches, misses), and a full offline grounding run over a small synthetic course
 * served by the replay session. No network: every request is answered from the capture.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CourseCaptureStore,
  actIdentity,
  actKey,
  createRecordingBrowser,
  createReplayBrowser,
  inertCapturedHtml,
  type ReplayMiss,
  type ReplayWindow
} from '../../electron/services/autofill/bench/course-capture'
import { runGroundingCase, scoreGrounding } from '../../electron/services/autofill/bench/grounding-batch'
import { clearReplayServing, makeReplayWindow, setReplayServing } from '../../electron/services/autofill/bench/replay-session'
import { CourseContextStore } from '../../electron/services/autofill/portal/course/course-context-store'
import type { GroundingBrowser } from '../../electron/services/autofill/portal/fallback/grounding-browser'
import type { BrowserTabTarget } from '../../electron/services/autofill/browser/types'
import { PAGE_IN_PAGE_NAV_CLICK, PAGE_PDFJS_EXTRACT_POLL } from '../../electron/services/autofill/browser/page-bundle.generated'
import { pageScriptCall } from '../../electron/services/autofill/browser/page-script-call'
import type { TestSuite } from './suites'

const page = (url: string, title: string, body: string): string =>
  JSON.stringify({ url, title, html: `<!DOCTYPE html><html><head><title>${title}</title></head><body>${body}</body></html>`, frames: [] })

const LECTURE =
  '<main><h1>Unit 6: Pricing Strategies — Lecture Notes</h1>' +
  Array.from({ length: 12 }, (_, i) =>
    `<p>Price discrimination point ${i + 1}: a firm with market power charges different buyers different prices for the same good when it can separate markets by willingness to pay and prevent resale. Airlines and tour operators segment by booking time, residency and group size; first-, second- and third-degree discrimination differ in what the seller knows.</p>`
  ).join('') +
  '</main>'

export const suite: TestSuite = {
  name: 'Course grounding benchmark (score rules, record → replay round trip, offline grounding run)',
  run: async (ctx) => {
    // ── A saved click is named by its script and arguments, not by the script's text ──
    // (2026-12-12: recompiling the page scripts changed their text and the whole click-navigation
    // set went stale — the eval fell from 22 to 17 of 24 with every unit check green.)
    {
      const call = pageScriptCall(PAGE_IN_PAGE_NAV_CLICK, { want: 'week 3' })
      assert.equal(actIdentity(call), 'PAGE_IN_PAGE_NAV_CLICK.run({"want":"week 3"})')
      assert.equal(actIdentity(pageScriptCall(PAGE_PDFJS_EXTRACT_POLL)), 'PAGE_PDFJS_EXTRACT_POLL.run()')
      assert.ok(!actIdentity(call).includes('function'), "none of the script's source in the name")
      assert.notEqual(actKey('p', call), actKey('p', pageScriptCall(PAGE_IN_PAGE_NAV_CLICK, { want: 'week 4' })), 'arguments tell clicks apart')
      assert.notEqual(actKey('p', call), actKey('q', call), 'so does the page')
      const other = '(function(){return "clicked"})()'
      assert.equal(actIdentity(other), other, 'a script outside the package is named by its text')
    }

    // ── Score rules ──
    const lecture = { title: 'Unit 6 Lecture: Price Discrimination', kind: 'reading', chars: 6000, self: false }
    assert.equal(scoreGrounding({ namedUnits: ['Unit 6'], courseWide: false, sources: [lecture] }).verdict, 'PASS')
    assert.equal(scoreGrounding({ namedUnits: [], courseWide: false, sources: [] }).verdict, 'FAIL', 'nothing reached the writer')
    const w2 = scoreGrounding({
      namedUnits: ['Unit 6'],
      courseWide: false,
      sources: [
        { title: 'Unit 1: Introduction', kind: 'slides', chars: 8000, self: false },
        { title: 'Next Topic: Unit 6 To-Do List', kind: 'reading', chars: 416, self: false }
      ]
    })
    assert.equal(w2.verdict, 'FAIL', 'W2 run 1: Unit 6 named, only a to-do list for it')
    assert.match(w2.reasons.join(' '), /Unit 6/)
    assert.equal(
      scoreGrounding({ namedUnits: [], courseWide: false, sources: [{ title: 'Unit 6: What is an example? (Discussion)', kind: 'reading', chars: 2254, self: true }, lecture] }).verdict,
      'FAIL',
      "the assignment's own page as material"
    )
    assert.equal(scoreGrounding({ namedUnits: [], courseWide: false, sources: [{ title: 'Course Syllabus', kind: 'syllabus', chars: 9000, self: false }] }).verdict, 'WARN')
    assert.equal(scoreGrounding({ namedUnits: [], courseWide: true, sources: [lecture] }).verdict, 'WARN', 'whole-course prompt, one unit')
    // "Week 16: your biggest takeaway" names the week it's posted: not a unit to read
    const spread = [lecture, { title: 'Unit 9 Lecture: Elasticity', kind: 'slides', chars: 7000, self: false }]
    assert.equal(scoreGrounding({ namedUnits: ['Unit 16'], courseWide: true, sources: spread }).verdict, 'PASS')
    // Hidden-on-screen marks from the capture are restyled in replay, inside shadow roots too
    const inert = inertCapturedHtml('<html><head></head><body><div data-af-h="n">menu</div><x-el><template shadowrootmode="open"><span data-af-h="s">skip</span></template></x-el><script>alert(1)</script></body></html>')
    assert.ok(!/<script/i.test(inert))
    assert.equal((inert.match(/data-af-replay/g) || []).length, 2, 'document + one shadow root')

    // ── Record → replay round trip with a fake live browser and fake windows ──
    const dir = mkdtempSync(join(tmpdir(), 'course-bench-'))
    try {
      ctx.step?.('round trip')
      const store = new CourseCaptureStore(dir, { course: 'BIO 210', courseUrl: 'https://lms.example.edu/c/1/home', assignments: [] })
      let clicked = false
      const live: GroundingBrowser = {
        open: async (_f, url) => ({ appName: 'x', engine: 'chromium', windowId: '1', tabId: '7', url: url.replace('/old', '/new'), title: '' }),
        navigate: async (tab, url) => ({ ...tab, url }),
        read: async (tab, js) => (js === 'SERIALIZE' ? page(tab.url, 'T', clicked ? '<a href="/revealed">Revealed</a>' : 'before') : 'scout'),
        act: async () => {
          clicked = true
          return 'clicked'
        },
        fetchInTab: async () => '{"ok":true,"mime":"text/plain","text":"file text"}',
        fetchPublic: async () => ({ ok: true, mime: 'text/plain', text: 'public text' }),
        close: async () => undefined,
        wait: async () => undefined
      }
      const rec = createRecordingBrowser(live, store, 'SERIALIZE')
      const from: BrowserTabTarget = { appName: 'x', engine: 'chromium', windowId: '1', tabId: '1', url: '', title: '' }
      const t = (await rec.open(from, 'https://lms.example.edu/old/page', new AbortController().signal, 1000))!
      assert.equal(await rec.act(t, 'CLICK_UNIT_3'), 'clicked')
      await rec.fetchInTab(t, 'https://lms.example.edu/file.pdf', 'FETCH')
      await rec.fetchPublic('https://docs.example.com/d/1')
      store.save()

      const loaded: string[] = []
      const fakeWin = (): ReplayWindow => ({ load: async (u) => void loaded.push(u), run: async () => 'ran', destroy: () => undefined })
      const served = new Map<string, string | null>()
      const misses: ReplayMiss[] = []
      const rp = createReplayBrowser({ store: new CourseCaptureStore(dir), makeWindow: fakeWin, setServing: (u, h) => served.set(u, h), misses })
      const rt = (await rp.open(from, 'https://lms.example.edu/old/page', new AbortController().signal, 1000))!
      assert.ok(rt, 'redirected page found through its requested URL')
      assert.equal(rt.url, 'https://lms.example.edu/new/page')
      assert.ok(!(served.get('https://lms.example.edu/new/page') || '').includes('Revealed'), 'first the page as opened')
      assert.equal(await rp.act(rt, 'CLICK_UNIT_3'), 'clicked')
      assert.ok((served.get('https://lms.example.edu/new/page') || '').includes('Revealed'), 'after the click: the state the click revealed')
      assert.equal(await rp.act(rt, 'SOME_OTHER_CLICK'), '', 'an uncaptured click does nothing')
      assert.match(await rp.fetchInTab(rt, 'https://lms.example.edu/file.pdf', 'X'), /file text/)
      assert.equal((await rp.fetchPublic('https://docs.example.com/d/1')).text, 'public text')
      assert.equal(await rp.navigate(rt, 'https://lms.example.edu/never-seen', new AbortController().signal, 1000), null)
      assert.deepEqual(misses.map((m) => m.kind), ['act', 'page'])
      rp.closeAll()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    // ── Full offline grounding run over a synthetic course (real replay session, rules only) ──
    const dir2 = mkdtempSync(join(tmpdir(), 'course-bench-'))
    try {
      ctx.step?.('offline grounding run')
      const base = 'https://lms.example.edu/course/42'
      const store = new CourseCaptureStore(dir2, {
        course: 'ECON 101',
        courseUrl: `${base}/home`,
        assignments: [{ id: 'u6', title: 'Unit 6: An example of price discrimination (Discussion)', url: `${base}/disc/6`, isDeliverable: false }]
      })
      store.putPage(
        `${base}/disc/6`,
        page(`${base}/disc/6`, 'Unit 6 discussion', '<h1>Unit 6: An example of price discrimination (Discussion)</h1><p>Using the Unit 6 lecture, describe a real example of price discrimination in tourism and explain how the firm separates its markets. Give your post a title.</p>')
      )
      store.putPage(`${base}/home`, page(`${base}/home`, 'Course home', `<nav><a href="${base}/content">Content</a><a href="${base}/grades">Grades</a></nav><p>${'Welcome to ECON 101, a course on markets, prices and pricing. '.repeat(12)}</p>`))
      store.putPage(
        `${base}/content`,
        page(`${base}/content`, 'Content', `<header><a href="${base}/home">ECON 101: Price Discrimination and Pricing</a></header><ul><li><a href="${base}/content/unit5">Unit 5: Market Structure — Lecture Notes</a></li><li><a href="${base}/content/disc6">Unit 6: An example of price discrimination</a></li><li><a href="${base}/content/unit6">Unit 6: Pricing Strategies — Lecture Notes</a></li></ul>`)
      )
      store.putPage(`${base}/content/unit6`, page(`${base}/content/unit6`, 'Unit 6', LECTURE))
      // The assignment's own entry in the content tree (the prompt again, made long enough to pass as reading)
      store.putPage(`${base}/content/disc6`, page(`${base}/content/disc6`, 'Unit 6 discussion', `<p>${'Using the Unit 6 lecture, describe a real example of price discrimination. '.repeat(30)}</p>`))
      store.save()
      const misses: ReplayMiss[] = []
      const replay = createReplayBrowser({ store: new CourseCaptureStore(dir2), makeWindow: makeReplayWindow, setServing: setReplayServing, misses })
      try {
        const res = await runGroundingCase({
          browser: replay,
          fromTab: { appName: 'replay', engine: 'chromium', windowId: 'replay', tabId: '0', url: `${base}/home`, title: '' },
          assignment: store.index.assignments[0],
          course: 'ECON 101',
          courseUrl: `${base}/home`,
          store: new CourseContextStore({ filePath: null }),
          signal: new AbortController().signal
        })
        assert.equal(res.verdict, 'PASS', `${res.reasons.join('; ')} | log: ${res.log.join(' / ')}`)
        assert.ok(res.sources.some((s) => /Unit 6: Pricing Strategies/.test(s.title)), res.sources.map((s) => s.title).join(', '))
        assert.ok(res.namedUnits.includes('Unit 6'))
        assert.ok(!res.savedTitles.some((t) => /An example of price discrimination/.test(t)), `own entry never saved: ${res.savedTitles.join(', ')}`)
        assert.ok(!res.savedTitles.some((t) => /^ECON 101: Price Discrimination/.test(t)), `the course home is navigation, not material: ${res.savedTitles.join(', ')}`)
      } finally {
        replay.closeAll()
        clearReplayServing()
      }
    } finally {
      rmSync(dir2, { recursive: true, force: true })
    }

    // ── Signed out: the sign-in page came back instead of the assignment (live capture 2026-12-11) ──
    const dir3 = mkdtempSync(join(tmpdir(), 'course-bench-'))
    try {
      ctx.step?.('signed out')
      const base = 'https://lms.example.edu/course/42'
      const store = new CourseCaptureStore(dir3, {
        course: 'ECON 101',
        courseUrl: `${base}/home`,
        assignments: [{ id: 'w6', title: 'Week 6: An example (Discussion)', url: `${base}/disc/6`, isDeliverable: false }]
      })
      store.scope = 'judged:w6'
      store.putPage(`${base}/disc/6`, page('https://lms.example.edu/login?sessionExpired', 'Login', '<form><input name="u"><input type="password" name="p"><button>Log in</button></form>'))
      store.save()
      const replay = createReplayBrowser({ store, makeWindow: makeReplayWindow, setServing: setReplayServing, misses: [] })
      try {
        const res = await runGroundingCase({
          browser: replay,
          fromTab: { appName: 'replay', engine: 'chromium', windowId: 'replay', tabId: '0', url: `${base}/home`, title: '' },
          assignment: store.index.assignments[0],
          course: 'ECON 101',
          courseUrl: `${base}/home`,
          store: new CourseContextStore({ filePath: null }),
          signal: new AbortController().signal
        })
        assert.equal(res.signedOut, true, res.reasons.join('; '))
      } finally {
        replay.closeAll()
        clearReplayServing()
      }
      store.dropScope('judged:w6')
      assert.equal(Object.keys(store.index.pages).length, 0)
      assert.equal(Object.keys(store.index.aliases).length, 0)
      assert.equal(readdirSync(join(dir3, 'files')).length, 0, 'login page files deleted')
    } finally {
      rmSync(dir3, { recursive: true, force: true })
    }
  }
}
