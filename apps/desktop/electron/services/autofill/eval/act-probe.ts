/**
 * Read-only diagnosis of a saved after-click state in the eval item tab (eval/runner.ts logs it after
 * each replayed click). It answers "the editor's frame is back and editable — why doesn't the product
 * see it?" with counts, sizes and rule names only: no page text, labels, ids or addresses.
 *
 * The walk verdict mirrors the product extractor's own skip rules (browser/dom-extractor.ts: `walk`,
 * `isHidden`, `handleControl`, the contenteditable branch), applied to the DOM parent chain the
 * extractor follows (light DOM parents, then the shadow host). The product's verdict comes from
 * running the product extractor itself and the same snapshot filters `recaptureBrowserDomSnapshot`
 * applies; running it only re-tags fields, which the product's next extraction clears and redoes.
 */
import { buildExtractorScript } from '../browser/dom-extractor'
import type { DomFieldDescriptor, DomPageSnapshot } from '../browser/types'
import { stripNonAnswerControls } from '../portal/safety/non-answer-controls'
import { findWritingEditor } from '../portal/writing/open-writing'
import { stripSelfTrackingControls } from '../portal/safety/self-tracking'
import type { ActServing } from './case-pages'

/** In-page probe (single expression returning JSON). Rule names match the extractor's checks. */
export const ACT_STATE_PROBE = `(function(){
  var SENSITIVE_RE = /password|passcode|otp|2fa|cvv|cvc|card.?num|credit.?card|ssn|social.?security|captcha|recaptcha|turnstile|hcaptcha/i;
  var IGNORE = { SCRIPT:1, STYLE:1, NOSCRIPT:1, TEMPLATE:1, META:1, LINK:1, HEAD:1 };
  var frames = [], readable = 0, editableBodies = 0, editableElements = 0, roots = 0;
  function collect(root){
    var all = root.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.shadowRoot) { roots++; collect(el.shadowRoot); }
      var tag = el.tagName;
      if (tag === 'IFRAME' || tag === 'FRAME') frames.push(el);
      else if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) editableElements++;
    }
  }
  collect(document);
  function size(r){ return r ? Math.round(r.width) + 'x' + Math.round(r.height) : '?'; }
  function clean(s){ return String(s || '').replace(/\\u00a0/g, ' ').replace(/[ \\t\\r\\n]+/g, ' ').trim(); }
  function hiddenRule(el){
    if (el.hidden) return 'hidden attribute';
    if (el.getAttribute('aria-hidden') === 'true') return 'aria-hidden';
    var win = el.ownerDocument && el.ownerDocument.defaultView;
    var cs = win && win.getComputedStyle(el);
    if (!cs) return '';
    if (cs.display === 'none') return 'display none';
    if (cs.visibility === 'hidden') return 'visibility hidden';
    if (cs.opacity === '0') return 'opacity 0';
    return '';
  }
  function earlyStop(el){
    var tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return 'inside a form control';
    if (el.isContentEditable) return 'inside an editable ancestor';
    if ((el.getAttribute('role') || '').toLowerCase() === 'textbox') return 'inside a role=textbox ancestor';
    if (tag === 'IMG' || tag === 'CANVAS') return 'inside an image';
    if ((el.classList && el.classList.contains('katex')) || tag === 'MATH') return 'inside math';
    if (el.classList && (el.classList.contains('MathJax') || tag === 'MJX-CONTAINER')) return 'inside math';
    if (el.classList && el.classList.contains('mq-editable-field')) return 'inside a math input';
    return '';
  }
  function undefinedCustom(el){
    var n = el.localName || '';
    try { return n.indexOf('-') > 0 && !(el.ownerDocument.defaultView.customElements.get(n)); } catch (e) { return false; }
  }
  var details = [];
  for (var f = 0; f < frames.length; f++) {
    var fr = frames[f], d = null;
    try { d = fr.contentDocument; } catch (e) { d = null; }
    if (!d || !d.body) continue;
    readable++;
    var body = d.body;
    var editable = body.isContentEditable || String(d.designMode).toLowerCase() === 'on';
    if (!editable) continue;
    editableBodies++;
    if (details.length >= 3) continue;
    // DOM parent chain from the frame up to the document body (light parents, then shadow hosts)
    var chain = [], cur = fr, hosts = 0;
    while (cur && cur.nodeType === 1) {
      chain.push(cur);
      if (cur === document.body || cur === document.documentElement) break;
      var next = cur.parentElement;
      if (!next && cur.getRootNode) { var rn = cur.getRootNode(); next = rn && rn.host ? rn.host : null; if (next) hosts++; }
      cur = next;
    }
    var top = chain.length && chain[chain.length - 1] === document.documentElement ? chain.length - 1 : chain.length;
    var undef = 0, marked = 0, stop = null;
    // The extractor walks top-down from document.body: the first rule hit from the top decides
    for (var k = top - 1; k >= 0; k--) {
      var el = chain[k];
      if (undefinedCustom(el)) undef++;
      if (el.hasAttribute('data-af-h')) marked++;
      if (stop) continue;
      var rule = IGNORE[el.tagName] ? 'ignored tag' : hiddenRule(el);
      if (!rule && k > 0) rule = earlyStop(el);
      if (rule) stop = { depth: k, rule: rule, custom: (el.localName || '').indexOf('-') > 0, undef: undefinedCustom(el), marked: el.hasAttribute('data-af-h'), isFrame: k === 0 };
    }
    var bodyRule = '';
    if (!stop) {
      bodyRule = hiddenRule(body);
      if (!bodyRule && (body.disabled || body.readOnly)) bodyRule = 'disabled or read-only';
      if (!bodyRule) {
        var sig = [body.getAttribute('name'), body.id, body.getAttribute('autocomplete'), body.getAttribute('aria-label')].join(' ');
        if (SENSITIVE_RE.test(sig)) bodyRule = 'sensitive name';
      }
    }
    var inner = String(body.innerText || ''), whole = String(body.textContent || '');
    var value = clean(inner || whole);
    if (!stop && !bodyRule && value) bodyRule = 'body already has text (counted as answered, not a field)';
    var fcs = fr.ownerDocument.defaultView.getComputedStyle(fr);
    details.push({
      frame: size(fr.getBoundingClientRect()), frameDisplay: fcs.display, frameVisibility: fcs.visibility,
      body: size(body.getBoundingClientRect()), innerChars: clean(inner).length, textChars: clean(whole).length,
      ancestors: top, hosts: hosts, undefinedCustom: undef, marked: marked,
      stop: stop, bodyRule: bodyRule
    });
  }
  return JSON.stringify({ frames: frames.length, readable: readable, editableBodies: editableBodies, editableElements: editableElements, roots: roots, details: details });
})()`

interface ProbeDetail {
  frame: string
  frameDisplay: string
  frameVisibility: string
  body: string
  innerChars: number
  textChars: number
  ancestors: number
  hosts: number
  undefinedCustom: number
  marked: number
  stop: { depth: number; rule: string; custom: boolean; undef: boolean; marked: boolean; isFrame: boolean } | null
  bodyRule: string
}

const kindCounts = (fields: DomFieldDescriptor[]): string => {
  const by = new Map<string, number>()
  for (const f of fields) by.set(f.kind, (by.get(f.kind) ?? 0) + 1)
  return by.size ? [...by].map(([k, n]) => `${k} ${n}`).join(', ') : 'none'
}

/** One verdict per editable frame body: where the extractor's walk stops, or why the body is no field. */
function frameVerdict(d: ProbeDetail, i: number): string {
  const where = d.stop
    ? `walker stops ${d.stop.isFrame ? 'at the frame element' : `at ancestor ${d.stop.depth} of ${d.ancestors}`}` +
      `${d.stop.custom ? ` (custom element${d.stop.undef ? ', not defined' : ''})` : ''}${d.stop.marked ? ' (capture hidden mark)' : ''}: ${d.stop.rule}`
    : d.bodyRule
      ? `walker reaches the body; not a field: ${d.bodyRule}`
      : 'walker reaches the body; field expected'
  return (
    `editor frame ${i + 1}: frame ${d.frame} (${d.frameDisplay}, ${d.frameVisibility}), body ${d.body}, ` +
    `text ${d.innerChars}/${d.textChars} chars (rendered/all), ${d.ancestors} ancestor(s) across ${d.hosts} shadow host(s), ` +
    `${d.undefinedCustom} undefined custom element(s), ${d.marked} hidden mark(s); ${where}`
  )
}

/** The act-state line: frames put back, what the tab holds, per-frame walk verdicts, the product's fields. */
export async function describeActState(exec: (js: string) => Promise<string>, serving: ActServing): Promise<string> {
  const { saved, injected, framesInPage } = serving.inline
  const parts: string[] = [
    saved ? `${injected}/${saved} saved frame(s) put back (${framesInPage < 0 ? '?' : framesInPage} frame tag(s) in the page)` : 'no saved frames without an address'
  ]
  try {
    const r = JSON.parse((await exec(ACT_STATE_PROBE)) || '{}') as {
      frames?: number
      readable?: number
      editableBodies?: number
      editableElements?: number
      roots?: number
      details?: ProbeDetail[]
    }
    parts.push(
      `tab: ${r.frames ?? 0} frame(s), ${r.readable ?? 0} readable, ${r.editableBodies ?? 0} editable frame bod(ies), ${r.editableElements ?? 0} other editable element(s), ${r.roots ?? 0} shadow root(s)`
    )
    for (const [i, d] of (r.details ?? []).entries()) parts.push(frameVerdict(d, i))
  } catch {
    parts.push('tab not readable')
  }
  try {
    const raw = JSON.parse((await exec(buildExtractorScript())) || '{}') as { fields?: DomFieldDescriptor[] }
    const fields = Array.isArray(raw.fields) ? raw.fields : []
    const snap = stripSelfTrackingControls(stripNonAnswerControls({ fields, documentText: '', title: '', url: '' } as unknown as DomPageSnapshot))
    parts.push(
      `product extractor: ${kindCounts(fields)}; after its filters: ${kindCounts(snap.fields)}; writing editor found: ${findWritingEditor(snap.fields) ? 'yes' : 'no'}`
    )
  } catch {
    parts.push('product extractor: not run')
  }
  return parts.join('; ')
}
