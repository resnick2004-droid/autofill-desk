/**
 * A rich-text editor's field is labelled by the question, not by the editor library
 * (field-extractor/labels.ts `editorStandInLabel`). Seen on the local Moodle and Canvas test beds
 * (D-2): the editor's frame document names itself "Rich Text Area. Press ALT-0 for help.", and that
 * reached the writer and the prepared-answers file as the question. The page's own label sits on
 * the frame or on the hidden textarea the editor writes back into, else (Canvas's text entry) in
 * the text shown just before that textarea in its form; with none, the editor keeps its own name
 * (D2L puts the field's label there). A plain text box named nowhere (a Canvas quiz's essay) takes
 * the text shown before it in its form too, not its form name. Invented pages only; no network.
 */
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import { buildTabFieldsScript, parseTabFieldsReport } from '../../electron/services/autofill/browser/tab-fields'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import type { TestSuite } from './suites'

const CHROME = 'Rich text area. Press ALT-0 for help.'

/** A frame whose whole document is the editable region, named by the editor library. */
function frameEditor(id: string, frameAttrs = ''): string {
  return `<div class="editor-shell" role="application"><div class="toolbar"><button type="button" aria-label="Bold">B</button></div>
    <iframe id="${id}_ifr" title="Rich Text Area" ${frameAttrs}></iframe></div>`
}

/** Each frame's body is named by its `data-body` (the editor's own name by default), as the portal's editor names it. */
const writeFrames = `<script>
  document.querySelectorAll('iframe').forEach(function (f) {
    var d = f.contentDocument; d.open();
    d.write('<!doctype html><html><body contenteditable="true" aria-label="' + (f.getAttribute('data-body') || '${CHROME}') + '"></body></html>'); d.close();
  });
</script>`

const PAGE = `<!DOCTYPE html><html><head><title>Editors</title></head><body>
<div role="alert" aria-live="assertive" style="position:absolute;left:-9999px"><div><span> </span></div><div><span> Something went wrong. Check your connection, reload the page, and try again.</span></div></div>
<main>
<p>Week 1: what does the ledger hide? Write about 150 words.</p>
<form id="moodle">
  <div class="fitem"><div class="col"><label for="subject">Subject</label></div><div class="col"><input type="text" id="subject"></div></div>
  <div class="fitem"><div class="col"><label id="msg_label" for="id_message">Message</label></div>
    <div class="col" data-fieldtype="editor"><div><div>
      <textarea id="id_message" name="message[text]" aria-hidden="true" style="display:none"></textarea>
      ${frameEditor('id_message')}
    </div></div></div></div>
</form>
<form id="canvas"><input type="hidden" name="submission[submission_type]" value="online_text_entry">
  <table class="formtable"><tbody><tr><td> Copy and paste or type your submission right here. </td></tr>
  <tr><td><div id="tinymce-parent-of-submission_body"><div style="opacity:0;width:0;height:0;overflow:hidden"><button type="button">Shortcuts</button></div>
  <div><div class="editor-alert">Something went wrong. Check your connection, reload the page, and try again.</div></div>
  <textarea id="submission_body" name="submission[body]" style="display:none"></textarea>
  ${frameEditor('submission_body')}</div></td></tr></tbody></table></form>
<form id="framed"><div>${frameEditor('own', 'aria-label="Reflection paragraph"')}</div></form>
<form id="two"><div><textarea id="t1" style="display:none"></textarea><label for="t1">First</label>
  <textarea id="t2" style="display:none"></textarea><label for="t2">Second</label>
  ${frameEditor('ambiguous')}</div></form>
<form id="d2l"><div><textarea id="d2l-uid-31" aria-hidden="true" style="display:none"></textarea>
  ${frameEditor('d2l-uid-31', 'data-body="Comments"').replace('title="Rich Text Area"', 'title="Comments"')}</div></form>
<form id="inline"><div><label for="notes_ta">Lab notes</label><textarea id="notes_ta" style="display:none"></textarea>
  <div contenteditable="true" aria-label="Rich Text Editor. Editing area: main"></div></div></form>
<form id="page-named"><p>Answer 3 <span id="a3">Explain the trend</span></p>
  <div><textarea id="hidden_a3" style="display:none"></textarea><label for="hidden_a3">Decoy</label>
  <div contenteditable="true" aria-labelledby="a3"></div></div>
  <div contenteditable="true" aria-label="Answer to question 4"></div></form>
<form id="after-field"><label for="title_in">Title</label><input id="title_in" type="text">
  <div><textarea id="body_after" style="display:none"></textarea>${frameEditor('body_after')}</div></form>
<form id="long-text"><p>${'Read the whole chapter before you write, and quote the ledger where it helps your point. '.repeat(3)}</p>
  <div><textarea id="body_long" style="display:none"></textarea>${frameEditor('body_long')}</div></form>
<form id="quiz"><div role="region" aria-label="Question"><span role="heading" aria-level="2">Question 5</span>
  <div class="question_text"><p>In two or three sentences, explain why the cog survived on some routes.</p></div>
  <div class="answers"><div><textarea name="question_5"></textarea></div></div></div>
  <div><input type="text" name="question_6"></div></form>
<div id="no-form"><p>Your answer</p><div><textarea id="body_loose" style="display:none"></textarea>${frameEditor('body_loose')}</div></div>
</main>${writeFrames}</body></html>`

async function extract(win: BrowserWindow): Promise<DomPageSnapshot> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE))
  return JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
}

export const suite: TestSuite = {
  name: 'A rich-text editor field is labelled by the question, not by the editor library',
  run: async (ctx) => {
    const step = (n: string): void => ctx.step?.(n)
    const win = ctx.newWindow()
    const snap = await extract(win)
    const editors = snap.fields.filter((f) => f.kind === 'contenteditable')
    const labels = editors.map((f) => f.label)

    assert.equal(editors.length, 11, `eleven editable regions: ${JSON.stringify(labels)}`)

    step('Moodle: the hidden textarea\'s label[for] names the frame editor')
    assert.equal(labels[0], 'Message')
    step('Canvas text entry: no label anywhere, the text shown just before the box in its form names it (the editor\'s announced error is a message, passed over)')
    assert.equal(labels[1], 'Copy and paste or type your submission right here.')
    step('the frame\'s own label wins over a hidden textarea')
    assert.equal(labels[2], 'Reflection paragraph')
    step('two hidden textareas beside one editor: neither is guessed')
    assert.equal(labels[3], CHROME)
    step('D2L: the portal names the editor\'s body by the field, and an unlabelled textarea does not take it away')
    assert.equal(labels[4], 'Comments')
    step('an editable region in the page (no frame) takes its hidden textarea\'s label')
    assert.equal(labels[5], 'Lab notes')
    step('a label the page gives the region itself still stands')
    assert.equal(labels[6], 'Explain the trend')
    assert.equal(labels[7], 'Answer to question 4')
    step('text before a shown field belongs to that field, not the editor')
    assert.equal(labels[8], CHROME)
    step('a block longer than a label is instructions, not the editor\'s name')
    assert.equal(labels[9], CHROME)
    step('with no form to bound the look, nothing is guessed')
    assert.equal(labels[10], CHROME)

    step('a plain text box the page names nowhere takes the text shown before it, not its form name')
    const plain = snap.fields.filter((f) => f.kind === 'textarea' || f.kind === 'text').map((f) => f.label)
    assert.ok(plain.includes('In two or three sentences, explain why the cog survived on some routes.'), `plain fields: ${JSON.stringify(plain)}`)
    step('a box right after another shown field keeps its form name: the text before belongs to that field')
    assert.ok(plain.includes('question_6'), `plain fields: ${JSON.stringify(plain)}`)
    assert.ok(plain.includes('Subject') && plain.includes('Title'), `plain fields: ${JSON.stringify(plain)}`)

    step('the tab-fields read gives the same labels')
    const report = parseTabFieldsReport(String(await win.webContents.executeJavaScript(buildTabFieldsScript())))
    const tabLabels = (report?.fields ?? []).filter((f) => f.richText).map((f) => f.label)
    assert.ok(tabLabels.includes('Message') && tabLabels.includes('Lab notes'), `tab fields: ${JSON.stringify(tabLabels)}`)
    assert.ok(tabLabels.includes('Comments'), `tab fields: ${JSON.stringify(tabLabels)}`)
    assert.ok(tabLabels.includes('Copy and paste or type your submission right here.'), `tab fields: ${JSON.stringify(tabLabels)}`)
  }
}
