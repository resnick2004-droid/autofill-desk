/**
 * Eval runner guards and item-tab replay (docs/quality/process.md §0; eval/runner.ts, eval/eval-mode.ts,
 * eval/pause-clock.ts, eval/stand-in.ts, eval/delivery-observe.ts, eval/case-pages.ts,
 * bench/course-capture.ts item acts, bench/replay-session.ts). Pure checks plus hidden-window DOM
 * checks; zero network.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildDescribeNavControlScript,
  CourseCaptureStore,
  injectInlineFrames,
  normalizeItemActLabel
} from '../../electron/services/autofill/bench/course-capture'
import { answerReplayRequest } from '../../electron/services/autofill/bench/replay-session'
import { actServing, itemServingFromStore, readCorpusPage } from '../../electron/services/autofill/eval/case-pages'
import {
  buildDeliveryResult,
  CONTROL_DUMP_SCRIPT,
  keptParts,
  parseControlDump,
  slotResolverFromDump,
  type DumpedControl,
  type PreRunObservation
} from '../../electron/services/autofill/eval/delivery-observe'
import { appDataIsolationProblem, evalIsolationProblem } from '../../electron/services/autofill/eval/eval-mode'
import { PauseClock, settleWithinActive } from '../../electron/services/autofill/eval/pause-clock'
import { solverStandIn, typedStandIn, type StandInPartDetail } from '../../electron/services/autofill/eval/stand-in'
import type { TestSuite } from './suites'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const ctl = (key: string, extra: Partial<DumpedControl> = {}): DumpedControl => ({
  key,
  afId: '',
  tag: 'input',
  type: 'text',
  label: '',
  value: '',
  checked: false,
  selected: '',
  ...extra
})

const obs = (stateId: string, url: string, controls: DumpedControl[], fields: PreRunObservation['fields'] = []): PreRunObservation => ({
  stateId,
  entryUrl: url,
  controls,
  fields,
  trackingIds: [],
  autosave: false
})

export const suite: TestSuite = {
  name: 'Eval runner (isolation, pause clock, typed stand-ins, stable slots, item acts, srcdoc frames, rich text)',
  run: async (ctx) => {
    const tmp = mkdtempSync(join(tmpdir(), 'eval-runner-test-'))
    try {
      // A2: only an isolated temp app data folder may run cases
      ctx.step?.('app data isolation')
      const T = '/private/var/folders/x/T'
      const REAL = '/Users/s/Library/Application Support/@copilot/desktop'
      const ok = { envUserData: `${T}/af-eval-app-1`, userData: `${T}/af-eval-app-1`, tmp: T, realAppData: [REAL] }
      assert.equal(appDataIsolationProblem(ok), null)
      assert.match(appDataIsolationProblem({ ...ok, envUserData: '' }) ?? '', /AUTOFILL_DEV_USER_DATA is not set/)
      assert.match(appDataIsolationProblem({ ...ok, userData: `${T}/other` }) ?? '', /not the one/)
      assert.match(appDataIsolationProblem({ ...ok, envUserData: REAL, userData: REAL }) ?? '', /not inside the system temp folder/)
      assert.match(appDataIsolationProblem({ ...ok, envUserData: T, userData: T }) ?? '', /not inside the system temp folder/, 'the temp folder itself is not isolated')
      assert.match(appDataIsolationProblem({ ...ok, realAppData: [`${T}/af-eval-app-1`] }) ?? '', /real app data/)
      assert.match(appDataIsolationProblem({ ...ok, realAppData: [T] }) ?? '', /real app data/, 'inside the real folder')
      const prevEval = process.env.AUTOFILL_EVAL
      delete process.env.AUTOFILL_EVAL
      assert.match(evalIsolationProblem() ?? '', /not in eval mode/)
      if (prevEval !== undefined) process.env.AUTOFILL_EVAL = prevEval

      // A9: rate-limit pauses don't count toward a case's limit
      ctx.step?.('pause clock')
      let fake = 0
      const clock = new PauseClock(() => fake)
      clock.begin()
      fake = 100
      clock.begin() // overlapping pause: counted once
      fake = 150
      clock.end()
      assert.equal(clock.pausedMs(), 150, 'a pause under way counts')
      fake = 300
      clock.end()
      fake = 500
      assert.equal(clock.pausedMs(), 300)
      const real = new PauseClock()
      const never = new Promise<void>(() => undefined)
      real.begin()
      const t0 = Date.now()
      setTimeout(() => real.end(), 250)
      assert.equal(await settleWithinActive(never, 120, real, { tickMs: 10 }), true)
      assert.ok(Date.now() - t0 >= 360, 'the paused 250 ms were not counted toward the 120 ms limit')
      const late = sleep(200)
      const real2 = new PauseClock()
      real2.begin()
      assert.equal(await settleWithinActive(late, 100, real2, { tickMs: 10 }), false, 'settles while paused: no timeout')
      real2.end()

      // A6: typed inputs get a value the browser keeps, which is its own marker
      ctx.step?.('typed stand-ins')
      const types = ['date', 'time', 'datetime-local', 'month', 'week', 'color', 'email', 'url', 'number']
      const values: Record<string, string> = {}
      for (const t of types) {
        const s = typedStandIn(t, 7, 3)
        assert.ok(s && !('exclude' in s), t)
        values[t] = (s as { value: string }).value
        assert.ok(values[t].toLowerCase().includes((s as { marker: string }).marker.toLowerCase()), `${t}: marker recoverable`)
      }
      assert.ok(typedStandIn('range', 1, 1) && 'exclude' in (typedStandIn('range', 1, 1) as object))
      assert.equal(typedStandIn('text', 1, 1), null)
      assert.notEqual(typedStandIn('date', 7, 3) && (typedStandIn('date', 7, 3) as { value: string }).value, (typedStandIn('date', 7, 4) as { value: string }).value)
      const win = ctx.newWindow()
      await win.loadURL('data:text/html,<html><body></body></html>')
      const kept = JSON.parse(
        await win.webContents.executeJavaScript(`(function(){
          var v = ${JSON.stringify(values)}; var out = {};
          Object.keys(v).forEach(function(t){ var i = document.createElement('input'); i.type = t; document.body.appendChild(i); i.value = v[t]; out[t] = i.value; });
          return JSON.stringify(out);
        })()`)
      ) as Record<string, string>
      for (const t of types) assert.equal(kept[t], values[t], `${t} input keeps the stand-in value`)
      const solved = solverStandIn(
        {
          promptText:
            'page [[INPUT id="af_1" type="date"]] [[INPUT id="af_2" type="range"]]\n<target_fields>\n- af_1 (text, label: "Due")\n- af_2 (text, label: "Volume")\n</target_fields>'
        },
        4
      )
      const ans = (JSON.parse(solved.text) as { answers: Array<{ id: string; action: string; value: string }> }).answers
      assert.equal(ans.find((a) => a.id === 'af_1')?.value, '1004-01-01')
      assert.equal(ans.find((a) => a.id === 'af_2')?.action, 'skip', 'no valid value: skipped')
      assert.deepEqual(solved.parts.map((p) => p.fieldId), ['af_1'], 'an excluded field is not a part')
      assert.equal(solved.notes?.length, 1)

      // A3: parts are kept per page control resolved at solve time, never per re-assigned id
      ctx.step?.('stable slots')
      const part = (id: string, extra: Partial<StandInPartDetail>): StandInPartDetail => ({ id, role: 'field', marker: id, value: id, ...extra })
      const sameIdTwoControls = keptParts([
        part('c2:af_1', { fieldId: 'af_1', slot: 'entry|k0' }),
        part('c5:af_1', { fieldId: 'af_1', slot: 'entry|k3' })
      ])
      assert.equal(sameIdTwoControls.length, 2, 'the same id on two reads names two controls: both kept')
      const twoIdsOneControl = keptParts([
        part('c2:af_1', { fieldId: 'af_1', slot: 'entry|k3' }),
        part('c5:af_4', { fieldId: 'af_4', slot: 'entry|k3' })
      ])
      assert.deepEqual(twoIdsOneControl.map((p) => p.id), ['c5:af_4'], 'a later answer to the same control replaces the earlier one')
      assert.equal(keptParts([part('c2:af_1', { fieldId: 'af_1' }), part('c5:af_1', { fieldId: 'af_1' })]).length, 2, 'unresolved page fields never merge')
      assert.equal(keptParts([part('c2:slide1:bullet1', {}), part('c5:slide1:bullet1', {})]).length, 1, 'named units still merge')
      const resolver = slotResolverFromDump('act:x', [ctl('k0', { afId: 'af_1' }), ctl('k1', { afId: 'af_1_0', type: 'radio' })])
      assert.equal(resolver('af_1'), 'act:x|k0')
      assert.equal(resolver('af_1_0'), 'act:x|k1')
      // A radio answered on a later read whose ids differ from the pre-run ids
      const outDir = mkdtempSync(join(tmp, 'out-'))
      const preControls = [
        ctl('k0', { afId: 'af_1', type: 'radio', label: 'Yes' }),
        ctl('k1', { afId: 'af_1_0', type: 'radio', label: 'Yes' }),
        ctl('k2', { afId: 'af_2', type: 'radio', label: 'No' })
      ]
      const d = buildDeliveryResult({
        caseId: 't',
        pre: obs('entry', 'https://x.test/a', preControls, [{ id: 'af_1', kind: 'radio-group', label: 'Q1' } as PreRunObservation['fields'][number]]),
        post: { url: 'https://x.test/a', stateId: 'entry', controls: [ctl('k0', { type: 'radio' }), ctl('k1', { type: 'radio' }), ctl('k2', { type: 'radio', checked: true, label: 'No' })] },
        parts: [{ id: 'c3:af_7', role: 'choice', marker: 'af_7_1', value: 'af_7_1', optionLabel: 'No', fieldId: 'af_7', slot: 'entry|k0', optionSlot: 'entry|k2' }],
        standIns: [],
        outDir,
        persistClicks: [],
        writeRequests: [],
        itemStatus: 'ready-review'
      })
      assert.equal(d.parts[0].state, 'intact', 'the chosen option is found by the control resolved at solve time')
      // States: an after-click state has its own baseline and its own fields (rich text kind)
      const after = obs('act:f1', 'https://x.test/a', [ctl('k0', { afId: 'af_1', label: 'Subject' }), ctl('k1', { afId: 'af_2', tag: 'body', type: 'contenteditable', label: 'Message body' })], [
        { id: 'af_1', kind: 'text', label: 'Subject' },
        { id: 'af_2', kind: 'contenteditable', label: 'Message body' }
      ] as PreRunObservation['fields'])
      const d2 = buildDeliveryResult({
        caseId: 't',
        pre: obs('entry', 'https://x.test/a', []),
        states: [after],
        post: { url: 'https://x.test/a', stateId: 'act:f1', controls: [ctl('k0', { value: 'S1 subject' }), ctl('k1', { tag: 'body', type: 'contenteditable', value: 'B1 body text' })] },
        parts: [],
        standIns: [],
        outDir,
        persistClicks: [],
        writeRequests: [],
        itemStatus: 'ready-review'
      })
      assert.deepEqual(d2.fields.map((f) => [f.kind, f.filled]), [['text', true], ['rich-text', true]])

      // A8: outside eval (no observer) the replay session answers as before the seam
      ctx.step?.('replay session answers')
      const pages = new Map([['https://x.test/p', '<p>saved</p>']])
      const post = (): Request => new Request('https://x.test/p', { method: 'POST', body: 'a=1' })
      const r1 = answerReplayRequest(post(), pages, null)
      assert.equal(r1.status, 200)
      assert.equal(await r1.text(), '<p>saved</p>')
      assert.equal(answerReplayRequest(new Request('https://x.test/none', { method: 'POST', body: 'a' }), pages, null).status, 404)
      const seen: string[] = []
      assert.equal(answerReplayRequest(post(), pages, (m) => seen.push(m)).status, 405)
      assert.deepEqual(seen, ['POST'])
      assert.equal(answerReplayRequest(new Request('https://x.test/p'), pages, (m) => seen.push(m)).status, 200)

      // A11: a corpus page that isn't JSON never puts its text into an error
      ctx.step?.('corpus parse errors')
      const bad = join(tmp, 'bad.json')
      writeFileSync(bad, '{"url":"https://x.test","html":"SECRET classmate post text')
      assert.throws(() => readCorpusPage(bad), (e: Error) => e.message === 'corpus page is not valid JSON' && !e.message.includes('SECRET'))

      // B1: item acts round trip (store → file → store), label matching, chains, merge, drop
      ctx.step?.('item act store')
      const capDir = join(tmp, 'cap')
      const PAGE = 'https://lms.x.test/d/topic-9'
      const s1 = new CourseCaptureStore(capDir, { course: 'C', courseUrl: 'https://lms.x.test/c', assignments: [{ id: 'a1', title: 'A1', url: PAGE, isDeliverable: false }, { id: 'a2', title: 'A2', url: PAGE, isDeliverable: false }] })
      s1.scope = 'ai:a1'
      const serialized = JSON.stringify({
        url: PAGE,
        title: 'Topic 9',
        html: '<html><body><input aria-label="Subject"><iframe title="Body"></iframe><iframe src="https://lms.x.test/frame"></iframe></body></html>',
        frames: [
          { i: 0, url: 'about:srcdoc', html: '<html><body contenteditable="true">x</body></html>' },
          { i: 1, url: 'https://lms.x.test/frame', html: '<html><body>framed</body></html>' },
          { i: 2, url: 'https://other.test/x', html: null }
        ]
      })
      const act = s1.putItemAct(PAGE, { label: '  Start a  New Thread ', tag: 'button' }, serialized)
      assert.ok(act)
      assert.deepEqual(act?.frames.map((f) => [f.i, f.url]), [[0, ''], [1, 'https://lms.x.test/frame']], 'frames without an http address are kept by position')
      s1.putItemAct(PAGE, { label: 'start a new thread', tag: 'button' }, serialized.replace('Topic 9', 'Topic 9 again'))
      assert.equal(s1.index.itemActs?.[`ai:a1::${PAGE}`]?.length, 1, 'the same click captured again replaces the first')
      s1.putItemAct(PAGE, { label: 'Reply' }, serialized, act?.after)
      s1.save()
      const s2 = new CourseCaptureStore(capDir)
      s2.scope = 'rules:a1'
      assert.equal(s2.findItemAct(PAGE, undefined, { label: 'START A NEW THREAD', tag: 'button' })?.title, 'Topic 9 again', 'another scope, case and spaces ignored')
      assert.equal(s2.findItemAct(`${PAGE}#top`, undefined, { label: 'start a new thread' })?.title, 'Topic 9 again', 'address normalized')
      assert.equal(s2.findItemAct(PAGE, undefined, { label: 'Start a thread' }), null, 'label equality, not similarity')
      assert.equal(s2.findItemAct(PAGE, undefined, { label: 'Reply' }), null, 'a chained click needs its state')
      assert.ok(s2.findItemAct(PAGE, act?.after, { label: 'reply' }))
      assert.equal(normalizeItemActLabel(' A\n b '), 'a b')
      const s3 = new CourseCaptureStore(capDir, { course: 'C', courseUrl: 'https://lms.x.test/c', assignments: [{ id: 'a2', title: 'A2 renamed', url: PAGE, isDeliverable: false }] })
      assert.deepEqual(s3.index.assignments.map((a) => [a.id, a.title]), [['a1', 'A1'], ['a2', 'A2 renamed']], 'assignments merged by id')
      assert.equal(Object.keys(s3.index.itemActs ?? {}).length, 1, 'item acts kept on re-capture')
      s3.dropScope('ai:a1')
      assert.equal(Object.keys(s3.index.itemActs ?? {}).length, 0, 'dropping a run drops its item acts')

      // B3: frames with no address go back as srcdoc in the right position (shadow roots after the
      // document, ordinary templates / comments / raw text are not frames)
      ctx.step?.('srcdoc injection')
      const html =
        '<!DOCTYPE html><html><head><title>t</title><script>var s = "<iframe>";</script></head><body>' +
        '<!-- <iframe> --><template><iframe id="tpl"></iframe></template>' +
        '<div id="host"><template shadowrootmode="open"><p>shadow</p><iframe id="sh" title="Shadow body"></iframe></template></div>' +
        '<textarea><iframe></textarea>' +
        '<iframe id="doc" title="Doc body" sandbox="allow-scripts"></iframe>' +
        '</body></html>'
      const injected = injectInlineFrames(html, [
        { i: 0, html: '<html><body contenteditable="true" aria-label="Doc body">D0 "q" &amp;</body></html>' },
        { i: 1, html: '<html><body contenteditable="true" aria-label="Shadow body">S1</body></html>' }
      ])
      assert.ok(/<iframe id="doc" title="Doc body" srcdoc="[^"]*D0 &quot;q&quot; &amp;amp;/.test(injected), 'document frame is #0, attribute-escaped')
      assert.ok(!/id="doc"[^>]*sandbox/.test(injected), 'sandbox dropped')
      assert.ok(/<iframe id="sh" title="Shadow body" srcdoc="[^"]*S1/.test(injected), 'shadow-root frame is #1')
      assert.ok(injected.includes('<template><iframe id="tpl"></iframe></template>') && injected.includes('<textarea><iframe></textarea>'), 'non-frames untouched')
      const file = join(tmp, 'page.html')
      writeFileSync(file, injected)
      const w2 = ctx.newWindow()
      await w2.loadFile(file)
      await sleep(150)
      // B4: typed text reads back from an editable frame body and from inside an open shadow root
      await w2.webContents.executeJavaScript(`(function(){
        document.getElementById('doc').contentDocument.body.innerText = 'EVM001001K typed into the frame';
        document.getElementById('host').shadowRoot.getElementById('sh').contentDocument.body.innerText = 'EVM001002K typed into the shadow frame';
        var ce = document.createElement('div'); ce.contentEditable = 'true'; ce.setAttribute('aria-label', 'Note'); ce.innerText = 'EVM001003K in a div';
        document.getElementById('host').shadowRoot.appendChild(ce);
        return 'ok';
      })()`)
      const dump = parseControlDump(await w2.webContents.executeJavaScript(CONTROL_DUMP_SCRIPT))
      const rich = dump.filter((c) => c.type === 'contenteditable').map((c) => c.value)
      assert.ok(rich.some((v) => v.includes('EVM001001K')), 'editable frame body (document frame)')
      assert.ok(rich.some((v) => v.includes('EVM001002K')), 'editable frame body inside a shadow root')
      assert.ok(rich.some((v) => v.includes('EVM001003K')), 'contenteditable element inside a shadow root')

      // Describe script: the same label at capture and replay (shadow roots searched)
      await w2.webContents.executeJavaScript(`(function(){
        var b = document.createElement('button'); b.setAttribute('data-af-nav', 'n1'); b.innerHTML = ' Start a <span>new</span>\\n thread ';
        document.getElementById('host').shadowRoot.appendChild(b); return 'ok';
      })()`)
      const desc = JSON.parse(await w2.webContents.executeJavaScript(buildDescribeNavControlScript('n1'))) as { found: boolean; label: string; tag: string }
      assert.deepEqual([desc.found, desc.label, desc.tag], [true, 'Start a new thread', 'button'])

      // B3: an act state is served once at its address, then the page as opened again
      ctx.step?.('act serving')
      const s4 = new CourseCaptureStore(capDir)
      s4.putPage(PAGE, JSON.stringify({ url: PAGE, title: 'Topic 9', html: '<html><body>opened</body></html>', frames: [] }))
      const a4 = s4.putItemAct(PAGE, { label: 'Start a new thread' }, serialized)
      assert.ok(a4)
      const serving = actServing(s4, a4 as NonNullable<typeof a4>)
      const item = itemServingFromStore(s4, { onWrite: () => undefined, onDocumentMiss: () => undefined, actState: () => serving })
      const first = item.resolve(PAGE, 'document') ?? ''
      assert.ok(first.includes('srcdoc=') && first.includes('aria-label="Subject"'), 'after-click state with its srcdoc frame')
      assert.ok((item.resolve('https://lms.x.test/frame', 'iframe') ?? '').includes('framed'), 'http frame of the state by address')
      assert.ok((item.resolve(PAGE, 'document') ?? '').includes('opened'), 'a reload gets the page as opened')
      assert.ok(readFileSync(join(capDir, 'files', (a4 as NonNullable<typeof a4>).after), 'utf8').includes('Subject'))
      // Corpus / capture pages as opened: frames with no address come back as srcdoc too
      const P2 = 'https://lms.x.test/quiz/2'
      s4.putPage(P2, JSON.stringify({ url: P2, title: 'Q', html: '<html><body><iframe title="Answer"></iframe></body></html>', frames: [{ i: 0, url: 'about:blank', html: '<html><body contenteditable="true">ANS</body></html>' }] }))
      assert.ok(/<iframe title="Answer" srcdoc="[^"]*ANS/.test(item.resolve(P2, 'document') ?? ''), 'inline frame of a page as opened')
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
}
