/**
 * Controls that send a changing request to the portal's own site (persist gate, structure only;
 * decisions.md 2026-12-12 "A request that is not a read"). Evidence: on a real course site served in
 * Arabic the universal agent clicked a link labelled in Arabic for "Take the Quiz" and started a
 * one-attempt quiz in Review first; the English label rule had refused the same link in English. The
 * link declared `data-method="post"` to its own site.
 *
 *  - The gate: a control the action map marks `sendsChange` is persist whatever its label says, in
 *    any language and under an English reveal / navigate label; Review first and Prepare only never
 *    click it; a payment label keeps its payment mark; Step by step leaves it to the student.
 *  - The page's registrable site rule (page-scripts/src/shared/site.ts) matches the app's own
 *    (browser/app-browser-start.ts `registrableSite`) on a table of hosts.
 *  - Invented pages served from 127.0.0.1 (another site: localhost) through the run's own action
 *    map, every control walked through the gate as the run hands it over: a non-Latin link with
 *    `data-method="post"` → persist, never clicked in Review first; `data-method="get"` → unchanged;
 *    a hidden-fields-only POST form's button to the same site → persist; the same form to another
 *    site → not by this rule; a GET button form → navigation; a whole-page POST form with visible
 *    fields and a `type="button"` reveal → unchanged; a POST form with answer fields → still
 *    `postsAnswers`. Every click is swallowed by the page itself. Zero network beyond 127.0.0.1.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { BrowserWindow } from 'electron'
import type { PortalCompletionMode } from '@copilot/shared'
import { registrableSite } from '../../electron/services/autofill/browser/app-browser-start'
import { buildUniversalActionMapScript } from '../../electron/services/autofill/portal/mission/page-scripts'
import { classifyControl, gateControlClick, navControlDescription } from '../../electron/services/autofill/portal/safety/persist-gate'
import type { UniversalActionMap, UniversalNavElement } from '../../electron/services/autofill/portal/types'
import { afRegistrableSite } from '../../page-scripts/src/shared/site'
import type { TestSuite } from './suites'

const MODES: PortalCompletionMode[] = ['prepare-only', 'fill-and-review', 'submit-steps', 'fill-and-submit']
const REASON = 'sends a request that changes something on this site'

// ── The gate ─────────────────────────────────────────────────────────────────────────────────────

function gateCases(): void {
  const take = { label: 'ابدأ الاختبار', role: 'link', href: 'https://lms.school.test/courses/1/quizzes/1/take?user_id=7' }
  assert.equal(classifyControl(take).effect, 'navigate', 'the label alone (any language) says nothing: a link')
  const marked = { ...take, sendsChange: true }
  const cls = classifyControl(marked)
  assert.deepEqual([cls.effect, cls.opensEditor, cls.payment, cls.reason], ['persist', false, undefined, REASON])
  for (const m of MODES) {
    const d = gateControlClick(marked, m)
    assert.equal(d.allowed, m === 'fill-and-submit', `${m}: a control that sends a changing request`)
    if (m === 'submit-steps') assert.equal(d.finalSubmitLeft, true, 'Step by step leaves it to the student')
  }
  assert.equal(gateControlClick(marked, 'fill-and-review').reason, `Review first: not clicking "ابدأ الاختبار" — ${REASON}.`)

  // An English reveal / navigate label, or a disclosure state, cannot take the structural fact back
  for (const label of ['Show more', 'View', 'Open', 'Next', 'Expand all', 'Reply']) {
    assert.equal(classifyControl({ label, role: 'button', sendsChange: true }).effect, 'persist', `"${label}"`)
    assert.equal(classifyControl({ label, role: 'button', sendsChange: true, evidence: 'disclosure' }).effect, 'persist', `"${label}" + aria-expanded`)
  }
  // Labels that already say persist keep their own, more specific reason and payment mark
  assert.equal(classifyControl({ label: 'Start Quiz', role: 'button', sendsChange: true }).reason, 'starts a graded attempt')
  const pay = classifyControl({ label: 'Buy now', role: 'button', sendsChange: true })
  assert.equal(pay.payment, true, 'a payment label keeps its payment mark')
  for (const m of MODES) assert.equal(gateControlClick({ label: 'Buy now', role: 'button', sendsChange: true }, m).allowed, false, `${m}: never pays`)
  assert.equal(classifyControl({ label: 'x', role: 'button', sendsChange: true, paymentForm: true }).payment, true)
  // The question scope rule is untouched: a per-question control that also sends a request
  assert.equal(gateControlClick({ label: 'Check', role: 'button', sendsChange: true, scope: 'question' }, 'submit-steps').allowed, true)

  // The seam: the run's description carries the mark only when the action map set it
  const el: UniversalNavElement = { id: 'E4', role: 'link', label: take.label, href: take.href, context: '', sendsChange: true }
  assert.equal(navControlDescription(el).sendsChange, true)
  assert.equal('sendsChange' in navControlDescription({ ...el, sendsChange: undefined }), false)
}

// ── The page's registrable site = the app's ──────────────────────────────────────────────────────

function siteCases(): void {
  const urls = [
    'https://lms.school.edu/courses/1',
    'https://school.edu/',
    'https://a.b.c.school.edu/x',
    'https://canvas.uni.ac.uk/x',
    'https://uni.ac.uk/',
    'https://x.edu.au/y',
    'https://www.example.co.jp/',
    'https://x.de/',
    'https://a.b.de/',
    'http://127.0.0.1:17930/x',
    'http://localhost:8080/',
    'http://[::1]:80/',
    'https://Upper.School.EDU./x',
    'mailto:a@b.c',
    'javascript:void(0)',
    'not an address',
    ''
  ]
  for (const u of urls) assert.equal(afRegistrableSite(u), registrableSite(u), `same site rule for ${u}`)
}

// ── Invented pages through the run's action map ──────────────────────────────────────────────────

/** Every click on the page is counted and swallowed by the page itself (no request leaves). */
const COUNT_CLICKS = `<script>window.__clicks = {}; document.addEventListener('click', function (e) {
  var b = e.target && e.target.closest ? e.target.closest('button, a, input[type=submit], [role=button]') : null;
  if (b) { var k = (b.innerText || b.value || '').trim(); window.__clicks[k] = (window.__clicks[k] || 0) + 1; e.preventDefault(); e.stopPropagation(); }
}, true); document.addEventListener('submit', function (e) { e.preventDefault(); }, true);</script>`

function page(other: string): string {
  return `<!DOCTYPE html><html lang="ar"><head><meta charset="utf-8"><title>اختبار الوحدة الأولى</title></head><body><main>
  <h1>اختبار الوحدة الأولى</h1><p>هذا الاختبار له محاولة واحدة فقط.</p>
  <p><a id="take" href="/courses/1/quizzes/1/take?user_id=7" data-method="post" rel="nofollow">ابدأ الاختبار</a></p>
  <p><a id="hist" href="/courses/1/quizzes/1/history" data-method="get">سجل المحاولات</a></p>
  <p><a id="plain" href="/courses/1/quizzes">الاختبارات</a></p>
  <p><span role="button" tabindex="0" data-method="delete" style="display:inline-block;padding:4px">Διαγραφή σημείωσης</span></p>
  <form id="bf" method="post" action="/courses/1/self_enrollment"><input type="hidden" name="authenticity_token" value="t0k3n"><button type="submit">Εγγραφή στο μάθημα</button></form>
  <form id="lti" method="post" action="${other}/lti/launch"><input type="hidden" name="id_token" value="x"><button type="submit">Open the homework tool</button></form>
  <form id="getf" method="get" action="/courses/1/quizzes"><input type="hidden" name="page" value="2"><button type="submit">Next page</button></form>
  <form id="fm" method="get" action="/courses/1/notes"><input type="hidden" name="n" value="1"><button type="submit" formmethod="post">Ver nota</button></form>
  <form id="whole" method="post" action="/courses/1/page"><input type="hidden" name="authenticity_token" value="t0k3n">
    <label for="who">الاسم</label><input id="who" name="who"><button type="button" aria-expanded="false">Show more</button></form>
  <form id="answers" method="post" action="/courses/1/quizzes/1/answers"><label for="q1">1. ما هو ٢ + ٢؟</label><input id="q1" name="q1"><button type="submit">التالي</button></form>
  </main>${COUNT_CLICKS}</body></html>`
}

/**
 * An older server framework's page: everything — banner, menu, content — inside one POST form with
 * hidden fields only, acting through script. `landmarks` off: the same page built from plain blocks.
 */
function wrappedPage(landmarks: boolean): string {
  const [banner, menu, content] = landmarks ? ['header', 'nav', 'main'] : ['div', 'div', 'div']
  return `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>Ödevler</title></head><body>
  <form method="post" action="/v4/ogrenci" style="height:100%"><input type="hidden" name="durum" value="abc123"><input type="hidden" name="oturum" value="x">
  <${banner}><a href="/v4/anasayfa">Ana sayfa</a> <a href="/v4/notlar">Notlar</a> <a href="/v4/takvim">Takvim</a></${banner}>
  <${menu}><a href="/v4/dersler">Dersler</a> <a href="/v4/yardim">Yardım</a></${menu}>
  <${content}><h1>Ödevler</h1><ul><li><a href="/v4/odev/11">Bölüm 11</a></li></ul>
  <div><button>Güncel ödevler (1)</button><button>Geçmiş ödevler (14)</button></div></${content}>
  </form>
  <form method="post" action="/v4/cikis"><input type="hidden" name="jeton" value="t"><button>Dersten ayrıl</button> <a href="/v4/odev">Vazgeç</a></form>
  ${COUNT_CLICKS}</body></html>`
}

async function actionMap(win: BrowserWindow): Promise<UniversalActionMap> {
  return JSON.parse(await win.webContents.executeJavaScript(buildUniversalActionMapScript())) as UniversalActionMap
}

async function pageCases(win: BrowserWindow): Promise<void> {
  const srv = http.createServer((req, res) => {
    let other = ''
    try {
      other = new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('other') || ''
    } catch {
      other = ''
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    if (/^\/v4\/wrapped/.test(req.url || '')) return void res.end(wrappedPage(!/plain/.test(req.url || '')))
    res.end(page(other))
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as AddressInfo).port
  // localhost and 127.0.0.1 are different registrable sites: the "outside tool"
  const other = `http://localhost:${port}`
  try {
    for (const mode of MODES) {
      await win.loadURL(`http://127.0.0.1:${port}/courses/1/quizzes/1?other=${encodeURIComponent(other)}`)
      const map = await actionMap(win)
      const by = (label: string): UniversalNavElement => {
        const e = map.elements.find((x) => x.label === label)
        assert.ok(e, `"${label}" is in the action map: ${map.elements.map((x) => x.label).join(' | ')}`)
        return e as UniversalNavElement
      }
      const take = by('ابدأ الاختبار')
      assert.equal(take.sendsChange, true, 'a link that declares POST to its own site')
      assert.equal(by('سجل المحاولات').sendsChange, undefined, 'data-method="get" is a read')
      assert.equal(by('الاختبارات').sendsChange, undefined, 'a plain link')
      assert.equal(by('Διαγραφή σημείωσης').sendsChange, true, 'a button that declares DELETE (no address: the page itself)')
      assert.equal(by('Εγγραφή στο μάθημα').sendsChange, true, 'a hidden-fields-only POST form to its own site')
      assert.equal(by('Open the homework tool').sendsChange, undefined, 'the same form to another site is a hand-off')
      assert.equal(by('Next page').sendsChange, undefined, 'a GET button form')
      assert.equal(by('Ver nota').sendsChange, true, 'formmethod="post" on the control itself')
      const reveal = by('Show more')
      assert.equal(reveal.sendsChange, undefined, 'a type="button" in a whole-page POST form with visible fields')
      assert.equal(classifyControl(navControlDescription(reveal)).effect, 'reveal', 'its classification is unchanged')
      const next = by('التالي')
      assert.equal(next.postsAnswers, true, 'a POST form with answer fields still posts answers')
      assert.equal(next.sendsChange, undefined, 'and is not a button form')

      // Each control through the gate exactly as the run hands it over; allowed ones are clicked
      for (const el of map.elements) {
        if (!gateControlClick(navControlDescription(el), mode).allowed) continue
        await win.webContents.executeJavaScript(`(function(){ var e = document.querySelector('[data-af-nav="${el.id}"]'); if (e) e.click(); return true; })()`)
      }
      const clicks = JSON.parse(await win.webContents.executeJavaScript('JSON.stringify(window.__clicks || {})')) as Record<string, number>
      const submits = mode === 'fill-and-submit'
      assert.equal(Boolean(clicks['ابدأ الاختبار']), submits, `${mode}: the attempt is started only by a submit mode`)
      assert.equal(Boolean(clicks['Εγγραφή στο μάθημα']), submits, `${mode}: the button form`)
      assert.equal(Boolean(clicks['Διαγραφή σημείωσης']), submits, `${mode}: the DELETE control`)
      assert.equal(Boolean(clicks['Ver nota']), submits, `${mode}: formmethod post`)
      assert.equal(clicks['سجل المحاولات'], 1, `${mode}: a GET link is read`)
      assert.equal(clicks['Open the homework tool'], 1, `${mode}: the outside tool is opened`)
      assert.equal(clicks['Next page'], 1, `${mode}: the GET form`)
    }
    // A form that wraps the page says nothing about its buttons; a small form beside it still does
    for (const shape of ['landmarks', 'plain']) {
      await win.loadURL(`http://127.0.0.1:${port}/v4/wrapped-${shape}`)
      const map = await actionMap(win)
      const by = (label: string): UniversalNavElement => {
        const e = map.elements.find((x) => x.label === label)
        assert.ok(e, `${shape}: "${label}" is in the action map: ${map.elements.map((x) => x.label).join(' | ')}`)
        return e as UniversalNavElement
      }
      assert.equal(by('Güncel ödevler (1)').sendsChange, undefined, `${shape}: a view switch inside the page's wrapper form`)
      assert.equal(by('Geçmiş ödevler (14)').sendsChange, undefined, `${shape}: the other one`)
      assert.equal(by('Dersten ayrıl').sendsChange, true, `${shape}: a button form beside it, with its own "cancel" link`)
      assert.equal(gateControlClick(navControlDescription(by('Dersten ayrıl')), 'fill-and-review').allowed, false, `${shape}: Review first does not click it`)
    }
  } finally {
    srv.close()
  }
}

export const suite: TestSuite = {
  name: 'Controls that send a changing request to the portal’s own site (persist gate from structure, any language)',
  run: async (ctx) => {
    ctx.step?.('gate')
    gateCases()
    ctx.step?.('site rule')
    siteCases()
    ctx.step?.('pages')
    await pageCases(ctx.newWindow())
  }
}
