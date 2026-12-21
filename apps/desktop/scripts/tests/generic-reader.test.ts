/**
 * The generic page reader names no site (plan task B8). One section per root cause that was taken
 * out of the generic path; each runs the app's own page scripts or helpers on invented pages whose
 * markup belongs to no real product (and, where words were involved, in a second language), and
 * checks that the shapes the old site-specific pieces served still read the same.
 *
 * Zero network/API use: every page is a data: address in a hidden window.
 */
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import { PAGE_MATERIAL_PAGE, PAGE_NAVIGATION_STATE } from '../../electron/services/autofill/browser/page-bundle.generated'
import { pageScriptCall } from '../../electron/services/autofill/browser/page-script-call'
import { isSharedDocumentLink, SHARED_DOCUMENT_LINK_SOURCES } from '../../electron/services/autofill/portal/course/connectors/shared-documents'
import { isPortalCourseHome, isPortalHandOff, isPortalReminderAddress, isPortalStoredFile } from '../../electron/services/autofill/portal/course/connectors/portal-addresses'
import { buildMaterialPageExtractorScript, isDocumentLink } from '../../electron/services/autofill/portal/fallback/reactive-grounding'
import { buildPortalScoutScript, buildStepNavigationScript, buildUniversalActionMapScript, extractCourseLinks } from '../../electron/services/autofill/portal/mission/page-scripts'
import type { PortalScoutSnapshot } from '../../electron/services/autofill/portal/types'
import type { SuiteContext, TestSuite } from './suites'

/**
 * Marks a page as one of B8's own regression pages: the page-script comparison with the baseline
 * build (page-parity.test.ts) expects these pages to read differently, since showing the new answer
 * is what each one is for. A comment node: no script reads it.
 */
export const B8_PAGE_MARK = '<!--b8-regression-->'

async function load(win: BrowserWindow, html: string): Promise<void> {
  const marked = /^<!DOCTYPE html>/i.test(html) ? html.replace(/^<!DOCTYPE html>/i, (d) => d + B8_PAGE_MARK) : B8_PAGE_MARK + html
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(marked))
}

async function run<T>(win: BrowserWindow, code: string): Promise<T> {
  return JSON.parse(String(await win.webContents.executeJavaScript(code))) as T
}

// ── 1. The material page's own content: landmarks, never a product's class names ─────────────────

interface MaterialPageRead {
  bodyText: string
  docLinks: Array<{ text: string; href: string; share: boolean; labelled: boolean }>
}

async function materialContent(ctx: SuiteContext): Promise<void> {
  const win = ctx.newWindow()
  const read = async (html: string): Promise<MaterialPageRead> => {
    await load(win, html)
    return run<MaterialPageRead>(win, buildMaterialPageExtractorScript())
  }
  const MENU = '<nav><a href="https://school.example/x">Course menu entry</a></nav>'
  // A landmark wins, whatever the content block inside it is called (both shapes the old product
  // selectors served: the content block inside the page's main landmark)
  for (const inner of ['<div class="user_content">', '<div class="d2l-htmlblock">', '<section class="leccion-cuerpo">']) {
    const r = await read(`<!DOCTYPE html><html><body>${MENU}<div role="main">${inner}<p>Lectura de la semana cinco.</p></div></div></body></html>`)
    assert.equal(r.bodyText, 'Lectura de la semana cinco.', `the main landmark's text, not the menu (${inner})`)
  }
  const m = await read(`<!DOCTYPE html><html><body>${MENU}<main><p>Week five reading.</p></main></body></html>`)
  assert.equal(m.bodyText, 'Week five reading.')
  // No landmark: the conventional container, else the whole page (a block named by one product no longer counts)
  const c = await read(`<!DOCTYPE html><html><body>${MENU}<div id="content"><p>Contenido</p></div></body></html>`)
  assert.equal(c.bodyText, 'Contenido')
  const b = await read(`<!DOCTYPE html><html><body>${MENU}<div class="d2l-htmlblock"><p>Inhalt der Woche</p></div></body></html>`)
  assert.ok(/Course menu entry/.test(b.bodyText) && /Inhalt der Woche/.test(b.bodyText), 'no landmark: the whole page is read')
  win.destroy()
}

// ── 2. Cloud-document share links: the connectors' knowledge, passed to the page as data ─────────

/** The pattern the generic modules and the page script carried before B8, kept here as the reference. */
const OLD_SHARE_HOST = /^https:\/\/(?:docs\.google\.com\/(?:document|presentation)|drive\.google\.com\/(?:file|open)|(?:www\.)?dropbox\.com\/(?:s|scl\/fi)\/)/i

async function sharedDocuments(ctx: SuiteContext): Promise<void> {
  // The connector decides exactly as the old pattern did
  const addresses = [
    'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit',
    'https://DOCS.google.com/presentation/d/1AbCdEfGhIjKlMnOp/edit#slide=id.p',
    'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit',
    'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view',
    'https://drive.google.com/open?id=1AbCdEfGhIjKlMnOp',
    'https://drive.google.com/drive/folders/1AbC',
    'https://www.dropbox.com/s/abc/f.docx?dl=0',
    'https://dropbox.com/scl/fi/abc/f.pdf',
    'https://www.dropbox.com/home',
    'http://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit',
    'https://archivos.ejemplo.net/compartido/d/1AbCdEfGhIjKlMnOp',
    'https://lms.example.edu/content/view/4',
    'not an address'
  ]
  for (const a of addresses) assert.equal(isSharedDocumentLink(a), OLD_SHARE_HOST.test(a), `share link decision unchanged: ${a}`)
  assert.equal(SHARED_DOCUMENT_LINK_SOURCES.length, 3)

  // The page script names no service: it marks the links its arguments describe, on a page in Spanish
  const win = ctx.newWindow()
  const page = `<!DOCTYPE html><html><body><main><h1>Proyecto final</h1><p>Lean las indicaciones antes de empezar.</p>
<a href="https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit">Indicaciones del proyecto</a>
<a href="https://archivos.ejemplo.net/compartido/d/9ZyXwVuTsRqPoNm">Documento compartido</a>
<a href="https://ejemplo.net/otra-pagina">Otra página</a></main></body></html>`
  await load(win, page)
  const withConnectors = await run<MaterialPageRead>(win, buildMaterialPageExtractorScript())
  const shared = withConnectors.docLinks.filter((l) => l.share).map((l) => l.text)
  assert.deepEqual(shared, ['Indicaciones del proyecto'], 'the connectors\' services are share links; an unknown host is not')
  // An invented service given as data is honoured the same way (the script holds no list of its own)
  await load(win, page)
  const invented = await run<MaterialPageRead>(win, pageScriptCall(PAGE_MATERIAL_PAGE, { shareLinks: ['^https:\\/\\/archivos\\.ejemplo\\.net\\/compartido\\/'] }))
  assert.deepEqual(invented.docLinks.filter((l) => l.share).map((l) => l.text), ['Documento compartido'])
  // No patterns given: no link is a share link (a page script alone knows no service)
  await load(win, page)
  const none = await run<MaterialPageRead>(win, pageScriptCall(PAGE_MATERIAL_PAGE, {}))
  assert.equal(none.docLinks.filter((l) => l.share).length, 0)
  win.destroy()
}

// ── 3. A portal's own address forms: its connector's knowledge ────────────────────────────────────

/** The patterns the generic modules carried before B8 (reference). */
const OLD_FILE_HINT = /\/(?:files\/\d+(?:\/download)?|attachments?\/|download\b|content\/enforced\/|bbcswebdav\/|d2l\/common\/viewFile)/i
const OLD_STORE_FILE = /\.(pdf|docx|pptx|txt|md|rtf|csv)(?:$|[?#])|\/(?:files\/\d+|attachments?\/|download\b|content\/enforced\/|bbcswebdav\/|d2l\/common\/viewFile)/i
const OLD_REMINDER = /\/(?:calendar|events?|detailsview|folder_submit|dropbox)\b|[?&]event_?id=/i
const OLD_COURSE_HOME = /\/courses?\/[^/?#]+(?:\/?$|\?)/i
const OLD_COURSE_PARAM = /course_id=|courseid=|\/d2l\/home\/\d+/i
/** Added after B8 with the Moodle connector: its course page and its stored files. */
const MOODLE_COURSE_HOME = /\/course\/view\.php\?(?:[^#]*&)?id=\d+/i
const MOODLE_STORED_FILE = /\/pluginfile\.php\//i

const ADDRESSES = [
  'https://learn.school.edu/d2l/home/12345',
  'https://learn.school.edu/D2L/HOME/12345?x=1',
  'https://learn.school.edu/d2l/le/content/12345/viewContent/9/View',
  'https://learn.school.edu/content/enforced/12345-ECON/week5.pdf?ou=12345',
  'https://learn.school.edu/d2l/common/viewFile.d2lfile/Database/MTIz/rubric?ou=1',
  'https://learn.school.edu/d2l/lms/dropbox/user/folder_submit_files.d2l?db=1&ou=2',
  'https://learn.school.edu/d2l/le/calendar/12345/event/9/detailsview',
  'https://bb.school.edu/bbcswebdav/pid-123-dt-content-rid-456_1/xid-456_1',
  'https://canvas.school.edu/courses/77',
  'https://canvas.school.edu/courses/77/files/901/download',
  'https://canvas.school.edu/calendar?event_id=4',
  'https://moodle.school.edu/course/view.php?id=8',
  'https://moodle.school.edu/mod/resource/view.php?courseid=8',
  'https://moodle.school.edu/pluginfile.php/42/mod_folder/content/0/notes.pdf',
  'https://moodle.school.edu/pluginfile.php/42/mod_resource/content/1/slides',
  'https://aula.ejemplo.es/curso/42/inicio',
  'https://aula.ejemplo.es/ficheros/descargar/42',
  'https://aula.ejemplo.es/attachments/42/tarea.docx',
  'https://aula.ejemplo.es/agenda/eventos/9'
]

function portalAddresses(): void {
  for (const a of ADDRESSES) {
    // The fallback reader's file hint, the saved-course filters and the course span decide as before
    assert.equal(/\/(?:files\/\d+(?:\/download)?|attachments?\/|download\b)/i.test(a) || isPortalStoredFile(a), OLD_FILE_HINT.test(a) || MOODLE_STORED_FILE.test(a), `file hint: ${a}`)
    assert.equal(/\.(pdf|docx|pptx|txt|md|rtf|csv)(?:$|[?#])|\/(?:files\/\d+|attachments?\/|download\b)/i.test(a) || isPortalStoredFile(a), OLD_STORE_FILE.test(a) || MOODLE_STORED_FILE.test(a), `saved file: ${a}`)
    assert.equal(/\/(?:calendar|events?)\b|[?&]event_?id=/i.test(a) || isPortalReminderAddress(a), OLD_REMINDER.test(a), `reminder: ${a}`)
    assert.equal(isDocumentLink(a), /\.(pdf|docx|pptx|txt|md|rtf|csv)(?:$|[?#])/i.test(a) || OLD_FILE_HINT.test(a) || MOODLE_STORED_FILE.test(a), `document link: ${a}`)
    // The scout's course links
    const links = [{ text: 'A course', href: a, context: '' }] as unknown as PortalScoutSnapshot['links']
    const picked = extractCourseLinks({ links } as PortalScoutSnapshot).length === 1
    assert.equal(picked, OLD_COURSE_HOME.test(a) || OLD_COURSE_PARAM.test(a) || MOODLE_COURSE_HOME.test(a), `course link: ${a}`)
  }
  // The generic module names no portal: an invented portal's forms are read by the generic conventions only
  assert.equal(isPortalCourseHome('https://aula.ejemplo.es/curso/42/inicio'), false)
  assert.equal(isPortalStoredFile('https://aula.ejemplo.es/ficheros/descargar/42'), false)
  assert.equal(isDocumentLink('https://aula.ejemplo.es/attachments/42/tarea'), true, 'the generic /attachments/ convention')
}

// ── 4. A page still on its way: structure, not loading words ───────────────────────────────────

async function stillOnItsWay(ctx: SuiteContext): Promise<void> {
  const win = ctx.newWindow()
  const state = async (html: string): Promise<boolean> => {
    await load(win, html)
    await new Promise((r) => setTimeout(r, 120)) // let a CSS animation start
    return (await run<{ isLoading: boolean }>(win, pageScriptCall(PAGE_NAVIGATION_STATE))).isLoading
  }
  const SPIN = '<style>@keyframes girar{to{transform:rotate(360deg)}}.rueda{width:24px;height:24px;border:3px solid #999;animation:girar 1s linear infinite}</style>'
  // Waiting, in Spanish and Japanese, by structure alone
  assert.equal(await state(`<!DOCTYPE html><html><head>${SPIN}</head><body><div class="rueda"></div><p>Cargando, un momento por favor…</p></body></html>`), true, 'a spinner')
  assert.equal(await state(`<!DOCTYPE html><html><head><meta http-equiv="Refresh" content="3; url=/destino"></head><body><p>Redirigiendo a la herramienta del curso…</p></body></html>`), true, 'a timed redirect')
  assert.equal(await state(`<!DOCTYPE html><html><body><div role="status">読み込み中です。しばらくお待ちください。</div></body></html>`), true, 'a status region holding the whole text')
  assert.equal(await state(`<!DOCTYPE html><html><body><div aria-busy="true">Bitte warten</div></body></html>`), true, 'a busy marker (as before)')
  // Not waiting
  assert.equal(await state(`<!DOCTYPE html><html><body><h1>Página no encontrada</h1><a href="/">Volver al inicio</a></body></html>`), false, 'a short page with nothing that says it is on its way')
  assert.equal(await state(`<!DOCTYPE html><html><head>${SPIN}</head><body><div class="rueda" style="display:none"></div><p>Cargando…</p></body></html>`), false, 'a hidden spinner')
  assert.equal(await state(`<!DOCTYPE html><html><head>${SPIN}</head><body><div class="rueda"></div><p>${'Texto real de la lectura. '.repeat(20)}</p></body></html>`), false, 'a spinner beside real text')
  assert.equal(await state(`<!DOCTYPE html><html><body><div role="status">Guardado</div><main><p>${'Contenido. '.repeat(8)}</p></main></body></html>`), false, 'a status line beside the page text')
  // The one behaviour given up: an English loading message with no structure at all
  assert.equal(await state(`<!DOCTYPE html><html><body><p>Loading…</p></body></html>`), false)

  // A hand-off form that posts itself, whatever its fields are called (an invented tool's sign-in)
  const handOff = async (html: string): Promise<boolean> => {
    await load(win, html)
    return (await run<{ hasAutoForm: boolean }>(win, pageScriptCall(PAGE_NAVIGATION_STATE))).hasAutoForm
  }
  assert.equal(
    await handOff(`<!DOCTYPE html><html><body><p>Conectando con la herramienta…</p><form method="POST" action="/herramienta/entrada"><input type="hidden" name="ficha" value="a1"><input type="hidden" name="sello" value="b2"></form></body></html>`),
    true,
    'a short page\'s POST form with only hidden fields'
  )
  assert.equal(
    await handOff(`<!DOCTYPE html><html><body><form method="post" action="/salir"><input type="hidden" name="csrf" value="x"><button>Cerrar sesión</button></form></body></html>`),
    false,
    'a form with a control a person presses is not a hand-off'
  )
  assert.equal(await handOff(`<!DOCTYPE html><html><body><form><input type="hidden" name="a" value="1"></form><p>Hola</p></body></html>`), false, 'a GET form is not one')
  assert.equal(
    await handOff(`<!DOCTYPE html><html><body><form method="post"><input type="hidden" name="a" value="1"></form><p>${'Texto de la página. '.repeat(30)}</p></body></html>`),
    false,
    'a page with real text is not a hand-off stop'
  )
  assert.equal(await handOff(`<!DOCTYPE html><html><body><form><input type="hidden" name="lti_message_type" value="x"></form></body></html>`), true, 'a standard protocol field (as before)')
  // A portal's own hand-off address is its connector's knowledge; a tool's is read by the form's shape
  assert.equal(isPortalHandOff('https://learn.school.edu/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=lti'), true)
  assert.equal(isPortalHandOff('https://herramienta.ejemplo.net/wa-auth/entrada'), false)
  win.destroy()
}

// ── 5. A sign-in wall is a password field the student can see, in any language ───────────────────

async function signInWall(ctx: SuiteContext): Promise<void> {
  const win = ctx.newWindow()
  const flags = async (html: string): Promise<{ map: string | null; step: string }> => {
    await load(win, html)
    const map = await run<{ safetyFlag?: string | null }>(win, buildUniversalActionMapScript())
    await load(win, html)
    const step = await run<{ kind: string; reason?: string }>(win, buildStepNavigationScript('launch'))
    return { map: map.safetyFlag || null, step: step.kind === 'gate-flagged' ? String(step.reason) : step.kind }
  }
  const LOGIN = /^Login or multi-factor authentication screen detected/
  const STEP_LOGIN = /^Login or MFA screen detected/
  // A Spanish sign-in page (no English words): a wall
  const es = await flags(`<!DOCTYPE html><html><body><h1>Acceso al campus</h1><form><label>Usuario <input name="u"></label><label>Contraseña <input type="password" name="c"></label><button>Entrar</button></form></body></html>`)
  assert.ok(es.map && LOGIN.test(es.map), `action map: ${es.map}`)
  assert.ok(STEP_LOGIN.test(es.step), `step navigation: ${es.step}`)
  // An English sign-in page: a wall, as before
  const en = await flags(`<!DOCTYPE html><html><body><h1>Sign in</h1><form><input name="u"><input type="password" name="p"><button>Log in</button></form></body></html>`)
  assert.ok(en.map && LOGIN.test(en.map))
  // A signed-in page whose sign-in form is folded away in a dialog (with the words "Log in" in it): not a wall
  const folded = await flags(`<!DOCTYPE html><html><body><main><h1>Week 5 quiz</h1><button>Start Quiz</button></main><div style="display:none"><h2>Log in</h2><input type="password"></div></body></html>`)
  assert.equal(folded.map, null)
  assert.equal(folded.step, 'clicked', 'the launch button is still clicked')
  win.destroy()
}

// ── 5b. A discussion's own post button is its final submit (rehearsal: Submit for me left a written reply unposted) ──

async function discussionPostButton(ctx: SuiteContext): Promise<void> {
  const win = ctx.newWindow()
  const press = async (button: string): Promise<{ kind: string; label?: string }> => {
    await load(win, `<!DOCTYPE html><html><body><main><h1>Week 2 Discussion</h1><textarea>My answer</textarea><button>Cancel</button>${button}</main></body></html>`)
    return run(win, buildStepNavigationScript('final-submit'))
  }
  assert.deepEqual(await press('<button>Post Reply</button>'), { kind: 'clicked', label: 'Post Reply' }, 'Canvas')
  assert.deepEqual(await press('<input type="submit" value="Post to forum">'), { kind: 'clicked', label: 'Post to forum' }, 'Moodle')
  // Canvas's own discussion labels the opener and the submit both "Reply": only the one beside the open editor posts
  const canvas = async (html: string): Promise<{ kind: string; label?: string }> => {
    await load(win, `<!DOCTYPE html><html><body><main><div id="toolbar"><button id="opener">Reply</button></div><section><div><div><textarea>My answer</textarea><div><button id="cancel">Cancel</button><button id="submit">Reply</button></div></div></div></section>${html}</main><script>document.addEventListener('click',(e)=>{window.hit=e.target.closest('button').id})</script></body></html>`)
    return run(win, buildStepNavigationScript('final-submit'))
  }
  assert.equal((await canvas('')).kind, 'clicked')
  assert.equal(await run<string>(win, 'JSON.stringify(window.hit)'), 'submit', 'the Reply beside the open editor posts, not the opener')
  await load(win, `<!DOCTYPE html><html><body><main><button>Reply</button><p>${'text '.repeat(40)}</p></main></body></html>`)
  assert.equal((await run<{ kind: string }>(win, buildStepNavigationScript('final-submit'))).kind, 'none', 'with no editor open, Reply only opens one')

  // The reply area as read on the practice Canvas (Submit for me typed the reply and never pressed
  // Reply): the editor is a rich-text frame, its own status line ("p span"), an Attach and a Cancel
  // button sit between it and Reply, and Reply sits six levels out from the box the two share. A
  // classmate's post with a Reply of its own follows.
  const replyArea = (ownButton: string, between = ''): string =>
    `<!DOCTYPE html><html><body><main><h1>Week 2 Discussion</h1><p>Pick one claim and say which research method you would use.</p>
     <div id="box"><span><label for="m">Write a reply</label><div><button aria-label="Bold">B</button></div>
       <iframe id="message-body-root_ifr" style="width:600px;height:220px"></iframe>
       <div><span>p</span> <span>span</span><button>0 words</button><button aria-label="Fullscreen">[ ]</button></div></span>
       ${between}<div><div><div><span><button id="attach">Attach</button></span><span><button id="cancel">Cancel</button></span>
       <span><span>${ownButton}</span></span></div></div></div></div>
     <article><a href="#u">Practice Classmate</a><p>A survey of working students would show whether hours worked and grades move together.</p><button id="classmate">Reply</button></article>
     </main><script>document.addEventListener('click',(e)=>{const b=e.target.closest('button');if(b)window.hit=b.id})</script></body></html>`
  const pressed = async (html: string): Promise<{ kind: string; hit: string | null }> => {
    await load(win, html)
    const { kind } = await run<{ kind: string }>(win, buildStepNavigationScript('final-submit'))
    return { kind, hit: await run<string | null>(win, 'JSON.stringify(window.hit || null)') }
  }
  assert.deepEqual(await pressed(replyArea('<button id="submit">Reply</button>')), { kind: 'clicked', hit: 'submit' }, 'the open editor’s own Reply, six levels out, posts the reply')
  // What keeps a far Reply or Save from counting as the editor's own: something to read between them
  assert.deepEqual(await pressed(replyArea('<button id="submit">Enviar</button>')), { kind: 'none', hit: null }, 'a classmate’s Reply after their post is not the editor’s own')
  assert.deepEqual(
    await pressed(replyArea('<button id="submit">Save</button>', '<h2>Notifications</h2><label><input type="checkbox"> Email me</label>')),
    { kind: 'none', hit: null },
    'a Save under a heading of its own belongs to that section'
  )
  win.destroy()
}

// ── 6. A grading mark: no product's class prefix ─────────────────────────────────────────────────

async function gradingMarks(ctx: SuiteContext): Promise<void> {
  const win = ctx.newWindow()
  const read = async (mark: string): Promise<{ documentText: string; fields: Array<{ previousWrongValue?: string }> }> => {
    await load(
      win,
      `<!DOCTYPE html><html><body><main><p>Question 1 : combien font 6 × 7 ?</p><form><span><input name="q1" value="42"></span>${mark}</form></main></body></html>`
    )
    return run(win, buildExtractorScript())
  }
  const box = 'style="display:inline-block;width:12px;height:12px"'
  // Any prefix glued to the word, from an invented homework tool
  const right = await read(`<span class="qz-feedback qzcorrect" ${box}></span>`)
  assert.ok(/\[ALREADY CORRECT: "42"\]/.test(right.documentText), 'a class token ending in "correct" marks a right answer')
  const wrong = await read(`<span class="qz-feedback qzincorrect" ${box}></span>`)
  assert.equal(wrong.fields[0]?.previousWrongValue, '42', 'a class token ending in "incorrect" marks a wrong answer')
  // The forms read before (hyphenated prefixes, alt text) read the same
  const hyphen = await read(`<span class="wa-incorrect" ${box}></span>`)
  assert.equal(hyphen.fields[0]?.previousWrongValue, '42')
  const alt = await read(`<img alt="Correct" ${box} src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">`)
  assert.ok(/\[ALREADY CORRECT: "42"\]/.test(alt.documentText))
  // A word inside a longer class name is not a mark
  const other = await read(`<span class="correction-notes" ${box}></span>`)
  assert.ok(/\[ALREADY FILLED: "42"\]/.test(other.documentText))
  win.destroy()
}

// ── 7. Links in the page's chrome: marked by structure, in any language ──────────────────────────

async function pageChromeLinks(ctx: SuiteContext): Promise<void> {
  const win = ctx.newWindow()
  await load(
    win,
    `<!DOCTYPE html><html><body>
      <header><a href="https://campus.example/accueil">Accueil du campus</a></header>
      <nav><a href="https://school.example/cours">Mes cours</a></nav>
      <main>
        <article>
          <header><a href="https://revue.example.org/numero-4">Lire le numéro 4</a></header>
          <p>Répondez à la question du <a href="https://mur.example.net/q/7">mur de la classe</a>.</p>
          <footer><a href="https://archive.example.org/source">Source du texte</a></footer>
        </article>
        <div role="application">
          <div role="toolbar"><a href="https://editkit.example.com/aide">Aide</a></div>
          <div contenteditable="true">…</div>
          <div><a href="https://editkit.example.com/propulse">Propulsé par EditKit</a></div>
        </div>
      </main>
      <footer><a href="https://plateforme.example.com">Propulsé par Plateforme</a></footer>
    </body></html>`
  )
  const scout = await run<PortalScoutSnapshot>(win, buildPortalScoutScript())
  const chrome = (part: string): boolean | undefined => scout.links.find((l) => l.href.includes(part))?.chrome
  assert.equal(scout.links.length, 8, 'every link is still listed: chrome links are how a portal is walked')
  for (const part of ['campus.example', 'school.example', 'editkit.example.com/aide', 'editkit.example.com/propulse', 'plateforme.example.com'])
    assert.equal(chrome(part), true, `${part}: page header, menu, editor bar, editor status line and page footer are chrome`)
  for (const part of ['mur.example.net', 'revue.example.org', 'archive.example.org'])
    assert.equal(chrome(part), undefined, `${part}: a link in the content, or in an article's own header or footer, is not chrome`)
  // An application region that holds the page's main content is the page, not a widget
  await load(win, `<!DOCTYPE html><html><body><div role="application"><main><p><a href="https://mur.example.net/q/8">Le mur</a></p></main></div></body></html>`)
  const whole = await run<PortalScoutSnapshot>(win, buildPortalScoutScript())
  assert.equal(whole.links[0]?.chrome, undefined)
  win.destroy()
}

export const suite: TestSuite = {
  name: 'Generic page reader names no site (B8): landmarks for the main content, share links and portal address forms from their connectors, a page on its way by structure, a sign-in wall by a shown password field, grading marks without a product prefix',
  async run(ctx) {
    await materialContent(ctx)
    await sharedDocuments(ctx)
    portalAddresses()
    await stillOnItsWay(ctx)
    await signInWall(ctx)
    await discussionPostButton(ctx)
    await gradingMarks(ctx)
    await pageChromeLinks(ctx)
  }
}
