/**
 * ARIA widgets are answer fields (roadmap A6): a question built from custom widgets — radios of a
 * radiogroup, checkboxes, a listbox of options (single or multiselectable), a select-only combobox,
 * a textbox that is not editable — is read by the field extractor with the same markers and field
 * records as its native equivalent (page-scripts/src/shared/aria.ts, field-extractor/aria-widgets.ts)
 * and answered by the writer the way a person would, then read back (writer/aria.ts). Every rule about
 * what is never filled holds for them as for native controls. Invented pages only (labels in no
 * particular language where the label does not matter); zero network/API calls.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import {
  buildAutosaveProbeScript,
  parseAutosaveVerdict,
  PREPARED_TICK_TEXT,
  preparedAnswerText,
  savePreparedAnswers
} from '../../electron/services/autofill/browser/autosave-guard'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import {
  buildFillerScript,
  buildSingleFieldAnimateStartScript,
  buildSingleFieldAsyncScript,
  buildSingleFieldVerifyScript
} from '../../electron/services/autofill/browser/dom-writer'
import type { DomAnswerAction, DomFieldDescriptor, DomFillReport, DomPageSnapshot, DomVisualConfig } from '../../electron/services/autofill/browser/types'
import { CONTROL_DUMP_SCRIPT, parseControlDump } from '../../electron/services/autofill/eval/delivery-observe'
import { executionPolicy } from '../../electron/services/autofill/policy/execution-policy'
import { stripNonAnswerControls } from '../../electron/services/autofill/portal/safety/non-answer-controls'
import { stripSelfTrackingControls } from '../../electron/services/autofill/portal/safety/self-tracking'
import type { TestSuite } from './suites'

const INSTANT: DomVisualConfig = { speed: 'instant', showGlow: false, scrollToField: false, accent: 'blue' }

/** The page's own widget behaviour: each widget logs the events it receives and changes its state. */
const WIDGET_SCRIPT = `<script>
window.__ev = [];
function log(e){ __ev.push(e.type + '#' + e.currentTarget.id + (e.pointerType ? '/' + e.pointerType : '')); }
['pointerdown','mousedown','pointerup','mouseup','click'].forEach(function(t){
  document.querySelectorAll('[data-w]').forEach(function(w){ w.addEventListener(t, log); });
});
document.querySelectorAll('[data-w="radio"]').forEach(function(r){ r.addEventListener('click', function(){
  r.closest('[role="radiogroup"]').querySelectorAll('[role="radio"]').forEach(function(o){ o.setAttribute('aria-checked', o === r ? 'true' : 'false'); });
}); });
document.querySelectorAll('[data-w="checkbox"]').forEach(function(c){ c.addEventListener('click', function(){
  c.setAttribute('aria-checked', c.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
}); });
document.querySelectorAll('[data-w="option"]').forEach(function(o){ o.addEventListener('click', function(){
  o.parentElement.querySelectorAll('[role="option"]').forEach(function(x){ x.setAttribute('aria-selected', x === o ? 'true' : 'false'); });
}); });
document.querySelectorAll('[data-w="multi"]').forEach(function(o){ o.addEventListener('click', function(){
  o.setAttribute('aria-selected', o.getAttribute('aria-selected') === 'true' ? 'false' : 'true');
}); });
document.querySelectorAll('[data-k="radio"]').forEach(function(r){ r.addEventListener('keydown', function(e){
  if (e.key === ' ') { r.parentElement.querySelectorAll('[role="radio"]').forEach(function(o){ o.setAttribute('aria-checked', o === r ? 'true' : 'false'); }); __ev.push('key#' + r.id); }
}); });
document.querySelectorAll('[data-k="checkbox"]').forEach(function(c){ c.addEventListener('keydown', function(e){
  if (e.key === ' ') { c.setAttribute('aria-checked', c.getAttribute('aria-checked') === 'true' ? 'false' : 'true'); __ev.push('key#' + c.id); }
}); });
(function(){
  var cb = document.getElementById('cb1'), cl = document.getElementById('cb1-list');
  if (!cb) return;
  cb.addEventListener('click', function(){
    var open = cb.getAttribute('aria-expanded') === 'true';
    cb.setAttribute('aria-expanded', open ? 'false' : 'true'); cl.style.display = open ? 'none' : 'block'; __ev.push('open#cb1');
  });
  cl.querySelectorAll('[role="option"]').forEach(function(o){ o.addEventListener('click', function(){
    if (cb.getAttribute('aria-expanded') !== 'true') return;
    cl.querySelectorAll('[role="option"]').forEach(function(x){ x.setAttribute('aria-selected', x === o ? 'true' : 'false'); });
    cb.textContent = o.textContent; cb.setAttribute('aria-expanded', 'false'); cl.style.display = 'none';
  }); });
})();
(function(){
  var k = document.getElementById('cb2'), kl = document.getElementById('cb2-list'), act = -1;
  if (!k) return;
  var opts = kl.querySelectorAll('[role="option"]');
  k.addEventListener('keydown', function(e){
    var open = k.getAttribute('aria-expanded') === 'true';
    if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) { k.setAttribute('aria-expanded', 'true'); kl.style.display = 'block'; act = Math.max(act, 0); return; }
    if (!open) return;
    if (e.key === 'Home') act = 0;
    else if (e.key === 'ArrowDown') act = Math.min(opts.length - 1, act + 1);
    else if (e.key === 'Enter') {
      opts.forEach(function(x, i){ x.setAttribute('aria-selected', i === act ? 'true' : 'false'); });
      k.textContent = opts[act].textContent; k.setAttribute('aria-expanded', 'false'); kl.style.display = 'none';
    }
  });
})();
(function(){
  var t = document.getElementById('t1');
  if (!t) return;
  t.addEventListener('keydown', function(e){ if (e.key.length === 1) t.textContent += e.key; });
})();
</script>`

const WIDGETS_PAGE = `<!DOCTYPE html><html><head><title>Widgets</title></head><body><main>
<h2 id="q1">Bramo telvi orka?</h2>
<div role="radiogroup" aria-labelledby="q1" aria-describedby="h1" id="g1">
  <div role="radio" aria-checked="false" tabindex="0" id="r1a" data-w="radio">Ora</div>
  <div role="radio" aria-checked="false" tabindex="-1" id="r1b" data-w="radio">Velt</div>
  <div role="radio" aria-checked="false" tabindex="-1" id="r1c" data-w="radio" aria-disabled="true">Sune</div>
</div>
<div id="h1" hidden>HINT-ONE exact choice</div>
<h2 id="q2">Answered group</h2>
<div role="radiogroup" aria-labelledby="q2"><div role="radio" aria-checked="true">Pelo</div><div role="radio" aria-checked="false">Dima</div></div>
<h2 id="q3">Keyboard group</h2>
<div role="radiogroup" aria-labelledby="q3"><div role="radio" aria-checked="false" tabindex="0" data-k="radio" id="r3a">Kira</div><div role="radio" aria-checked="false" tabindex="-1" data-k="radio" id="r3b">Mosa</div></div>
<h2 id="q4">Locked group</h2>
<div role="radiogroup" aria-labelledby="q4" aria-disabled="true"><div role="radio" aria-checked="false">LOCKED-A</div><div role="radio" aria-checked="false">LOCKED-B</div></div>
<div role="radiogroup" aria-label="Fixed group" aria-readonly="true"><div role="radio" aria-checked="false">FIXED-A</div><div role="radio" aria-checked="false">FIXED-B</div></div>
<div role="radiogroup" aria-label="Dead group"><div role="radio" aria-checked="false" id="dead1" tabindex="0">Nolo</div><div role="radio" aria-checked="false">Wexa</div></div>
<p><span role="checkbox" aria-checked="false" tabindex="0" id="c1" data-w="checkbox" aria-describedby="h2">Tarn velo</span><span id="h2" hidden>HINT-TWO</span></p>
<p><button type="button" role="checkbox" aria-checked="false" id="c2" data-w="checkbox" aria-label="Brin solo"></button></p>
<p><span role="checkbox" aria-checked="false" tabindex="0" id="c3" data-k="checkbox">Keyed box</span></p>
<p><span role="checkbox" aria-checked="true">Already ticked</span></p>
<p><span role="checkbox" aria-checked="false" aria-disabled="true">DISABLED-BOX</span></p>
<p><span role="checkbox" aria-checked="false" aria-readonly="true">READONLY-BOX</span></p>
<p><span role="checkbox" aria-checked="mixed">MIXED-BOX</span></p>
<p><button type="button" role="switch" aria-checked="false">SWITCH-SETTING</button></p>
<p><label><input type="checkbox" role="switch"> NATIVE-SWITCH</label></p>
<span id="q5">Pick a lune</span>
<ul role="listbox" aria-labelledby="q5" id="lb1" tabindex="0">
  <li role="option" aria-selected="false" id="o1" data-w="option">Amber</li>
  <li role="option" aria-selected="false" id="o2" data-w="option">Cobalt</li>
  <li role="option" aria-selected="false" aria-disabled="true">Slate</li>
</ul>
<ul role="listbox" aria-label="Many lunes" aria-multiselectable="true" id="lb2">
  <li role="option" aria-selected="false" id="m1" data-w="multi">Fen</li><li role="option" aria-selected="true" id="m2" data-w="multi">Gor</li><li role="option" aria-selected="false" id="m3" data-w="multi">Hask</li>
</ul>
<span id="q6">Tavo choice</span>
<div role="combobox" id="cb1" aria-labelledby="q6" aria-controls="cb1-list" aria-expanded="false" aria-haspopup="listbox" tabindex="0">Choose one</div>
<ul role="listbox" id="cb1-list" style="display:none"><li role="option" id="cb1-a">Pim</li><li role="option" id="cb1-b">Quor</li></ul>
<span id="q7">Keyed combo</span>
<div role="combobox" id="cb2" aria-labelledby="q7" aria-controls="cb2-list" aria-expanded="false" tabindex="0">Choose one</div>
<ul role="listbox" id="cb2-list" style="display:none"><li role="option" id="cb2-a">Rel</li><li role="option" id="cb2-b">Sova</li><li role="option" id="cb2-c">Tump</li></ul>
<span id="q8">Note line</span>
<div role="textbox" id="t1" aria-labelledby="q8" tabindex="0"></div>
<div role="textbox" aria-label="Fixed note" aria-readonly="true" tabindex="0"></div>
</main>${WIDGET_SCRIPT}</body></html>`

/** Widgets inside an open shadow root and inside a same-origin frame. */
const SHADOW_FRAME_PAGE = `<!DOCTYPE html><html><head><title>Hosts</title></head><body><main>
<p>Shadow and frame.</p><aria-host id="host"></aria-host><div id="slot"></div>
<script>
var root = document.getElementById('host').attachShadow({ mode: 'open' });
root.innerHTML = '<span id="sq">Shadow group</span><div role="radiogroup" aria-labelledby="sq"><div role="radio" aria-checked="false" id="s1">Ilo</div><div role="radio" aria-checked="false" id="s2">Jaro</div></div>';
root.querySelectorAll('[role="radio"]').forEach(function(r){ r.addEventListener('click', function(){ root.querySelectorAll('[role="radio"]').forEach(function(o){ o.setAttribute('aria-checked', o === r ? 'true' : 'false'); }); }); });
var f = document.createElement('iframe'); document.getElementById('slot').appendChild(f);
f.contentDocument.open();
f.contentDocument.write('<!DOCTYPE html><html><body><span role="checkbox" aria-checked="false" id="fc">Frame box</span> <span role="checkbox" aria-checked="false" id="fc2">Frame box two</span><script>var c = document.getElementById("fc"); c.addEventListener("click", function(){ c.setAttribute("aria-checked", "true"); });<\\/script></body></html>');
f.contentDocument.close();
</script></main></body></html>`

/** A visually hidden native input paired with a styled widget, and a visible one. */
const PAIRED_PAGE = `<!DOCTYPE html><html><head><title>Paired</title>
<style>.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;margin:-1px}</style></head><body><main>
<p><label><input type="checkbox" class="sr" id="pn1" name="pn1"><span role="checkbox" aria-checked="false" id="pw1">Ulla</span></label></p>
<div role="radiogroup" aria-label="Paired radios">
  <label><input type="radio" name="pr" class="sr" id="pr1"><span role="radio" aria-checked="false" id="pw2">Yeno</span></label>
  <label><input type="radio" name="pr" class="sr" id="pr2"><span role="radio" aria-checked="false" id="pw3">Zaff</span></label>
</div>
<p><button type="button" role="checkbox" aria-checked="false" id="pw4">Bubo</button><input type="checkbox" aria-hidden="true" tabindex="-1" id="pn4" style="position:absolute;opacity:0;pointer-events:none;margin:0"></p>
<div role="checkbox" aria-checked="false" id="vw1"><input type="checkbox" id="vn1" aria-label="Visible native"> Visible pair</div>
</main>
<script>
var pn1 = document.getElementById('pn1');
pn1.addEventListener('change', function(){ document.getElementById('pw1').setAttribute('aria-checked', String(pn1.checked)); });
['pr1','pr2'].forEach(function(id){ document.getElementById(id).addEventListener('change', function(){
  document.getElementById('pw2').setAttribute('aria-checked', String(document.getElementById('pr1').checked));
  document.getElementById('pw3').setAttribute('aria-checked', String(document.getElementById('pr2').checked));
}); });
var pw4 = document.getElementById('pw4');
pw4.addEventListener('click', function(){ var on = pw4.getAttribute('aria-checked') !== 'true'; pw4.setAttribute('aria-checked', String(on)); document.getElementById('pn4').checked = on; });
</script></body></html>`

const TODO_PAGE = `<!DOCTYPE html><html><head><title>Week 3</title></head><body><main><h1>Weekly to-do list</h1>
<div><span role="checkbox" aria-checked="false" tabindex="0">Watch the week 3 lecture video</span></div>
<div><span role="checkbox" aria-checked="false" tabindex="0">Read chapter 4 of the textbook</span></div>
<div><span role="checkbox" aria-checked="false" tabindex="0">Submit the lab report</span></div>
</main></body></html>`

const SAFETY_PAGE = `<!DOCTYPE html><html><head><title>Quiz 2</title></head><body>
<nav aria-label="Course"><div role="radiogroup" aria-label="Nav group"><div role="radio" aria-checked="false">NavA</div><div role="radio" aria-checked="false">NavB</div></div></nav>
<div role="search"><div role="combobox" aria-label="Find" aria-controls="find-list" aria-expanded="false">All</div><ul role="listbox" id="find-list" hidden><li role="option">All</li><li role="option">Posts</li></ul></div>
<main><h1>Quiz 2</h1><form action="#">
<span id="sq1">Velo kram?</span><div role="radiogroup" aria-labelledby="sq1"><div role="radio" aria-checked="false">Ya</div><div role="radio" aria-checked="false">Nu</div></div>
<p><span role="checkbox" aria-checked="false" tabindex="0">Mark as complete</span></p>
<span id="sort">Sort by</span><ul role="listbox" aria-labelledby="sort"><li role="option" aria-selected="false">Newest first</li><li role="option" aria-selected="false">Oldest first</li></ul>
<div role="combobox" aria-label="Card type" autocomplete="cc-type" aria-controls="pay-list" aria-expanded="false">Choose one</div>
<ul role="listbox" id="pay-list" hidden><li role="option">Visa</li><li role="option">Other</li></ul>
<div role="textbox" aria-label="Credit card number" tabindex="0"></div>
</form></main></body></html>`

const AUTOSAVE_PAGE = `<!DOCTYPE html><html><head><title>Autosave</title></head><body><main><form action="#">
<span id="aq">Doru pelt?</span><div role="radiogroup" aria-labelledby="aq"><div role="radio" aria-checked="false" id="ar1" data-w="radio">Kesh</div><div role="radio" aria-checked="false" id="ar2" data-w="radio">Lorn</div></div>
<p><span role="checkbox" aria-checked="false" id="ac1" data-w="checkbox">Vamo</span></p>
<p role="status">All answers saved automatically at 10:02</p>
</form></main>${WIDGET_SCRIPT}</body></html>`

/** Two question blocks, each with its own per-question submit and ARIA widgets only. */
const BLOCKS_PAGE = `<!DOCTYPE html><html><head><title>Blocks</title></head><body><main>
<div><h3>Question 1</h3><span id="b1">Wira?</span><div role="radiogroup" aria-labelledby="b1"><div role="radio" aria-checked="false">Xa</div><div role="radio" aria-checked="false">Xo</div></div><button type="button">Submit Answer</button></div>
<div><h3>Question 2</h3><span role="checkbox" aria-checked="false">Yop</span><button type="button">Submit Answer</button></div>
</main></body></html>`

/**
 * Page chrome that carries widget roles (found on a saved real page: a filter chip that is a link
 * with the checkbox role, alone in a named group on a page with no form; and a styled picker whose
 * current choice sits in a read-only textbox). None of it is an answer.
 */
const CHROME_PAGE = `<!DOCTYPE html><html><head><title>Forum</title></head><body><div role="main">
<div role="group" aria-label="Zorvo"><div role="presentation"><a role="checkbox" aria-checked="false" href="javascript:void(0)" id="lk1">Linkbox</a></div></div>
<div role="group" aria-label="Pelka"><button type="button" role="checkbox" aria-checked="false" id="lone1">Lonebox</button></div>
<div role="toolbar" aria-label="Kex"><span role="checkbox" aria-checked="false">BarA</span><span role="checkbox" aria-checked="false">BarB</span></div>
<div role="menu" aria-label="Vun"><div role="radiogroup" aria-label="Menu group"><div role="radio" aria-checked="false">MenuA</div><div role="radio" aria-checked="false">MenuB</div></div></div>
<p>Thread list text.</p>
<p>Tongue <span role="textbox" aria-readonly="true" id="shown">Shownvalue</span></p>
</div></body></html>`

/** The same lone checkbox where the page gives it a place among answers: in a form; beside a link chip that does not count. */
const LONE_IN_FORM_PAGE = `<!DOCTYPE html><html><head><title>Form</title></head><body><main>
<form action="#"><p>Dravo kel?</p><button type="button" role="checkbox" aria-checked="false" id="inform">Formbox</button></form>
<div><a role="checkbox" aria-checked="false" href="#x">Linkbox</a> <a role="checkbox" aria-checked="false" id="nohref1">Plain one</a> <a role="checkbox" aria-checked="false" id="nohref2">Plain two</a></div>
</main></body></html>`

/**
 * Widgets that ignore the pointer, on a page that counts every Enter key it hears (a page may read
 * Enter as "send"): the writer presses it only in an open combobox and in a multi-line textbox.
 */
const ENTER_PAGE = `<!DOCTYPE html><html><head><title>Keys</title></head><body><main><form action="#" onsubmit="window.__sent = 1; return false">
<span id="kq1">Line box</span><div role="textbox" id="kt1" aria-labelledby="kq1" tabindex="0"></div>
<span id="kq2">Many lines</span><div role="textbox" id="kt2" aria-labelledby="kq2" aria-multiline="true" tabindex="0"></div>
<span id="kq3">Deaf list</span><ul role="listbox" aria-labelledby="kq3" id="kl1" tabindex="0"><li role="option" aria-selected="false">Uno</li><li role="option" aria-selected="false">Duo</li></ul>
<span id="kq4">Deaf many</span><ul role="listbox" aria-labelledby="kq4" aria-multiselectable="true" id="kl2"><li role="option" aria-selected="false">Tri</li><li role="option" aria-selected="false">Qua</li></ul>
<span id="kq5">Shut combo</span><div role="combobox" id="kc1" aria-labelledby="kq5" aria-controls="kc1-list" aria-expanded="false" tabindex="0">Choose one</div>
<ul role="listbox" id="kc1-list" style="display:none"><li role="option">Pen</li><li role="option">Hex</li></ul>
<span id="kq6">Deaf group</span><div role="radiogroup" aria-labelledby="kq6"><div role="radio" aria-checked="false" tabindex="0">Sep</div><div role="radio" aria-checked="false">Oct</div></div>
</form></main><script>
window.__enter = 0; window.__sent = 0;
document.addEventListener('keydown', function(e){ if (e.key === 'Enter') window.__enter++; });
['kt1','kt2'].forEach(function(id){ var t = document.getElementById(id); t.addEventListener('keydown', function(e){ if (e.key.length === 1) t.appendChild(document.createTextNode(e.key)); else if (e.key === 'Enter') t.appendChild(document.createElement('br')); }); });
</script></body></html>`

async function load(win: BrowserWindow, html: string): Promise<void> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
}
async function extract(win: BrowserWindow): Promise<DomPageSnapshot> {
  return JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
}
async function fill(win: BrowserWindow, actions: DomAnswerAction[]): Promise<DomFillReport> {
  return JSON.parse(await win.webContents.executeJavaScript(buildFillerScript(actions))) as DomFillReport
}
const js = <T = unknown>(win: BrowserWindow, code: string): Promise<T> => win.webContents.executeJavaScript(code) as Promise<T>
const attr = (win: BrowserWindow, id: string, name: string): Promise<string | null> =>
  js<string | null>(win, `document.getElementById(${JSON.stringify(id)}).getAttribute(${JSON.stringify(name)})`)
const byLabel = (snap: DomPageSnapshot, label: string): DomFieldDescriptor => {
  const f = snap.fields.find((x) => x.label === label)
  assert.ok(f, `field "${label}" in ${JSON.stringify(snap.fields.map((x) => x.label))}`)
  return f as DomFieldDescriptor
}
const optionId = (f: DomFieldDescriptor, label: string): string => {
  const o = (f.options || []).find((x) => x.label === label)
  assert.ok(o, `option "${label}" of ${f.label}`)
  return (o as { id: string }).id
}
const events = async (win: BrowserWindow, id: string): Promise<string[]> =>
  (await js<string[]>(win, 'window.__ev')).filter((e) => e.split('#')[1]?.split('/')[0] === id)

export const suite: TestSuite = {
  name: 'ARIA widgets (radio, checkbox, listbox, combobox, textbox) read and answered by role and state; safety rules hold',
  run: async ({ newWindow, step }) => {
    const win = newWindow()

    // ── Extraction ────────────────────────────────────────────────────────────────────────
    step?.('extract widgets')
    await load(win, WIDGETS_PAGE)
    const snap = await extract(win)
    const labels = snap.fields.map((f) => `${f.kind}:${f.label}`)
    assert.deepEqual(labels, [
      'radio-group:Bramo telvi orka?',
      'radio-group:Keyboard group',
      'radio-group:Dead group',
      'checkbox:Tarn velo',
      'checkbox:Brin solo',
      'checkbox:Keyed box',
      'select:Pick a lune',
      'checkbox:Fen',
      'checkbox:Hask',
      'select:Tavo choice',
      'select:Keyed combo',
      'contenteditable:Note line'
    ])
    const g1 = byLabel(snap, 'Bramo telvi orka?')
    assert.deepEqual(
      (g1.options || []).map((o) => o.label),
      ['Ora', 'Velt'],
      'a disabled radio is no option'
    )
    assert.equal(g1.description, 'HINT-ONE exact choice', 'the group description reaches the field')
    assert.equal(await attr(win, 'r1b', 'data-af-id'), optionId(g1, 'Velt'), 'each radio is stamped with its option id')
    assert.ok(snap.documentText.includes(`[[RADIO id="${g1.id}" description="HINT-ONE exact choice" options=[${g1.id}_0: "Ora" | ${g1.id}_1: "Velt"]]]`), snap.documentText)
    assert.ok(snap.documentText.includes('[ALREADY SELECTED: "Pelo"]'), 'an answered group is a note')
    assert.ok(snap.documentText.includes('[CHECKED: "Already ticked"]'), 'a ticked checkbox is a note')
    assert.ok(snap.documentText.includes('[[CHECKBOX id="' + byLabel(snap, 'Tarn velo').id + '" label="Tarn velo" description="HINT-TWO"]]'))
    assert.equal(byLabel(snap, 'Tarn velo').description, 'HINT-TWO')
    assert.deepEqual((byLabel(snap, 'Pick a lune').options || []).map((o) => o.label), ['Amber', 'Cobalt'], 'a disabled option is left out')
    assert.ok(snap.documentText.includes('[[SELECT id="' + byLabel(snap, 'Pick a lune').id + '" options=["Amber" | "Cobalt"]]]'))
    assert.ok(snap.documentText.includes('[CHECKED: "Gor"]'), 'a selected option of a multiselectable listbox is a note')
    assert.ok(snap.documentText.includes('Many lunes'), "the multiselectable listbox's name (an attribute) is read")
    assert.deepEqual((byLabel(snap, 'Tavo choice').options || []).map((o) => o.label), ['Pim', 'Quor'], "a collapsed combobox's hidden listbox gives its options")
    for (const gone of ['LOCKED-A', 'FIXED-A', 'DISABLED-BOX', 'READONLY-BOX', 'MIXED-BOX', 'SWITCH-SETTING', 'NATIVE-SWITCH', 'Fixed note']) {
      assert.ok(!snap.fields.some((f) => f.label.includes(gone) || (f.options || []).some((o) => o.label.includes(gone))), `${gone} is no field`)
    }
    assert.ok(snap.documentText.includes('LOCKED-A') && snap.documentText.includes('SWITCH-SETTING'), 'the text of widgets that are no fields is still read')
    assert.equal(await js(win, 'window.__ev.length'), 0, 'reading the page fires no event at any widget')
    assert.equal(await attr(win, 'cb1', 'aria-expanded'), 'false', 'reading never opens a combobox')

    // ── Writing: click, open, keyboard fallback, verify ─────────────────────────────────────
    step?.('write widgets')
    const id = (label: string): string => byLabel(snap, label).id
    const report = await fill(win, [
      { id: id('Bramo telvi orka?'), action: 'check', value: optionId(g1, 'Velt') },
      { id: id('Keyboard group'), action: 'check', value: optionId(byLabel(snap, 'Keyboard group'), 'Mosa') },
      { id: id('Dead group'), action: 'check', value: optionId(byLabel(snap, 'Dead group'), 'Nolo') },
      { id: id('Tarn velo'), action: 'check', value: '' },
      { id: id('Brin solo'), action: 'check', value: '' },
      { id: id('Keyed box'), action: 'check', value: '' },
      { id: id('Pick a lune'), action: 'select', value: 'Cobalt' },
      { id: id('Fen'), action: 'check', value: '' },
      { id: id('Tavo choice'), action: 'select', value: 'Quor' },
      { id: id('Keyed combo'), action: 'select', value: 'Sova' },
      { id: id('Note line'), action: 'fill', value: 'kelo ruma' }
    ])
    assert.deepEqual(
      report.failed.map((f) => f.id),
      [id('Dead group')],
      `only the widget that ignores clicks and keys fails: ${JSON.stringify(report.failed)}`
    )
    assert.match(report.failed[0].reason, /did not take the answer/)
    assert.equal(report.filled.length, 10)
    assert.equal(await attr(win, 'dead1', 'aria-checked'), 'false', 'a failed widget is reported, never assumed')
    assert.equal(await attr(win, 'r1b', 'aria-checked'), 'true')
    assert.equal(await attr(win, 'r1a', 'aria-checked'), 'false')
    assert.deepEqual(
      await events(win, 'r1b'),
      ['pointerdown#r1b/mouse', 'mousedown#r1b', 'pointerup#r1b/mouse', 'mouseup#r1b', 'click#r1b'],
      'a radio gets the pointer and mouse sequence, then the click'
    )
    assert.equal(await attr(win, 'r3b', 'aria-checked'), 'true', 'a keyboard-only radio takes Space')
    assert.ok((await js<string[]>(win, 'window.__ev')).includes('key#r3b'))
    assert.equal(await attr(win, 'c1', 'aria-checked'), 'true')
    assert.equal(await attr(win, 'c2', 'aria-checked'), 'true', 'a button with the checkbox role')
    assert.equal(await attr(win, 'c3', 'aria-checked'), 'true', 'a keyboard-only checkbox takes Space')
    assert.equal(await attr(win, 'o2', 'aria-selected'), 'true')
    assert.equal(await attr(win, 'o1', 'aria-selected'), 'false')
    assert.equal(await attr(win, 'm1', 'aria-selected'), 'true', 'a multiselectable option toggles on')
    assert.equal(await attr(win, 'm2', 'aria-selected'), 'true', 'the option already on stays on')
    assert.equal(await js(win, "document.getElementById('cb1').textContent"), 'Quor')
    assert.ok((await js<string[]>(win, 'window.__ev')).includes('open#cb1'), 'the combobox was opened before its option was chosen')
    assert.equal(await attr(win, 'cb1', 'aria-expanded'), 'false')
    assert.equal(await js(win, "document.getElementById('cb2').textContent"), 'Sova', 'a keyboard-only combobox: ArrowDown, Home, ArrowDown, Enter')
    assert.equal(await js(win, "document.getElementById('t1').textContent"), 'kelo ruma', 'keys typed into a textbox that is not editable')
    assert.deepEqual(
      report.filled.filter((f) => f.id === id('Tavo choice') || f.id === id('Pick a lune')).map((f) => f.value),
      ['Cobalt', 'Quor']
    )

    // Read back by the verify script, and by a second read of the page
    step?.('verify widgets')
    const verify = async (a: DomAnswerAction): Promise<{ ok: boolean; value: string }> =>
      JSON.parse(await js<string>(win, buildSingleFieldVerifyScript(a)))
    assert.equal((await verify({ id: id('Tavo choice'), action: 'select', value: 'Quor' })).value, 'Quor')
    assert.equal((await verify({ id: id('Bramo telvi orka?'), action: 'check', value: optionId(g1, 'Velt') })).ok, true)
    assert.equal((await verify({ id: id('Dead group'), action: 'check', value: optionId(byLabel(snap, 'Dead group'), 'Nolo') })).ok, false)
    const again = await extract(win)
    assert.deepEqual(again.fields.map((f) => f.label), ['Dead group', 'Hask'], 'answered widgets read as answered')
    assert.ok(again.documentText.includes('[ALREADY SELECTED: "Velt"]') && again.documentText.includes('[ALREADY SELECTED: "Quor"]'))

    // The delivery observer's control dump sees the widgets and their state (eval/delivery-observe.ts)
    const dump = parseControlDump(await js<string>(win, CONTROL_DUMP_SCRIPT))
    const dumped = (afId: string) => dump.find((c) => c.afId === afId)
    assert.equal(dumped(optionId(byLabel(again, 'Dead group'), 'Nolo'))?.checked, false)
    assert.ok(dump.some((c) => c.type === 'radio' && c.checked && c.label === 'Velt'))
    assert.ok(dump.some((c) => c.tag === 'select' && c.type === 'combobox' && c.selected === 'Quor'))
    assert.ok(dump.some((c) => c.tag === 'select' && c.type === 'listbox' && c.selected === 'Cobalt'))
    assert.ok(dump.some((c) => c.type === 'checkbox' && c.checked && c.label === 'Fen'))
    assert.ok(dump.some((c) => c.type === 'textbox' && c.value === 'kelo ruma'))

    // ── One field at a time: the awaited and the timer-driven writers ───────────────────────
    step?.('single-field writers')
    await load(win, WIDGETS_PAGE)
    const s2 = await extract(win)
    const one = JSON.parse(
      await js<string>(win, buildSingleFieldAsyncScript({ id: byLabel(s2, 'Tavo choice').id, action: 'select', value: 'Pim' }, INSTANT))
    ) as { ok: boolean; value: string }
    assert.deepEqual([one.ok, one.value], [true, 'Pim'])
    const oneDead = JSON.parse(
      await js<string>(
        win,
        buildSingleFieldAsyncScript({ id: byLabel(s2, 'Dead group').id, action: 'check', value: optionId(byLabel(s2, 'Dead group'), 'Wexa') }, INSTANT)
      )
    ) as { ok: boolean; reason?: string }
    assert.equal(oneDead.ok, false, 'the awaited writer reports a widget that did not take the answer')
    const g1b = byLabel(s2, 'Bramo telvi orka?')
    const started = JSON.parse(await js<string>(win, buildSingleFieldAnimateStartScript({ id: g1b.id, action: 'check', value: optionId(g1b, 'Ora') }, INSTANT))) as {
      ok: boolean
    }
    assert.equal(started.ok, true)
    assert.equal(await attr(win, 'r1a', 'aria-checked'), 'true', 'the timer-driven writer answers at once at instant speed')

    // ── Open shadow root and same-origin frame ──────────────────────────────────────────────
    step?.('shadow root and frame')
    await load(win, SHADOW_FRAME_PAGE)
    const s3 = await extract(win)
    const sg = byLabel(s3, 'Shadow group')
    const fb = byLabel(s3, 'Frame box')
    assert.deepEqual((sg.options || []).map((o) => o.label), ['Ilo', 'Jaro'])
    const r3 = await fill(win, [
      { id: sg.id, action: 'check', value: optionId(sg, 'Jaro') },
      { id: fb.id, action: 'check', value: '' }
    ])
    assert.equal(r3.failed.length, 0, JSON.stringify(r3.failed))
    assert.equal(await js(win, "document.getElementById('host').shadowRoot.getElementById('s2').getAttribute('aria-checked')"), 'true')
    assert.equal(await js(win, "document.querySelector('iframe').contentDocument.getElementById('fc').getAttribute('aria-checked')"), 'true')

    // ── A native input paired with a styled widget: one field, the one a click reaches ──────
    step?.('paired native inputs')
    await load(win, PAIRED_PAGE)
    const s4 = await extract(win)
    assert.deepEqual(
      s4.fields.map((f) => `${f.kind}:${f.label}`),
      ['checkbox:Ulla', 'radio-group:Paired radios', 'checkbox:Bubo', 'checkbox:Visible native'],
      'each answer is one field'
    )
    for (const nativeId of ['pn1', 'pr1', 'pr2', 'pn4']) assert.equal(await attr(win, nativeId, 'data-af-id'), null, `${nativeId} (hidden) is not reported`)
    assert.equal(await attr(win, 'vw1', 'data-af-id'), null, 'the widget around a visible native input is not reported')
    assert.ok(await attr(win, 'vn1', 'data-af-id'), 'the visible native input is the field')
    const pr = byLabel(s4, 'Paired radios')
    const r4 = await fill(win, [
      { id: byLabel(s4, 'Ulla').id, action: 'check', value: '' },
      { id: pr.id, action: 'check', value: optionId(pr, 'Zaff') },
      { id: byLabel(s4, 'Bubo').id, action: 'check', value: '' }
    ])
    assert.equal(r4.failed.length, 0, JSON.stringify(r4.failed))
    assert.deepEqual(
      await js(win, "['pn1','pr2','pn4'].map(function(i){ return document.getElementById(i).checked })"),
      [true, true, true],
      'the click on the widget reaches the native input behind it'
    )
    assert.equal(await attr(win, 'pw3', 'aria-checked'), 'true')

    // ── Question blocks hold ARIA widgets like native controls ──────────────────────────────
    step?.('question blocks')
    await load(win, BLOCKS_PAGE)
    const s5 = await extract(win)
    assert.equal(s5.stepSubmitGroups?.length, 2)
    assert.deepEqual(
      s5.stepSubmitGroups?.map((g) => [g.unansweredFieldIds.length, g.scope]),
      [
        [1, 'question'],
        [1, 'question']
      ]
    )

    // ── Safety: self-tracking, non-answer controls, navigation / search, payment ────────────
    step?.('safety rules')
    await load(win, TODO_PAGE)
    const todo = stripSelfTrackingControls(await extract(win))
    assert.equal(todo.selfTracking?.todoChecklist, true, 'a page made only of ARIA to-do checkboxes is a to-do list')
    assert.equal(todo.fields.length, 0)
    await load(win, SAFETY_PAGE)
    const raw = await extract(win)
    assert.ok(!raw.fields.some((f) => /Nav group|Find/.test(f.label)), 'widgets in navigation or search are no fields')
    assert.ok(!raw.fields.some((f) => /Card|card/.test(f.label)), 'payment widgets are no fields')
    assert.equal(raw.paymentFieldCount, 2, 'payment widgets are counted so the task is flagged')
    const safe = stripSelfTrackingControls(stripNonAnswerControls(raw))
    assert.deepEqual(
      safe.fields.map((f) => `${f.kind}:${f.label}`),
      ['radio-group:Velo kram?'],
      'the progress toggle and the sort list are removed; the question stays'
    )
    assert.equal(safe.selfTracking?.untouchedCount, 1)
    assert.ok(safe.nonAnswerControls?.some((c) => c.label === 'Sort by'))

    // ── Autosave hold and Prepare only: nothing typed or clicked, answers to a file ─────────
    step?.('autosave and prepare only')
    await load(win, AUTOSAVE_PAGE)
    const as = await extract(win)
    const verdict = parseAutosaveVerdict(await js<string>(win, buildAutosaveProbeScript()))
    assert.equal(verdict?.autosave, true, 'the page that saves on its own is seen with ARIA widgets on it')
    assert.equal(executionPolicy('prepare-only').typeAnswers, false)
    assert.equal(executionPolicy('fill-and-review').typeIntoAutosavingPage, false)
    const ag = byLabel(as, 'Doru pelt?')
    const dir = mkdtempSync(join(tmpdir(), 'af-aria-prepared-'))
    try {
      const saved = savePreparedAnswers({
        course: 'C',
        title: 'Autosave',
        baseDir: dir,
        signals: [],
        cause: 'prepare-only',
        answers: [
          { label: ag.label, value: preparedAnswerText(optionId(ag, 'Lorn'), ag.options, ag.kind) },
          { label: byLabel(as, 'Vamo').label, value: preparedAnswerText('', null, 'checkbox') }
        ]
      })
      const text = readFileSync(saved.files[0].path, 'utf8')
      assert.ok(text.includes('Doru pelt?\n   Answer: Lorn'), text)
      assert.ok(text.includes(`Vamo\n   Answer: ${PREPARED_TICK_TEXT}`), text)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    assert.deepEqual(
      await js(win, "[].map.call(document.querySelectorAll('[aria-checked]'), function(e){ return e.getAttribute('aria-checked') })"),
      ['false', 'false', 'false'],
      'reading and preparing change nothing on the page'
    )
    assert.equal(await js(win, 'window.__ev.length'), 0)

    // ── Page chrome with widget roles is not an answer (regression: a saved real page) ──────
    step?.('chrome toggles, links and display boxes are text')
    await load(win, CHROME_PAGE)
    const chrome = await extract(win)
    assert.deepEqual(chrome.fields, [], 'a link with a role, a lone toggle, a toolbar, a menu: no answer fields')
    assert.ok(!/\[\[|ALREADY|CHECKED/.test(chrome.documentText), chrome.documentText)
    for (const word of ['Linkbox', 'Lonebox', 'BarA', 'BarB', 'MenuA', 'Thread list text.', 'Tongue Shownvalue']) {
      assert.ok(chrome.documentText.includes(word), `"${word}" is read as text: ${chrome.documentText}`)
    }
    assert.equal(chrome.alreadyAnsweredCount, 0, 'a display box is not an answer already given')
    assert.equal(await js(win, "document.querySelectorAll('[data-af-id]').length"), 0, 'nothing is stamped for the filler')

    await load(win, LONE_IN_FORM_PAGE)
    const placed = await extract(win)
    assert.deepEqual(
      placed.fields.map((f) => `${f.kind}:${f.label}`),
      ['checkbox:Formbox', 'checkbox:Plain one', 'checkbox:Plain two'],
      'in a form, or beside other answer controls, a checkbox widget is an answer option; a link never is'
    )
    assert.ok(placed.documentText.includes('Linkbox'))

    // ── Enter is pressed only where a widget takes it for a choice or a line break ──────────
    step?.('the Enter key')
    await load(win, ENTER_PAGE)
    const keys = await extract(win)
    const kid = (label: string): string => byLabel(keys, label).id
    const deaf = await fill(win, [
      { id: kid('Line box'), action: 'fill', value: 'ab\ncd' },
      { id: kid('Deaf list'), action: 'select', value: 'Duo' },
      { id: kid('Tri'), action: 'check', value: '' },
      { id: kid('Shut combo'), action: 'select', value: 'Hex' },
      { id: kid('Deaf group'), action: 'check', value: optionId(byLabel(keys, 'Deaf group'), 'Oct') }
    ])
    assert.equal(await js(win, 'window.__enter'), 0, 'no Enter at a radio, an option, a listbox, a combobox that did not open, a one-line textbox')
    assert.equal(await js(win, 'window.__sent'), 0)
    assert.equal(await js(win, "document.getElementById('kt1').textContent"), 'ab cd', 'a line break is typed as a space in a one-line textbox')
    assert.deepEqual(deaf.filled.map((f) => f.id), [kid('Line box')], JSON.stringify(deaf))
    assert.equal(deaf.failed.length, 4, 'widgets that take neither the pointer nor the allowed keys fail, reported')
    const lines = await fill(win, [{ id: kid('Many lines'), action: 'fill', value: 'ab\ncd' }])
    assert.equal(lines.failed.length, 0, JSON.stringify(lines.failed))
    assert.equal(await js(win, 'window.__enter'), 1, 'a textbox that declares aria-multiline takes Enter as a line break')
    assert.equal(await js(win, "document.getElementById('kt2').innerHTML"), 'ab<br>cd', 'typed key by key, the line break by Enter')
    assert.equal(await js(win, 'window.__sent'), 0)
  }
}
