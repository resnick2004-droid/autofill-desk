/**
 * A course's table of contents read as its outline on a portal with no connector
 * (page-scripts/src/course/outline.ts, portal/course/outline-source.ts).
 *
 *  1. The page scripts, on invented pages in a hidden window (labels in two languages): what is
 *     listed as a table-of-contents entry and — the safety rule — what can never be clicked.
 *  2. The source, through a browser made of hidden windows on a local invented course
 *     (127.0.0.1 only): the tree, stable ids, an empty unit, fewer than two units, a sign-in page,
 *     every opened tab closed (also when stopped mid-walk), reading a page and a stored document.
 *  3. Record → replay: the walk saved by the real recorder and read again offline by the real
 *     replay browser gives the same tree and the same package, with no miss.
 *  4. Course-first with several readers: the first that gives a tree is used.
 *
 * Zero network beyond 127.0.0.1, zero API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { CourseCaptureStore, createRecordingBrowser, createReplayBrowser, type ReplayMiss } from '../../electron/services/autofill/bench/course-capture'
import { clearReplayServing, makeReplayWindow, setReplayServing } from '../../electron/services/autofill/bench/replay-session'
import { summarizeCourseTree } from '../../electron/services/autofill/bench/course-first-probe'
import type { BrowserTabTarget } from '../../electron/services/autofill/browser/types'
import { gatherCourseFirst } from '../../electron/services/autofill/portal/course/course-context'
import { gatherCourseFirstContext } from '../../electron/services/autofill/portal/course/course-first-grounding'
import { CourseSnapshotStore } from '../../electron/services/autofill/portal/course/course-snapshot-store'
import type { CourseSource, CourseSourceContext, CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import {
  assignRevealedLinks,
  buildCourseOutlineOpenScript,
  buildCourseOutlineScript,
  createOutlineSource,
  outlineDraftFromSections,
  outlineTreeFrom,
  parseCourseOutline,
  type CourseOutlineRead
} from '../../electron/services/autofill/portal/course/outline-source'
import { readDocument } from '../../electron/services/autofill/portal/documents/document-reader'
import type { GroundingBrowser } from '../../electron/services/autofill/portal/fallback/grounding-browser'
import type { SuiteContext, TestSuite } from './suites'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 1. The page scripts
// ─────────────────────────────────────────────────────────────────────────────────────────────

const P = 'https://portal.example'

async function load(win: BrowserWindow, html: string): Promise<void> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>${html}</body></html>`))
}

async function outlineOf(win: BrowserWindow): Promise<CourseOutlineRead> {
  const read = parseCourseOutline(String(await win.webContents.executeJavaScript(buildCourseOutlineScript())))
  assert.ok(read, 'the outline script answers')
  return read
}

const openEntry = async (win: BrowserWindow, group: number, index: number, text: string): Promise<string> =>
  String(await win.webContents.executeJavaScript(buildCourseOutlineOpenScript({ group, index, text })))

const hitsOf = async (win: BrowserWindow): Promise<Record<string, number>> =>
  JSON.parse(String(await win.webContents.executeJavaScript('JSON.stringify(window.hits)'))) as Record<string, number>

const HITS = '<script>window.hits = {}; function hit(n){ window.hits[n] = (window.hits[n] || 0) + 1 }</script>'
const anchor = (label: string, name: string, attrs = ''): string => `<li><a href="javascript:void(0)" onclick="hit('${name}')" ${attrs}>${label}</a></li>`

/** Every way the click script can be asked: each listed place, and each label on the page at each place. */
async function tryEveryClick(win: BrowserWindow, labels: string[]): Promise<number> {
  let clicked = 0
  for (let group = 0; group < 3; group++) {
    for (let index = 0; index < 8; index++) {
      for (const text of labels) if ((await openEntry(win, group, index, text)) === 'clicked') clicked++
    }
  }
  return clicked
}

/** The shape measured on a real portal: the units in a navigation landmark, sign-out and the language switch in the header. */
async function tocInNavigation(win: BrowserWindow, w: { signOut: string; language: string; help: string; clear: string; bookmarks: string; unit: (n: number) => string }): Promise<void> {
  const units = [1, 2, 3, 4, 5].map(w.unit)
  await load(
    win,
    `${HITS}<header><nav><ul>${anchor(w.signOut, 'signout')}${anchor(w.language, 'lang')}${anchor(w.help, 'help')}</ul></nav></header>` +
      `<div role="navigation"><ul>${units.map((u, i) => anchor(u, `unit${i + 1}`)).join('')}</ul><a href="${P}/bookmarks">${w.bookmarks}</a></div>` +
      `<main><h1>BIO 110</h1><ul>${anchor(w.clear, 'clear')}</ul><div id="pane"></div></main>`
  )
  const read = await outlineOf(win)
  assert.equal(read.groups.length, 1, 'one table of contents: the header list and the lone control in main are none')
  assert.deepEqual(read.groups[0].entries.map((e) => e.text), units, 'only the units are listed')
  const clicked = await tryEveryClick(win, [w.signOut, w.language, w.help, w.clear, ...units])
  const hits = await hitsOf(win)
  assert.equal(clicked, 5, 'a click is made only at a unit’s own place with its own text')
  for (const name of ['signout', 'lang', 'help', 'clear']) assert.equal(hits[name] ?? 0, 0, `${name} was never clicked`)
  for (let n = 1; n <= 5; n++) assert.equal(hits[`unit${n}`], 1, `unit ${n} clicked once`)
}

async function pageScriptCases(ctx: SuiteContext): Promise<void> {
  const win = ctx.newWindow()
  ctx.step?.('table of contents in a navigation landmark')
  await tocInNavigation(win, { signOut: 'Log Out', language: 'English', help: 'Help', clear: 'Clear Selection', bookmarks: 'Bookmarks', unit: (n) => `Unit ${n}: Cells` })
  await tocInNavigation(win, { signOut: 'Cerrar sesión', language: 'Idioma', help: 'Ayuda', clear: 'Borrar selección', bookmarks: 'Marcadores', unit: (n) => `Unidad ${n}: Células` })

  ctx.step?.('ARIA tree')
  await load(
    win,
    `${HITS}<main><div role="tree" aria-label="Contenido">` +
      [1, 2, 3]
        .map(
          (n) =>
            `<div role="treeitem" aria-level="1" aria-expanded="${n === 2}" tabindex="0" onclick="hit('s${n}')">Semana ${n}</div>` +
            (n === 2 ? `<div role="group"><div role="treeitem" aria-level="2" tabindex="-1" onclick="hit('l')">Lectura</div><div role="treeitem" aria-level="2" tabindex="-1" onclick="hit('v')">Vídeo</div></div>` : '')
        )
        .join('') +
      '</div></main>'
  )
  const tree = await outlineOf(win)
  assert.equal(tree.groups.length, 1)
  assert.equal(tree.groups[0].kind, 'tree')
  assert.deepEqual(tree.groups[0].entries.map((e) => `${e.level}:${e.text}`), ['0:Semana 1', '0:Semana 2', '1:Lectura', '1:Vídeo', '0:Semana 3'])
  assert.deepEqual(tree.groups[0].entries.map((e) => e.expanded), [false, true, undefined, undefined, false], 'what each item says about being open')
  assert.equal(await openEntry(win, 0, 4, 'Semana 3'), 'clicked')
  assert.equal(await openEntry(win, 0, 4, 'Semana 1'), 'missing', 'the text must be the one that stands at that place')
  assert.deepEqual(await hitsOf(win), { s3: 1 })

  ctx.step?.('a tree whose entries are links')
  // A course index drawn as a tree of ordinary links: the units say they are open or closed, the
  // activities under them are plain links. Nothing here is to be clicked: every click would leave the page
  const linkedUnit = (n: number, open: boolean, items: string[]): string =>
    `<div role="treeitem" aria-level="1" aria-expanded="${open}" aria-owns="u${n}"><a href="${P}/kurs#bolum-${n}">Bölüm ${n}</a></div>` +
    `<div role="group" id="u${n}"${open ? '' : ' hidden'}>${items.map((t, i) => `<a role="treeitem" aria-level="2" href="${P}/etkinlik/${n}${i}">${t}</a>`).join('')}</div>`
  await load(win, `${HITS}<nav aria-label="Ders dizini"><div role="tree">${linkedUnit(1, true, ['Ders notu 1', 'Okuma 1'])}${linkedUnit(2, false, ['Ders notu 2'])}${linkedUnit(3, true, [])}</div></nav><main><h1>Tarih 210</h1><p>Hoş geldiniz.</p></main>`)
  const linkedAt = String(await win.webContents.executeJavaScript('location.href'))
  const linked = await outlineOf(win)
  assert.equal(linked.groups.length, 1)
  assert.deepEqual(linked.groups[0].entries.map((e) => `${e.level}:${e.text}:${e.navigates === true}`), ['0:Bölüm 1:true', '0:Bölüm 2:true', '0:Bölüm 3:true'], 'the units are listed; an activity that is a link is no entry')
  assert.deepEqual(linked.groups[0].entries.map((e) => e.links.map((l) => l.text)), [['Ders notu 1', 'Okuma 1'], ['Ders notu 2'], []], 'each unit holds its activities as links, a folded unit too; its own label is not one of them')
  for (const [i, t] of ['Bölüm 1', 'Bölüm 2', 'Bölüm 3'].entries()) assert.equal(await openEntry(win, 0, i, t), 'missing', 'an entry that is a link to an address is never clicked')
  assert.equal(await win.webContents.executeJavaScript('location.href'), linkedAt, 'the page was not left')

  ctx.step?.('controls that keep a state, groups too small, hidden entries')
  await load(win, `${HITS}<main><ul>${anchor('Tema 1', 't1')}${anchor('Tema 2', 't2')}${anchor('Fijar', 'pin', 'aria-pressed="false"')}${anchor('Tema 3', 't3')}${anchor('Descargar', 'dl', 'download')}</ul></main>`)
  const kept = await outlineOf(win)
  assert.deepEqual(kept.groups[0].entries.map((e) => e.text), ['Tema 1', 'Tema 2', 'Tema 3'], 'a toggle and a download are not entries')
  await tryEveryClick(win, ['Fijar', 'Descargar'])
  assert.deepEqual(await hitsOf(win), {}, 'neither can be clicked')

  await load(win, `${HITS}<main><ul>${anchor('Uno', 'a')}${anchor('Dos', 'b')}</ul></main>`)
  assert.equal((await outlineOf(win)).groups.length, 0, 'two script anchors are no table of contents')
  assert.equal(await tryEveryClick(win, ['Uno', 'Dos']), 0)

  await load(
    win,
    `${HITS}<main><ul>${anchor('Uno', 'a')}<li style="display:none"><a href="javascript:void(0)" onclick="hit('h1')">Oculto</a></li>${anchor('Dos', 'b')}` +
      `<li hidden><a href="javascript:void(0)" onclick="hit('h2')">Escondido</a></li><li aria-hidden="true"><a href="javascript:void(0)" onclick="hit('h3')">Solo adorno</a></li>${anchor('Tres', 'c')}</ul></main>`
  )
  assert.deepEqual((await outlineOf(win)).groups[0].entries.map((e) => e.text), ['Uno', 'Dos', 'Tres'], 'entries the student cannot see are left out')
  await tryEveryClick(win, ['Oculto', 'Escondido', 'Solo adorno'])
  assert.deepEqual(await hitsOf(win), {})

  ctx.step?.('commands on listed items are not a table of contents')
  // The shape met on a real course home page: a list of announcements, each with its own link and a
  // script-driven control that puts it away, named for the announcement. Three ways the control
  // can carry its name; none is a unit, none can be clicked.
  const news = ['Haftalık duyuru', 'Bitirme projesi sunumu', 'Notlar ve diğer bilgiler', 'Yedinci hafta']
  const newsItem = (title: string, i: number, control: (title: string, i: number) => string): string =>
    `<li><a href="${P}/duyuru/${i}">${title}</a> ${control(title, i)}</li>`
  const controls: Array<[string, (title: string, i: number) => string]> = [
    ['an icon named only for screen readers', (t, i) => `<a href="javascript:void(0)" onclick="hit('x${i}')" title="Kapat ${t} bileşenden"><svg width="16" height="16"></svg></a>`],
    ['its name kept off the page', (t, i) => `<a href="javascript:void(0)" onclick="hit('x${i}')"><span style="position:absolute;left:-9999px">Kapat ${t} bileşenden</span><svg width="16" height="16"></svg></a>`],
    ['its name shown', (t, i) => `<a href="javascript:void(0)" onclick="hit('x${i}')">Kapat ${t} bileşenden</a>`]
  ]
  for (const [how, control] of controls) {
    await load(win, `${HITS}<main><h2>Duyurular</h2><ul>${news.map((t, i) => newsItem(t, i, control)).join('')}</ul></main>`)
    assert.equal((await outlineOf(win)).groups.length, 0, `a control that puts an item away is no entry (${how})`)
    await tryEveryClick(win, news.map((t) => `Kapat ${t} bileşenden`))
    assert.deepEqual(await hitsOf(win), {}, `and cannot be clicked (${how})`)
  }
  // A unit whose title holds the title of one of the items nested in it is still a unit, and a
  // disclosure named for a link beside it says itself that it only opens and closes
  await load(
    win,
    `${HITS}<main><ul>${[1, 2, 3]
      .map((n) => `<li><a href="javascript:void(0)" onclick="hit('u${n}')">Hafta ${n}: Ticaret yolları</a><ul><li><a href="${P}/u${n}/yollar">Ticaret yolları</a></li></ul></li>`)
      .join('')}</ul>
     <ul>${[1, 2, 3].map((n) => `<li><a href="${P}/konu/${n}">Konu ${n} özeti</a> <button type="button" aria-expanded="false" onclick="hit('d${n}')">Konu ${n} özeti ayrıntıları</button></li>`).join('')}</ul></main>`
  )
  const stillUnits = await outlineOf(win)
  assert.deepEqual(stillUnits.groups.map((g) => g.entries.length), [3, 3], 'units and disclosures are kept')
  assert.equal(stillUnits.groups[0].entries[0].text, 'Hafta 1: Ticaret yolları')

  ctx.step?.('disclosure buttons')
  const panel = (n: number): string => `<div id="p${n}" hidden><a href="${P}/u${n}/lectura">Lectura ${n}</a></div>`
  const toggle = `onclick="var p = document.getElementById(this.getAttribute('aria-controls')); p.hidden = !p.hidden; this.setAttribute('aria-expanded', String(!p.hidden)); hit(this.id)"`
  await load(
    win,
    `${HITS}<header><button id="menu" aria-expanded="false" onclick="hit('menu')">Mi cuenta</button></header><main><ul>` +
      [1, 2, 3, 4, 5].map((n) => `<li><h3><button type="button" id="b${n}" aria-expanded="false" aria-controls="p${n}" ${toggle}>Módulo ${n}</button></h3>${panel(n)}</li>`).join('') +
      `<li><button type="button" id="more" aria-expanded="false" aria-haspopup="menu" onclick="hit('more')">Más acciones</button></li>` +
      `<li><form method="get" action="${P}/buscar"><button id="send" aria-expanded="false" onclick="hit('send'); return false">Filtrar</button></form></li>` +
      '</ul></main>'
  )
  const acc = await outlineOf(win)
  assert.equal(acc.groups.length, 1, 'an accordion of disclosure buttons is one table of contents')
  assert.deepEqual(acc.groups[0].entries.map((e) => e.text), [1, 2, 3, 4, 5].map((n) => `Módulo ${n}`), 'a pop-up button, a form’s button and the header’s menu button are not units')
  assert.ok(acc.groups[0].entries.every((e) => e.expanded === false && e.links.length === 0), 'folded: nothing shown yet')
  assert.equal(await openEntry(win, 0, 1, 'Módulo 2'), 'clicked')
  const opened = (await outlineOf(win)).groups[0].entries[1]
  assert.equal(opened.expanded, true)
  assert.deepEqual(opened.links, [{ text: 'Lectura 2', href: `${P}/u2/lectura` }], 'the links inside what the button controls')
  await tryEveryClick(win, ['Mi cuenta', 'Más acciones', 'Filtrar'])
  const accHits = await hitsOf(win)
  for (const name of ['menu', 'more', 'send']) assert.equal(accHits[name] ?? 0, 0, `${name} was never clicked`)

  ctx.step?.('sections')
  const body =
    `<h1>Curso</h1><p><a href="${P}/programa">Programa</a></p>` +
    `<h2>Semana 1</h2><ul><li><a href="${P}/s1/lectura">Lectura 1</a></li><li><a href="${P}/s1/diapositivas.pdf">Diapositivas<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)"> Se abre en una ventana nueva.</span></a></li></ul>` +
    `<div role="toolbar"><a href="${P}/imprimir">Imprimir</a></div><nav><a href="${P}/anterior">Anterior</a></nav>` +
    `<h2><a href="${P}/s2">Semana 2</a></h2><p><a href="${P}/s2/lectura">Lectura 2</a></p><h2 hidden>Oculta</h2>` +
    `<h2><a href="${P}/s3/unica">Semana 3</a></h2>`
  const expected = [
    { heading: 'Curso', level: 1, links: [{ text: 'Programa', href: `${P}/programa` }] },
    { heading: 'Semana 1', level: 2, links: [{ text: 'Lectura 1', href: `${P}/s1/lectura` }, { text: 'Diapositivas', href: `${P}/s1/diapositivas.pdf` }] },
    // a heading that is a link: with items under it the link is the unit's own address, alone it is an item
    { heading: 'Semana 2', level: 2, links: [{ text: 'Lectura 2', href: `${P}/s2/lectura` }] },
    { heading: 'Semana 3', level: 2, links: [{ text: 'Semana 3', href: `${P}/s3/unica` }] }
  ]
  await load(win, `<nav><a href="${P}/inicio">Inicio</a></nav><main>${body}</main><footer><a href="${P}/ayuda">Ayuda</a></footer>`)
  const light = await outlineOf(win)
  assert.deepEqual(light.sections, expected, 'headings in order, each with its own links, titled by what they show (not by text kept for screen readers); links in page chrome left out')
  // The same markup inside a web component under main reads the same
  await load(win, `<nav><a href="${P}/inicio">Inicio</a></nav><main><div id="host"></div></main><script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(body)}</script>`)
  assert.deepEqual((await outlineOf(win)).sections, expected, 'through an open shadow root')
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// From a read to a tree (pure)
// ─────────────────────────────────────────────────────────────────────────────────────────────

function pureCases(): void {
  const link = (name: string): { text: string; href: string } => ({ text: name, href: `${P}/${name}` })
  // A page that opens on the unit viewed last (B), a unit that shows nothing (C), a link that is always there
  const A = 'a'
  const B = 'b'
  const C = 'c'
  const { owned, top } = assignRevealedLinks<string>([
    { owner: null, links: [link('print'), link('b1'), link('b2')] },
    { owner: A, links: [link('print'), link('a1')] },
    { owner: B, links: [link('print'), link('b1'), link('b2')] },
    { owner: C, links: [link('print')] }
  ])
  assert.deepEqual(owned.get(A), [link('a1')])
  assert.deepEqual(owned.get(B), [link('b1'), link('b2')], 'what was there at the start belongs to the unit whose click brings it back')
  assert.equal(owned.get(C), undefined)
  assert.deepEqual(top, [], 'a link shown in every state is furniture')
  // The page opens on the FIRST unit: its click changes nothing, the links are still its own
  const first = assignRevealedLinks<string>([
    { owner: null, links: [link('a1')] },
    { owner: A, links: [link('a1')] },
    { owner: B, links: [link('b1')] }
  ])
  assert.deepEqual(first.owned.get(A), [link('a1')])
  // Shown only before the first click (an overview pane): the course's, no unit's
  assert.deepEqual(assignRevealedLinks<string>([{ owner: null, links: [link('overview')] }, { owner: A, links: [link('a1')] }]).top, [link('overview')])

  // An entry that shows the whole course at once (the contents tool's own "all units" view), met
  // first, on a page that opens on that view: it owns nothing a unit shows
  const ALL = 'all'
  const whole = [link('print'), link('a1'), link('a2'), link('b1'), link('b2')]
  const wholeView = assignRevealedLinks<string>([
    { owner: null, links: whole },
    { owner: ALL, links: whole },
    { owner: A, links: [link('print'), link('a1'), link('a2')] },
    { owner: B, links: [link('print'), link('b1'), link('b2')] }
  ])
  assert.deepEqual([wholeView.owned.get(ALL), wholeView.owned.get(A), wholeView.owned.get(B)], [undefined, [link('a1'), link('a2')], [link('b1'), link('b2')]])
  assert.deepEqual(wholeView.top, [])
  // A unit that shows its sub-unit's items with its own: the sub-unit's stay the sub-unit's
  const nested = assignRevealedLinks<string>([
    { owner: null, links: [link('print')] },
    { owner: A, links: [link('print'), link('a1'), link('sub1')] },
    { owner: 'A-sub', links: [link('print'), link('sub1')] },
    { owner: B, links: [link('print'), link('b1')] }
  ])
  assert.deepEqual([nested.owned.get(A), nested.owned.get('A-sub'), nested.owned.get(B)], [[link('a1')], [link('sub1')], [link('b1')]])
  // Every click adds a panel and none closes: each link is still its own click's
  const adding = assignRevealedLinks<string>([
    { owner: null, links: [link('print')] },
    { owner: A, links: [link('print'), link('a1')] },
    { owner: B, links: [link('print'), link('a1'), link('b1')] },
    { owner: C, links: [link('print'), link('a1'), link('b1'), link('c1')] }
  ])
  assert.deepEqual([adding.owned.get(A), adding.owned.get(B), adding.owned.get(C)], [[link('a1')], [link('b1')], [link('c1')]])

  const course = { name: 'BIO 110', courseUrl: `${P}/course/1` }
  const draft = outlineDraftFromSections([
    { heading: '', level: 0, links: [link('syllabus')] },
    { heading: 'Week 1', level: 2, links: [link('w1'), { text: 'Outside', href: 'https://elsewhere.example/x' }] },
    { heading: 'Extra', level: 3, links: [link('w1-extra.pdf')] },
    { heading: 'Week 1', level: 2, links: [link('w1'), link('w1b')] },
    { heading: 'Empty', level: 2, links: [] }
  ])
  assert.ok(draft)
  const tree = outlineTreeFrom({ draft, course, pageUrl: course.courseUrl, readAt: 1 })
  assert.ok(tree)
  assert.equal(tree.sourceId, 'outline')
  const titles = tree.nodes.map((n) => `${n.kind}:${n.title}:${n.parentId ? tree.nodes.find((x) => x.id === n.parentId)!.title : '-'}:${n.readable}`)
  assert.deepEqual(titles, [
    'file:syllabus:-:true',
    'module:Week 1:-:false',
    'file:w1:Week 1:true',
    'link:Outside:Week 1:false',
    'module:Extra:Week 1:false',
    'file:w1-extra.pdf:Extra:true',
    'module:Week 1:-:false',
    'file:w1b:Week 1:true'
  ])
  assert.equal(new Set(tree.nodes.map((n) => n.id)).size, tree.nodes.length, 'ids are unique, also for two units of one title')
  assert.equal(tree.nodes.find((n) => n.title === 'w1-extra.pdf')!.fileName, 'w1-extra.pdf')
  assert.deepEqual(outlineTreeFrom({ draft, course, pageUrl: course.courseUrl, readAt: 2 })!.nodes.map((n) => n.id), tree.nodes.map((n) => n.id), 'the same ids on every read')
  assert.equal(outlineTreeFrom({ draft: { top: [link('a')], units: [{ title: 'Only', links: [link('b')], children: [] }] }, course, pageUrl: course.courseUrl, readAt: 1 }), null, 'one unit is no outline')
  assert.equal(
    outlineTreeFrom({ draft: { top: [], units: [{ title: 'One', links: [], children: [] }, { title: 'Two', links: [], children: [] }] }, course, pageUrl: course.courseUrl, readAt: 1 }),
    null,
    'units with nothing in any of them are no outline'
  )
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 2. The source, on a local invented course
// ─────────────────────────────────────────────────────────────────────────────────────────────

const LECTURE_1 = 'Cells are the smallest units of life: a membrane encloses the cytoplasm and keeps the inside of the cell apart from its surroundings.'
const LECTURE_4 = 'Mitochondria turn the energy stored in glucose into ATP through the electron transport chain along their inner membrane.'
const READING_1 = 'Reading for unit one. Robert Hooke first saw the walls of cork cells through his own microscope in 1665.'
const FINAL_PROMPT = 'Final project. Using the Unit 1 and Unit 4 lectures, explain in 800 words how the structure of a cell makes its energy use possible.'
const LAST_LINE = 'This is the last sentence of the long lecture page.'

interface CourseServer {
  base: string
  hits: Record<string, number>
  onHit: ((name: string) => void) | null
  close(): Promise<void>
}

async function startCourseServer(): Promise<CourseServer> {
  const state: CourseServer = { base: '', hits: {}, onHit: null, close: async () => undefined }
  const page = (title: string, body: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`
  const lecture = (n: number, text: string): string =>
    page(`Lecture ${n}`, `<nav><a href="${state.base}/course">Course home</a></nav><main><h1>Lecture ${n}</h1>${`<p>${text}</p>`.repeat(4)}${n === 1 ? `<p>${'Filler sentence for a long page. '.repeat(700)}</p><p>${LAST_LINE}</p>` : ''}</main>`)
  const units = (): Record<number, Array<[string, string]>> => ({
    1: [['Lecture 1', `${state.base}/page/lecture-1`], ['Reading 1', `${state.base}/files/reading-1.txt`]],
    2: [['Lecture 2', `${state.base}/page/lecture-2`]],
    3: [],
    4: [['Lecture 4', `${state.base}/page/lecture-4`]],
    5: [['Final Project', `${state.base}/page/final-project`]]
  })
  const list = (n: number): string => `<ul>${units()[n].map(([t, h]) => `<li><a href="${h}">${t}</a></li>`).join('')}</ul>`
  const script = (): string =>
    `<script>var UNITS = ${JSON.stringify(Object.fromEntries(Object.keys(units()).map((n) => [n, list(Number(n))])))};` +
    "function hit(n){ var x = new XMLHttpRequest(); x.open('GET', '/hit/' + n, false); x.send() }" +
    "function show(n){ hit('unit-' + n); setTimeout(function(){ document.getElementById('pane').innerHTML = UNITS[n] }, 30) }</script>"
  const a = (label: string, js: string): string => `<li><a href="javascript:void(0)" onclick="${js}">${label}</a></li>`
  const titles = ['Unit 1: Cells', 'Unit 2: Tissues', 'Unit 3: Organs', 'Unit 4: Energy', 'Unit 5: Final Project']
  const course = (): string =>
    page(
      'BIO 110',
      `<header><nav><ul>${a('Log Out', "hit('signout')")}${a('English', "hit('lang')")}${a('Help', "hit('help')")}</ul></nav></header>` +
        `<div role="navigation" aria-label="Table of contents"><ul>${titles.map((t, i) => a(t, `show(${i + 1})`)).join('')}</ul><a href="${state.base}/bookmarks">Bookmarks</a></div>` +
        // The page opens on the unit viewed last (unit 2), as content pages of real portals do
        `<main><h1>BIO 110</h1><p><a href="${state.base}/print">Print view</a></p><ul>${a('Clear Selection', "hit('clear')")}</ul><div id="pane">${list(2)}</div></main>${script()}`
    )
  const routes: Record<string, () => { type: string; body: string }> = {
    '/course': () => ({ type: 'text/html', body: course() }),
    '/page/lecture-1': () => ({ type: 'text/html', body: lecture(1, LECTURE_1) }),
    '/page/lecture-2': () => ({ type: 'text/html', body: lecture(2, 'Tissues are groups of similar cells that work together to carry out one job in the body.') }),
    '/page/lecture-4': () => ({ type: 'text/html', body: lecture(4, LECTURE_4) }),
    '/page/final-project': () => ({ type: 'text/html', body: page('Final Project', `<main><h1>Final Project</h1><p>${FINAL_PROMPT}</p></main>`) }),
    '/files/reading-1.txt': () => ({ type: 'text/plain', body: READING_1.repeat(3) }),
    '/single': () => ({ type: 'text/html', body: page('One unit', `<main><h1>Course</h1><h2>Everything</h2><ul><li><a href="${state.base}/page/lecture-1">Lecture 1</a></li><li><a href="${state.base}/page/lecture-2">Lecture 2</a></li></ul></main>`) }),
    '/signin': () => ({ type: 'text/html', body: page('Sign in', '<main><form method="post" action="/session"><input name="user"><input type="password" name="pw"><button>Go</button></form></main>') }),
    '/plain': () => ({ type: 'text/html', body: page('HIS 201', `<nav><a href="${state.base}/plain/content">Content</a> <a href="${state.base}/plain/grades">Grades</a></nav><main><h1>HIS 201</h1><p>Welcome to the course.</p></main>`) }),
    // A course index drawn as a tree of ordinary links; one activity's address answers with a file
    '/linked': () => ({
      type: 'text/html',
      body: page(
        'HIS 300',
        `<nav aria-label="Course index"><div role="tree">` +
          [1, 2, 3]
            .map(
              (n) =>
                `<div role="treeitem" aria-level="1" aria-expanded="true" aria-owns="g${n}"><a href="${state.base}/linked#section-${n}">Part ${n}</a></div>` +
                `<div role="group" id="g${n}"><a role="treeitem" aria-level="2" href="${state.base}/page/lecture-${n === 3 ? 4 : n}">Notes ${n}</a>` +
                (n === 1 ? `<a role="treeitem" aria-level="2" href="${state.base}/mod/resource/view?id=7">Reading on cork</a>` : '') +
                '</div>'
            )
            .join('') +
          `</div></nav><main><h1>HIS 300</h1><p>Welcome.</p></main>`
      )
    }),
    '/mod/resource/view': () => ({ type: 'text/plain', body: READING_1.repeat(3) }),
    // No table of contents anywhere: the course page's own headings give four units, its
    // "Syllabus" page has headings and links too
    '/headed': () => ({
      type: 'text/html',
      body: page(
        'GEO 120',
        `<nav><a href="${state.base}/headed/syllabus">Syllabus</a></nav><main><h1>GEO 120</h1>` +
          [1, 2, 3, 4].map((n) => `<h2>Topic ${n}</h2><ul><li><a href="${state.base}/page/lecture-${n === 3 ? 1 : n}?t=${n}">Notes ${n}</a></li></ul>`).join('') +
          '</main>'
      )
    }),
    '/headed/syllabus': () => ({
      type: 'text/html',
      body: page('Syllabus', `<main><h1>Syllabus</h1><h2>Books</h2><p><a href="${state.base}/files/reading-1.txt">Reader</a></p><h2>Policies</h2><p><a href="${state.base}/page/lecture-2">Late work</a></p></main>`)
    }),
    '/plain/content': () => ({
      type: 'text/html',
      body: page(
        'Content',
        `<main><h1>Content</h1><p><a href="${state.base}/files/syllabus.txt">Syllabus</a></p>` +
          `<h2>Week 1</h2><ul><li><a href="${state.base}/page/lecture-1">Lecture 1</a></li></ul><h2>Week 2</h2><ul><li><a href="${state.base}/page/lecture-2">Lecture 2</a></li></ul></main>`
      )
    })
  }
  const server: Server = createServer((req, res) => {
    const path = (req.url || '').split('?')[0]
    if (path.startsWith('/hit/')) {
      const name = path.slice(5)
      state.hits[name] = (state.hits[name] || 0) + 1
      state.onHit?.(name)
      res.writeHead(204).end()
      return
    }
    const route = routes[path]
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><title>Not found</title>')
      return
    }
    const { type, body } = route()
    res.writeHead(200, { 'content-type': `${type}; charset=utf-8` }).end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  state.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  state.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections?.()
      server.close(() => resolve())
    })
  return state
}

/** A browser made of hidden windows: what the source sees of a real page, scripts and all. */
function windowBrowser(ctx: SuiteContext): GroundingBrowser & { counts: { opened: number; closed: number } } {
  const tabs = new Map<string, BrowserWindow>()
  const counts = { opened: 0, closed: 0 }
  let seq = 0
  const run = async (tab: BrowserTabTarget, js: string): Promise<string> => {
    const win = tabs.get(tab.tabId)
    if (!win || win.isDestroyed()) return ''
    const v: unknown = await win.webContents.executeJavaScript(js, true).catch(() => '')
    return typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v)
  }
  const show = async (id: string, url: string): Promise<BrowserTabTarget | null> => {
    const win = tabs.get(id)!
    try {
      await win.loadURL(url)
    } catch {
      return null
    }
    return { appName: 'test', engine: 'chromium', windowId: '1', tabId: id, url: win.webContents.getURL(), title: win.webContents.getTitle() }
  }
  return {
    counts,
    open: async (_from, url, signal) => {
      if (signal.aborted) return null
      const id = String(++seq)
      const win = ctx.newWindow()
      tabs.set(id, win)
      const tab = await show(id, url)
      if (tab) counts.opened++
      else {
        tabs.delete(id)
        if (!win.isDestroyed()) win.destroy()
      }
      return tab
    },
    navigate: async (tab, url) => show(tab.tabId, url),
    read: run,
    act: run,
    fetchInTab: (tab, _url, js) => run(tab, js),
    fetchPublic: async () => ({ ok: false, mime: '', error: 'no network in tests' }),
    close: async (tab) => {
      const win = tabs.get(tab.tabId)
      if (!win) return
      tabs.delete(tab.tabId)
      counts.closed++
      if (!win.isDestroyed()) win.destroy()
    },
    wait: () => new Promise((resolve) => setTimeout(resolve, 40))
  }
}

function sourceCtx(logs: string[], signal = new AbortController().signal): CourseSourceContext {
  return {
    fetch: {
      get: async () => {
        throw new Error('the outline reader asks no connector')
      }
    },
    readDocument,
    signal,
    onLog: (_lvl, msg) => logs.push(msg)
  }
}

const shape = (tree: CourseTree): string[] =>
  tree.nodes.map((n) => `${n.kind}:${n.title}:${n.parentId ? tree.nodes.find((x) => x.id === n.parentId)!.title : '-'}`)

async function sourceCases(ctx: SuiteContext, srv: CourseServer): Promise<void> {
  const browser = windowBrowser(ctx)
  // The tab the student's work is on: never navigated by the reader
  const student = (await browser.open({ appName: 'test', engine: 'chromium', windowId: '1', tabId: '0', url: '', title: '' }, `${srv.base}/page/final-project`, new AbortController().signal, 5000))!
  const source = createOutlineSource({ browser, tab: student })
  const course = { name: 'BIO 110', courseUrl: `${srv.base}/course` }
  const allClosed = (what: string): void => assert.equal(browser.counts.opened - browser.counts.closed, 1, `${what}: every tab the reader opened is closed (the student's stays)`)

  ctx.step?.('five-unit course')
  assert.equal(source.id, 'outline')
  assert.ok(source.canServe(course.courseUrl) && source.canServe('https://any.school.example/x') && !source.canServe('about:blank'))
  assert.equal(source.listDue, undefined, 'what is due is not this reader’s to say')
  const logs: string[] = []
  const tree = await source.listCourse(course, sourceCtx(logs))
  assert.ok(tree, logs.join(' / '))
  assert.deepEqual(shape(tree), [
    'module:Unit 1: Cells:-',
    'file:Lecture 1:Unit 1: Cells',
    'file:Reading 1:Unit 1: Cells',
    'module:Unit 2: Tissues:-',
    'file:Lecture 2:Unit 2: Tissues',
    'module:Unit 3: Organs:-',
    'module:Unit 4: Energy:-',
    'file:Lecture 4:Unit 4: Energy',
    'module:Unit 5: Final Project:-',
    'file:Final Project:Unit 5: Final Project'
  ], 'five units; a unit whose click reveals nothing is an empty unit; the page’s furniture is nobody’s item')
  assert.equal(tree.nodes.find((n) => n.title === 'Reading 1')!.fileName, 'reading-1.txt')
  assert.equal(new Set(tree.nodes.map((n) => n.id)).size, tree.nodes.length)
  for (const name of ['signout', 'lang', 'help', 'clear']) assert.equal(srv.hits[name] ?? 0, 0, `${name} was never clicked`)
  for (let n = 1; n <= 5; n++) assert.equal(srv.hits[`unit-${n}`], 1, `unit ${n} opened once`)
  assert.equal(logs.filter((l) => /unit "/.test(l)).length, 5, 'one log line per unit')
  allClosed('after the read')

  const again = await source.listCourse(course, sourceCtx([]))
  assert.deepEqual(again!.nodes.map((n) => n.id), tree.nodes.map((n) => n.id), 'the same ids on a second read')
  allClosed('after the second read')

  ctx.step?.('a look clicks nothing')
  const hitsBefore = JSON.stringify(srv.hits)
  const look = await source.look(course, sourceCtx([]))
  assert.ok(look, 'the table of contents is read')
  assert.deepEqual(look.entries.filter((e) => e.top).map((e) => e.text), ['Unit 1: Cells', 'Unit 2: Tissues', 'Unit 3: Organs', 'Unit 4: Energy', 'Unit 5: Final Project'], 'the entries the walk would open, in order')
  assert.ok(!look.page.includes('?'), 'the page is named without a query string')
  assert.equal(JSON.stringify(srv.hits), hitsBefore, 'nothing was clicked')
  allClosed('after the look')
  assert.deepEqual(
    summarizeCourseTree(tree).units.map((u) => `${u.title}=${u.items.join('|')}`),
    ['Unit 1: Cells=Lecture 1|Reading 1', 'Unit 2: Tissues=Lecture 2', 'Unit 3: Organs=', 'Unit 4: Energy=Lecture 4', 'Unit 5: Final Project=Final Project'],
    'a tree as titles only, to set two readers of one course side by side'
  )
  assert.equal(summarizeCourseTree(tree).reader, 'outline')

  ctx.step?.('a course index made of links: read without a click')
  const linkedLogs: string[] = []
  const linkedTree = await source.listCourse({ name: 'HIS 300', courseUrl: `${srv.base}/linked` }, sourceCtx(linkedLogs))
  assert.ok(linkedTree, linkedLogs.join(' / '))
  assert.deepEqual(shape(linkedTree), ['module:Part 1:-', 'file:Notes 1:Part 1', 'file:Reading on cork:Part 1', 'module:Part 2:-', 'file:Notes 2:Part 2', 'module:Part 3:-', 'file:Notes 3:Part 3'])
  assert.ok(linkedLogs.some((l) => /3 unit\(s\), 0 click\(s\)/.test(l)), linkedLogs.join(' / '))
  // an address with no file name that answers with a file is read as that file
  const cork = await source.readItem(linkedTree, linkedTree.nodes.find((n) => n.title === 'Reading on cork')!, sourceCtx([]))
  assert.ok(cork && cork.doc.text.includes('Robert Hooke') && cork.doc.quality === 'text', 'the file an address answers with is read')
  allClosed('after the linked course')

  ctx.step?.('headings on the course page count before a syllabus page with fewer')
  const headed = await source.listCourse({ name: 'GEO 120', courseUrl: `${srv.base}/headed` }, sourceCtx([]))
  assert.deepEqual(headed!.nodes.filter((n) => n.kind === 'module').map((n) => n.title), ['Topic 1', 'Topic 2', 'Topic 3', 'Topic 4'])
  allClosed('after the headed course')

  ctx.step?.('stopped mid-walk')
  const stop = new AbortController()
  srv.onHit = (name) => {
    if (name === 'unit-2') stop.abort()
  }
  assert.equal(await source.listCourse(course, sourceCtx([], stop.signal)), null, 'a stopped read gives no tree')
  srv.onHit = null
  allClosed('after a stopped read')
  for (const name of ['signout', 'lang', 'help', 'clear']) assert.equal(srv.hits[name] ?? 0, 0)

  ctx.step?.('no outline, sign-in page, index page')
  assert.equal(await source.listCourse({ name: 'One', courseUrl: `${srv.base}/single` }, sourceCtx([])), null, 'fewer than two units: null')
  assert.equal(await source.listCourse({ name: 'Wall', courseUrl: `${srv.base}/signin` }, sourceCtx([])), null, 'a sign-in page: null')
  allClosed('after pages with no outline')
  const plain = await source.listCourse({ name: 'HIS 201', courseUrl: `${srv.base}/plain` }, sourceCtx([]))
  assert.ok(plain, 'the course’s own index page is followed')
  assert.deepEqual(shape(plain), ['file:Syllabus:-', 'module:Week 1:-', 'file:Lecture 1:Week 1', 'module:Week 2:-', 'file:Lecture 2:Week 2'])
  allClosed('after the index page')

  ctx.step?.('reading a page and a stored document')
  const pageNode = tree.nodes.find((n) => n.title === 'Lecture 1')!
  const pageItem = await source.readItem(tree, pageNode, sourceCtx([]))
  assert.ok(pageItem)
  assert.equal(pageItem.doc.kind, 'html')
  assert.equal(pageItem.doc.quality, 'text')
  assert.ok(pageItem.doc.text.includes(LECTURE_1) && !pageItem.doc.text.includes('Course home'), 'the page’s own content, not its menu')
  assert.ok(pageItem.doc.text.length > 20000 && pageItem.doc.text.endsWith(LAST_LINE), 'a long page comes back whole')
  const fileNode = tree.nodes.find((n) => n.title === 'Reading 1')!
  const fileItem = await source.readItem(tree, fileNode, sourceCtx([]))
  assert.ok(fileItem)
  assert.equal(fileItem.doc.kind, 'text')
  assert.ok(fileItem.doc.text.includes('Robert Hooke'))
  assert.equal(await source.readItem(tree, tree.nodes.find((n) => n.kind === 'module')!, sourceCtx([])), null, 'a unit has nothing to read')
  allClosed('after reading items')
  assert.equal(new URL((await browser.read(student, 'location.href')) || 'about:blank').pathname, '/page/final-project', 'the student’s tab was never navigated')
  await browser.close(student)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 3. Record → replay
// ─────────────────────────────────────────────────────────────────────────────────────────────

const SERIALIZE = "JSON.stringify({ url: location.href, title: document.title, html: '<!DOCTYPE html>' + document.documentElement.outerHTML, frames: [] })"

async function recordReplayCase(ctx: SuiteContext, srv: CourseServer): Promise<void> {
  ctx.step?.('record → replay')
  const dir = mkdtempSync(join(tmpdir(), 'course-outline-'))
  try {
    const course = 'BIO 110'
    const courseUrl = `${srv.base}/course`
    const taskUrl = `${srv.base}/page/final-project`
    const request = (tab: BrowserTabTarget) => ({
      tabTarget: tab,
      courseName: course,
      courseUrl,
      assignmentTitle: 'Final Project',
      itemType: 'Assignment',
      pageText: `Final Project\n${FINAL_PROMPT}`,
      pageUrl: taskUrl,
      isDeliverable: true,
      signal: new AbortController().signal
    })
    // Live, through the real recorder
    const capture = new CourseCaptureStore(join(dir, 'capture'), { course, courseUrl, assignments: [] })
    const live = windowBrowser(ctx)
    const recorder = createRecordingBrowser(live, capture, SERIALIZE)
    const from: BrowserTabTarget = { appName: 'test', engine: 'chromium', windowId: '1', tabId: '0', url: '', title: '' }
    const liveTab = (await recorder.open(from, taskUrl, new AbortController().signal, 5000))!
    const liveStore = new CourseSnapshotStore(join(dir, 'live'))
    const liveLogs: string[] = []
    const liveResult = await gatherCourseFirst(request(liveTab), { store: liveStore, browser: recorder, allowLiveFetch: true, onLog: (_l, m) => liveLogs.push(m) })
    assert.ok(liveResult, liveLogs.join(' / '))
    assert.ok(liveResult.block.includes(LECTURE_1) && liveResult.block.includes(LECTURE_4), `a final project naming two units gets material from both: ${liveResult.packed.map((s) => s.title).join(', ')} | ${liveLogs.join(' / ')}`)
    assert.equal(liveStore.loadTree(course)?.sourceId, 'outline')
    assert.equal(capture.index.outline, true, 'the recorder marks a capture that holds an outline read')
    capture.save()
    await live.close(liveTab)
    assert.equal(live.counts.opened, live.counts.closed, 'every tab closed')

    // Offline, through the real replay browser: nothing but the capture answers
    const misses: ReplayMiss[] = []
    const replay = createReplayBrowser({ store: new CourseCaptureStore(join(dir, 'capture')), makeWindow: makeReplayWindow, setServing: setReplayServing, misses })
    try {
      const replayTab = (await replay.open(from, taskUrl, new AbortController().signal, 5000))!
      const replayStore = new CourseSnapshotStore(join(dir, 'replay'))
      // Saved pages are read as an outline only when the run says they hold one
      assert.equal(await gatherCourseFirst(request(replayTab), { store: replayStore, browser: replay, allowLiveFetch: false }), null, 'offline and not told of a saved outline read: not tried')
      assert.equal(misses.length, 0)
      const replayResult = await gatherCourseFirst(request(replayTab), { store: replayStore, browser: replay, allowLiveFetch: false, outline: true })
      assert.ok(replayResult)
      assert.deepEqual(misses, [], 'every page, click and document of the walk is in the capture')
      assert.deepEqual(replayStore.loadTree(course)!.nodes, liveStore.loadTree(course)!.nodes, 'the same tree offline')
      assert.deepEqual(replayResult.packed.map((s) => `${s.role}:${s.title}:${s.chars}`), liveResult.packed.map((s) => `${s.role}:${s.title}:${s.chars}`), 'the same package offline')
    } finally {
      replay.closeAll()
      clearReplayServing()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 4. Course-first with several readers
// ─────────────────────────────────────────────────────────────────────────────────────────────

async function severalReadersCase(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'course-outline-cf-'))
  try {
    const course = { name: 'CHEM 101 Invented', courseUrl: `${P}/course/9` }
    const text = `Unit two notes. ${'A buffer resists a change in pH when a little acid or base is added. '.repeat(30)}`
    const treeOf = (sourceId: string): CourseTree => ({
      version: 1,
      sourceId,
      courseName: course.name,
      courseUrl: course.courseUrl,
      readAt: Date.now(),
      nodes: [
        { id: 'module:1', parentId: null, kind: 'module', title: 'Unit 1', order: 0, readable: false },
        { id: 'module:2', parentId: null, kind: 'module', title: 'Unit 2', order: 1, readable: false },
        { id: 'file:notes', parentId: 'module:2', kind: 'file', title: 'Unit 2 notes', order: 0, readable: true, url: `${P}/course/9/notes` },
        { id: 'file:task', parentId: 'module:2', kind: 'file', title: 'Unit 2 Essay', order: 1, readable: true, url: `${P}/course/9/essay` }
      ]
    })
    const calls: string[] = []
    const reader = (id: string, tree: CourseTree | null, serves = true): CourseSource => ({
      id,
      canServe: () => serves,
      listCourse: async () => {
        calls.push(`${id}:list`)
        return tree
      },
      readItem: async (_t, node) => {
        calls.push(`${id}:read:${node.id}`)
        return { nodeId: node.id, doc: { text, quality: 'text', kind: 'html', byteLength: text.length } }
      }
    })
    const logs: string[] = []
    const ctx: CourseSourceContext = {
      fetch: { get: async () => ({ ok: false, status: 0, mime: '', bytes: null }) },
      readDocument,
      signal: new AbortController().signal,
      onLog: (_l, m) => logs.push(m)
    }
    const assignment = { title: 'Unit 2 Essay', url: `${P}/course/9/essay`, pageText: 'Write 500 words on buffers using the Unit 2 notes.', isDeliverable: true }
    const run = (sources: CourseSource[], sub: string) => gatherCourseFirstContext({ course, assignment, sources, ctx, store: new CourseSnapshotStore(join(dir, sub)) })

    const r = await run([reader('skipped', treeOf('skipped'), false), reader('first', null), reader('second', treeOf('second')), reader('third', treeOf('third'))], 'a')
    assert.ok(r, logs.join(' / '))
    assert.deepEqual(calls.filter((c) => c.endsWith(':list')), ['first:list', 'second:list'], 'each serving reader in order until one gives a tree')
    assert.ok(calls.some((c) => c.startsWith('second:read:')) && !calls.some((c) => /^(first|third|skipped):read:/.test(c)), 'the items are read by the reader that gave the tree')
    assert.ok(r.block.includes('A buffer resists'))
    // The saved tree is used with the reader that wrote it, after earlier readers were asked again
    calls.length = 0
    const store = new CourseSnapshotStore(join(dir, 'a'))
    assert.equal(store.loadTree(course.name)?.sourceId, 'second')
    await gatherCourseFirstContext({ course, assignment, sources: [reader('first', null), reader('second', treeOf('second'))], ctx, store })
    assert.deepEqual(calls.filter((c) => c.endsWith(':list')), ['first:list'], 'an earlier reader is asked first; the fresh saved tree spares the second read')

    calls.length = 0
    assert.equal(await run([reader('first', null), reader('second', null)], 'b'), null, 'no reader gives a tree: null, the older lookup is the caller’s')
    assert.deepEqual(calls, ['first:list', 'second:list'])
    assert.equal(await run([reader('none', treeOf('none'), false)], 'c'), null, 'no reader serves: null')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const suite: TestSuite = {
  name: 'Course outline (table of contents read as a course tree on any portal; structural click safety; record → replay)',
  run: async (ctx) => {
    pureCases()
    await pageScriptCases(ctx)
    await severalReadersCase()
    const srv = await startCourseServer()
    try {
      await sourceCases(ctx, srv)
      await recordReplayCase(ctx, srv)
    } finally {
      await srv.close()
    }
  }
}
