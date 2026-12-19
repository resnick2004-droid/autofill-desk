/**
 * The save watch (browser/save-watch.ts, browser/typing-save-watch.ts, browser/field-restore.ts;
 * decisions.md 2026-12-12 "A page that sends an answer by itself"): a quiz page on a real course
 * site saved each answer a moment after it changed, with nothing on the page that said so before the
 * first save, so the static check let the app type there in Review first.
 *
 * Pure parts: the tokens (text prefix, choice value, minimum length), every reading of a request
 * (as written, URL-encoded with %20 and +, JSON-escaped, HTML-escaped, a query), the decision (only
 * changing methods, heartbeats pass), where the watch is used (Review first in the app's own browser,
 * never in a submit mode, the student's browser or an eval run), the wording of the signal and note.
 * The fill-side sequence with fakes: tokens reach the watch, a watch stopped by navigation is
 * restarted with every token, settle stops a quiet watch, restore runs newest first WHILE the watch
 * is still on, then the grace time, then stop. The page side of restoring, in a hidden window: a
 * text box, a text area, a dropdown, radios, a tick box and an editable region go back to what they
 * held; a custom widget is reported as not put back. Zero network/API use.
 *
 * The real session listener, the real writer and a page that sends by itself are covered by the
 * app-browser self-test (`npm run test:transport`, scripts/transport-selftest/selftest.ts).
 */
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { preparedHoldNote, runtimeHoldNote } from '../../electron/services/autofill/browser/autosave-guard'
import {
  buildFieldStateReadScript,
  buildFieldStateRestoreScript,
  parseFieldRestore,
  parseFieldStateRead
} from '../../electron/services/autofill/browser/field-restore'
import {
  answerTokens,
  choiceToken,
  decideWatchedRequest,
  isChangingMethod,
  requestCarriesAnswer,
  runtimeSaveSignal,
  SAVE_WATCH_GRACE_MS,
  SAVE_WATCH_SETTLE_MS,
  SAVE_WATCH_TOKEN_CHARS,
  saveWatchApplies,
  textToken
} from '../../electron/services/autofill/browser/save-watch'
import { PAGE_FIELD_STATE_READ } from '../../electron/services/autofill/browser/page-bundle.generated'
import type { OwnedSaveWatch } from '../../electron/services/autofill/browser/transport-owned'
import { runtimeAutosaveVerdict, TypingSaveWatch } from '../../electron/services/autofill/browser/typing-save-watch'
import type { BrowserTabTarget, DomAnswerAction } from '../../electron/services/autofill/browser/types'
import { executionPolicy } from '../../electron/services/autofill/policy/execution-policy'
import type { TestSuite } from './suites'

const TYPED = 'The mitochondria make "energy" & heat\nfor the cell.'

function tokenCases(): void {
  assert.equal(SAVE_WATCH_TOKEN_CHARS, 12)
  assert.equal(textToken('42'), null, 'a short answer is never a token')
  assert.equal(textToken('  yes '), null)
  assert.equal(textToken('Paris'), 'Paris')
  assert.equal(textToken('  The   mitochondria make energy'), 'The mitochon', 'spaces folded, first 12 characters')
  assert.equal(textToken('الميتوكوندريا تنتج الطاقة'), 'الميتوكوندري')
  assert.equal(choiceToken('2'), null)
  assert.equal(choiceToken('answer_7731'), 'answer_7731')
  assert.deepEqual(answerTokens({ texts: ['**Bold** start of a post', 'Bold start of a post', 'ok'], choices: ['on', 'opt-b-17'] }), ['**Bold** sta', 'Bold start o', 'opt-b-17'])
}

function readingCases(): void {
  const t = textToken(TYPED) as string
  assert.equal(t, 'The mitochon')
  const json = JSON.stringify({ question_1: TYPED })
  const form = new URLSearchParams({ question_1: TYPED }).toString() // spaces as +
  const pct = 'question_1=' + encodeURIComponent(TYPED) // spaces as %20
  const lowerPct = pct.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())
  const html = 'a=' + TYPED.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/ /g, '&#32;')
  const jsonInForm = new URLSearchParams({ data: JSON.stringify({ q: TYPED }) }).toString()
  const multipart = `------x\r\nContent-Disposition: form-data; name="q"\r\n\r\n${TYPED}\r\n------x--`
  for (const [name, body] of [
    ['JSON', json],
    ['form, +', form],
    ['form, %20', pct],
    ['form, lower-case hex', lowerPct],
    ['HTML-escaped', html],
    ['JSON inside a form field', jsonInForm],
    ['multipart', multipart]
  ] as const) {
    assert.equal(requestCarriesAnswer({ url: 'https://lms.school.test/x', body }, [t]), t, `found: ${name}`)
    assert.equal(decideWatchedRequest({ method: 'POST', url: 'https://lms.school.test/x', body }, [t]), 'cancel', `held: ${name}`)
  }
  // JSON with \u escapes (Arabic) and in the address's query
  const ar = 'الميتوكوندريا تنتج الطاقة'
  const arTok = textToken(ar) as string
  const escaped = JSON.stringify({ a: ar }).replace(/[؀-ۿ]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
  assert.equal(requestCarriesAnswer({ url: 'https://lms.school.test/x', body: escaped }, [arTok]), arTok, 'JSON \\u escapes')
  assert.equal(requestCarriesAnswer({ url: 'https://lms.school.test/x?v=' + encodeURIComponent(ar), body: '' }, [arTok]), arTok, 'in the query')
  // A partial value sent while typing: caught once the token's length is in it
  assert.equal(requestCarriesAnswer({ url: 'https://x.test/', body: 'q=The+mitochondri' }, [t]), t)
  assert.equal(requestCarriesAnswer({ url: 'https://x.test/', body: 'q=The+mito' }, [t]), null, 'shorter than the token: not recognisable')
  // Heartbeats and pings pass; a read never is held; nothing to look for → nothing held
  for (const body of ['tick=3', '{"event":"page_view","t":1765540000}', '', 'q=the+mitochondria']) {
    assert.equal(decideWatchedRequest({ method: 'POST', url: 'https://lms.school.test/beat', body }, [t]), 'pass', `passes: ${body}`)
  }
  assert.equal(decideWatchedRequest({ method: 'GET', url: 'https://x.test/?q=' + encodeURIComponent(TYPED), body: '' }, [t]), 'pass', 'GET only reads')
  assert.equal(decideWatchedRequest({ method: 'PUT', url: 'https://x.test/', body: json }, ['ab']), 'pass', 'a token under the minimum is ignored')
  for (const m of ['POST', 'put', 'PATCH', 'DELETE']) assert.equal(isChangingMethod(m), true, m)
  for (const m of ['GET', 'HEAD', 'OPTIONS', '']) assert.equal(isChangingMethod(m), false, m || '(none)')
}

function policyCases(): void {
  const app = { engine: 'app' }
  assert.equal(saveWatchApplies(executionPolicy('fill-and-review'), app, false), true, 'Review first in the app browser')
  assert.equal(saveWatchApplies(executionPolicy('fill-and-review'), { engine: 'chromium' }, false), false, "the student's browser cannot see requests")
  assert.equal(saveWatchApplies(executionPolicy('fill-and-review'), app, true), false, 'never in an eval run')
  assert.equal(saveWatchApplies(executionPolicy('prepare-only'), app, false), false, 'Prepare only types nothing')
  assert.equal(saveWatchApplies(executionPolicy('submit-steps'), app, false), false, 'a mode that clicks persisting controls: its own sends are never held')
  assert.equal(saveWatchApplies(executionPolicy('fill-and-submit'), app, false), false)
  assert.equal(saveWatchApplies({ typeAnswers: true, typeIntoAutosavingPage: true, clickPersist: false }, app, false), false, 'a mode allowed to type into saving pages')
  assert.ok(SAVE_WATCH_SETTLE_MS >= 2000 && SAVE_WATCH_SETTLE_MS <= 5000 && SAVE_WATCH_GRACE_MS > 0)

  const held = [{ method: 'POST', url: 'https://lms.school.test/quiz/answers', at: 1 }]
  assert.equal(runtimeSaveSignal(held), 'the page sent an answer by itself while it was being typed; the request was held back')
  assert.match(runtimeSaveSignal([...held, ...held]), /\(2 requests\)$/)
  assert.deepEqual(runtimeAutosaveVerdict({ held, notRestored: [] }), { autosave: true, signals: [runtimeSaveSignal(held)] })
  assert.equal(runtimeAutosaveVerdict({ held, notRestored: [{ label: 'Q2', reason: 'x' }] }).signals[1], '1 field could not be put back as it was')
  assert.equal(
    preparedHoldNote('autosave', 3, false, { notRestored: [] }),
    'This page sent an answer by itself while the app was typing it. The app held that request back, put the page back as it was and prepared 3 answers in a file for you to check and enter yourself.'
  )
  assert.equal(preparedHoldNote('autosave', 3, false, null), preparedHoldNote('autosave', 3, false), 'the static hold keeps its note')
  assert.match(runtimeHoldNote(2, false, ['Question 2']), /It could not put back one field \("Question 2"\): it still holds what the app typed — clear it before you leave the page\.$/)
  assert.match(runtimeHoldNote(1, true, ['A', 'B', 'C', 'D']), /prepared the draft in a file.*4 fields \("A", "B", "C" and 1 more\)/)
}

// ── The fill-side sequence, with fakes ───────────────────────────────────────────────────────────

interface FakeWatch extends OwnedSaveWatch {
  tokens: string[]
  on: boolean
  heldList: Array<{ method: string; url: string; at: number }>
}

async function sequenceCases(): Promise<void> {
  const tab: BrowserTabTarget = { appName: 'AutoFill Desk', engine: 'app', windowId: '1', tabId: '7', url: 'https://lms.school.test/q', title: 'Quiz' }
  const watches: FakeWatch[] = []
  const log: string[] = []
  const start = (): FakeWatch => {
    const w: FakeWatch = {
      tokens: [],
      on: true,
      heldList: [],
      addTokens: (t) => void w.tokens.push(...t),
      held: () => [...w.heldList],
      isOn: () => w.on,
      stop: () => {
        if (w.on) log.push('stop')
        w.on = false
      }
    }
    watches.push(w)
    log.push('start')
    return w
  }
  const exec = async (_t: BrowserTabTarget, js: string): Promise<string> => {
    if (js.startsWith(PAGE_FIELD_STATE_READ)) {
      // read: a choice reports its own value attribute
      const choice = js.includes('"action":"check"')
      log.push(choice ? 'read choice' : 'read text')
      return JSON.stringify({ ok: true, saved: { kind: choice ? 'choice' : 'text', ...(choice ? { checked: [false, false] } : { value: '' }), marked: false }, tokens: choice ? ['option-17b'] : [] })
    }
    const w = watches[watches.length - 1]
    log.push(`restore ${js.includes('"id":"q2"') ? 'q2' : 'q1'} (watch ${w.on ? 'on' : 'off'})`)
    return JSON.stringify({ ok: !js.includes('"id":"q2"'), reason: 'the page did not take the earlier value back' })
  }
  const sleep = async (ms: number): Promise<void> => void log.push(`wait ${ms}`)
  const signal = new AbortController().signal
  const deps = { start: () => start(), exec, sleep, settleMs: 30, graceMs: 20 }

  assert.equal(TypingSaveWatch.forFill(executionPolicy('fill-and-submit'), tab, signal, deps), null)
  assert.equal(TypingSaveWatch.forFill(executionPolicy('fill-and-review'), { ...tab, engine: 'chromium' }, signal, deps), null)
  const quiet = TypingSaveWatch.forFill(executionPolicy('fill-and-review'), tab, signal, deps) as TypingSaveWatch
  assert.ok(quiet && quiet.isFor(tab) && !quiet.isFor({ ...tab, tabId: '8' }))

  // A quiet page: the watch stays on through the settle time, then stops; the fill stands
  const q1: DomAnswerAction = { id: 'q1', action: 'fill', value: TYPED }
  await quiet.beforeWrite(q1, 'Question 1')
  assert.deepEqual(watches[0].tokens, ['The mitochon'])
  assert.equal(quiet.hasUnsettledWrites(), true)
  assert.equal(await quiet.settle(), false)
  assert.equal(watches[0].on, false, 'a quiet watch is stopped')
  assert.deepEqual(log.splice(0), ['start', 'read text', 'wait 30', 'stop'])
  assert.equal(await quiet.settle(), false, 'nothing new written: no second wait')
  assert.deepEqual(log.splice(0), [])

  // The next write restarts the watch with every token so far; the page sends one by itself
  const q2: DomAnswerAction = { id: 'q2', action: 'check', value: 'af_3_1' }
  await quiet.beforeWrite(q2, 'Question 2')
  assert.deepEqual(watches[1].tokens.sort(), ['The mitochon', 'option-17b'].sort(), 'restarted with every token, plus the choice value')
  watches[1].heldList.push({ method: 'POST', url: 'https://lms.school.test/answers', at: 2 })
  assert.equal(quiet.heldCount(), 1)
  assert.equal(await quiet.settle(), true)
  assert.equal(watches[1].on, true, 'still on: the page is put back first')
  const out = await quiet.restoreAndStop()
  assert.deepEqual(log.splice(0), ['start', 'read choice', 'wait 30', 'restore q2 (watch on)', 'restore q1 (watch on)', 'wait 20', 'stop'], 'newest first, while watching, then the grace time')
  assert.deepEqual(out.restored, ['Question 1'])
  assert.deepEqual(out.notRestored, [{ label: 'Question 2', reason: 'the page did not take the earlier value back' }])
  assert.equal(out.held.length, 1)
  assert.equal(watches[1].on, false)

  // A watch the tab stopped (it loaded another document) is replaced on the next write; held requests are kept
  const nav = new TypingSaveWatch(tab, signal, deps)
  await nav.beforeWrite(q1, 'Question 1')
  const w = watches[watches.length - 1]
  w.heldList.push({ method: 'PUT', url: 'https://lms.school.test/a', at: 3 })
  w.on = false
  await nav.beforeWrite({ id: 'q3', action: 'fill', value: 'Another answer here' }, 'Question 3')
  assert.equal(watches.length, 4)
  assert.equal(nav.heldCount(), 1, 'what the stopped watch held is not forgotten')
  nav.stop()
  assert.equal(nav.heldCount(), 1)
  log.splice(0)

  // A field whose state could not be read is reported as not put back
  const unread = new TypingSaveWatch(tab, signal, { ...deps, exec: async (_t, js) => (js.startsWith(PAGE_FIELD_STATE_READ) ? '{"ok":false,"reason":"Element not found in DOM"}' : '{"ok":true}') })
  await unread.beforeWrite(q1, 'Question 1')
  const r = await unread.restoreAndStop()
  assert.deepEqual(r.notRestored, [{ label: 'Question 1', reason: 'its earlier state could not be read' }])

  assert.equal(parseFieldStateRead('{"ok":false}'), null)
  assert.equal(parseFieldStateRead('nope'), null)
  assert.deepEqual(parseFieldRestore('{"ok":true}'), { ok: true })
  assert.deepEqual(parseFieldRestore(''), { ok: false, reason: 'no answer from the page' })
}

// ── The page side of restoring, in a hidden window ───────────────────────────────────────────────

const PAGE = `<!DOCTYPE html><html><body><form onsubmit="return false">
<label for="t">Short</label><input id="t" data-af-id="t" value="earlier text">
<label for="a">Long</label><textarea id="a" data-af-id="a"></textarea>
<label for="s">Pick</label><select id="s" data-af-id="s"><option value="">--</option><option value="opt-alpha">Alpha</option><option value="opt-beta">Beta</option></select>
<fieldset data-af-id="af_5"><input type="radio" name="r" value="choice-one" data-af-id="af_5_0" checked>One <input type="radio" name="r" value="choice-two" data-af-id="af_5_1">Two</fieldset>
<label><input type="checkbox" data-af-id="c" value="agree-box"> Agree</label>
<div contenteditable="true" data-af-id="e"><p>Page's <b>own</b> text</p></div>
<div role="radiogroup"><div role="radio" aria-checked="false" data-af-id="w" tabindex="0">Widget option</div></div>
</form><script>window.__events = 0; document.addEventListener('change', function(){ window.__events++ }, true)</script></body></html>`

async function pageCases(win: BrowserWindow): Promise<void> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE))
  const js = (s: string): Promise<string> => win.webContents.executeJavaScript(s)
  const read = async (a: DomAnswerAction) => {
    const r = parseFieldStateRead(await js(buildFieldStateReadScript(a)))
    assert.ok(r, `read ${a.id}`)
    return r
  }
  const restore = async (a: DomAnswerAction, saved: NonNullable<ReturnType<typeof parseFieldStateRead>>['saved']) => parseFieldRestore(await js(buildFieldStateRestoreScript(a, saved)))

  const cases: Array<{ a: DomAnswerAction; write: string; check: string; want: unknown; token?: string }> = [
    { a: { id: 't', action: 'fill', value: 'typed answer' }, write: `t.value='typed answer';t.setAttribute('data-af-written','1')`, check: `t.value+'|'+t.hasAttribute('data-af-written')`, want: 'earlier text|false' },
    { a: { id: 'a', action: 'fill', value: 'a long typed answer' }, write: `a.value='a long typed answer'`, check: `a.value`, want: '' },
    { a: { id: 's', action: 'select', value: 'Beta' }, write: `s.selectedIndex=2`, check: `String(s.selectedIndex)`, want: '0', token: 'opt-beta' },
    { a: { id: 'af_5', action: 'check', value: 'af_5_1' }, write: `document.querySelector('[data-af-id=af_5_1]').checked=true`, check: `[].map.call(document.querySelectorAll('[name=r]'),function(x){return x.checked}).join()`, want: 'true,false', token: 'choice-two' },
    { a: { id: 'c', action: 'check', value: '' }, write: `document.querySelector('[data-af-id=c]').checked=true`, check: `String(document.querySelector('[data-af-id=c]').checked)`, want: 'false', token: 'agree-box' },
    { a: { id: 'e', action: 'fill', value: 'Rich typed' }, write: `document.querySelector('[data-af-id=e]').textContent='Rich typed'`, check: `document.querySelector('[data-af-id=e]').innerHTML`, want: "<p>Page's <b>own</b> text</p>" }
  ]
  for (const c of cases) {
    const r = await read(c.a)
    if (c.token) assert.deepEqual(r.tokens, [c.token], `${c.a.id}: the choice's own value`)
    await js(`(function(){var t=document.getElementById('t'),a=document.getElementById('a'),s=document.getElementById('s');${c.write};return 1})()`)
    const back = await restore(c.a, r.saved)
    assert.deepEqual(back, { ok: true }, `${c.a.id} put back`)
    assert.equal(await js(`(function(){var t=document.getElementById('t'),a=document.getElementById('a'),s=document.getElementById('s');return ${c.check}})()`), c.want, `${c.a.id} holds what it held`)
  }
  assert.ok(Number(await js('window.__events')) >= 4, 'putting back fires the events typing does (the page’s own model follows)')
  const widget = await read({ id: 'w', action: 'check', value: '' })
  assert.equal(widget.saved.kind, 'none')
  const wBack = await restore({ id: 'w', action: 'check', value: '' }, widget.saved)
  assert.equal(wBack.ok, false, 'a custom widget is reported, never assumed put back')
  const gone = await restore({ id: 'nope', action: 'fill', value: 'x' }, { kind: 'text', value: '', marked: false })
  assert.deepEqual(gone, { ok: false, reason: 'the field is no longer on the page' })
}

export const suite: TestSuite = {
  name: 'Save watch (a page that sends a typed answer by itself is held back; fields put back)',
  run: async (ctx) => {
    ctx.step?.('tokens')
    tokenCases()
    ctx.step?.('readings')
    readingCases()
    ctx.step?.('policy and wording')
    policyCases()
    ctx.step?.('sequence')
    await sequenceCases()
    ctx.step?.('restore in a page')
    await pageCases(ctx.newWindow())
  }
}
