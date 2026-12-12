/**
 * TEMPORARY (roadmap A6, step 3): the hand-written string page scripts as they were before the move
 * into the page-script package, copied verbatim from 4867908 (only renamed: `Legacy`; the scripts
 * that were inline in a function or a call wrapped in builders or constants of their own). Used only
 * by scripts/tests/page-scripts-parity.test.ts; removed once the move is confirmed.
 */
import { PAGE_EMBEDDED_FRAME_SCAN } from '../../../electron/services/autofill/browser/page-bundle.generated'

// ── browser/step-submit.ts clickBrowserQuestionSubmit (click) ──

export function buildLegacyQuestionSubmitClickScript(groupId: string): string {
  const safeGroup = JSON.stringify(groupId)
  const clickScript = `(function(){
  var gid = ${safeGroup};
  function findBtn(root){
    if(!root || !root.querySelector) return null;
    var hit = root.querySelector('[data-af-qsubmit="' + gid + '"]');
    if(hit) return hit;
    var all = root.querySelectorAll('*');
    for(var i = 0; i < all.length; i++){
      if(all[i].shadowRoot){
        var sh = findBtn(all[i].shadowRoot);
        if(sh) return sh;
      }
      if(all[i].tagName === 'IFRAME'){
        try {
          if(all[i].contentDocument){
            var fh = findBtn(all[i].contentDocument);
            if(fh) return fh;
          }
        } catch(e){}
      }
    }
    return null;
  }
  var btn = findBtn(document);
  if(!btn || btn.disabled) return JSON.stringify({ ok: false });
  var beforeInputs = document.querySelectorAll('input, textarea, select, [contenteditable="true"]').length;
  var beforeTextLen = document.body && document.body.innerText ? document.body.innerText.length : 0;
  var tagOnTopDoc = Boolean(document.querySelector('[data-af-qsubmit="' + gid + '"]'));
  var label = String(btn.innerText || btn.value || btn.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  try { btn.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch(e){}
  var prevOutline = btn.style.outline;
  btn.style.outline = '3px solid #3ecf8e';
  setTimeout(function(){ try { btn.style.outline = prevOutline; } catch(e){} }, 550);
  btn.focus && btn.focus();
  btn.click();
  return JSON.stringify({
    ok: true,
    label: label.slice(0, 80),
    beforeInputs: beforeInputs,
    beforeTextLen: beforeTextLen,
    beforeUrl: window.location.href,
    tagOnTopDoc: tagOnTopDoc
  });
})();`
  return clickScript
}

// ── browser/step-submit.ts clickBrowserQuestionSubmit (probe) ──

export function buildLegacyQuestionSubmitProbeScript(groupId: string): string {
  return (
        `(function(){
          var btn = document.querySelector('[data-af-qsubmit="${groupId.replace(/"/g, '')}"]');
          var btnTxt = btn ? String(btn.innerText || btn.value || '').toLowerCase() : '';
          var busyText = /submitting|saving|grading|loading|please wait/.test(btnTxt);
          var busyAttr = Boolean(btn && (btn.disabled || btn.getAttribute('aria-busy') === 'true'));
          var spinner = Boolean(document.querySelector('[aria-busy="true"], .loading:not([hidden]), .spinner:not([hidden]), [class*="submitting" i]'));
          return JSON.stringify({
            ready: document.readyState,
            url: window.location.href,
            title: document.title || '',
            inputs: document.querySelectorAll('input, textarea, select, [contenteditable="true"]').length,
            textLen: document.body && document.body.innerText ? document.body.innerText.length : 0,
            hasTag: Boolean(btn),
            isBusy: busyText || busyAttr || spinner
          });
        })()`
  )
}

// ── portal/fallback/embedded-frames.ts ──

const LEGACY_EMBEDDED_FRAME_SCAN_FN = `function afScanEmbeddedFrames(){ return ${PAGE_EMBEDDED_FRAME_SCAN}.afScanEmbeddedFrames(); }`

/** Standalone in-page script (single expression → JSON string) for a frame scan on any tab. */
export function buildLegacyEmbeddedFrameScanScript(): string {
  return `(function(){
  ${LEGACY_EMBEDDED_FRAME_SCAN_FN}
  try { return JSON.stringify(afScanEmbeddedFrames()); } catch (e) { return JSON.stringify({ ownTextLength: 0, viewportWidth: 0, viewportHeight: 0, frames: [] }); }
})()`
}

// ── eval/delivery-observe.ts ──

export const LEGACY_CONTROL_DUMP_SCRIPT = `(function(){
  var out = [];
  var n = 0;
  var SKIP = { hidden: 1, submit: 1, button: 1, image: 1, reset: 1, file: 1, password: 1 };
  function clean(t){ return String(t || '').replace(/\\s+/g, ' ').trim(); }
  function labelOf(el){
    var t = el.getAttribute('aria-label') || '';
    if (!t && el.labels && el.labels.length) t = el.labels[0].innerText || el.labels[0].textContent || '';
    if (!t && el.closest) { var l = el.closest('label'); if (l) t = l.innerText || l.textContent || ''; }
    if (!t) t = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '';
    return clean(t).slice(0, 160);
  }
  function roleOf(el){ return clean(el.getAttribute('role')).toLowerCase().split(' ')[0]; }
  function ariaOn(el){ return roleOf(el) === 'option' ? (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true') : el.getAttribute('aria-checked') === 'true'; }
  function idRefs(el, attr){
    var out = [], ids = clean(el.getAttribute(attr)).split(' '), rt = el.getRootNode ? el.getRootNode() : document;
    for (var i = 0; i < ids.length; i++) { if (!ids[i]) continue; var r = (rt.getElementById ? rt.getElementById(ids[i]) : null) || el.ownerDocument.getElementById(ids[i]); if (r) out.push(r); }
    return out;
  }
  function options(lb){
    var out = [], all = lb.querySelectorAll('[role="option"]');
    for (var i = 0; i < all.length; i++) if (all[i].closest('[role="listbox"]') === lb) out.push(all[i]);
    return out;
  }
  function listboxOf(cb){
    var refs = idRefs(cb, 'aria-controls').concat(idRefs(cb, 'aria-owns'));
    for (var i = 0; i < refs.length; i++) { if (roleOf(refs[i]) === 'listbox') return refs[i]; var inner = refs[i].querySelector('[role="listbox"]'); if (inner) return inner; }
    return cb.querySelector('[role="listbox"]');
  }
  function nameOf(el){ return clean(el.getAttribute('aria-label') || el.innerText || el.textContent).slice(0, 160); }
  function shownOf(cb, lb){
    var t = '';
    (function w(n){ if (n === lb) return; if (n.nodeType === 3) { t += n.nodeValue; return; } for (var c = n.firstChild; c; c = c.nextSibling) w(c); })(cb);
    return clean(t);
  }
  // ARIA widgets that are answer fields (page-scripts/src/shared/aria.ts): radios / checkboxes (and the
  // options of a multiselectable listbox) as choices, a single-choice listbox / select-only combobox as a
  // select (tag "select", its chosen option's name), a textbox that is not editable as text
  function ariaControl(el){
    var role = roleOf(el);
    if (role === 'radio' || role === 'checkbox') return { type: role, checked: ariaOn(el), value: '', selected: '', label: nameOf(el) };
    if (role === 'option') {
      var olb = el.closest('[role="listbox"]');
      if (olb && olb.getAttribute('aria-multiselectable') === 'true') return { type: 'checkbox', checked: ariaOn(el), value: '', selected: '', label: nameOf(el) };
      return null;
    }
    if (role === 'listbox') {
      if (el.getAttribute('aria-multiselectable') === 'true' || (el.parentElement && el.parentElement.closest('[role="combobox"]'))) return null;
      var sel = options(el).filter(ariaOn).map(nameOf).join('; ');
      return { tag: 'select', type: 'listbox', checked: false, value: sel, selected: sel, label: '' };
    }
    if (role === 'combobox') {
      if (el.isContentEditable || el.querySelector('input:not([type="hidden"]), textarea, [contenteditable="true"], [contenteditable=""]')) return null;
      var lb = listboxOf(el);
      var chosen = lb ? options(lb).filter(ariaOn).map(nameOf).join('; ') : '';
      var shown = chosen || shownOf(el, lb);
      return { tag: 'select', type: 'combobox', checked: false, value: shown, selected: shown, label: '' };
    }
    if (role === 'textbox' && !el.isContentEditable) return { type: 'textbox', checked: false, value: String(el.innerText || el.textContent || ''), selected: '', label: '' };
    return null;
  }
  function visit(root){
    var all = root.querySelectorAll('*');
    for (var j = 0; j < all.length; j++) {
      var el = all[j];
      var tag = el.tagName;
      var type = tag === 'INPUT' ? String(el.type || 'text').toLowerCase() : '';
      var ce = el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable);
      var isControl = (tag === 'INPUT' && !SKIP[type]) || tag === 'TEXTAREA' || tag === 'SELECT' || (ce && tag !== 'INPUT' && tag !== 'TEXTAREA');
      var aria = !isControl && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && el.hasAttribute('role') ? ariaControl(el) : null;
      if (aria) {
        out.push({ key: 'k' + (n++), afId: el.getAttribute('data-af-id') || '', tag: aria.tag || tag.toLowerCase(), type: aria.type, label: aria.label || labelOf(el), value: aria.value, checked: aria.checked, selected: aria.selected });
      }
      if (isControl) {
        var key = 'k' + (n++);
        var value = '';
        var selected = '';
        if (tag === 'SELECT') {
          value = String(el.value || '');
          selected = el.selectedIndex >= 0 && el.options[el.selectedIndex] ? clean(el.options[el.selectedIndex].text) : '';
        } else if (tag === 'INPUT' || tag === 'TEXTAREA') {
          value = String(el.value || '');
        } else {
          value = String(el.innerText || el.textContent || '');
        }
        out.push({ key: key, afId: el.getAttribute('data-af-id') || '', tag: tag.toLowerCase(), type: type || (ce ? 'contenteditable' : tag.toLowerCase()), label: labelOf(el), value: value, checked: Boolean(el.checked), selected: selected });
      }
      if (el.shadowRoot) visit(el.shadowRoot);
      if (tag === 'IFRAME' || tag === 'FRAME') { try { if (el.contentDocument) visit(el.contentDocument); } catch (e) {} }
    }
  }
  visit(document);
  return JSON.stringify(out);
})()`

// ── eval/act-probe.ts ──

export const LEGACY_ACT_STATE_PROBE = `(function(){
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

// ── browser/app-browser-start.ts ──

export const LEGACY_SIGN_IN_PROBE_SCRIPT = `(function(){try{
var found=false;
function scan(root,depth){
  if(!root||found||depth>6)return;
  try{if(root.querySelector('input[type=password]')){found=true;return}}catch(e){}
  var all=[];try{all=root.querySelectorAll('*')}catch(e){}
  for(var j=0;j<all.length&&j<20000&&!found;j++){
    var a=all[j];
    if(a.shadowRoot)scan(a.shadowRoot,depth+1);
    if(a.tagName==='IFRAME'||a.tagName==='FRAME'){try{if(a.contentDocument)scan(a.contentDocument,depth+1)}catch(e){}}
  }
}
scan(document,0);
var links=[],seen={};
try{var as=document.links;for(var i=0;i<as.length&&links.length<400;i++){var l=as[i];
  if(l.origin===location.origin&&l.pathname&&!seen[l.pathname]){seen[l.pathname]=1;links.push(l.pathname)}}}catch(e){}
return JSON.stringify({url:String(location.href),pw:found,links:links})
}catch(e){return JSON.stringify({url:String(location.href||''),pw:false,links:[]})}})()`

// ── browser/page-dialog.ts ──

export function buildLegacyUnsavedAppWorkScript(): string {
  return `(function(){
  var n = 0;
  function scan(root, depth){
    if (!root || depth > 4) return;
    var els = [];
    try { els = root.querySelectorAll('[data-af-written]'); } catch (e) {}
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var v = '';
      try { v = el.isContentEditable ? String(el.textContent || '') : String(el.value == null ? '' : el.value); } catch (e) {}
      if (v.trim()) n++;
    }
    var all = [];
    try { all = root.querySelectorAll('*'); } catch (e) {}
    for (var j = 0; j < all.length && j < 20000; j++) {
      var a = all[j];
      if (a.shadowRoot) scan(a.shadowRoot, depth + 1);
      if (a.tagName === 'IFRAME') { try { if (a.contentDocument) scan(a.contentDocument, depth + 1); } catch (e) {} }
    }
  }
  scan(document, 0);
  return String(n);
})()`
}

// ── browser/transport-owned.ts PAGE_STATE_SCRIPT ──

export const LEGACY_PAGE_STATE_SCRIPT = `(function(){
  var b = (document.body && document.body.innerText ? document.body.innerText : '').trim();
  return JSON.stringify({
    ready: document.readyState,
    url: window.location.href,
    title: document.title || '',
    textLen: b.length,
    hasAutoForm: !!document.querySelector('input[name="SAMLResponse"], input[name="id_token"], input[name="oauth_signature"], input[name="lti_message_type"]'),
    busy: !!document.querySelector('[aria-busy="true"], [role="progressbar"]') && b.length < 320
  });
})()`

// ── browser/transport-owned.ts + transport-applescript.ts (scout hydration scroll, the same in both) ──

export const LEGACY_SCROLL_HYDRATE_SCRIPT = `(function(){var y=window.scrollY||0;var h=Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0);window.scrollTo(0,h);window.scrollTo(0,y);return '1';})()`

// ── browser/transport-applescript.ts navigation wait state ──

export const LEGACY_NAVIGATION_STATE_SCRIPT = `(function(){
  var bodyTxt = (document.body && document.body.innerText ? document.body.innerText : '').trim();
  var hasAutoForm = !!document.querySelector('input[name="SAMLResponse"], input[name="id_token"], input[name="oauth_signature"], input[name="lti_message_type"]');
  var hasBusy = !!document.querySelector('[aria-busy="true"], [role="progressbar"]');
  var looksLoading = bodyTxt.length < 320 && /^(?:\\s*(?:loading|redirecting|launching|please wait|signing in|authenticating|one moment|connecting)[\\.…!\\s]*)+$/i.test(bodyTxt);
  return JSON.stringify({
    ready: document.readyState,
    url: window.location.href,
    title: document.title || '',
    textLen: bodyTxt.length,
    hasAutoForm: hasAutoForm,
    isLoading: hasBusy && bodyTxt.length < 320 || looksLoading
  });
})()`

// ── portal/course/portal-fetch-tab.ts ──

const STORE = '__afPortalFetch'

export function buildLegacyStartScript(url: string, key: string, maxBytes: number): string {
  return `(function(){try{
var u=new URL(${JSON.stringify(url)},location.href);
if(u.protocol!=='http:'&&u.protocol!=='https:')return JSON.stringify({e:'unsupported address'});
if(u.origin!==location.origin)return JSON.stringify({e:'other site'});
var S=window.${STORE}||(window.${STORE}={});var k=${JSON.stringify(key)};
S[k]={done:false};
fetch(u.href,{method:'GET',credentials:'include',redirect:'follow',cache:'no-store'}).then(function(r){
if(!(k in S))return;
var st=r.status,ct=(r.headers.get('content-type')||'').split(';')[0].trim().toLowerCase(),fu=(r.url||u.href).split('?')[0];
var len=parseInt(r.headers.get('content-length')||'0',10);
if(len>${maxBytes}){S[k]={done:true,s:st,ct:ct,u:fu,e:'too large',n:len};return}
return r.arrayBuffer().then(function(b){
if(!(k in S))return;
if(b.byteLength>${maxBytes}){S[k]={done:true,s:st,ct:ct,u:fu,e:'too large',n:b.byteLength};return}
S[k]={done:true,s:st,ct:ct,u:fu,n:b.byteLength,b:new Uint8Array(b)}})
}).catch(function(err){if(!(k in S))return;S[k]={done:true,s:0,e:String(err&&err.message?err.message:err).slice(0,120)}});
return JSON.stringify({started:true})
}catch(err){return JSON.stringify({e:String(err&&err.message?err.message:err).slice(0,120)})}})()`
}

export function buildLegacyStatusScript(key: string): string {
  return `(function(){try{var S=window.${STORE}||{};var r=S[${JSON.stringify(key)}];
if(!r)return JSON.stringify({gone:true});
return JSON.stringify({done:!!r.done,s:r.s||0,ct:r.ct||'',u:r.u||'',n:r.n||0,e:r.e||''})
}catch(err){return JSON.stringify({gone:true})}})()`
}

export function buildLegacyChunkScript(key: string, offset: number, size: number): string {
  return `(function(){try{var S=window.${STORE}||{};var r=S[${JSON.stringify(key)}];
if(!r||!r.b)return '';
var a=r.b.subarray(${offset},${offset + size}),out=[],C=0x8000;
for(var i=0;i<a.length;i+=C)out.push(String.fromCharCode.apply(null,a.subarray(i,i+C)));
return btoa(out.join(''))
}catch(err){return ''}})()`
}

export function buildLegacyForgetScript(key: string): string {
  return `(function(){try{if(window.${STORE})delete window.${STORE}[${JSON.stringify(key)}]}catch(e){}return 'ok'})()`
}

// ── portal/course/course-context.ts ──

export const LEGACY_OUTSIDE_PAGE_TEXT_SCRIPT = `(function(){try{
var SKIP={SCRIPT:1,STYLE:1,NOSCRIPT:1,TEMPLATE:1,SVG:1,HEAD:1,META:1,LINK:1,OPTION:1};
var BLOCK=/^(address|article|aside|blockquote|br|dd|details|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tr|ul)$/i;
var out=[],pw=false,count=0;
function walk(node,depth){
  if(!node||depth>60||count>200000)return;
  for(var c=node.firstChild;c;c=c.nextSibling){
    if(c.nodeType===3){var t=c.nodeValue;if(t&&/\\S/.test(t))out.push(t.replace(/\\s+/g,' '));continue}
    if(c.nodeType!==1)continue;
    count++;
    var tag=c.tagName;
    if(SKIP[tag]||SKIP[String(tag).toUpperCase()])continue;
    if(tag==='INPUT'){if((c.getAttribute('type')||'').toLowerCase()==='password')pw=true;continue}
    var cs=null;try{cs=getComputedStyle(c)}catch(e){}
    if(cs&&(cs.display==='none'||cs.visibility==='hidden'))continue;
    if(c.getAttribute&&c.getAttribute('aria-hidden')==='true'&&!c.shadowRoot&&!c.firstElementChild)continue;
    var block=BLOCK.test(tag)||(cs&&/^(block|flex|grid|list-item|table|table-row)/.test(cs.display));
    if(block)out.push('\\n');
    if(tag==='IFRAME'||tag==='FRAME'){try{var d=c.contentDocument;if(d&&d.body)walk(d.body,depth+1)}catch(e){}}
    else{if(c.shadowRoot)walk(c.shadowRoot,depth+1);walk(c,depth+1)}
    if(block)out.push('\\n');
  }
}
walk(document.body,0);
var text=out.join(' ').replace(/[ \\t]*\\n[ \\t\\n]*/g,'\\n').replace(/[ \\t]{2,}/g,' ').trim();
return JSON.stringify({title:document.title||'',text:text,hidden:document.visibilityState==='hidden',pw:pw})
}catch(e){return JSON.stringify({title:'',text:'',hidden:true,pw:false})}})()`

/**
 * The text of a page's account menu, as one expression for a browser tab: finds the sign-out control
 * (by its own words, wherever it is, shown or not, through open shadow roots), then returns the text
 * lines of the largest container around it that is still small (a menu, not the page). The signed-in
 * person's name is in that menu on every portal. Reads only; returns '' when there is none.
 */
export const LEGACY_ACCOUNT_MENU_TEXT_SCRIPT = `(function(){try{
var RE=/^(log\\s?out|sign\\s?out|sign\\s?off|log\\s?off)$/i;
var ATTRS=['aria-label','title','text','alt'];
var found=[],count=0;
function own(el){
  var c=[];var t=(el.textContent||'').replace(/\\s+/g,' ').trim();if(t&&t.length<=24)c.push(t);
  for(var k=0;k<ATTRS.length;k++){var v=el.getAttribute&&el.getAttribute(ATTRS[k]);if(v)c.push(String(v).replace(/\\s+/g,' ').trim())}
  if(typeof el.value==='string'&&el.value)c.push(el.value.trim());
  for(var i=0;i<c.length;i++){if(RE.test(c[i]))return true}
  return false
}
function scan(root,depth){
  if(!root||depth>40||!root.querySelectorAll)return;
  var els=root.querySelectorAll('*');
  for(var i=0;i<els.length&&found.length<4&&count<200000;i++){
    var el=els[i];count++;
    if(el.shadowRoot)scan(el.shadowRoot,depth+1);
    if(el.firstElementChild&&el.firstElementChild.firstElementChild)continue;
    if(own(el))found.push(el)
  }
}
function lines(root){
  var out=[];
  function w(n,d){
    if(!n||d>40||out.length>300)return;
    for(var c=n.firstChild;c;c=c.nextSibling){
      if(c.nodeType===3){var t=(c.nodeValue||'').replace(/\\s+/g,' ').trim();if(t)out.push(t);continue}
      if(c.nodeType!==1)continue;
      var tg=String(c.tagName).toUpperCase();
      if(tg==='SCRIPT'||tg==='STYLE')continue;
      for(var k=0;k<ATTRS.length;k++){var v=c.getAttribute&&c.getAttribute(ATTRS[k]);if(v&&v.length<=60)out.push(String(v).replace(/\\s+/g,' ').trim())}
      if(c.shadowRoot)w(c.shadowRoot,d+1);
      w(c,d+1)
    }
  }
  w(root,0);return out
}
scan(document,0);
var all=[];
for(var f=0;f<found.length;f++){
  var best=null,n=found[f];
  for(var up=0;up<14&&n;up++){
    var ls=lines(n);
    if(ls.join('\\n').length>1500)break;
    best=ls;
    n=n.parentNode;
    if(n&&n.nodeType===11)n=n.host||null;
    if(n&&n.nodeType===9)n=null
  }
  if(best)all=all.concat(best)
}
return JSON.stringify({text:all.join('\\n').slice(0,6000)})
}catch(e){return JSON.stringify({text:''})}})()`

// ── portal/fallback/reactive-grounding.ts ──

export function buildLegacyPdfJsExtractStartScript(documentUrl: string): string {
  return `(function(){
  var docUrl = ${JSON.stringify(documentUrl)};
  var MAX_PAGES = 40, MAX_CHARS = 60000;
  window.__afPdfExtract = { status: 'running', text: '', pages: 0 };
  var roots = [document];
  for (var ri = 0; ri < roots.length && ri < 40; ri++) {
    try { roots[ri].querySelectorAll('*').forEach(function(el){ if (el.shadowRoot) roots.push(el.shadowRoot); }); } catch (e) {}
  }
  var app = null, lib = null;
  roots.forEach(function(root){
    root.querySelectorAll('iframe').forEach(function(fr){
      try {
        var w = fr.contentWindow;
        if (!app && w && w.PDFViewerApplication) app = w.PDFViewerApplication;
        if (!lib && w && w.pdfjsLib) lib = w.pdfjsLib;
      } catch (e) {}
    });
  });
  if (!app && window.PDFViewerApplication) app = window.PDFViewerApplication;
  if (!lib && window.pdfjsLib) lib = window.pdfjsLib;
  function waitForDoc(tries){
    return new Promise(function(resolve){
      (function check(n){
        if (app && app.pdfDocument) return resolve(app.pdfDocument);
        if (n <= 0) return resolve(null);
        setTimeout(function(){ check(n - 1); }, 500);
      })(tries);
    });
  }
  waitForDoc(app ? 16 : 0).then(function(doc){
    if (doc) return doc;
    if (lib && lib.getDocument) return lib.getDocument(docUrl).promise;
    return null;
  }).then(function(doc){
    if (!doc) { window.__afPdfExtract = { status: 'error', error: app || lib ? 'pdf not loaded' : 'no pdf.js viewer', text: '' }; return; }
    var total = Math.min(doc.numPages || 0, MAX_PAGES);
    var parts = [];
    var len = 0;
    function page(i){
      if (i > total || len >= MAX_CHARS) {
        window.__afPdfExtract = { status: 'done', text: parts.join('\\n\\n').slice(0, MAX_CHARS), pages: doc.numPages || 0 };
        return;
      }
      doc.getPage(i).then(function(p){ return p.getTextContent(); }).then(function(tc){
        var line = (tc.items || []).map(function(it){ return (it.str || '') + (it.hasEOL ? '\\n' : ' '); }).join('');
        line = line.replace(/[ \\t]+/g, ' ').replace(/\\n\\s*\\n+/g, '\\n').trim();
        if (line) { parts.push(line); len += line.length; }
        page(i + 1);
      }).catch(function(){ page(i + 1); });
    }
    page(1);
  }).catch(function(err){
    window.__afPdfExtract = { status: 'error', error: String(err && err.message || err).slice(0, 160), text: '' };
  });
  return app || lib ? 'started' : 'no-pdfjs';
})()`
}

export function buildLegacyPdfJsExtractPollScript(): string {
  return `(function(){ var r = window.__afPdfExtract || { status: 'missing', text: '' }; return JSON.stringify(r); })()`
}

export function buildLegacyMaterialPageExtractorScript(): string {
  return `(function(){
  function cleanMultiline(s){
    return String(s || '')
      .replace(/\\u00a0/g, ' ')
      .replace(/\\r\\n?/g, '\\n')
      .split('\\n')
      .map(function(l){ return l.replace(/[ \\t]+/g, ' ').trim(); })
      .filter(Boolean)
      .join('\\n');
  }
  var hasPassword = !!document.querySelector('input[type="password"]');
  var transcriptText = '';
  var transcriptEls = document.querySelectorAll('[class*="transcript" i], [id*="transcript" i], [aria-label*="transcript" i], [data-testid*="transcript" i], [class*="caption-list" i], [class*="captions-panel" i]');
  for (var i = 0; i < transcriptEls.length; i++) {
    var txt = cleanMultiline(transcriptEls[i].innerText || transcriptEls[i].textContent || '');
    if (txt.length > transcriptText.length) transcriptText = txt;
  }

  var mainEl = document.querySelector('main, [role="main"], article, .user_content, .d2l-htmlblock, #content, .content-body') || document.body;
  var bodyText = cleanMultiline(mainEl ? (mainEl.innerText || mainEl.textContent || '') : '');

  var downloadHref = '';
  var dlCandidates = document.querySelectorAll('a[href*="download" i], a[href$=".pdf" i], a[href$=".docx" i], a[href$=".pptx" i], iframe[src*=".pdf" i], embed[src*=".pdf" i]');
  for (var j = 0; j < dlCandidates.length; j++) {
    var el = dlCandidates[j];
    var candidateUrl = el.href || el.src || '';
    if (candidateUrl && /^https?:\\/\\//i.test(candidateUrl)) {
      downloadHref = candidateUrl;
      break;
    }
  }

  // LMS Content viewers (D2L/Canvas/Blackboard) commonly wrap the actual reading/rubric in an
  // <iframe>: capture a same-origin document iframe's src (prefer file types) and/or its rendered
  // inner text so embedded readings are extracted cleanly.
  var iframeSrc = '';
  var iframeText = '';
  var frames = document.querySelectorAll('iframe[src], iframe');
  for (var k = 0; k < frames.length; k++) {
    var fr = frames[k];
    var src = fr.src || fr.getAttribute('src') || '';
    if (!iframeSrc && src && /^https?:\\/\\//i.test(src) && /\\.(pdf|docx|pptx|html?|txt)(?:$|[?#])/i.test(src)) {
      iframeSrc = src;
    }
    try {
      var fdoc = fr.contentDocument;
      if (fdoc && fdoc.body) {
        var ftxt = cleanMultiline(fdoc.body.innerText || fdoc.body.textContent || '');
        if (ftxt.length > iframeText.length) iframeText = ftxt;
      }
    } catch (e) { /* cross-origin iframe — not readable, skip */ }
    if (iframeSrc && iframeText.length > 400) break;
  }

  // The actual document behind an LMS file viewer. Viewers (pdf.js, D2L/Canvas/Blackboard file
  // previewers) render a PDF/DOCX/PPTX inside a relative "viewer.html?file=<encoded doc url>" iframe
  // and/or expose the raw file on a data-location / data-src attribute — resolve it to an absolute
  // same-origin URL so the file itself can be fetched and parsed instead of the viewer shell.
  var DOC_EXT = /\\.(pdf|docx?|pptx?|txt|rtf)(?:$|[?#])/i;
  function absUrl(u, base){
    try { return new URL(u, base || window.location.href).href; } catch (e) { return ''; }
  }
  function fromViewer(u){
    if (!u) return '';
    try {
      var parsed = new URL(u, window.location.href);
      var f = parsed.searchParams.get('file') || parsed.searchParams.get('url') || parsed.searchParams.get('src');
      if (f) {
        var decoded = f;
        for (var d = 0; d < 2 && /%[0-9a-f]{2}/i.test(decoded) && !DOC_EXT.test(decoded); d++) {
          try { decoded = decodeURIComponent(decoded); } catch (e2) { break; }
        }
        var resolved = absUrl(decoded, parsed.href);
        if (resolved && DOC_EXT.test(resolved)) return resolved;
      }
    } catch (e) {}
    return '';
  }
  var documentUrl = '';
  var dataEls = document.querySelectorAll('[data-location], [data-src], [data-file-url], [data-url]');
  for (var m = 0; m < dataEls.length && !documentUrl; m++) {
    var dl = dataEls[m];
    var raw = dl.getAttribute('data-location') || dl.getAttribute('data-src') || dl.getAttribute('data-file-url') || dl.getAttribute('data-url') || '';
    if (raw && DOC_EXT.test(raw)) documentUrl = absUrl(raw);
  }
  if (!documentUrl) {
    var viewers = document.querySelectorAll('iframe, embed, object');
    for (var n = 0; n < viewers.length && !documentUrl; n++) {
      var vEl = viewers[n];
      var vSrc = vEl.getAttribute('src') || vEl.getAttribute('data') || '';
      documentUrl = fromViewer(vSrc);
      if (!documentUrl && vSrc && DOC_EXT.test(vSrc.split('?')[0])) documentUrl = absUrl(vSrc);
      if (!documentUrl) {
        try { documentUrl = fromViewer(vEl.contentWindow && vEl.contentWindow.location ? vEl.contentWindow.location.href : ''); } catch (e3) {}
      }
    }
  }
  if (documentUrl && !/^https?:\\/\\//i.test(documentUrl)) documentUrl = '';

  // Linked documents on the page that hold the work's details: cloud share links (Google Docs/
  // Drive, Dropbox), document files, and links labelled as instructions / guidelines / rubric.
  var docLinks = [];
  var seenDoc = {};
  var DOC_LABEL = /\\b(instructions?|guidelines?|rubric|prompt|assignment\\s+(?:sheet|details|description)|requirements|grading\\s+criteria|project\\s+(?:description|details|overview))\\b/i;
  var SHARE_HOST = /^https:\\/\\/(?:docs\\.google\\.com\\/(?:document|presentation)|drive\\.google\\.com\\/(?:file|open)|(?:www\\.)?dropbox\\.com\\/(?:s|scl\\/fi)\\/)/i;
  var linkRoots = [document];
  for (var lr = 0; lr < linkRoots.length && lr < 60; lr++) {
    try {
      linkRoots[lr].querySelectorAll('*').forEach(function(el){
        if (el.shadowRoot) linkRoots.push(el.shadowRoot);
        // Lesson content often lives in a same-origin iframe (LMS content viewers)
        if (el.tagName === 'IFRAME') { try { if (el.contentDocument) linkRoots.push(el.contentDocument); } catch (e5) {} }
      });
    } catch (e4) {}
  }
  linkRoots.forEach(function(root){
    root.querySelectorAll('a[href]').forEach(function(a){
      if (docLinks.length >= 10) return;
      var href = a.href || '';
      if (!/^https?:\\/\\//i.test(href) || seenDoc[href]) return;
      var text = cleanMultiline(a.innerText || a.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '').replace(/\\n/g, ' ').slice(0, 140);
      var isShare = SHARE_HOST.test(href);
      var isFile = DOC_EXT.test(href.split('#')[0]);
      var isLabelled = DOC_LABEL.test(text) && !/^javascript:/i.test(href);
      if (!isShare && !isFile && !isLabelled) return;
      seenDoc[href] = 1;
      docLinks.push({ text: text, href: href, share: isShare, labelled: isLabelled });
    });
  });

  return JSON.stringify({
    documentUrl: documentUrl,
    url: window.location.href,
    title: document.title || '',
    hasPassword: hasPassword,
    transcriptText: transcriptText.slice(0, 18000),
    bodyText: bodyText.slice(0, 18000),
    downloadHref: downloadHref,
    iframeSrc: iframeSrc,
    iframeText: iframeText.slice(0, 18000),
    docLinks: docLinks
  });
})()`
}

export function buildLegacyInPageNavEntriesScript(): string {
  return `(function(){
  function cleanInline(s){ return String(s || '').replace(/\\u00a0/g, ' ').split('\\n')[0].replace(/\\s+/g, ' ').trim(); }
  function isHidden(el){
    try { var r = el.getBoundingClientRect(); var cs = getComputedStyle(el);
      return (r.width === 0 && r.height === 0) || cs.visibility === 'hidden' || cs.display === 'none'; } catch (e) { return false; }
  }
  var roots = [document];
  for (var ri = 0; ri < roots.length && ri < 40; ri++) {
    try { roots[ri].querySelectorAll('*').forEach(function(el){ if (el.shadowRoot) roots.push(el.shadowRoot); }); } catch (e) {}
  }
  var SEL = 'a[href^="javascript" i], a[href="#"], a:not([href])[onclick], [role="treeitem"]';
  var out = []; var seen = {};
  roots.forEach(function(root){
    root.querySelectorAll(SEL).forEach(function(el){
      if (isHidden(el)) return;
      var text = cleanInline(el.getAttribute('aria-label') && el.getAttribute('role') === 'treeitem' ? el.getAttribute('aria-label') : (el.innerText || el.textContent || ''));
      if (!text || text.length < 3 || text.length > 140 || seen[text.toLowerCase()]) return;
      seen[text.toLowerCase()] = 1;
      var holder = el.closest('li, [role="treeitem"]') || el.parentElement;
      var cls = holder && typeof holder.className === 'string' ? holder.className : '';
      // Open entry: aria-selected/current, a "...Selected..." state class on its item (e.g. D2L
      // "d2l-le-TreeAccordionItem-SelectedRoot"), or a DISPLAYED screen-reader "selected" marker
      // (trees ship a hidden display:none marker on every item; only the open one shows it).
      var selected = !!(el.closest('[aria-selected="true"], [aria-current]:not([aria-current="false"])')) ||
        cls.split(/\\s+/).some(function(c){ return /selected/i.test(c) && !/(?:un|not)-?selected/i.test(c); });
      if (!selected && holder && holder.tagName === 'LI') {
        var marks = holder.querySelectorAll('span, div');
        for (var mi = 0; mi < marks.length && mi < 80; mi++) {
          var mk = marks[mi];
          if (mk.children.length !== 0 || mk.closest('li') !== holder) continue;
          if (String(mk.textContent || '').trim().toLowerCase() !== 'selected') continue;
          try { if (getComputedStyle(mk).display === 'none') continue; } catch (e) { continue; }
          selected = true; break;
        }
      }
      var ctx = holder ? String(holder.innerText || holder.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 220) : '';
      out.push({ text: text, context: ctx, selected: selected });
    });
  });
  return JSON.stringify(out.slice(0, 200));
})()`
}

export function buildLegacyClickInPageNavEntryScript(entryText: string): string {
  return `(function(){
  var want = ${JSON.stringify(entryText.toLowerCase())};
  function cleanInline(s){ return String(s || '').replace(/\\u00a0/g, ' ').split('\\n')[0].replace(/\\s+/g, ' ').trim().toLowerCase(); }
  var roots = [document];
  for (var ri = 0; ri < roots.length && ri < 40; ri++) {
    try { roots[ri].querySelectorAll('*').forEach(function(el){ if (el.shadowRoot) roots.push(el.shadowRoot); }); } catch (e) {}
  }
  // Anchors first (they carry the onclick handler), tree items only as a fallback
  var PASSES = ['a[href^="javascript" i], a[href="#"], a:not([href])[onclick]', '[role="treeitem"]'];
  for (var p = 0; p < PASSES.length; p++)
  for (var r = 0; r < roots.length; r++) {
    var els = roots[r].querySelectorAll(PASSES[p]);
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var t = el.getAttribute('role') === 'treeitem' && el.getAttribute('aria-label') ? cleanInline(el.getAttribute('aria-label')) : cleanInline(el.innerText || el.textContent || '');
      if (t === want) {
        try { el.scrollIntoView({ block: 'center' }); } catch (e) {}
        el.click();
        return 'clicked';
      }
    }
  }
  return 'missing';
})()`
}

// ── portal/fallback/ai-course-navigator.ts ──

export function buildLegacyNavigatorSnapshotScript(): string {
  return `(function(){
  var MAX = 140;
  function clean(s){ return String(s || '').replace(/\\s+/g, ' ').trim(); }
  function firstLine(el){
    var lines = String(el.innerText || el.textContent || '').split('\\n');
    for (var i = 0; i < lines.length; i++) { var t = clean(lines[i]); if (t) return t; }
    return '';
  }
  function visible(el){
    try { var r = el.getBoundingClientRect(); if (r.width === 0 && r.height === 0) return false;
      var cs = getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none'; } catch (e) { return false; }
  }
  var roots = [document];
  for (var ri = 0; ri < roots.length && ri < 40; ri++) {
    try { roots[ri].querySelectorAll('*').forEach(function(el){ if (el.shadowRoot) roots.push(el.shadowRoot); }); } catch (e) {}
  }
  roots.forEach(function(r){ try { r.querySelectorAll('[data-af-nav]').forEach(function(e){ e.removeAttribute('data-af-nav'); }); } catch (e) {} });
  var SEL = 'a[href], button, summary, input[type="submit"], input[type="button"], [role="button"], [role="link"], [role="treeitem"], [role="tab"], [role="menuitem"], [aria-expanded], [onclick]';
  var mainRoot = document.querySelector('main, [role="main"]');
  var items = []; var seen = {};
  roots.forEach(function(root){
    root.querySelectorAll(SEL).forEach(function(el){
      if (items.length >= 500 || !visible(el)) return;
      var img = el.querySelector ? el.querySelector('img[alt]') : null;
      var label = clean(el.getAttribute('aria-label') || '') || firstLine(el) || clean(el.getAttribute('title') || '') || clean(el.value || '') || clean(img ? img.alt : '');
      if (!label || label.length < 2) return;
      label = label.slice(0, 100);
      var rawHref = el.tagName === 'A' ? (el.getAttribute('href') || '') : '';
      var href = '';
      if (rawHref && rawHref !== '#' && !/^javascript:/i.test(rawHref)) { try { href = new URL(rawHref, location.href).href; } catch (e) {} }
      var key = label.toLowerCase() + '|' + href;
      if (seen[key]) return; seen[key] = 1;
      var type = (el.getAttribute('type') || '').toLowerCase();
      var submit = (el.tagName === 'INPUT' && type === 'submit') || (el.tagName === 'BUTTON' && !!el.form && (type === '' || type === 'submit'));
      var role = el.getAttribute('role') || '';
      var kind = href ? 'link' : (el.hasAttribute('aria-expanded') || role === 'treeitem' || el.tagName === 'SUMMARY' ? 'expander' : (role === 'tab' ? 'tab' : 'button'));
      var region = el.closest('header, nav, [role="navigation"], [role="banner"]') ? 'nav' : (mainRoot && mainRoot.contains(el) ? 'main' : 'page');
      var context = '';
      var sec = el.closest('details, li, section, [role="region"], [role="group"]');
      if (sec && sec.parentElement) {
        var holder = sec.parentElement.closest('details, li, section, [role="region"], [role="group"]') || sec;
        var h = holder.querySelector('summary, h1, h2, h3, h4, [role="heading"]');
        if (h && h !== el) context = firstLine(h).slice(0, 60);
      }
      items.push({ el: el, label: label, href: href, kind: kind, region: region, submit: submit, expanded: el.getAttribute('aria-expanded') || '', context: context });
    });
  });
  var rank = { main: 0, page: 1, nav: 2 };
  items = items.map(function(it, i){ it.i = i; return it; }).sort(function(a, b){ return (rank[a.region] - rank[b.region]) || (a.i - b.i); }).slice(0, MAX);
  var out = items.map(function(it, idx){
    it.el.setAttribute('data-af-nav', String(idx + 1));
    return { n: idx + 1, label: it.label, href: it.href, kind: it.kind, region: it.region, submit: it.submit, expanded: it.expanded, context: it.context };
  });
  var main = mainRoot || document.body;
  return JSON.stringify({ url: location.href, title: document.title || '', text: clean(main ? (main.innerText || '') : '').slice(0, 1200), items: out });
})()`
}

export function buildLegacyNavigatorClickScript(n: number): string {
  return `(function(){
  var want = ${JSON.stringify(String(n))};
  var roots = [document];
  for (var ri = 0; ri < roots.length && ri < 40; ri++) {
    try { roots[ri].querySelectorAll('*').forEach(function(el){ if (el.shadowRoot) roots.push(el.shadowRoot); }); } catch (e) {}
  }
  for (var r = 0; r < roots.length; r++) {
    var el = roots[r].querySelector('[data-af-nav="' + want + '"]');
    if (el) { try { el.scrollIntoView({ block: 'center' }); } catch (e) {} el.click(); return 'clicked'; }
  }
  return 'missing';
})()`
}

// ── portal/documents/document-extractor.ts ──

const MAX_BROWSER_FETCH_BYTES = 12 * 1024 * 1024

export function buildLegacyBrowserAttachmentFetchScript(url: string): string {
  const safeUrl = JSON.stringify(url)
  const maxBytes = MAX_BROWSER_FETCH_BYTES
  return `(function(){
  try {
    var target = new URL(${safeUrl}, window.location.href);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return JSON.stringify({ ok: false, mime: '', error: 'Unsupported protocol' });
    }
    if (target.origin !== window.location.origin) {
      return JSON.stringify({ ok: false, mime: '', error: 'Cross-origin attachment skipped for sync XHR' });
    }
    var xhr = new XMLHttpRequest();
    xhr.open('GET', target.href, false);
    if (xhr.overrideMimeType) {
      xhr.overrideMimeType('text/plain; charset=x-user-defined');
    }
    xhr.send(null);
    if (xhr.status < 200 || xhr.status >= 300) {
      return JSON.stringify({ ok: false, mime: '', error: 'HTTP ' + xhr.status, finalUrl: xhr.responseURL || target.href });
    }
    var mime = (xhr.getResponseHeader('content-type') || '').split(';')[0].trim().toLowerCase();
    var contentLen = parseInt(xhr.getResponseHeader('content-length') || '0', 10);
    if (contentLen && contentLen > ${maxBytes}) {
      return JSON.stringify({ ok: false, mime: mime, error: 'Attachment exceeds 12 MB cap', finalUrl: xhr.responseURL || target.href });
    }
    var raw = xhr.responseText || '';
    var len = raw.length;
    if (len === 0) {
      return JSON.stringify({ ok: false, mime: mime, error: 'Empty response', finalUrl: xhr.responseURL || target.href });
    }
    if (len > ${maxBytes}) {
      return JSON.stringify({ ok: false, mime: mime, error: 'Attachment exceeds 12 MB cap', byteLength: len, finalUrl: xhr.responseURL || target.href });
    }
    var b0 = raw.charCodeAt(0) & 0xff;
    var b1 = len > 1 ? (raw.charCodeAt(1) & 0xff) : 0;
    var b2 = len > 2 ? (raw.charCodeAt(2) & 0xff) : 0;
    var b3 = len > 3 ? (raw.charCodeAt(3) & 0xff) : 0;
    var isPdfMagic = (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46);
    var isZipMagic = (b0 === 0x50 && b1 === 0x4b && (b2 === 0x03 || b2 === 0x05));
    var isTextMime = !isPdfMagic && !isZipMagic && /^(text\\/|application\\/(json|xml|xhtml\\+xml))/.test(mime);
    if (isTextMime && typeof TextDecoder !== 'undefined') {
      var bytes = new Uint8Array(len);
      for (var k = 0; k < len; k++) {
        bytes[k] = raw.charCodeAt(k) & 0xff;
      }
      var decoded = new TextDecoder('utf-8').decode(bytes);
      return JSON.stringify({
        ok: true,
        mime: mime || 'text/plain',
        text: decoded.slice(0, 400000),
        byteLength: len,
        finalUrl: xhr.responseURL || target.href
      });
    }
    var chunks = [];
    var CHUNK = 0x8000;
    for (var i = 0; i < len; i += CHUNK) {
      var end = Math.min(len, i + CHUNK);
      var arr = new Array(end - i);
      for (var j = i; j < end; j++) {
        arr[j - i] = raw.charCodeAt(j) & 0xff;
      }
      chunks.push(String.fromCharCode.apply(null, arr));
    }
    return JSON.stringify({
      ok: true,
      mime: mime || 'application/octet-stream',
      base64: btoa(chunks.join('')),
      byteLength: len,
      finalUrl: xhr.responseURL || target.href
    });
  } catch (err) {
    return JSON.stringify({ ok: false, mime: '', error: String(err && err.message ? err.message : err) });
  }
})()`
}

// ── portal/writing/voice-learning.ts ──

export function buildLegacyVoiceLearningPageScript(knownName = ''): string {
  return `(function(){
  var KNOWN = ${JSON.stringify(String(knownName || '').slice(0, 80))};
  function clean(s){ return String(s || '').replace(/\\u00a0/g, ' ').replace(/[ \\t\\r\\n]+/g, ' ').trim(); }
  function norm(s){ return clean(s).normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9' -]/g, ' ').replace(/\\s+/g, ' ').trim(); }
  var UI_NAME = /^(?:account|profile|menu|user|users|avatar|me|guest|student|instructor|teacher|home|settings|my|logout|log out|sign out|help|notifications?|messages?|inbox|admin|anonymous|unknown|course|courses|dashboard)$/i;
  function nameLike(n){
    n = clean(n).replace(/[,:;]+$/, '');
    if(n.length < 2 || n.length > 60) return '';
    if(/[0-9@#/\\\\|<>{}\\[\\]=+*_]/.test(n)) return '';
    var toks = n.split(' ');
    if(toks.length > 5) return '';
    for(var i = 0; i < toks.length; i++){
      if(!/^[\\p{L}][\\p{L}'\\u2019.\\-]*$/u.test(toks[i])) return '';
    }
    if(UI_NAME.test(n) || UI_NAME.test(toks[0])) return '';
    return n;
  }
  function namesMatch(a, b){
    var x = norm(a), y = norm(b);
    if(!x || !y) return false;
    if(x === y) return true;
    var xs = x.split(' '), ys = y.split(' ');
    if(xs.length < 2 || ys.length < 2) return false;
    var short = xs.length <= ys.length ? xs : ys, long = xs.length <= ys.length ? ys : xs;
    if(short[0] !== long[0] || short[short.length - 1] !== long[long.length - 1]) return false;
    return short.every(function(t){ return long.indexOf(t) >= 0; });
  }
  function parentOf(n){
    if(!n) return null;
    var p = n.parentNode;
    if(p && p.nodeType === 11 && p.host) return p.host;
    if(p && p.nodeType === 9){
      var fe = p.defaultView && p.defaultView.frameElement;
      return fe || null;
    }
    return p && p.nodeType === 1 ? p : null;
  }
  function closestComposed(el, test){
    var e = el;
    while(e){ if(e.nodeType === 1 && test(e)) return e; e = parentOf(e); }
    return null;
  }
  function contains(a, b){
    var e = b;
    while(e){ if(e === a) return true; e = parentOf(e); }
    return false;
  }
  function isHidden(el){
    if(!el || el.nodeType !== 1) return false;
    if(el.hidden) return true;
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var cs = win.getComputedStyle ? win.getComputedStyle(el) : null;
    return !!cs && (cs.display === 'none' || cs.visibility === 'hidden');
  }
  var CHROME_SEL = 'header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"], [role="menu"], [role="menubar"], [role="toolbar"]';
  var MAIN_SEL = 'main, [role="main"], article, [role="article"]';
  function inChrome(el){
    var c = closestComposed(el, function(e){ return e.matches && e.matches(CHROME_SEL); });
    if(!c) return false;
    // a header INSIDE the main region / a post is that content's own header, not page chrome
    var m = closestComposed(el, function(e){ return e.matches && e.matches(MAIN_SEL); });
    return !(m && contains(m, c));
  }
  function precedes(a, b){
    try { return !!(a.compareDocumentPosition(b) & 4); } catch(e){ return false; }
  }

  // ---- roots: document + open shadow roots + same-origin frames
  var roots = [document];
  (function collect(root){
    var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for(var i = 0; i < all.length; i++){
      var el = all[i];
      if(el.shadowRoot){ roots.push(el.shadowRoot); collect(el.shadowRoot); }
      if(el.tagName === 'IFRAME' || el.tagName === 'FRAME'){
        try { if(el.contentDocument && el.contentDocument.body){ roots.push(el.contentDocument); collect(el.contentDocument); } } catch(e){}
      }
    }
  })(document);
  function eachElement(fn){
    for(var r = 0; r < roots.length; r++){
      var all = roots[r].querySelectorAll ? roots[r].querySelectorAll('*') : [];
      for(var i = 0; i < all.length; i++) fn(all[i]);
    }
  }

  // ---- 1. who is signed in (page chrome only)
  var votes = {};
  function vote(name, w, src){
    var n = nameLike(name);
    if(!n) return;
    var k = norm(n);
    if(!votes[k]) votes[k] = { name: n, score: 0, source: src };
    votes[k].score += w;
  }
  var ID_ATTR_RES = [
    /^(.{2,60}?),?\\s+(?:avatar|profile\\s+(?:picture|photo|image|pic))$/i,
    /^(?:avatar|profile\\s+(?:picture|photo|image|pic)|account(?:\\s+(?:menu|options|navigation))?|user(?:\\s+(?:menu|options|account))?|profile(?:\\s+menu)?|my\\s+account|personal\\s+menu)\\s*(?:for|of|:|-|\\u2013)\\s*(.{2,60})$/i,
    /^(?:signed|logged)\\s+in\\s+as\\s*:?\\s*(.{2,60}?)\\.?$/i,
    /^(.{2,60}?)(?:'s|\\u2019s)\\s+(?:account|profile|avatar)(?:\\s+menu)?$/i
  ];
  eachElement(function(el){
    var attrs = el.attributes;
    if(!attrs) return;
    var chrome = null;
    for(var i = 0; i < attrs.length; i++){
      var a = attrs[i];
      if(!/^(?:aria-label|title|alt|label|[a-z-]*-label)$/i.test(a.name)) continue;
      var v = clean(a.value);
      if(!v || v.length > 90) continue;
      for(var j = 0; j < ID_ATTR_RES.length; j++){
        var m = v.match(ID_ATTR_RES[j]);
        if(!m) continue;
        if(chrome === null) chrome = inChrome(el);
        var menu = !!closestComposed(el, function(e){ return e.getAttribute && (e.getAttribute('aria-haspopup') || /^(?:menu|menubar)$/.test(e.getAttribute('role') || '')); });
        var inPost = !!closestComposed(el, function(e){ return e.matches && e.matches('article, [role="article"], [role="comment"], li, [role="listitem"], tr, [role="row"], blockquote'); });
        if(!chrome && !menu) continue;
        if(inPost && !chrome) continue;
        vote(m[1], (chrome ? 2 : 0) + (menu ? 1 : 0) + (j === 2 ? 2 : 1), 'account control');
        break;
      }
    }
  });
  // "You are logged in as <Name> (Log out)" text anywhere
  for(var tr = 0; tr < roots.length; tr++){
    try {
      var tw = (roots[tr].ownerDocument || roots[tr]).createTreeWalker(roots[tr], NodeFilter.SHOW_TEXT);
      var tn;
      while((tn = tw.nextNode())){
        var tv = tn.nodeValue || '';
        if(tv.length > 200 || !/(?:logged|signed)\\s+in\\s+as/i.test(tv)) continue;
        var holder = tn.parentElement;
        var full = clean(holder ? (holder.textContent || '') : tv).slice(0, 200);
        var mm = full.match(/(?:logged|signed)\\s+in\\s+as\\s*:?\\s*([^()\\n|]{2,60}?)\\s*(?:\\(|\\||$|\\.\\s)/i);
        if(mm) vote(mm[1], 4, 'signed-in text');
      }
    } catch(e){}
  }
  var identity = null;
  Object.keys(votes).forEach(function(k){ var v = votes[k]; if(v.score >= 2 && (!identity || v.score > identity.score)) identity = v; });
  var meName = identity ? identity.name : (nameLike(KNOWN) || '');
  if(identity && KNOWN && !namesMatch(identity.name, KNOWN)){ /* page says someone else is signed in: trust the page */ }

  // ---- 2. bylines
  var NAME_PART = "[\\\\p{L}][\\\\p{L}'\\u2019.\\\\-]*(?:\\\\s+[\\\\p{L}][\\\\p{L}'\\u2019.\\\\-]*){0,4}";
  var BYLINE_RES = [
    { re: new RegExp('^(' + NAME_PART + '?)\\\\s+(posted|replied|wrote|commented|responded|said|started)\\\\b(.*)$', 'iu'), verbIdx: 2, restIdx: 3 },
    { re: new RegExp('^(?:posted|written|submitted|created|started|added|replied|reply|response|authored)\\\\s+by\\\\s*:?\\\\s+(' + NAME_PART + '?)(?:\\\\s*[-\\u2013\\u2014,|\\u00b7\\u2022(]\\\\s*|\\\\s+on\\\\s+|\\\\s+at\\\\s+|$)(.*)$', 'iu'), restIdx: 2 },
    { re: new RegExp('^by\\\\s+(' + NAME_PART + '?)(?:\\\\s*[-\\u2013\\u2014,|\\u00b7\\u2022(]\\\\s*|\\\\s+on\\\\s+|\\\\s+at\\\\s+|$)(.*)$', 'iu'), restIdx: 2 },
    { re: new RegExp('^(?:author|from)\\\\s*:\\\\s*(' + NAME_PART + '?)(?:\\\\s*[-\\u2013\\u2014,|\\u00b7\\u2022(]\\\\s*|$)(.*)$', 'iu'), restIdx: 2 }
  ];
  var DATE_RE = /\\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?(?:\\s+\\d{4})?(?:[ ,]+(?:at\\s+)?\\d{1,2}:\\d{2}\\s*(?:[ap]\\.?m\\.?)?)?|\\b\\d{1,2}\\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?(?:,?\\s+\\d{4})?(?:,?\\s+\\d{1,2}:\\d{2}\\s*(?:[ap]\\.?m\\.?)?)?|\\b\\d{1,2}\\/\\d{1,2}\\/\\d{2,4}\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b(?:today|yesterday)\\b|\\b\\d+\\s+(?:minutes?|hours?|days?|weeks?|months?)\\s+ago\\b/i;
  var SKIP_TAGS = /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|TEXTAREA|SELECT|OPTION|INPUT|BUTTON)$/;
  var bylines = [];
  eachElement(function(el){
    if(SKIP_TAGS.test(el.tagName)) return;
    var txt = clean(el.textContent || '');
    if(txt.length < 3 || txt.length > 160) return;
    if(closestComposed(el, function(e){ return /^(?:BLOCKQUOTE|Q|BUTTON|TEXTAREA)$/.test(e.tagName) || e.isContentEditable || (e.getAttribute && e.getAttribute('role') === 'button'); })) return;
    var hit = null;
    for(var i = 0; i < BYLINE_RES.length && !hit; i++){
      var m = txt.match(BYLINE_RES[i].re);
      if(!m) continue;
      var nm = nameLike(m[1]);
      if(!nm) continue;
      var rest = clean(m[BYLINE_RES[i].restIdx] || '');
      // "<Name> posted" needs a date or nothing after it ("Jane posted Oct 3"), not a sentence
      if(i === 0 && rest && !DATE_RE.test(rest) && rest.split(' ').length > 6) continue;
      var verb = BYLINE_RES[i].verbIdx ? String(m[BYLINE_RES[i].verbIdx]).toLowerCase() : (/^(?:replied|reply|response)/i.test(txt) ? 'replied' : 'posted');
      hit = { name: nm, rest: rest, verb: verb, bare: false };
    }
    if(!hit && meName && namesMatch(txt, meName) && nameLike(txt)){
      hit = { name: nameLike(txt), rest: '', verb: 'posted', bare: true };
    }
    if(!hit) return;
    if(isHidden(el)) return;
    hit.el = el;
    hit.mine = !!meName && namesMatch(hit.name, meName);
    bylines.push(hit);
  });
  // keep the deepest element per byline (an ancestor with the same text is the same byline)
  bylines = bylines.filter(function(b){
    return !bylines.some(function(o){ return o !== b && norm(o.name) === norm(b.name) && contains(b.el, o.el); });
  });
  // bare-name bylines: only inside a post structure, never in page chrome, and before any prose
  var POST_SEL = 'article, [role="article"], [role="comment"], [role="listitem"], li, [role="treeitem"], tr, [role="row"]';
  function postContainer(el){ return closestComposed(parentOf(el), function(e){ return e.matches && e.matches(POST_SEL); }); }
  bylines = bylines.filter(function(b){
    if(inChrome(b.el) && !closestComposed(b.el, function(e){ return e.matches && e.matches('article, [role="article"], [role="comment"]'); })) return false;
    if(!b.bare) return true;
    var c = postContainer(b.el);
    if(!c) return false;
    // an author line is short ("Sam Rivera · Sep 23"); a name inside a sentence is a mention
    for(var up = b.el; up && up !== c; up = parentOf(up)){
      if(/^(?:P|BLOCKQUOTE|Q)$/.test(up.tagName)) return false;
    }
    var blk = closestComposed(parentOf(b.el), function(e){ return /^(?:DIV|P|HEADER|SECTION|TD|LI|ARTICLE|SPAN)$/.test(e.tagName); });
    if(blk && blk !== c && contains(c, blk) && (clean(blk.textContent || '').match(/[\\p{L}0-9']+/gu) || []).length > 14) return false;
    // A bare name in a list/table row (an index's "started by" / "last post" column) only says the
    // student posted in that thread: follow its link, never read the row as their text. A bare name
    // heading an article/comment structure is a real byline.
    b.listOnly = !closestComposed(b.el, function(e){ return e.matches && e.matches('article, [role="article"], [role="comment"]'); });
    return true;
  });

  function bylineCount(root){
    var n = 0;
    for(var i = 0; i < bylines.length; i++) if(contains(root, bylines[i].el)) n++;
    return n;
  }

  // ---- 3. prose under a byline (composed walk; nested posts with their own byline are skipped)
  var BLOCK_TAGS = /^(?:P|DIV|LI|UL|OL|H[1-6]|BLOCKQUOTE|PRE|SECTION|ARTICLE|TD|TH|TR|TABLE|HEADER|FOOTER|MAIN|ASIDE|FIGURE|FIGCAPTION|DD|DT|DL|BR|HR|NAV|FORM|FIELDSET)$/;
  var UI_LINE = /^(?:reply|quote|edit|delete|flag|report|like|unlike|share|permalink|link|subscribe|subscribed|unsubscribe|mark as (?:read|unread)|unread|read|show more|show less|read more|see more|collapse|expand|view (?:replies|profile|thread)|\\d+\\s+(?:replies|reply|views?|likes?|posts?|unread)|actions(?: for .*)?|more options|rate|rating|\\d+\\s*\\/\\s*\\d+|attachments?|print|email author)$/i;
  function excludedEl(e, unit, self){
    if(SKIP_TAGS.test(e.tagName) || e.tagName === 'SVG' || e.tagName === 'svg') return true;
    if(/^H[1-6]$/.test(e.tagName) || e.getAttribute('role') === 'heading') return true;
    var role = e.getAttribute('role') || '';
    if(/^(?:button|status|alert|navigation|menu|menubar|toolbar|dialog|search|tooltip|img)$/.test(role)) return true;
    if(e.getAttribute('aria-hidden') === 'true') return true;
    if(e.isContentEditable || e.tagName === 'LABEL' || e.tagName === 'NAV' || e.tagName === 'BLOCKQUOTE') return true;
    if(e.tagName === 'A'){ var lt = clean(e.textContent || ''); if(UI_LINE.test(lt) || !lt) return true; }
    if(self && e === self.el) return true;
    if(e !== unit && self && !contains(e, self.el)){
      // someone else's post inside this one (a nested reply): it carries its own byline…
      for(var i = 0; i < bylines.length; i++){ if(bylines[i] !== self && contains(e, bylines[i].el)) return true; }
      // …or is a nested article/comment (a reply), or a list item holding one or a timestamp
      if(e.matches && e.matches('article, [role="article"], [role="comment"]')) return true;
      if(e.matches && e.matches('li, [role="listitem"], [role="treeitem"]') && e.querySelector && e.querySelector('article, [role="article"], [role="comment"], time')) return true;
    }
    return isHidden(e);
  }
  function readUnit(unit, self){
    var lines = [];
    var cur = '', curEl = null;
    function flush(){ var t = clean(cur); if(t) lines.push({ text: t, el: curEl }); cur = ''; curEl = null; }
    function walk(node, blockEl){
      if(node.nodeType === 3){ if(!curEl) curEl = blockEl; cur += node.nodeValue; return; }
      if(node.nodeType !== 1 && node.nodeType !== 11) return;
      if(node.nodeType === 1){
        if(excludedEl(node, unit, self)) return;
        if(node.tagName === 'BR' || node.tagName === 'HR'){ flush(); return; }
      }
      var isBlock = node.nodeType === 1 && (BLOCK_TAGS.test(node.tagName) || (function(){
        try { var d = (node.ownerDocument.defaultView || window).getComputedStyle(node).display; return /^(?:block|flex|grid|list-item|table)/.test(d); } catch(e){ return false; }
      })());
      if(isBlock) flush();
      var nextBlock = isBlock ? node : blockEl;
      if(node.nodeType === 1 && node.shadowRoot){ var sk = node.shadowRoot.childNodes; for(var s = 0; s < sk.length; s++) walk(sk[s], nextBlock); }
      if(node.nodeType === 1 && node.tagName === 'IFRAME'){ try { if(node.contentDocument && node.contentDocument.body) walk(node.contentDocument.body, node); } catch(e){} return; }
      var kids = node.childNodes;
      for(var k = 0; k < kids.length; k++) walk(kids[k], nextBlock);
      if(isBlock) flush();
    }
    walk(unit, unit);
    flush();
    // prose lines: real sentences, not labels or metadata
    function wordsOf(t){ return (t.match(/[\\p{L}0-9']+/gu) || []).length; }
    lines.forEach(function(l){ l.w = wordsOf(l.text); l.prose = (l.w >= 8 && /[.!?;:,]/.test(l.text)) || l.w >= 14; });
    var prose = lines.filter(function(l){ return l.prose; });
    if(!prose.length) return '';
    // The post body = the element around the heaviest paragraph, widened only while that adds a
    // real paragraph (15+ words). Page notices ("This page marks posts as read", "There are no
    // replies") are short sentences and do not widen it into the page UI.
    var heavy = prose.reduce(function(a, b){ return b.w > a.w ? b : a; });
    function proseIn(el){
      var pw = 0;
      for(var q = 0; q < prose.length; q++) if(contains(el, prose[q].el)) pw += prose[q].w;
      return pw;
    }
    var best = heavy.el, bestPW = proseIn(heavy.el);
    var cand = heavy.el === unit ? null : parentOf(heavy.el);
    while(cand){
      var pw = proseIn(cand);
      if(pw > bestPW){
        var maxAdded = 0;
        for(var q2 = 0; q2 < prose.length; q2++){
          if(contains(cand, prose[q2].el) && !contains(best, prose[q2].el)) maxAdded = Math.max(maxAdded, prose[q2].w);
        }
        if(maxAdded >= 15){ best = cand; bestPW = pw; }
      }
      if(cand === unit) break;
      cand = parentOf(cand);
    }
    var root = best || unit;
    var kept = lines.filter(function(l){ return contains(root, l.el) && !UI_LINE.test(l.text) && !DATE_RE.test(l.text.length < 40 ? l.text : '~'); });
    return kept.map(function(l){ return l.text; }).join('\\n').slice(0, 8000);
  }
  function headingsIn(unit){
    var found = [];
    (function walk(n){
      if(!n) return;
      var kids = n.nodeType === 1 && n.shadowRoot ? Array.prototype.slice.call(n.shadowRoot.childNodes).concat(Array.prototype.slice.call(n.childNodes)) : (n.childNodes ? Array.prototype.slice.call(n.childNodes) : []);
      for(var i = 0; i < kids.length; i++){
        var k = kids[i];
        if(k.nodeType !== 1) continue;
        if((/^H[1-6]$/.test(k.tagName) || k.getAttribute('role') === 'heading') && clean(k.textContent || '') && !isHidden(k)){ found.push(k); continue; }
        walk(k);
      }
    })(unit);
    return found;
  }
  function headingIn(unit){ return headingsIn(unit)[0] || null; }
  /** The post's title: the last heading before its byline, else the first one after it. */
  function headingFor(unit, bylineEl){
    var hs = headingsIn(unit);
    var before = hs.filter(function(h){ return precedes(h, bylineEl); });
    return before.length ? before[before.length - 1] : (hs[0] || null);
  }
  function linksIn(el){
    var out = [];
    (function walk(n){
      if(!n) return;
      if(n.nodeType === 1 && n.tagName === 'A' && n.href) out.push(n);
      if(n.nodeType === 1 && n.shadowRoot) walk(n.shadowRoot);
      var kids = n.childNodes || [];
      for(var i = 0; i < kids.length; i++) if(kids[i].nodeType === 1 || kids[i].nodeType === 11) walk(kids[i]);
    })(el);
    return out;
  }
  function httpHref(a){ var h = a.href || ''; return /^https?:\\/\\//i.test(h) && !/^javascript:/i.test(a.getAttribute('href') || '') ? h.split('#')[0] : ''; }

  var posts = [];
  var others = 0;
  bylines.forEach(function(b){
    if(!b.mine){ others++; return; }
    // unit: the nearest post structure that holds prose or a title link, else the largest
    // ancestor (below <body>, up to the main region) that holds no other byline
    var unit = null;
    var c = postContainer(b.el), firstC = true;
    while(c){
      var n = bylineCount(c);
      // A container whose first byline is someone else's is THEIR post (ours is a reply inside it)
      var leadsWithOther = bylines.some(function(o){ return o !== b && contains(c, o.el) && precedes(o.el, b.el); });
      if(leadsWithOther || (n > 1 && !firstC)) break;
      if(n > 1 || readUnit(c, b) || headingIn(c)){ unit = c; break; }
      c = postContainer(c);
      firstC = false;
    }
    if(!unit){
      var u = parentOf(b.el);
      while(u){
        var up = parentOf(u);
        if(!up || /^(?:BODY|HTML)$/.test(up.tagName) || bylineCount(up) > 1) break;
        if(u.matches && u.matches('main, [role="main"]')) break;
        u = up;
      }
      unit = u || b.el;
    }
    var body = b.listOnly ? '' : readUnit(unit, b);
    var h = headingFor(unit, b.el);
    var title = h ? clean(h.textContent || '').slice(0, 160) : '';
    var thread = '';
    if(h){ var hl = linksIn(h).map(httpHref).filter(Boolean); thread = hl[0] || ''; }
    if(!thread){
      var ls = linksIn(unit).filter(function(a){ var t = clean(a.textContent || ''); return t && !UI_LINE.test(t) && !namesMatch(t, b.name) && httpHref(a); });
      if(ls.length){ thread = httpHref(ls[0]); if(!title) title = clean(ls[0].textContent || '').slice(0, 160); }
    }
    var dm = (b.rest || '').match(DATE_RE) || clean(unit.textContent || '').slice(0, 600).match(DATE_RE);
    var outer = postContainer(unit);
    var nestedReply = (!!outer && bylines.some(function(o){ return o !== b && contains(outer, o.el) && precedes(o.el, b.el); })) ||
      !!closestComposed(parentOf(unit), function(e){ return e.matches && e.matches('article, [role="article"], [role="comment"]'); });
    posts.push({
      author: b.name,
      title: title,
      dateText: dm ? clean(dm[0]).slice(0, 40) : '',
      isReply: /^(?:replied|responded)$/.test(b.verb) || /^re\\s*:/i.test(title) || nestedReply,
      body: body,
      words: (body.match(/[\\p{L}0-9']+/gu) || []).length,
      threadHref: thread
    });
  });

  // ---- 4. links (for finding the discussion index, topics and threads)
  var links = [];
  var seen = {};
  for(var lr = 0; lr < roots.length && links.length < 400; lr++){
    var as = roots[lr].querySelectorAll ? roots[lr].querySelectorAll('a[href]') : [];
    for(var li = 0; li < as.length && links.length < 400; li++){
      var a = as[li];
      var href = httpHref(a);
      if(!href) continue;
      var text = clean(a.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '').slice(0, 160);
      if(!text) continue;
      var key = href + '|' + text;
      if(seen[key]) continue;
      seen[key] = 1;
      if(isHidden(a)) continue;
      var row = closestComposed(a, function(e){ return e.matches && e.matches('tr, [role="row"]'); }) || closestComposed(a, function(e){ return e.matches && e.matches('li, [role="listitem"], article, [role="article"]'); });
      var rowText = row ? clean(row.textContent || '').slice(0, 300) : '';
      links.push({
        text: text,
        href: href,
        inChrome: inChrome(a),
        rowText: rowText,
        rowMentionsMe: !!meName && rowText.length > 0 && norm(rowText).indexOf(norm(meName)) >= 0
      });
    }
  }

  return JSON.stringify({
    url: location.href,
    title: document.title || '',
    identity: identity ? { name: identity.name, source: identity.source } : (meName ? { name: meName, source: 'known' } : null),
    posts: posts,
    otherBylines: others,
    links: links
  });
})()`
}

// ── bench/course-capture.ts ──

export function buildLegacyDescribeNavControlScript(elementId: string): string {
  return `(function(){
  var id = ${JSON.stringify(elementId)};
  function findIn(root){
    if (!root || !root.querySelector) return null;
    var hit = root.querySelector('[data-af-nav="' + CSS.escape(id) + '"]');
    if (hit) return hit;
    var all = root.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.shadowRoot) { var sh = findIn(el.shadowRoot); if (sh) return sh; }
      if (el.tagName === 'IFRAME') { try { if (el.contentDocument) { var fh = findIn(el.contentDocument); if (fh) return fh; } } catch (e) {} }
    }
    return null;
  }
  function clean(t){ return String(t || '').replace(/\\s+/g, ' ').trim(); }
  var el = findIn(document);
  if (!el) return JSON.stringify({ found: false });
  var label = clean(el.getAttribute('aria-label'));
  if (!label && el.getAttribute('aria-labelledby')) {
    var d = el.ownerDocument;
    label = clean(el.getAttribute('aria-labelledby').split(/\\s+/).map(function(x){ var n = d.getElementById(x); return n ? n.textContent : ''; }).join(' '));
  }
  if (!label) label = clean(el.textContent);
  if (!label) label = clean(el.getAttribute('title') || el.getAttribute('value'));
  if (!label && el.querySelector) { var img = el.querySelector('img[alt]'); if (img) label = clean(img.getAttribute('alt')); }
  return JSON.stringify({ found: true, label: label.slice(0, 160), role: el.getAttribute('role') || '', tag: String(el.tagName || '').toLowerCase() });
})()`
}

// ── controller.ts (screen reader: page down) ──

export const LEGACY_SCROLL_PAGE_DOWN_SCRIPT = '(function(){var y=window.scrollY;window.scrollBy(0,Math.round(window.innerHeight*0.9));return String(window.scrollY>y+4)})()'

// ── eval/case-pages.ts ──

export const LEGACY_DEFINE_CUSTOM_ELEMENTS =
  '<script data-af-eval-define>(function(){var seen={};function scan(root){var all=root.querySelectorAll("*");' +
  'for(var i=0;i<all.length;i++){var el=all[i],n=el.localName||"";' +
  'if(n.indexOf("-")>0&&!seen[n]){seen[n]=1;try{if(!customElements.get(n))customElements.define(n,class extends HTMLElement{});}catch(e){}}' +
  'if(el.shadowRoot)scan(el.shadowRoot);}}try{scan(document);}catch(e){}' +
  'var s=document.currentScript;if(s&&s.parentNode)s.parentNode.removeChild(s);})()</script>'

// ── scripts/quality/case-replay.ts ──

export function legacyInjectFramesScript(frames: Array<{ i: number; html: string }>): string {
  return `(async function(){
  var frames = ${JSON.stringify(frames)};
  var roots = [document];
  (function walk(r){ r.querySelectorAll('*').forEach(function(el){ if (el.shadowRoot) { roots.push(el.shadowRoot); walk(el.shadowRoot); } }); })(document);
  var els = [];
  roots.forEach(function(r){ r.querySelectorAll('iframe, frame').forEach(function(f){ els.push(f); }); });
  var waits = [];
  frames.forEach(function(fr){
    var el = els[fr.i];
    if (!el) return;
    el.removeAttribute('sandbox');
    waits.push(new Promise(function(res){ el.addEventListener('load', function(){ res(); }, { once: true }); setTimeout(res, 3000); }));
    el.srcdoc = fr.html;
  });
  await Promise.all(waits);
  return String(waits.length);
})()`
}
