/**
 * A rich-text editor's field is labelled by the question, not by the editor library
 * (field-extractor/labels.ts `editorStandInLabel`). Seen on the local Moodle and Canvas test beds
 * (D-2): the editor's frame document names itself "Rich Text Area. Press ALT-0 for help.", and that
 * reached the writer and the prepared-answers file as the question. The page's own label sits on
 * the frame or on the hidden textarea the editor writes back into; with neither, the editor keeps
 * its own name (D2L puts the field's label there). Invented pages only; no network.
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

const PAGE = `<!DOCTYPE html><html><head><title>Editors</title></head><body><main>
<p>Week 1: what does the ledger hide? Write about 150 words.</p>
<form id="moodle">
  <div class="fitem"><div class="col"><label for="subject">Subject</label></div><div class="col"><input type="text" id="subject"></div></div>
  <div class="fitem"><div class="col"><label id="msg_label" for="id_message">Message</label></div>
    <div class="col" data-fieldtype="editor"><div><div>
      <textarea id="id_message" name="message[text]" aria-hidden="true" style="display:none"></textarea>
      ${frameEditor('id_message')}
    </div></div></div></div>
</form>
<form id="canvas"><div><textarea id="submission_body" name="submission[body]" style="display:none"></textarea>
  ${frameEditor('submission_body')}</div></form>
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

    assert.equal(editors.length, 8, `eight editable regions: ${JSON.stringify(labels)}`)

    step('Moodle: the hidden textarea\'s label[for] names the frame editor')
    assert.equal(labels[0], 'Message')
    step('Canvas submission: no label anywhere on the page, the editor keeps its own name')
    assert.equal(labels[1], CHROME)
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

    step('the tab-fields read gives the same labels')
    const report = parseTabFieldsReport(String(await win.webContents.executeJavaScript(buildTabFieldsScript())))
    const tabLabels = (report?.fields ?? []).filter((f) => f.richText).map((f) => f.label)
    assert.ok(tabLabels.includes('Message') && tabLabels.includes('Lab notes'), `tab fields: ${JSON.stringify(tabLabels)}`)
    assert.ok(tabLabels.includes('Comments'), `tab fields: ${JSON.stringify(tabLabels)}`)
  }
}
