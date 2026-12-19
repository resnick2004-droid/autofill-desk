/**
 * Accessible descriptions and page instructions (browser/dom-extractor.ts, dom-solver.ts): the text a
 * question depends on that the page exposes the way accessibility standards say — a control's
 * `aria-describedby` hint (a hidden hover tooltip), a picture's hidden long description, options that
 * are pictures, and the assignment's own instructions above the question blocks — reaches the model.
 * Invented pages only; zero network/API calls.
 */
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import {
  buildExtractorScript,
  DESCRIPTION_MAX_CHARS,
  PAGE_INSTRUCTIONS_MAX_CHARS
} from '../../electron/services/autofill/browser/dom-extractor'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { buildAssignmentInstructionsBlock, pageExcerptHolds, solveDomSnapshot } from '../../electron/services/autofill/dom-solver'
import { setLlmInterceptor, type LlmJsonRequest } from '../../electron/services/autofill/llm-router'
import type { TestSuite } from './suites'

/** A 1×1 PNG, drawn at figure size by its width/height attributes (loads without network). */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

type RawSnap = DomPageSnapshot & { pageInstructions?: string }

async function extract(win: BrowserWindow, html: string): Promise<RawSnap> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  return JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as RawSnap
}

const count = (hay: string, needle: string): number => hay.split(needle).length - 1

const HINT = 'Write your answer in the form of an exact number.'
const UNITS = 'Give the units after the number.'

const HINT_PAGE = `<!DOCTYPE html><html><head><title>Hints</title></head><body><main>
<p>1. A rectangle is 3 by 4. What is its area?
  <input type="text" id="a1" aria-label="Area" aria-describedby="tip_a1">
  <div id="tip_a1" role="tooltip" aria-hidden="true">${HINT}</div></p>
<p>2. What is its perimeter?
  <input type="text" id="a2" aria-label="Perimeter" aria-describedby="tip_a1 units_a2">
  <span id="units_a2" style="display:none">${UNITS}</span></p>
<p>3. Diagonal length? <input type="text" id="a3" aria-label="Diagonal" aria-describedby="tip_a1"></p>
<p>4. Named by a control only: <input type="text" id="a4" aria-label="Fourth" aria-describedby="other_box"> <input type="text" id="other_box" aria-label="Other" value="already here"></p>
<p>5. <input type="text" id="a5" aria-label="Fifth" title="Round to the nearest tenth"> 6. <input type="text" id="a6" aria-label="Same title" title="Same title"></p>
<div style="display:none">UNREFERENCED-HIDDEN-TEXT should never be read</div>
<span aria-hidden="true">UNREFERENCED-ARIA-HIDDEN</span>
<p>7. Pick one:
  <label><input type="radio" name="r7" value="x" aria-describedby="tip_r7">Yes</label>
  <label><input type="radio" name="r7" value="y" aria-describedby="tip_r7">No</label>
  <span id="tip_r7" hidden>Choose the statement that is always true.</span></p>
<p>9. <input type="text" aria-labelledby="q9" aria-describedby="q9"></p><p id="q9">NINE-STEM-TEXT What is the slope?</p>
<p>8. <label for="pw">Password</label><input type="password" id="pw" aria-describedby="tip_pw"><span id="tip_pw" hidden>PASSWORD-HINT</span></p>
</main></body></html>`

const SHADOW_PAGE = `<!DOCTYPE html><html><head><title>Shadow</title></head><body>
<div id="hint_s" hidden>LIGHT-DOM-DECOY</div>
<answer-box id="host"></answer-box>
<script>
  var root = document.getElementById('host').attachShadow({ mode: 'open' });
  root.innerHTML = '<label for="s1">Mass of the sample</label><input type="text" id="s1" aria-describedby="hint_s">' +
    '<div id="hint_s" role="tooltip" style="visibility:hidden">Enter the mass in grams to two decimal places.</div>';
</script></body></html>`

const FIG_DESC = 'A graph titled Market for apples with labelled areas A, B and C between the supply and demand curves; area B is the triangle above the price line.'
const FIG_ON_FIGURE = 'A bell curve with the area between 1 and 2 standard deviations labeled 13.5%.'
const FIG_NOT_LOADED = 'A bar chart with five bars; the third bar is the tallest.'
const FIGURE_PAGE = `<!DOCTYPE html><html><head><title>Figures</title></head><body><main>
<p>Use the graph to answer.</p>
<figure><img src="${PNG}" width="320" height="200" alt="Graph of a market" aria-describedby="g1-cap">
  <figcaption id="g1-cap"><div style="visibility:hidden">${FIG_DESC}</div></figcaption></figure>
<p>Which area is consumer surplus? <input type="text" aria-label="Area letter"></p>
<figure tabindex="0" aria-describedby="g4-cap"><img src="${PNG}" width="320" height="200" alt=""><figcaption id="g4-cap"><div style="visibility:hidden">${FIG_ON_FIGURE}</div></figcaption></figure>
<figure aria-describedby="g5-cap"><img src="missing-picture.gif" width="320" height="200" alt=""><figcaption id="g5-cap"><div style="visibility:hidden">${FIG_NOT_LOADED}</div></figcaption></figure>
<figure><img src="${PNG}" width="320" height="200" alt="Map"><figcaption>Figure 2. Rainfall by region in 2030.</figcaption></figure>
<figure><img src="${PNG}" width="320" height="200" alt="Chart three"><figcaption style="display:none">HIDDEN-UNREFERENCED-CAPTION</figcaption></figure>
<svg width="300" height="160" role="img" aria-labelledby="svgt" aria-describedby="svgd"><title id="svgt">Cost curves</title><desc id="svgd">Marginal cost crosses average cost at its minimum, at 40 units.</desc><rect width="300" height="160" fill="#eee"></rect></svg>
<svg width="300" height="160"><title>Supply shift</title><desc>The supply curve moves left after the frost.</desc><text x="10" y="20">S-ONE-LABEL</text></svg>
<svg width="16" height="16"><title>SMALL-ICON-TITLE</title><path d="M0 0h16v16H0z"></path></svg>
</main></body></html>`

const OPT_A = 'A downward-sloping straight line from (0, 10) to (10, 0).'
const OPT_B = 'An upward-sloping straight line from (0, 0) to (10, 10).'
const OPT_C = 'A horizontal line at height 5.'
const PICTURE_OPTIONS_PAGE = `<!DOCTYPE html><html><head><title>Picture options</title></head><body><main>
<fieldset><legend>Which graph shows a demand curve?</legend>
  <label><input type="radio" name="g" value="1"><figure><img src="${PNG}" width="160" height="120" alt="graph" aria-describedby="oa"><figcaption id="oa"><div style="visibility:hidden">${OPT_A}</div></figcaption></figure></label>
  <label><input type="radio" name="g" value="2"><figure><img src="${PNG}" width="160" height="120" alt="graph" aria-describedby="ob"><figcaption id="ob"><div style="visibility:hidden">${OPT_B}</div></figcaption></figure></label>
  <span><input type="radio" name="g" value="3" aria-labelledby="oc-img"><img id="oc-img" src="${PNG}" width="160" height="120" alt="graph" aria-describedby="oc"><span id="oc" hidden>${OPT_C}</span></span>
</fieldset>
<p><label><input type="checkbox" name="c1"><img src="${PNG}" width="160" height="120" alt="graph" aria-describedby="cd"><span id="cd" hidden>A dashed vertical line at 7.</span></label></p>
</main></body></html>`

const INSTRUCTIONS = 'For this assignment, you submit answers by question parts. The number of submissions remaining for each question part only changes if you submit or change the answer.'
const questionBlock = (n: number, q: string): string =>
  `<div class="qb"><h3>Question ${n}</h3><p>${q}</p><input type="text" aria-label="Answer ${n}"><button type="button">Submit Answer</button></div>`
const INSTRUCTIONS_BODY = (mainOpen: string, mainClose: string): string => `
<header><a href="#">Gradebook</a> <span>MENU-BANNER-TEXT</span></header>
<nav aria-label="Course"><a href="#">Course Menu Home</a> <a href="#">MENU-NAV-TEXT</a></nav>
<div role="navigation"><a href="#">ROLE-NAV-TEXT</a></div>
${mainOpen}
  <section><header><h1>Homework 3: Rates</h1></header>
  <p>${INSTRUCTIONS}</p></section>
  <nav aria-label="Parts"><a href="#">MAIN-NAV-TEXT</a></nav>
  <aside>ASIDE-COMPLEMENTARY-TEXT</aside>
  <div role="complementary">ROLE-COMPLEMENTARY-TEXT</div>
  <div role="search"><span>SEARCH-LANDMARK-TEXT</span></div>
  <p style="display:none">HIDDEN-INSTRUCTION-TEXT</p>
  ${questionBlock(1, 'QUESTION-ONE-TEXT A car travels 120 km in 2 hours. What is its speed?')}
  ${questionBlock(2, 'QUESTION-TWO-TEXT A pump fills 30 L in 5 minutes. What is its rate?')}
  <button type="button">Save Work</button>
${mainClose}
<footer>FOOTER-CONTENTINFO-TEXT</footer>`
const INSTRUCTIONS_PAGE = `<!DOCTYPE html><html><head><title>Homework 3</title></head><body>${INSTRUCTIONS_BODY('<main>', '</main>')}</body></html>`
/** The same page with no main landmark: the body is the content, its banner and footer still are not. */
const INSTRUCTIONS_PAGE_NO_MAIN = `<!DOCTYPE html><html><head><title>Homework 3</title></head><body>${INSTRUCTIONS_BODY('<div>', '</div>')}</body></html>`
const NOT_INSTRUCTIONS = [
  'MENU-BANNER-TEXT', 'Gradebook', 'MENU-NAV-TEXT', 'ROLE-NAV-TEXT', 'Course Menu Home', 'MAIN-NAV-TEXT', 'ASIDE-COMPLEMENTARY-TEXT',
  'ROLE-COMPLEMENTARY-TEXT', 'SEARCH-LANDMARK-TEXT', 'FOOTER-CONTENTINFO-TEXT', 'HIDDEN-INSTRUCTION-TEXT', 'QUESTION-ONE-TEXT',
  'QUESTION-TWO-TEXT', 'Save Work', 'Submit Answer'
]

/** An instructions panel the page says is open, caught before its opening animation ran (a background tab). */
const PANEL_INSTRUCTIONS = 'PANEL-TEXT Each part keeps its own number of submissions.'
const PANEL_PAGE = `<!DOCTYPE html><html><head><title>Homework 4</title></head><body><main>
  <button type="button" id="pb" aria-expanded="true" aria-controls="pp">About this homework</button>
  <div style="overflow: visible; height: 0px; opacity: 0;"><div id="pp" aria-labelledby="pb" aria-hidden="false"><p>${PANEL_INSTRUCTIONS}</p></div></div>
  <div style="height: 0px; opacity: 0;"><div aria-hidden="true"><p>CLOSED-PANEL-TEXT</p></div></div>
  <div style="opacity: 0;"><p style="visibility:hidden">NOT-RENDERED-TEXT</p><div inert><p>INERT-TEXT</p></div></div>
  ${questionBlock(1, 'A car travels 120 km in 2 hours. What is its speed?')}
  ${questionBlock(2, 'A pump fills 30 L in 5 minutes. What is its rate?')}
</main></body></html>`

/** No per-question submit controls: the fields' common container gives the question blocks. */
const FIELDS_ONLY_PAGE = `<!DOCTYPE html><html><head><title>Homework 5</title></head><body><main>
  <div class="intro"><h1>Homework 5: Rates</h1><p>${INSTRUCTIONS}</p></div>
  <div class="list">
    <div class="q"><p>ANSWERED-QUESTION-TEXT A question already marked, with no field left.</p></div>
    <div class="q"><p>QUESTION-A-TEXT A car travels 120 km in 2 hours. What is its speed? <input type="text" aria-label="Speed"></p></div>
    <div class="q"><p>QUESTION-B-TEXT A pump fills 30 L in 5 minutes. What is its rate? <input type="text" aria-label="Rate"></p></div>
    <p>BETWEEN-TEXT The next part is optional.</p>
  </div>
</main></body></html>`

const NO_GROUPS_PAGE = `<!DOCTYPE html><html><head><title>Plain</title></head><body><main><h1>Quiz</h1><p>${INSTRUCTIONS}</p>
<p>1. Speed? <input type="text" aria-label="Speed"></p></main></body></html>`

async function domCases(win: BrowserWindow, step: (n: string) => void): Promise<void> {
  // 1) A control's hint, hidden until hover, named by aria-describedby
  step('input format hint (hidden tooltip)')
  const h = await extract(win, HINT_PAGE)
  const byLabel = (l: string) => h.fields.find((f) => f.label === l)
  assert.equal(byLabel('Area')?.description, HINT, 'hidden tooltip read through aria-describedby')
  assert.equal(byLabel('Diagonal')?.description, HINT, 'a description shared by several fields is given per field')
  assert.equal(byLabel('Perimeter')?.description, `${HINT} ${UNITS}`, 'two ids in one aria-describedby, the second display:none')
  const areaId = byLabel('Area')!.id
  assert.ok(h.documentText.includes(`[[INPUT id="${areaId}" type="text" description="${HINT}"]]`), h.documentText)
  assert.equal(count(h.documentText, `description="${HINT}`), 3, 'the hint appears at each of the three markers')
  assert.equal(byLabel('Fourth')?.description, undefined, 'no description from an element that is itself a control')
  assert.equal(byLabel('Fifth')?.description, 'Round to the nearest tenth', 'a title that differs from the label')
  assert.equal(byLabel('Same title')?.description, undefined, 'a title equal to the label is not repeated')
  assert.ok(!h.documentText.includes('UNREFERENCED-HIDDEN-TEXT') && !h.documentText.includes('UNREFERENCED-ARIA-HIDDEN'), 'unreferenced hidden text stays out')
  assert.ok(!JSON.stringify(h.fields).includes('UNREFERENCED'), 'and out of every field')
  const radio = h.fields.find((f) => f.kind === 'radio-group')
  assert.equal(radio?.description, 'Choose the statement that is always true.', 'the shared description of a radio group')
  const nine = h.fields.find((x) => x.label.includes('NINE-STEM-TEXT'))
  assert.ok(nine && nine.description === undefined, 'a description that only repeats the label is not given')
  assert.equal(count(h.documentText, 'NINE-STEM-TEXT'), 1, 'and its text stays where it sits')
  assert.ok(!h.fields.some((f) => f.label === 'Password'), 'a password field stays withheld')
  assert.ok(!h.documentText.includes('PASSWORD-HINT') && !JSON.stringify(h.fields).includes('PASSWORD-HINT'), 'a withheld field gives no description')

  // 2) The same inside an open shadow root: ids resolve in the control's own root
  step('description inside an open shadow root')
  const s = await extract(win, SHADOW_PAGE)
  const mass = s.fields.find((f) => f.label === 'Mass of the sample')
  assert.ok(mass, `field inside the shadow root found: ${JSON.stringify(s.fields)}`)
  assert.equal(mass.description, 'Enter the mass in grams to two decimal places.', 'id resolved in the shadow root, not the document')
  assert.ok(s.documentText.includes('description="Enter the mass in grams to two decimal places."'))
  assert.ok(!s.documentText.includes('LIGHT-DOM-DECOY'))

  // 3) A figure's long description, hidden and referenced from the image; a rendered caption
  step('figure description')
  const f = await extract(win, FIGURE_PAGE)
  assert.ok(f.figures.length >= 3, `figures captured: ${f.figures.length}`)
  const g1 = f.figures.find((x) => x.alt === 'Graph of a market')
  assert.equal(g1?.description, FIG_DESC, 'hidden caption referenced by aria-describedby')
  assert.ok(f.documentText.includes(`[[FIGURE id="${g1!.id}" alt="Graph of a market" description="${FIG_DESC}"]]`), f.documentText)
  // The description named by the figure itself stands for its one picture (an unnamed one, or one that did not load)
  assert.ok(f.figures.some((x) => x.description === FIG_ON_FIGURE), 'aria-describedby on the figure, picture with an empty alt')
  assert.equal(count(f.documentText, FIG_ON_FIGURE), 1, f.documentText)
  assert.equal(count(f.documentText, FIG_NOT_LOADED), 1, `a picture that did not load keeps its description: ${f.documentText}`)
  const map = f.figures.find((x) => x.alt === 'Map')
  assert.equal(map?.description, 'Figure 2. Rainfall by region in 2030.', 'the rendered caption of a one-image figure')
  assert.equal(count(f.documentText, 'Rainfall by region'), 1, 'the caption is given once, at the marker')
  assert.equal(f.figures.find((x) => x.alt === 'Chart three')?.description, undefined)
  assert.ok(!f.documentText.includes('HIDDEN-UNREFERENCED-CAPTION'), 'a hidden caption nothing references stays out')
  assert.ok(f.documentText.includes('[IMG: Cost curves | description: Marginal cost crosses average cost at its minimum, at 40 units.]'), 'svg title and desc')
  assert.equal(count(f.documentText, 'Marginal cost crosses'), 1)
  assert.ok(f.documentText.includes('[IMG: Supply shift | description: The supply curve moves left after the frost.]'), 'an svg with its own title and desc')
  assert.equal(count(f.documentText, 'Supply shift'), 1, 'its title is given once')
  assert.ok(f.documentText.includes('S-ONE-LABEL'), "the svg's own text labels are still read")
  assert.ok(!f.documentText.includes('[IMG: SMALL-ICON-TITLE'), 'a small undescribed icon gets no image marker')

  // 4) Options that are pictures: they differ only by their described plots
  step('picture options')
  const p = await extract(win, PICTURE_OPTIONS_PAGE)
  const grp = p.fields.find((x) => x.kind === 'radio-group')
  assert.ok(grp && grp.options && grp.options.length === 3, JSON.stringify(p.fields))
  const labels = grp.options!.map((o) => o.label)
  assert.ok(labels[0].includes(OPT_A), labels[0])
  assert.ok(labels[1].includes(OPT_B), labels[1])
  assert.ok(labels[2].includes(OPT_C), `an option labelled by an image: ${labels[2]}`)
  assert.equal(new Set(labels).size, 3, 'two options that differ only by their pictures get different labels')
  assert.ok(p.documentText.includes(OPT_A.replace(/"/g, "'")) && p.documentText.includes(OPT_B))
  const cb = p.fields.find((x) => x.kind === 'checkbox')
  assert.ok(cb?.label.includes('A dashed vertical line at 7.'), `a checkbox that is a picture: ${cb?.label}`)
  assert.equal(new Set(p.figures.map((x) => x.id)).size, p.figures.length, 'one figure per image, however often its label is read')
  assert.ok(p.figures.length <= 4, `no duplicate figure captures (${p.figures.length})`)

  // 5) The page's own instructions above the question blocks; menus are not instructions
  step('page instructions')
  for (const [name, html] of [['main landmark', INSTRUCTIONS_PAGE], ['no main landmark', INSTRUCTIONS_PAGE_NO_MAIN]]) {
    const pi = await extract(win, html)
    assert.equal(pi.stepSubmitGroups?.length, 2, `${name}: two question blocks`)
    const ins = pi.pageInstructions || ''
    assert.ok(ins.includes(INSTRUCTIONS), `${name}: instructions taken: ${ins}`)
    assert.ok(ins.includes('Homework 3: Rates'), `${name}: a header scoped to a section is not a banner`)
    for (const out of NOT_INSTRUCTIONS) assert.ok(!ins.includes(out), `${name}: ${out} is not instructions: ${ins}`)
    assert.ok(ins.length <= PAGE_INSTRUCTIONS_MAX_CHARS)
  }
  // Hidden for the instructions is hidden from the accessibility tree: opacity alone does not hide
  const panel = await extract(win, PANEL_PAGE)
  const panelIns = panel.pageInstructions || ''
  assert.ok(panelIns.includes(PANEL_INSTRUCTIONS), `an open panel whose animation never ran is read: ${panelIns}`)
  for (const out of ['CLOSED-PANEL-TEXT', 'NOT-RENDERED-TEXT', 'INERT-TEXT']) assert.ok(!panelIns.includes(out), `${out} is hidden: ${panelIns}`)
  // No per-question submit controls: blocks are the field-holding branches and the siblings built like them
  const fo = await extract(win, FIELDS_ONLY_PAGE)
  const foIns = fo.pageInstructions || ''
  assert.ok(!fo.stepSubmitGroups?.length, 'no per-question submit groups on this page')
  assert.ok(foIns.includes(INSTRUCTIONS) && foIns.includes('Homework 5: Rates'), `instructions outside the fields' container: ${foIns}`)
  assert.ok(foIns.includes('BETWEEN-TEXT'), `text beside the blocks that is not built like one stays: ${foIns}`)
  for (const out of ['ANSWERED-QUESTION-TEXT', 'QUESTION-A-TEXT', 'QUESTION-B-TEXT']) assert.ok(!foIns.includes(out), `${out} is a question: ${foIns}`)
  const plain = await extract(win, NO_GROUPS_PAGE)
  assert.equal(plain.pageInstructions, undefined, 'one field, no blocks: behaviour as today')

  // The bound of one description
  step('description bound')
  const long = 'x'.repeat(DESCRIPTION_MAX_CHARS + 500)
  const lb = await extract(win, `<!DOCTYPE html><html><body><input type="text" aria-label="L" aria-describedby="d"><div id="d" hidden>${long}</div></body></html>`)
  assert.equal(lb.fields[0].description?.length, DESCRIPTION_MAX_CHARS)
}

async function solverCases(step: (n: string) => void): Promise<void> {
  const prompts: string[] = []
  setLlmInterceptor(async (req: LlmJsonRequest) => {
    prompts.push(req.promptText)
    const ids = [...req.promptText.matchAll(/^- (\S+) \(/gm)].map((m) => m[1])
    return {
      text: JSON.stringify({ answers: ids.map((id) => ({ id, action: 'fill', value: '1' })) }),
      provider: 'gemini',
      model: 'stand-in',
      usedBackup: false
    }
  })
  try {
    // 10 numeric fields on a "round to" page → compact batches → more than one answer call
    step('instructions reach every answer call')
    const fields = Array.from({ length: 10 }, (_, i) => ({ id: `af_${i + 1}`, kind: 'text' as const, label: `Part ${i + 1}`, qGroup: `Q${i + 1}` }))
    const documentText = fields.map((x, i) => `Question ${i + 1}. Round to two decimals. [[INPUT id="${x.id}" type="text"]]`).join('\n\n')
    const snapshot = {
      target: { appName: 'test', engine: 'chromium', windowId: '0', tabId: '0', url: 'https://tool.example.test/hw/3', title: 'Homework 3' },
      url: 'https://tool.example.test/hw/3',
      title: 'Homework 3',
      documentText,
      fields,
      figures: [],
      totalControlsOnPage: 10,
      alreadyAnsweredCount: 0,
      stepSubmitGroups: [],
      pageInstructions: INSTRUCTIONS
    } as DomPageSnapshot
    await solveDomSnapshot({ apiKey: 'AIzaTEST-not-a-key', model: 'gemini-3.5-flash', context: '', answerStyle: 'match-page', snapshot, signal: AbortSignal.timeout(10_000) })
    assert.ok(prompts.length >= 2, `several answer calls (${prompts.length})`)
    for (const pr of prompts) {
      assert.equal(count(pr, '<assignment_instructions source="page">'), 1, 'carried once into each call')
      assert.ok(pr.includes(`<assignment_instructions source="page">\n${INSTRUCTIONS}\n</assignment_instructions>`))
      assert.ok(pr.indexOf('<assignment_instructions') < pr.indexOf('<target_fields>'), 'before the questions')
    }

    // A call whose page excerpt already holds the instructions does not get them twice
    step('instructions already in the excerpt are not repeated')
    prompts.length = 0
    await solveDomSnapshot({
      apiKey: 'AIzaTEST-not-a-key',
      model: 'gemini-3.5-flash',
      context: '',
      answerStyle: 'match-page',
      snapshot: { ...snapshot, documentText: `${INSTRUCTIONS}\n\nQuestion 1. Round to two decimals. [[INPUT id="af_1" type="text"]]`, fields: fields.slice(0, 1), totalControlsOnPage: 1 } as DomPageSnapshot,
      signal: AbortSignal.timeout(10_000)
    })
    assert.equal(prompts.length, 1)
    assert.ok(!prompts[0].includes('<assignment_instructions source="page">'), 'held by the excerpt: not repeated')
    assert.ok(pageExcerptHolds('a  b\nc d', 'a b\n c d') && !pageExcerptHolds('a b', 'a b\nc d') && pageExcerptHolds('anything', ''))

    step('no instructions: prompt as today')
    prompts.length = 0
    const { pageInstructions: _drop, ...without } = snapshot
    void _drop
    await solveDomSnapshot({ apiKey: 'AIzaTEST-not-a-key', model: 'gemini-3.5-flash', context: '', answerStyle: 'match-page', snapshot: without as DomPageSnapshot, signal: AbortSignal.timeout(10_000) })
    assert.ok(prompts.length >= 1 && prompts.every((pr) => !pr.includes('<assignment_instructions')))
    assert.equal(buildAssignmentInstructionsBlock(''), '')
    assert.ok(buildAssignmentInstructionsBlock('y'.repeat(PAGE_INSTRUCTIONS_MAX_CHARS + 100)).length < PAGE_INSTRUCTIONS_MAX_CHARS + 80)

    // A long figure description before a field: the batch window never cuts the marker (its id)
    step('a long figure marker reaches the model whole')
    prompts.length = 0
    const figDesc = 'd'.repeat(1900)
    const figText =
      'p '.repeat(4000) +
      `[[FIGURE id="af_fig_1" alt="Plot" description="${figDesc}"]] ` +
      'q '.repeat(600) +
      'Which value? [[INPUT id="af_1" type="text"]]'
    await solveDomSnapshot({
      apiKey: 'AIzaTEST-not-a-key',
      model: 'gemini-3.5-flash',
      context: '',
      answerStyle: 'match-page',
      snapshot: {
        ...snapshot,
        pageInstructions: undefined,
        documentText: figText,
        fields: [{ id: 'af_1', kind: 'text', label: 'Value' }],
        figures: [{ id: 'af_fig_1', alt: 'Plot', description: figDesc }]
      } as DomPageSnapshot,
      signal: AbortSignal.timeout(10_000)
    })
    assert.equal(prompts.length, 1)
    assert.ok(prompts[0].includes(`[[FIGURE id="af_fig_1" alt="Plot" description="${figDesc}"]]`), 'figure marker whole in the batch')
  } finally {
    setLlmInterceptor(null)
  }
}

export const suite: TestSuite = {
  name: 'Accessible descriptions (input hints, figure descriptions, picture options) and page instructions reach the model',
  run: async (ctx) => {
    const step = (n: string): void => ctx.step?.(n)
    await domCases(ctx.newWindow(), step)
    await solverCases(step)
  }
}
