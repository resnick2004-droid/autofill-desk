import { ACCENT_RGB, DEFAULT_VISUAL, type DomAnswerAction, type DomVisualConfig } from './types'
import { hasFormatting, markupPlainText, parseMarkup, type MarkupBlock } from '../format/markup'

/**
 * A text answer with the writer's markup read once (format/markup.ts): `rich` is what a rich-text box
 * is built from, `plain` what the typing animation shows. Absent when the text has no formatting
 * or cannot be carried faithfully; plain boxes (textarea, input) always take `value` as it is.
 */
type RichAnswer = DomAnswerAction & { rich?: MarkupBlock[]; plain?: string }

function withRich(answer: DomAnswerAction): RichAnswer {
  if (answer.action !== 'fill' || typeof answer.value !== 'string' || !answer.value) return answer
  const blocks = parseMarkup(answer.value)
  if (!blocks || blocks.length === 0 || !hasFormatting(blocks, answer.value)) return answer
  return { ...answer, rich: blocks, plain: markupPlainText(blocks) }
}

/**
 * Page-side writer of a rich-text (contenteditable) box. With `rich` blocks it builds the box's own
 * elements (paragraphs, headings, lists, emphasis, links, tables) node by node — never innerHTML.
 * Without them: blank-line-separated paragraphs become <p> elements so a multi-paragraph post
 * doesn't collapse into one block; single-line text stays plain.
 */
const RICH_TEXT_WRITER_JS = String.raw`
  function buildRichBlocks(doc, el, blocks) {
    function addRuns(parent, runs) {
      for (var i = 0; i < runs.length; i++) {
        var r = runs[i];
        if (r.br) { parent.appendChild(doc.createElement('br')); continue; }
        var node = doc.createTextNode(r.text);
        var tags = [];
        if (r.code) tags.push('code');
        if (r.strike) tags.push('s');
        if (r.italic) tags.push('em');
        if (r.bold) tags.push('strong');
        if (r.href) tags.push('a');
        for (var t = 0; t < tags.length; t++) {
          var w = doc.createElement(tags[t]);
          w.appendChild(node);
          node = w;
        }
        if (r.href) node.setAttribute('href', r.href);
        parent.appendChild(node);
      }
    }
    function block(tag, runs, parent) {
      var n = doc.createElement(tag);
      addRuns(n, runs || []);
      (parent || el).appendChild(n);
      return n;
    }
    var open = [];
    for (var b = 0; b < blocks.length; b++) {
      var bl = blocks[b];
      if (bl.kind === 'item') {
        while (open.length > bl.depth + 1) open.pop();
        if (open.length === bl.depth + 1 && open[bl.depth].id !== bl.listId) open.pop();
        while (open.length < bl.depth + 1) {
          var host = open.length > 0 && open[open.length - 1].li ? open[open.length - 1].li : el;
          var list = doc.createElement(bl.ordered ? 'ol' : 'ul');
          if (bl.ordered && bl.number !== 1 && open.length === bl.depth) list.setAttribute('start', String(bl.number));
          host.appendChild(list);
          open.push({ list: list, id: open.length === bl.depth ? bl.listId : -1, li: null });
        }
        var li = doc.createElement('li');
        addRuns(li, bl.runs);
        open[bl.depth].list.appendChild(li);
        open[bl.depth].li = li;
        continue;
      }
      if (bl.kind === 'paragraph' && bl.indent && open.length >= bl.indent && open[bl.indent - 1].li) {
        while (open.length > bl.indent) open.pop();
        block('p', bl.runs, open[bl.indent - 1].li);
        continue;
      }
      open = [];
      if (bl.kind === 'heading') {
        block('h' + Math.min(6, Math.max(3, bl.level + 1)), bl.runs);
      } else if (bl.kind === 'paragraph') {
        if (bl.quote) block('p', bl.runs, block('blockquote', []));
        else block('p', bl.runs);
      } else if (bl.kind === 'code') {
        var pre = doc.createElement('pre');
        pre.appendChild(doc.createTextNode(bl.text));
        el.appendChild(pre);
      } else if (bl.kind === 'table') {
        var table = doc.createElement('table');
        var body = doc.createElement('tbody');
        table.appendChild(body);
        for (var r2 = 0; r2 < bl.rows.length; r2++) {
          var tr = doc.createElement('tr');
          for (var c = 0; c < bl.rows[r2].length; c++) block(bl.header && r2 === 0 ? 'th' : 'td', bl.rows[r2][c], tr);
          body.appendChild(tr);
        }
        el.appendChild(table);
      }
    }
  }
  function writeRichText(el, value, rich) {
    try { el.setAttribute('data-af-written', '1'); } catch (e) {}
    var text = String(value == null ? '' : value);
    var doc = el.ownerDocument || document;
    if (rich && rich.length) {
      while (el.firstChild) el.removeChild(el.firstChild);
      buildRichBlocks(doc, el, rich);
      return;
    }
    if (text.indexOf('\n') < 0) { el.textContent = text; return; }
    while (el.firstChild) el.removeChild(el.firstChild);
    var paras = text.split(/\n{2,}/);
    for (var pi = 0; pi < paras.length; pi++) {
      var p = doc.createElement('p');
      var lines = paras[pi].split('\n');
      for (var li2 = 0; li2 < lines.length; li2++) {
        if (li2 > 0) p.appendChild(doc.createElement('br'));
        p.appendChild(doc.createTextNode(lines[li2]));
      }
      el.appendChild(p);
    }
  }
`

export function buildFillerScript(answers: DomAnswerAction[]): string {
  const payloadJson = JSON.stringify(answers.map(withRich)).replace(/[\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16)}`
  )

  return `(function(){
  var ATTR = 'data-af-id';
  var ACTIONS = ${payloadJson};
  var filled = [];
  var failed = [];
  ${RICH_TEXT_WRITER_JS}

  function norm(s) {
    return String(s || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim().toLowerCase();
  }

  function findById(root, id) {
    var sel = '[' + ATTR + '="' + id.replace(/"/g, '\\\\"') + '"]';
    var found = root.querySelector ? root.querySelector(sel) : null;
    if (found) return found;
    // Search open shadow roots
    var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.shadowRoot) {
        var sr = findById(el.shadowRoot, id);
        if (sr) return sr;
      }
      if (el.tagName === 'IFRAME') {
        try {
          if (el.contentDocument) {
            var fr = findById(el.contentDocument, id);
            if (fr) return fr;
          }
        } catch (e) {}
      }
    }
    return null;
  }

  function setNativeValue(el, value) {
    // Marks text the app wrote: a tab holding it unsaved is never navigated away (page-dialog guard)
    try { el.setAttribute('data-af-written', '1'); } catch (e) {}
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var proto = el.tagName === 'TEXTAREA'
      ? win.HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? win.HTMLSelectElement.prototype
        : win.HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, value);
    } else {
      el.value = value;
    }
  }

  function fireEvents(el, types) {
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    for (var i = 0; i < types.length; i++) {
      var t = types[i];
      var ev;
      if (t === 'keydown' || t === 'keypress' || t === 'keyup') {
        ev = typeof win.KeyboardEvent === 'function'
          ? new win.KeyboardEvent(t, { bubbles: true, cancelable: true, key: '0' })
          : new win.Event(t, { bubbles: true, cancelable: true });
      } else if (t === 'input' && typeof win.InputEvent === 'function') {
        ev = new win.InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText' });
      } else {
        ev = new win.Event(t, { bubbles: true, cancelable: true });
      }
      el.dispatchEvent(ev);
    }
  }
  function fireMouse(el, type) {
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var ev = typeof win.MouseEvent === 'function'
      ? new win.MouseEvent(type, { bubbles: true, cancelable: true, view: win })
      : new win.Event(type, { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
  }
  function writeChoiceControl(el) {
    el.focus && el.focus();
    fireMouse(el, 'pointerdown');
    fireMouse(el, 'mousedown');
    fireMouse(el, 'pointerup');
    fireMouse(el, 'mouseup');
    if (!el.checked) {
      el.click();
      if (!el.checked) {
        el.checked = true;
      }
    }
    fireEvents(el, ['input', 'change', 'focusout', 'blur']);
    if (el.form) {
      try { fireEvents(el.form, ['change']); } catch (e) {}
    }
  }
  function writeTextControl(el, value, isFinal) {
    try { el.setAttribute('data-af-written', '1'); } catch (e) {}
    el.focus && el.focus();
    if (isFinal) {
      try { el.click && el.click(); } catch (e) {}
      try { if (typeof el.select === 'function') el.select(); } catch (e) {}
      var usedExec = false;
      try {
        if (el.ownerDocument && typeof el.ownerDocument.execCommand === 'function') {
          usedExec = el.ownerDocument.execCommand('insertText', false, value);
        }
      } catch (e) {}
      if (!usedExec || String(el.value || '') !== String(value)) {
        setNativeValue(el, value);
      }
      fireEvents(el, ['keydown', 'keypress', 'input', 'keyup', 'change', 'focusout', 'blur']);
    } else {
      setNativeValue(el, value);
      fireEvents(el, ['keydown', 'input', 'keyup']);
    }
  }

  for (var i = 0; i < ACTIONS.length; i++) {
    var item = ACTIONS[i];
    if (!item || item.action === 'skip') continue;

    // For radio groups, Gemini returns the chosen option id in item.value (e.g. "af_5_2" or "f1_af_5_2")
    var targetId = item.action === 'check' && item.value && /^(?:[a-zA-Z0-9]+_)?af_\\d+_\\d+$/.test(item.value)
      ? item.value
      : item.id;

    var el = findById(document, targetId);
    if (!el) {
      failed.push({ id: item.id, reason: 'Element not found in DOM' });
      continue;
    }

    try {
      var tag = el.tagName;

      if (tag === 'SELECT') {
        var targetNorm = norm(item.value);
        var opts = Array.from(el.options || []);
        var match =
          opts.find(function(o) { return o.value === item.value || norm(o.textContent) === targetNorm; }) ||
          opts.find(function(o) { return norm(o.value) === targetNorm; }) ||
          opts.find(function(o) { return norm(o.textContent).indexOf(targetNorm) !== -1 || targetNorm.indexOf(norm(o.textContent)) !== -1; });
        if (!match) {
          failed.push({ id: item.id, reason: 'Option "' + item.value + '" not found in dropdown' });
          continue;
        }
        setNativeValue(el, match.value);
        el.selectedIndex = opts.indexOf(match);
        fireEvents(el, ['input', 'change', 'blur']);
        if (el.value === match.value) {
          filled.push({ id: item.id, label: item.id, value: (match.textContent || match.value).trim() });
        } else {
          failed.push({ id: item.id, reason: 'Dropdown value did not persist' });
        }
        continue;
      }

      if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
        if (!el.checked) {
          el.click();
          if (!el.checked) {
            el.checked = true;
            fireEvents(el, ['input', 'change']);
          }
        }
        if (el.checked) {
          filled.push({ id: item.id, label: item.id, value: item.value || 'checked' });
        } else {
          failed.push({ id: item.id, reason: 'Radio/checkbox did not stay checked' });
        }
        continue;
      }

      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        el.focus && el.focus();
        setNativeValue(el, item.value);
        fireEvents(el, ['input', 'change', 'blur']);
        if (norm(el.value) === norm(item.value) || String(el.value).length > 0) {
          filled.push({ id: item.id, label: item.id, value: String(el.value) });
        } else {
          failed.push({ id: item.id, reason: 'Input value did not persist' });
        }
        continue;
      }

      if (el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox') {
        el.focus && el.focus();
        writeRichText(el, item.value, item.rich);
        fireEvents(el, ['input', 'change', 'blur']);
        if (norm(el.textContent).length > 0) {
          filled.push({ id: item.id, label: item.id, value: item.value });
        } else {
          failed.push({ id: item.id, reason: 'Rich text box remained empty' });
        }
        continue;
      }

      failed.push({ id: item.id, reason: 'Unsupported element type: ' + tag });
    } catch (e) {
      failed.push({ id: item.id, reason: String(e && e.message || e) });
    }
  }

  return JSON.stringify({ filled: filled, failed: failed });
})()`
}

/**
 * Shared helper snippet for locating tagged elements (including Shadow DOM & same-origin iframes),
 * applying React/Vue/Angular-safe native values, and rendering a clean blue -> emerald highlight glow.
 */
function buildVisualHelpers(visual: DomVisualConfig = DEFAULT_VISUAL): string {
  const rgb = ACCENT_RGB[visual.accent] || ACCENT_RGB.blue
  const cfg = JSON.stringify({
    speed: visual.speed,
    showGlow: visual.showGlow,
    scrollToField: visual.scrollToField,
    rgb
  })

  return `
  var ATTR = 'data-af-id';
  var VIS = ${cfg};
  function norm(s) {
    return String(s || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim().toLowerCase();
  }
  function findById(root, id) {
    var sel = '[' + ATTR + '="' + id.replace(/"/g, '\\\\"') + '"]';
    var found = root.querySelector ? root.querySelector(sel) : null;
    if (found) return found;
    var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.shadowRoot) { var sr = findById(el.shadowRoot, id); if (sr) return sr; }
      if (el.tagName === 'IFRAME') {
        try { if (el.contentDocument) { var fr = findById(el.contentDocument, id); if (fr) return fr; } } catch (e) {}
      }
    }
    return null;
  }
  function setNativeValue(el, value) {
    // Marks text the app wrote: a tab holding it unsaved is never navigated away (page-dialog guard)
    try { el.setAttribute('data-af-written', '1'); } catch (e) {}
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var proto = el.tagName === 'TEXTAREA'
      ? win.HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? win.HTMLSelectElement.prototype
        : win.HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && typeof desc.set === 'function') desc.set.call(el, value);
    else el.value = value;
  }
  function fireEvents(el, types) {
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    for (var i = 0; i < types.length; i++) {
      var t = types[i];
      var ev;
      if (t === 'keydown' || t === 'keypress' || t === 'keyup') {
        ev = typeof win.KeyboardEvent === 'function'
          ? new win.KeyboardEvent(t, { bubbles: true, cancelable: true, key: '0' })
          : new win.Event(t, { bubbles: true, cancelable: true });
      } else if (t === 'input' && typeof win.InputEvent === 'function') {
        ev = new win.InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText' });
      } else {
        ev = new win.Event(t, { bubbles: true, cancelable: true });
      }
      el.dispatchEvent(ev);
    }
  }
  function fireMouse(el, type) {
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var ev = typeof win.MouseEvent === 'function'
      ? new win.MouseEvent(type, { bubbles: true, cancelable: true, view: win })
      : new win.Event(type, { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
  }
  function writeChoiceControl(el) {
    el.focus && el.focus();
    fireMouse(el, 'pointerdown');
    fireMouse(el, 'mousedown');
    fireMouse(el, 'pointerup');
    fireMouse(el, 'mouseup');
    if (!el.checked) {
      el.click();
      if (!el.checked) {
        el.checked = true;
      }
    }
    fireEvents(el, ['input', 'change', 'focusout', 'blur']);
    if (el.form) {
      try { fireEvents(el.form, ['change']); } catch (e) {}
    }
  }
  function writeTextControl(el, value, isFinal) {
    try { el.setAttribute('data-af-written', '1'); } catch (e) {}
    el.focus && el.focus();
    if (isFinal) {
      try { el.click && el.click(); } catch (e) {}
      try { if (typeof el.select === 'function') el.select(); } catch (e) {}
      var usedExec = false;
      try {
        if (el.ownerDocument && typeof el.ownerDocument.execCommand === 'function') {
          usedExec = el.ownerDocument.execCommand('insertText', false, value);
        }
      } catch (e) {}
      if (!usedExec || String(el.value || '') !== String(value)) {
        setNativeValue(el, value);
      }
      fireEvents(el, ['keydown', 'keypress', 'input', 'keyup', 'change', 'focusout', 'blur']);
    } else {
      setNativeValue(el, value);
      fireEvents(el, ['keydown', 'input', 'keyup']);
    }
  }
  ${RICH_TEXT_WRITER_JS}
  function getHighlightTarget(el) {
    if (el.tagName === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
      var lbl = el.closest && el.closest('label');
      if (lbl) return lbl;
    }
    if (el.closest) {
      var mq = el.closest('.mq-editable-field');
      if (mq) return mq;
    }
    return el;
  }
  function beginGlow(el) {
    var box = getHighlightTarget(el);
    var saved = {
      box: box,
      active: VIS.showGlow,
      transition: box.style.transition,
      boxShadow: box.style.boxShadow,
      borderRadius: box.style.borderRadius,
      backgroundColor: box.style.backgroundColor
    };
    if (VIS.showGlow) {
      box.style.transition = 'box-shadow 180ms ease, background-color 180ms ease';
      if (!box.style.borderRadius) box.style.borderRadius = '6px';
      box.style.boxShadow = '0 0 0 3px rgba(' + VIS.rgb + ', 0.58)';
      box.style.backgroundColor = 'rgba(' + VIS.rgb + ', 0.09)';
    }
    if (VIS.scrollToField) {
      try {
        box.scrollIntoView({ behavior: VIS.speed === 'instant' ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
      } catch (e) {}
    }
    return saved;
  }
  function finishGlow(saved, ok) {
    if (!saved.active) return;
    var box = saved.box;
    box.style.boxShadow = ok
      ? '0 0 0 3px rgba(62, 207, 142, 0.65)'
      : '0 0 0 3px rgba(242, 85, 90, 0.65)';
    box.style.backgroundColor = ok
      ? 'rgba(62, 207, 142, 0.12)'
      : 'rgba(242, 85, 90, 0.10)';
    setTimeout(function() {
      box.style.boxShadow = saved.boxShadow;
      box.style.backgroundColor = saved.backgroundColor;
      setTimeout(function() {
        box.style.transition = saved.transition;
        box.style.borderRadius = saved.borderRadius;
      }, 200);
    }, VIS.speed === 'fast' ? 220 : 340);
  }
  function resolveTargetId(item) {
    return item.action === 'check' && item.value && /^(?:[a-zA-Z0-9]+_)?af_\\d+_\\d+$/.test(item.value)
      ? item.value
      : item.id;
  }
  function computeTypePlan(text) {
    var chars = Array.from(String(text || ''));
    var len = chars.length;
    if (VIS.speed === 'instant') return { chars: chars, chunkSize: Math.max(1, len), stepMs: 0, leadMs: 0, tailMs: 20 };
    if (VIS.speed === 'fast') {
      if (len <= 16) return { chars: chars, chunkSize: 2, stepMs: 14, leadMs: 65, tailMs: 70 };
      return { chars: chars, chunkSize: Math.max(3, Math.ceil(len / 22)), stepMs: 12, leadMs: 65, tailMs: 70 };
    }
    if (len <= 14) return { chars: chars, chunkSize: 1, stepMs: 28, leadMs: 135, tailMs: 140 };
    if (len <= 45) return { chars: chars, chunkSize: 2, stepMs: 22, leadMs: 135, tailMs: 140 };
    var stepMs = 18;
    var chunkSize = Math.max(2, Math.ceil(len / 48));
    return { chars: chars, chunkSize: chunkSize, stepMs: stepMs, leadMs: 135, tailMs: 140 };
  }
`
}

/**
 * Async in-page animated single-field filler for Electron's built-in AutoFill Browser
 * (where executeJavaScript natively awaits the returned Promise).
 */
export function buildSingleFieldAsyncScript(
  answer: DomAnswerAction,
  visual: DomVisualConfig = DEFAULT_VISUAL
): string {
  const itemJson = JSON.stringify(withRich(answer)).replace(/[\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16)}`
  )

  return `(async function(){
  ${buildVisualHelpers(visual)}
  function wait(ms) { return ms > 0 ? new Promise(function(r) { setTimeout(r, ms); }) : Promise.resolve(); }

  var item = ${itemJson};
  var el = findById(document, resolveTargetId(item));
  if (!el) return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Element not found in DOM' });

  var leadMs = VIS.speed === 'instant' ? 0 : (VIS.speed === 'fast' ? 65 : 140);
  var tailMs = VIS.speed === 'instant' ? 20 : (VIS.speed === 'fast' ? 75 : 160);
  var saved = beginGlow(el);
  await wait(leadMs);

  try {
    var tag = el.tagName;

    if (tag === 'SELECT') {
      var targetNorm = norm(item.value);
      var opts = Array.from(el.options || []);
      var match =
        opts.find(function(o) { return o.value === item.value || norm(o.textContent) === targetNorm; }) ||
        opts.find(function(o) { return norm(o.value) === targetNorm; }) ||
        opts.find(function(o) { return norm(o.textContent).indexOf(targetNorm) !== -1 || targetNorm.indexOf(norm(o.textContent)) !== -1; });
      if (!match) {
        finishGlow(saved, false);
        return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Option not found in dropdown' });
      }
      el.focus && el.focus();
      fireMouse(el, 'mousedown');
      setNativeValue(el, match.value);
      el.selectedIndex = opts.indexOf(match);
      fireEvents(el, ['input', 'change', 'focusout', 'blur']);
      if (el.form) {
        try { fireEvents(el.form, ['change']); } catch (e) {}
      }
      var selOk = el.value === match.value;
      finishGlow(saved, selOk);
      await wait(tailMs);
      return JSON.stringify({
        ok: selOk,
        id: item.id,
        value: selOk ? (match.textContent || match.value).trim() : '',
        reason: selOk ? undefined : 'Dropdown value did not persist'
      });
    }

    if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
      writeChoiceControl(el);
      var chkOk = Boolean(el.checked);
      finishGlow(saved, chkOk);
      await wait(tailMs);
      return JSON.stringify({
        ok: chkOk,
        id: item.id,
        value: chkOk ? (item.value || 'checked') : '',
        reason: chkOk ? undefined : 'Radio/checkbox did not stay checked'
      });
    }

    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      el.focus && el.focus();
      var plan = computeTypePlan(item.value);
      if (plan.stepMs > 0) {
        var built = '';
        for (var i = 0; i < plan.chars.length; i += plan.chunkSize) {
          built += plan.chars.slice(i, i + plan.chunkSize).join('');
          writeTextControl(el, built, false);
          await wait(plan.stepMs);
        }
      }
      writeTextControl(el, item.value, true);
      var inpOk = norm(el.value) === norm(item.value) || String(el.value).length > 0;
      finishGlow(saved, inpOk);
      await wait(plan.tailMs);
      return JSON.stringify({
        ok: inpOk,
        id: item.id,
        value: String(el.value || ''),
        reason: inpOk ? undefined : 'Input value did not persist'
      });
    }

    if (el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox') {
      el.focus && el.focus();
      var cePlan = computeTypePlan(item.plain || item.value);
      if (cePlan.stepMs > 0) {
        var ceBuilt = '';
        for (var j = 0; j < cePlan.chars.length; j += cePlan.chunkSize) {
          ceBuilt += cePlan.chars.slice(j, j + cePlan.chunkSize).join('');
          el.textContent = ceBuilt;
          fireEvents(el, ['input']);
          await wait(cePlan.stepMs);
        }
      }
      writeRichText(el, item.value, item.rich);
      fireEvents(el, ['input', 'change', 'blur']);
      var ceOk = norm(el.textContent).length > 0;
      finishGlow(saved, ceOk);
      await wait(cePlan.tailMs);
      return JSON.stringify({
        ok: ceOk,
        id: item.id,
        value: String(el.textContent || ''),
        reason: ceOk ? undefined : 'Rich text box remained empty'
      });
    }

    finishGlow(saved, false);
    return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Unsupported element type: ' + tag });
  } catch (e) {
    finishGlow(saved, false);
    return JSON.stringify({ ok: false, id: item.id, value: '', reason: String(e && e.message || e) });
  }
})()`
}

/**
 * Synchronous starter script for external macOS Chrome/Safari (AppleScript doesn't await Promises).
 * Schedules the smooth glow + character-by-character typing inside the page and returns the exact
 * animation duration in ms so Node waits and then calls buildSingleFieldVerifyScript.
 */
export function buildSingleFieldAnimateStartScript(
  answer: DomAnswerAction,
  visual: DomVisualConfig = DEFAULT_VISUAL
): string {
  const itemJson = JSON.stringify(withRich(answer)).replace(/[\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16)}`
  )

  return `(function(){
  ${buildVisualHelpers(visual)}
  var item = ${itemJson};
  var el = findById(document, resolveTargetId(item));
  if (!el) return JSON.stringify({ ok: false, reason: 'Element not found in DOM' });

  var saved = beginGlow(el);
  var tag = el.tagName;
  var leadMs = VIS.speed === 'instant' ? 0 : (VIS.speed === 'fast' ? 60 : 120);
  var quickTotal = VIS.speed === 'instant' ? 60 : (VIS.speed === 'fast' ? 150 : 280);

  if (tag === 'SELECT') {
    var applySel = function() {
      var targetNorm = norm(item.value);
      var opts = Array.from(el.options || []);
      var match =
        opts.find(function(o) { return o.value === item.value || norm(o.textContent) === targetNorm; }) ||
        opts.find(function(o) { return norm(o.value) === targetNorm; }) ||
        opts.find(function(o) { return norm(o.textContent).indexOf(targetNorm) !== -1 || targetNorm.indexOf(norm(o.textContent)) !== -1; });
      if (match) {
        el.focus && el.focus();
        fireMouse(el, 'mousedown');
        setNativeValue(el, match.value);
        el.selectedIndex = opts.indexOf(match);
        fireEvents(el, ['input', 'change', 'focusout', 'blur']);
        if (el.form) {
          try { fireEvents(el.form, ['change']); } catch (e) {}
        }
        finishGlow(saved, el.value === match.value);
      } else {
        finishGlow(saved, false);
      }
    };
    if (leadMs === 0) applySel();
    else setTimeout(applySel, leadMs);
    return JSON.stringify({ ok: true, durationMs: quickTotal });
  }

  if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
    var applyChk = function() {
      writeChoiceControl(el);
      finishGlow(saved, Boolean(el.checked));
    };
    if (leadMs === 0) applyChk();
    else setTimeout(applyChk, leadMs);
    return JSON.stringify({ ok: true, durationMs: quickTotal });
  }

  if (tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox') {
    var isCE = tag !== 'INPUT' && tag !== 'TEXTAREA';
    var plan = computeTypePlan(isCE && item.plain ? item.plain : item.value);
    if (plan.stepMs === 0) {
      el.focus && el.focus();
      if (isCE) {
        writeRichText(el, item.value, item.rich);
        fireEvents(el, ['keydown', 'input', 'keyup', 'change', 'focusout', 'blur']);
      } else {
        writeTextControl(el, item.value, true);
      }
      var okInst = isCE ? norm(el.textContent).length > 0 : (norm(el.value) === norm(item.value) || String(el.value).length > 0);
      finishGlow(saved, okInst);
      return JSON.stringify({ ok: true, durationMs: 60 });
    }

    var idx = 0;
    var built = '';
    var totalSteps = Math.max(1, Math.ceil(plan.chars.length / plan.chunkSize));
    var totalMs = plan.leadMs + totalSteps * plan.stepMs + plan.tailMs;

    setTimeout(function() {
      el.focus && el.focus();
      var timer = setInterval(function() {
        built += plan.chars.slice(idx, idx + plan.chunkSize).join('');
        idx += plan.chunkSize;
        if (isCE) {
          el.textContent = built;
          fireEvents(el, ['input']);
        } else {
          writeTextControl(el, built, false);
        }

        if (idx >= plan.chars.length) {
          clearInterval(timer);
          if (isCE) {
            writeRichText(el, item.value, item.rich);
            fireEvents(el, ['keydown', 'input', 'keyup', 'change', 'focusout', 'blur']);
          } else {
            writeTextControl(el, item.value, true);
          }
          var ok = isCE ? norm(el.textContent).length > 0 : (norm(el.value) === norm(item.value) || String(el.value).length > 0);
          finishGlow(saved, ok);
        }
      }, plan.stepMs);
    }, plan.leadMs);

    return JSON.stringify({ ok: true, durationMs: totalMs });
  }

  finishGlow(saved, false);
  return JSON.stringify({ ok: false, reason: 'Unsupported element type: ' + tag });
})()`
}

export function buildSingleFieldVerifyScript(answer: DomAnswerAction): string {
  const itemJson = JSON.stringify(answer).replace(/[\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16)}`
  )

  return `(function(){
  ${buildVisualHelpers(DEFAULT_VISUAL)}
  var item = ${itemJson};
  var el = findById(document, resolveTargetId(item));
  if (!el) return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Element not found' });
  var tag = el.tagName;
  if (tag === 'SELECT') {
    var sel = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
    var ok = Boolean(sel && sel.value);
    return JSON.stringify({ ok: ok, id: item.id, value: ok ? (sel.textContent || sel.value).trim() : '', reason: ok ? undefined : 'Dropdown not selected' });
  }
  if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
    var cOk = Boolean(el.checked);
    return JSON.stringify({ ok: cOk, id: item.id, value: cOk ? (item.value || 'checked') : '', reason: cOk ? undefined : 'Did not stay checked' });
  }
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    var iOk = String(el.value || '').trim().length > 0;
    return JSON.stringify({ ok: iOk, id: item.id, value: String(el.value || ''), reason: iOk ? undefined : 'Input remained empty' });
  }
  var txt = String(el.textContent || '').trim();
  return JSON.stringify({ ok: txt.length > 0, id: item.id, value: txt, reason: txt.length > 0 ? undefined : 'Box remained empty' });
})()`
}


