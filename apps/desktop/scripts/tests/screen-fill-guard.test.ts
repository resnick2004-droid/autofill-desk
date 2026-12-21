/**
 * The screenshot fill never types into a page that saves as you type (decisions.md 2026-12-21;
 * owner's ask: Review first and Prepare only keep the answers off such a page and in a file, with one
 * plain reason; Submit for me and Step by step keep their rules). The guard under test is what
 * controller/quick-fill-runner.ts calls on the screenshot path; typing is a stand-in that counts
 * calls, the vision model is a list of located fields, the page is a real window running the real
 * autosave probe. No network, no key.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { AutoFillRunItem, PortalCompletionMode } from '@copilot/shared'
import { configureActionLog, readActionLog } from '../../electron/services/autofill/action-log'
import { buildAutosaveProbeScript, parseAutosaveVerdict, savePreparedAnswers } from '../../electron/services/autofill/browser/autosave-guard'
import type { OwnedSaveWatch } from '../../electron/services/autofill/browser/transport-owned'
import type { BrowserTabTarget } from '../../electron/services/autofill/browser/types'
import { ScreenFillGuard, tabOnScreen } from '../../electron/services/autofill/controller/screen-fill-guard'
import type { DetectedField } from '../../electron/services/autofill/vision'
import type { TestSuite } from './suites'

const SAVING_PAGE = `<html><body><h1>Quiz 3 — Cell Biology</h1>
<p>Question 1. Which organelle makes most of the cell's ATP?</p><input type="text" name="q1">
<p>Question 2. Explain why the inner membrane is folded.</p><textarea name="q2"></textarea>
<span>Draft saved at 9:41am</span>
<script>document.addEventListener('input', function(e){ window.scheduleAutosave && scheduleAutosave(e.target.name); });</script>
<button>Submit Quiz</button></body></html>`
const PLAIN_PAGE = `<html><body><h1>Reflection</h1><p>Question 1. Name one thing you learned.</p><input type="text" name="q1"><button>Submit</button></body></html>`

const box: DetectedField['box'] = [100, 100, 150, 600]
const fields: DetectedField[] = [
  { label: 'Question 1. Which organelle makes most of the cell\'s ATP?', fieldType: 'text', action: 'type', value: 'The mitochondrion', box, reason: '' },
  { label: 'Question 2. Explain why the inner membrane is folded.', fieldType: 'textarea', action: 'type', value: 'Folds (cristae) raise the surface area for the electron transport chain.', box, reason: '' },
  { label: 'Submit Quiz', fieldType: 'text', action: 'click', value: '', box, reason: '' }
]
const appTab = { appName: 'AutoFill Desk', engine: 'app', windowId: '1', tabId: '7', url: 'https://lms.school.test/quiz/3', title: 'Quiz 3' } as BrowserTabTarget

interface Rig {
  guard: ScreenFillGuard
  logs: string[]
  routes: string[]
  watchLog: string[]
  heldRequests: Array<{ method: string; url: string; at: number }>
}

function rig(win: BrowserWindow | null, tab: BrowserTabTarget | null, mode: PortalCompletionMode, saveDir: string, title = 'Quiz 3', now?: () => Date): Rig {
  const r: Rig = { guard: null as unknown as ScreenFillGuard, logs: [], routes: [], watchLog: [], heldRequests: [] }
  const watch: OwnedSaveWatch = {
    addTokens: (t) => void r.watchLog.push(`tokens ${t.join('|')}`),
    held: () => [...r.heldRequests],
    isOn: () => true,
    stop: () => void r.watchLog.push('stop')
  }
  r.guard = new ScreenFillGuard(tab, title, mode, new AbortController().signal, {
    detect: async () => (win ? parseAutosaveVerdict(await win.webContents.executeJavaScript(buildAutosaveProbeScript())) : null),
    log: (_l, m) => void r.logs.push(m),
    recordRoute: (u) => void r.routes.push(u),
    evalMode: false,
    now,
    watchDeps: { start: () => watch, exec: async () => '{"ok":false}', sleep: async () => undefined, settleMs: 1, graceMs: 1 },
    saveAnswers: (p) => savePreparedAnswers({ ...p, baseDir: saveDir })
  })
  return r
}

/** What the runner does with a selection: types the actionable fields through the screen stand-in. */
async function screenFill(r: Rig, typer: { calls: number }, rows: AutoFillRunItem[], located: DetectedField[] = fields): Promise<{ turned: number; selected: number }> {
  const sel = await r.guard.select(located)
  rows.push(...sel.rows)
  if (sel.actionable.length === 0) return { turned: 0, selected: 0 }
  const before = rows.length
  r.guard.beforeTyping(sel.actionable)
  typer.calls += 1
  for (const f of sel.actionable) rows.push({ label: f.label, value: f.value, outcome: 'verified' })
  const turned = await r.guard.afterTyping(sel.actionable, rows.slice(before))
  return { turned, selected: sel.actionable.length }
}

export const suite: TestSuite = {
  name: 'Screenshot fill guard (a page that saves as you type is never typed into; answers prepared in a file)',
  run: async (ctx) => {
    const dir = mkdtempSync(join(tmpdir(), 'screen-guard-'))
    configureActionLog(dir)
    try {
      const win = ctx.newWindow()

      ctx.step?.('saving page, Review first')
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(SAVING_PAGE))
      let typer = { calls: 0 }
      let rows: AutoFillRunItem[] = []
      let r = rig(win, appTab, 'fill-and-review', dir)
      const out = await screenFill(r, typer, rows)
      assert.equal(typer.calls, 0, 'nothing is typed')
      assert.equal(out.selected, 0)
      const held = r.guard.finish()
      assert.ok(held, 'the answers are in a file')
      assert.equal(held!.count, 2, 'both answers, and not the Submit Quiz control')
      const file = readFileSync(held!.path, 'utf8')
      assert.match(file, /The mitochondrion/)
      assert.match(file, /cristae/)
      assert.doesNotMatch(file, /Submit Quiz/)
      assert.match(held!.note, /^This page saves answers as soon as they're typed, so the app didn't enter anything\./)
      assert.deepEqual(rows.filter((x) => x.held === 'prepared').map((x) => x.value), ['The mitochondrion', fields[1].value])
      assert.match(rows.find((x) => x.label === 'Submit Quiz')!.reason ?? '', /Submit Quiz/)
      const log = readActionLog({}).filter((e) => e.action === 'screen-input')
      assert.equal(log.length, 3, 'one logged decision per field')
      assert.ok(log.every((e) => e.outcome === 'refused' && e.mode === 'fill-and-review' && e.path === 'screenshot'))
      assert.match(log.find((e) => e.label?.startsWith('Question 1'))!.reason, /saves answers as they are typed/)

      ctx.step?.('Prepare only holds the same page')
      r = rig(win, appTab, 'prepare-only', dir)
      typer = { calls: 0 }
      await screenFill(r, typer, (rows = []))
      assert.equal(typer.calls, 0)
      const po = r.guard.finish()
      assert.equal(po?.count, 2, "Prepare only prepares the answers too")
      assert.match(po!.note, /^Prepare only: nothing was entered on the page/)

      ctx.step?.('unwatchable pages hold in the stricter way')
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PLAIN_PAGE))
      for (const [name, tab] of [['no readable tab', null], ['a window outside the app browser', { ...appTab, engine: 'chromium' } as BrowserTabTarget]] as const) {
        r = rig(name === 'no readable tab' ? null : win, tab, 'fill-and-review', dir)
        typer = { calls: 0 }
        await screenFill(r, typer, (rows = []))
        assert.equal(typer.calls, 0, name)
        const f = r.guard.finish()
        assert.equal(f?.count, 2, name)
        assert.match(f!.note, /^The app can't tell whether this page saves answers as they're typed, so it didn't enter anything\./, name)
      }

      ctx.step?.('a plain page in the app browser is typed, and a held request sends the answers to the file')
      r = rig(win, appTab, 'fill-and-review', dir)
      typer = { calls: 0 }
      rows = []
      let o = await screenFill(r, typer, rows)
      assert.equal(typer.calls, 1)
      assert.equal(o.selected, 2, 'the two answers; the Submit Quiz control is never touched')
      assert.deepEqual(r.watchLog.filter((l) => l.startsWith('tokens')).length > 0, true, 'the watch is told what was typed')
      assert.equal(o.turned, 0, 'a quiet page: the fill stands')
      assert.equal(r.guard.finish(), null)
      r = rig(win, appTab, 'fill-and-review', dir)
      typer = { calls: 0 }
      rows = []
      r.heldRequests.push({ method: 'POST', url: 'https://lms.school.test/quiz/3/answers', at: 1 })
      o = await screenFill(r, typer, rows)
      assert.equal(o.turned, 2, 'the page sent an answer by itself: both typed answers go back to the file')
      assert.ok(rows.filter((x) => x.label.startsWith('Question')).every((x) => x.outcome === 'skipped' && x.held === 'left-in-field'))
      const after = await screenFill(r, typer, rows)
      assert.equal(after.selected, 0, 'a retry in the same fill types nothing more')
      assert.equal(typer.calls, 1)
      assert.match(r.guard.finish()!.note, /sent an answer by itself.*prepared 2 answers.*still in the fields.*clear them/)
      assert.equal(r.routes.length, 1, 'the route is remembered for later runs')

      ctx.step?.('only an app-browser tab whose window is in front counts')
      assert.equal(tabOnScreen(appTab, () => true), appTab)
      assert.equal(tabOnScreen(appTab, () => false), null, 'a reading tab left open behind another browser is not the page on screen')
      assert.equal(tabOnScreen(null, () => true), null)
      const outside = { ...appTab, engine: 'chromium' } as BrowserTabTarget
      assert.equal(tabOnScreen(outside, () => false), outside, 'another browser\'s tab is the page the read found')
      // a background app-browser tab holds the answers even though the page it holds is plain
      r = rig(win, tabOnScreen(appTab, () => false), 'fill-and-review', dir)
      typer = { calls: 0 }
      await screenFill(r, typer, (rows = []))
      assert.equal(typer.calls, 0)
      assert.equal(r.guard.finish()?.cause, 'unwatched')

      ctx.step?.('each cause gives its own note, status line and file reason')
      const reasons: Record<string, RegExp> = {
        autosave: /saves answers as soon as they are typed/,
        unwatched: /could not tell whether this page saves/,
        'prepare-only': /You chose Prepare only/,
        'typed-then-caught': /tried to save the answers by itself.*clear the fields/
      }
      const causes: Array<[string, string, () => Rig]> = [
        ['autosave', SAVING_PAGE, () => rig(win, appTab, 'fill-and-review', dir)],
        ['unwatched', PLAIN_PAGE, () => rig(null, null, 'fill-and-review', dir)],
        ['prepare-only', SAVING_PAGE, () => rig(win, appTab, 'prepare-only', dir)],
        ['typed-then-caught', PLAIN_PAGE, () => {
          const c = rig(win, appTab, 'fill-and-review', dir)
          c.heldRequests.push({ method: 'POST', url: 'https://lms.school.test/quiz/3/answers', at: 1 })
          return c
        }]
      ]
      const huds = new Set<string>()
      for (const [cause, page, make] of causes) {
        await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page))
        const x = make()
        await screenFill(x, { calls: 0 }, [])
        const h = x.guard.finish()!
        assert.equal(h.cause, cause)
        assert.match(readFileSync(h.path, 'utf8'), reasons[cause], cause)
        huds.add(h.hud)
        if (cause === 'typed-then-caught') {
          assert.doesNotMatch(h.note, /put the page back|nothing was typed/i)
          assert.match(h.note, /typed text is still in the fields.*clear them/)
          assert.match(h.hud, /clear the fields/)
        } else {
          assert.doesNotMatch(h.hud + h.note, /still in the field/)
        }
      }
      assert.equal(huds.size, 4, 'one status line per cause')

      ctx.step?.('a section that shows the same question again adds no second copy; untitled fills get their own file')
      r = rig(win, appTab, 'prepare-only', dir)
      await screenFill(r, { calls: 0 }, (rows = []))
      await screenFill(r, { calls: 0 }, rows)
      assert.equal(r.guard.finish()?.count, 2, 'Question 1 and 2 once each across two sections')
      // Several correct choices of one question share its label; only the same answer shown again is a repeat
      const multi: DetectedField[] = ['Mitochondria', 'Chloroplasts', 'Nucleus'].map((v) => ({ label: 'Question 3. Select every organelle that contains its own DNA.', fieldType: 'checkbox', action: 'click', value: v, box, reason: '' }))
      r = rig(win, appTab, 'prepare-only', dir)
      await screenFill(r, { calls: 0 }, (rows = []), multi)
      await screenFill(r, { calls: 0 }, rows, multi)
      await screenFill(r, { calls: 0 }, rows, [{ ...multi[0], value: 'Ribosomes' }])
      const mh = r.guard.finish()!
      assert.equal(mh.count, 4, 'three choices once, then a new choice of the same question; the repeated screen adds nothing')
      const mfile = readFileSync(mh.path, 'utf8')
      for (const v of ['Mitochondria', 'Chloroplasts', 'Nucleus', 'Ribosomes']) assert.match(mfile, new RegExp(v))

      // Caught in a later section: fields typed in the earlier section are named and prepared too
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PLAIN_PAGE))
      r = rig(win, appTab, 'fill-and-review', dir)
      rows = []
      const sectionOne = await screenFill(r, { calls: 0 }, rows, [fields[0]])
      assert.equal(sectionOne.turned, 0, 'quiet so far')
      r.heldRequests.push({ method: 'POST', url: 'https://lms.school.test/quiz/3/answers', at: 2 })
      const sectionTwo = await screenFill(r, { calls: 0 }, rows, [fields[1]])
      assert.equal(sectionTwo.turned, 2, 'the earlier section\'s answer is turned back with this one')
      assert.ok(rows.every((x) => x.outcome === 'skipped' && x.held === 'left-in-field'))
      const caughtHold = r.guard.finish()!
      assert.equal(caughtHold.count, 2)
      assert.match(caughtHold.note, /Which organelle.*Explain why the inner membrane/)

      // 21 Dec 17:30:05 on a Honolulu clock is already 22 Dec in UTC: the name must carry the student's own date
      const savedTz = process.env.TZ
      process.env.TZ = 'Pacific/Honolulu'
      try {
        const a = rig(null, null, 'fill-and-review', dir, '', () => new Date(Date.UTC(2026, 11, 22, 3, 30, 5)))
        await screenFill(a, { calls: 0 }, [])
        const first = a.guard.finish()!.path
        assert.ok(first.includes('Screen fill 2026-12-21 17-30-05'), `named by the student's own clock, not "This page" or UTC: ${first}`)
      } finally {
        if (savedTz === undefined) delete process.env.TZ
        else process.env.TZ = savedTz
      }

      // A question with several ticked choices is named once in the note; the file keeps every answer
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PLAIN_PAGE))
      r = rig(win, appTab, 'fill-and-review', dir)
      r.heldRequests.push({ method: 'POST', url: 'https://lms.school.test/quiz/3/answers', at: 3 })
      await screenFill(r, { calls: 0 }, (rows = []), [fields[0], ...multi])
      const multiHold = r.guard.finish()!
      assert.equal(multiHold.count, 4, 'one typed answer and three ticks')
      assert.equal(multiHold.note.split('Select every organelle').length - 1, 1, 'the question is named once')
      assert.doesNotMatch(multiHold.note, /and \d+ more/)

      ctx.step?.('Submit for me and Step by step keep their rules')
      for (const mode of ['fill-and-submit', 'submit-steps'] as const) {
        r = rig(win, null, mode, dir)
        typer = { calls: 0 }
        o = await screenFill(r, typer, (rows = []))
        assert.equal(o.selected, 2, `${mode} types as before`)
        assert.equal(r.guard.finish(), null)
      }
    } finally {
      configureActionLog(null)
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
