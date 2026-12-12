/**
 * TEST FIXTURE — not shipped in the app. The string page scripts as they were before they moved into
 * the page-script package (apps/desktop/page-scripts/src), copied verbatim by script from commit
 * 6e7d29a: portal/page-scripts.ts (every builder), browser/dom-writer.ts (the writer scripts) and
 * browser/autosave-guard.ts (the probe and its two pattern sources, frozen here), with only these
 * renames: the builders are `buildLegacy…Script`, the constants carry `LEGACY_`, and the helper
 * strings they embedded (PAYMENT_PAGE_FNS, ANSWER_POST_PAGE_FNS, EMBEDDED_FRAME_SCAN_FN) are the
 * hand-written originals kept in ./legacy-extractor.ts.
 *
 * Read by the parity suite (scripts/tests/page-scripts-parity.test.ts), which asserts the compiled
 * package returns the same strings, leaves the same page state and dispatches the same events as this
 * reference. Do not edit it to make a parity check pass: fix the port.
 */
/* eslint-disable */
import { ACCENT_RGB, DEFAULT_VISUAL, type DomAnswerAction, type DomVisualConfig } from '../../../electron/services/autofill/browser/types'
import { hasFormatting, markupPlainText, parseMarkup, type MarkupBlock } from '../../../electron/services/autofill/format/markup'
import { LEGACY_ANSWER_POST_PAGE_FNS, LEGACY_EMBEDDED_FRAME_SCAN_FN, LEGACY_PAYMENT_PAGE_FNS } from './legacy-extractor'

// ── portal/page-scripts.ts @ 6e7d29a ──────────────────────────────────────────────────────────

/**
 * Async in-page scroll sweep for Study Browser: smoothly scrolls main window AND
 * any large scrollable inner pane (e.g. Outlook/Gmail/Canvas/Blackboard) top-to-bottom
 * so lazy-loaded To-Do lists, emails, and assignments render completely before extraction.
 */
export function buildLegacyPortalScrollSweepScript(): string {
  return `(async function(){
  function wait(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
  var origY = window.scrollY || 0;
  var docH = Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0);
  var vh = Math.max(400, window.innerHeight || 800);
  var maxSteps = Math.min(12, Math.ceil(docH / (vh * 0.85)));
  for(var i = 1; i <= maxSteps; i++){
    window.scrollTo(0, Math.min(docH, Math.round(i * vh * 0.85)));
    await wait(160);
    docH = Math.max(docH, document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0);
  }
  window.scrollTo(0, origY);

  // Also sweep the largest scrollable inner container (handles Gmail, Outlook, Blackboard Ultra, VitalSource)
  var bestPane = null;
  var bestExtra = 0;
  document.querySelectorAll('main, [role="main"], section, div').forEach(function(el){
    if(el === document.body || el === document.documentElement) return;
    var cs = window.getComputedStyle(el);
    if(!cs) return;
    if(cs.overflowY === 'auto' || cs.overflowY === 'scroll'){
      var extra = el.scrollHeight - el.clientHeight;
      if(el.clientHeight >= 260 && extra > 120 && extra > bestExtra){
        bestExtra = extra;
        bestPane = el;
      }
    }
  });
  if(bestPane){
    var origPaneTop = bestPane.scrollTop;
    var paneH = bestPane.scrollHeight;
    var paneSteps = Math.min(10, Math.ceil(paneH / Math.max(300, bestPane.clientHeight * 0.85)));
    for(var j = 1; j <= paneSteps; j++){
      bestPane.scrollTop = Math.min(paneH, Math.round(j * bestPane.clientHeight * 0.85));
      await wait(160);
      paneH = Math.max(paneH, bestPane.scrollHeight);
    }
    bestPane.scrollTop = origPaneTop;
  }
  await wait(120);
  return 'ok';
})();`
}

/**
 * Universal, portal-agnostic extractor: reads ALL visible text top-to-bottom (main doc +
 * Shadow DOM + same-origin iframes), hoists To-Do/Upcoming/Sidebar widgets, and captures
 * every clickable link with full surrounding row/card context.
 */
export function buildLegacyPortalScoutScript(): string {
  return `(function(){
  ${LEGACY_EMBEDDED_FRAME_SCAN_FN}
  function cleanInline(s){ return String(s || '').replace(/\\u00a0/g, ' ').replace(/[ \\t\\r\\n]+/g, ' ').trim(); }
  function cleanMultiline(s){
    return String(s || '')
      .replace(/\\u00a0/g, ' ')
      .replace(/\\r\\n?/g, '\\n')
      .split('\\n')
      .map(function(line){ return line.replace(/\\t+/g, ' | ').replace(/ {2,}/g, ' ').trim(); })
      .filter(Boolean)
      .join('\\n');
  }
  function isHidden(el){
    if(!el || el.nodeType !== 1) return true;
    if(el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var cs = win.getComputedStyle(el);
    return !cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0';
  }

  // Walk main document + open Shadow Roots + same-origin iframes so modern LMS widgets are never missed
  var roots = [document];
  function collectRoots(root){
    try {
      var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for(var i = 0; i < all.length; i++){
        var el = all[i];
        if(el.shadowRoot){
          roots.push(el.shadowRoot);
          collectRoots(el.shadowRoot);
        }
        if(el.tagName === 'IFRAME'){
          try {
            if(el.contentDocument && el.contentDocument.body){
              roots.push(el.contentDocument);
              collectRoots(el.contentDocument);
            }
          } catch(e){}
        }
      }
    } catch(e){}
  }
  collectRoots(document);

  var formControlCount = 0;
  var hasPasswordInput = false;
  var links = [];
  var seenHref = new Set();
  var prioritySections = [];
  var structuredTables = [];

  for(var r = 0; r < roots.length; r++){
    var root = roots[r];
    if(!root.querySelectorAll) continue;

    root.querySelectorAll('input, textarea, select, [contenteditable="true"]').forEach(function(el){
      if(isHidden(el)) return;
      if(el.tagName === 'INPUT'){
        var t = (el.type || 'text').toLowerCase();
        if(t === 'password'){ hasPasswordInput = true; return; }
        if(['hidden','submit','button','reset','image','search'].indexOf(t) >= 0) return;
      }
      var nav = el.closest && el.closest('nav, [role="search"]');
      if(nav) return;
      formControlCount++;
    });

    // Preserve leaf structured assignment tables (skip outer layout wrappers that contain nested tables)
    root.querySelectorAll('table, [role="table"], [role="grid"]').forEach(function(tbl){
      if(isHidden(tbl)) return;
      if(tbl.tagName === 'TABLE' && tbl.querySelector('table')) return;
      var rows = tbl.querySelectorAll('tr, [role="row"]');
      if(!rows || rows.length < 2) return;
      var formatted = [];
      for(var ri = 0; ri < rows.length && ri < 80; ri++){
        var row = rows[ri];
        if(isHidden(row)) continue;
        var cells = row.querySelectorAll('th, td, [role="columnheader"], [role="cell"], [role="gridcell"]');
        var parts = [];
        var nonEmpty = 0;
        for(var ci = 0; ci < cells.length; ci++){
          var cellTxt = cleanInline(cells[ci].innerText || cells[ci].textContent || '');
          if(cellTxt) nonEmpty++;
          parts.push(cellTxt ? cellTxt.slice(0, 140) : '—');
        }
        if(nonEmpty >= 2) formatted.push(parts.join(' | '));
      }
      if(formatted.length >= 2){
        structuredTables.push(formatted.join('\\n').slice(0, 6000));
      }
    });

    // Hoist To-Do, Upcoming, Due, and Sidebar panels to the top with line breaks preserved
    root.querySelectorAll('aside, [class*="todo" i], [id*="todo" i], [class*="upcoming" i], [class*="planner" i], [aria-label*="to do" i], [aria-label*="coming up" i]').forEach(function(sec){
      if(isHidden(sec)) return;
      var txt = cleanMultiline(sec.innerText || sec.textContent || '');
      if(txt.length >= 20 && txt.length <= 5000){
        prioritySections.push(txt);
      }
    });

    root.querySelectorAll('a[href]').forEach(function(a){
      if(isHidden(a)) return;
      var href = a.href || '';
      if(!href || !/^https?:\\/\\//i.test(href)) return;
      if(href === window.location.href || href.endsWith('#')) return;
      var text = cleanInline(a.innerText || a.textContent || a.getAttribute('aria-label') || '');
      if(!text || text.length < 2) return;
      var card = a.closest('tr, [role="row"], li, article, [class*="todo" i], [class*="planner" i], [class*="assignment" i], [class*="upcoming" i], [class*="card" i], section');
      var ctx = '';
      if(card && (card.tagName === 'TR' || card.getAttribute('role') === 'row')){
        var rowCells = card.querySelectorAll('th, td, [role="cell"], [role="gridcell"]');
        var cParts = [];
        for(var k = 0; k < rowCells.length; k++){
          var ct = cleanInline(rowCells[k].innerText || rowCells[k].textContent || '');
          if(ct) cParts.push(ct);
        }
        ctx = cParts.join(' | ');
      } else if(card){
        ctx = cleanInline(card.innerText || card.textContent || '');
      }
      if(ctx.length < text.length + 12 && a.parentElement && a.parentElement.parentElement){
        ctx = cleanInline(a.parentElement.parentElement.innerText || a.parentElement.parentElement.textContent || '');
      }
      ctx = (ctx || text).slice(0, 320);
      var key = href + '|' + text.slice(0, 60);
      if(seenHref.has(key)) return;
      seenHref.add(key);
      links.push({ text: text.slice(0, 140), href: href, context: ctx });
    });
  }

  // Collect visible text from open Shadow Roots & same-origin iframes with line breaks preserved!
  var shadowChunks = [];
  var seenShadow = new Set();
  for(var sIdx = 1; sIdx < roots.length; sIdx++){
    var sRoot = roots[sIdx];
    try {
      var rawTxt = sRoot.body ? (sRoot.body.innerText || sRoot.body.textContent || '') : (sRoot.textContent || '');
      var cleaned = cleanMultiline(rawTxt);
      if(cleaned.length >= 16 && !seenShadow.has(cleaned.slice(0, 120))){
        seenShadow.add(cleaned.slice(0, 120));
        shadowChunks.push(cleaned.slice(0, 2500));
      }
    } catch(e){}
  }

  var tableBlock = structuredTables.length ? '[STRUCTURED ASSIGNMENT TABLES (COLUMNS SEPARATED BY |)]\\n' + Array.from(new Set(structuredTables)).join('\\n---\\n').slice(0, 12000) + '\\n\\n' : '';
  var hoisted = prioritySections.length ? '[PRIORITY TO-DO & SIDEBAR WIDGETS]\\n' + Array.from(new Set(prioritySections)).join('\\n---\\n').slice(0, 8000) + '\\n\\n' : '';
  var shadowText = shadowChunks.length ? '[EMBEDDED WIDGETS & SHADOW DOM]\\n' + shadowChunks.join('\\n---\\n').slice(0, 9000) + '\\n\\n' : '';
  var bodyText = cleanMultiline(document.body ? document.body.innerText : '').slice(0, 16000);
  var pageText = (tableBlock + hoisted + shadowText + '[FULL PAGE TOP-TO-BOTTOM]\\n' + bodyText).slice(0, 36000);
  return JSON.stringify({
    url: window.location.href,
    title: document.title || '',
    pageText: pageText,
    links: links.slice(0, 200),
    formControlCount: formControlCount,
    hasPasswordInput: hasPasswordInput,
    embeddedFrames: (function(){ try { return afScanEmbeddedFrames(); } catch(e){ return undefined; } })()
  });
})();`
}

/**
 * Universal step-navigation script:
 * - Clicks safe launch buttons ("Start Assignment", "Resume", "Begin") when phase === 'launch'.
 * - Clicks step-advance buttons ("Submit Answer & Continue", "Check Answer", "Next Question", "Continue")
 *   when phase === 'advance' and mode allows step submission.
 * - Clicks final submit ("Submit Assignment", "Finish & Submit") ONLY when phase === 'final-submit'
 *   and the user explicitly chose 'fill-and-submit'.
 */
export function buildLegacyStepNavigationScript(
  phase: 'launch' | 'advance' | 'final-submit'
): string {
  const safePhase = JSON.stringify(phase)
  return `(function(){
  ${LEGACY_PAYMENT_PAGE_FNS}
  var phase = ${safePhase};
  function clean(s){ return String(s || '').replace(/\\s+/g, ' ').trim(); }
  function isVisible(el){
    if(!el || el.nodeType !== 1) return false;
    if(el.hidden || el.disabled) return false;
    var cs = window.getComputedStyle(el);
    if(!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    var r = el.getBoundingClientRect();
    return r.width >= 16 && r.height >= 14;
  }

  var bodyText = clean(document.body ? document.body.innerText : '').toLowerCase();
  // Hard safety stops: never bypass proctoring, MFA, logins, or CAPTCHAs
  if(/respondus|lockdown browser|honorlock|proctorio|proctoru|examity/.test(bodyText)){
    return JSON.stringify({ kind: 'gate-flagged', reason: 'Proctored exam detected — skipped for manual handling.' });
  }
  if(document.querySelector('input[type="password"]') && /sign in|log in|duo|two-factor|verify your identity/.test(bodyText)){
    return JSON.stringify({ kind: 'gate-flagged', reason: 'Login or MFA screen detected — sign in first.' });
  }
  if(document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')){
    return JSON.stringify({ kind: 'gate-flagged', reason: 'CAPTCHA verification detected — paused for user.' });
  }

  var candidates = Array.from(document.querySelectorAll('button, input[type="button"], input[type="submit"], a[role="button"], a.btn'));
  var patterns =
    phase === 'launch'
      ? [/^(start|begin|resume|launch|take|open)\\b.*(assignment|quiz|homework|attempt|activity)?$/i, /^load .* in a new window$/i]
      : phase === 'advance'
        ? [
            /^(submit answer|check answer|save & continue|save and continue|submit & continue|submit and continue|submit part|next question|next step|next page|continue|next\\s*→?)$/i,
            /submit.*continue|next\\s+question|check\\s+my\\s+work/i
          ]
        : [/^(submit assignment|submit quiz|submit exam|finish & submit|finish and submit|grade\s+(assignment|quiz|exam|test|submission|my\s+work|all)|turn in|submit all|submit all and finish)$/i];

  for(var p = 0; p < patterns.length; p++){
    for(var i = 0; i < candidates.length; i++){
      var el = candidates[i];
      if(!isVisible(el)) continue;
      if(el.closest && el.closest('nav, header, [role="navigation"], [role="banner"]')) continue;
      // Never a control of a form that takes payment details, in any mode (policy makePayments)
      if(afPayInForm(el)) continue;
      var txt = clean(el.innerText || el.value || el.getAttribute('aria-label') || '');
      if(!txt || txt.length > 60) continue;
      if(/reset|clear|cancel|delete|drop|withdraw/i.test(txt)) continue;
      if(patterns[p].test(txt)){
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.click();
        return JSON.stringify({ kind: 'clicked', label: txt });
      }
    }
  }
  return JSON.stringify({ kind: 'none' });
})();`
}

/**
 * Universal Indexed Action Map (Zero site-specific selectors):
 * Walks main doc + open Shadow DOM + same-origin iframes and tags EVERY visible interactive
 * link, button, tab, menu item, and clickable card with `data-af-nav="E1..E120"`.
 */
export function buildLegacyUniversalActionMapScript(): string {
  return `(function(){
  ${LEGACY_PAYMENT_PAGE_FNS}
  ${LEGACY_ANSWER_POST_PAGE_FNS}
  function clean(s){ return String(s || '').replace(/\\u00a0/g, ' ').replace(/[ \\t\\r\\n]+/g, ' ').trim(); }
  function isVisible(el){
    if(!el || el.nodeType !== 1) return false;
    if(el.hidden || el.disabled || el.getAttribute('aria-hidden') === 'true') return false;
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var cs = win.getComputedStyle(el);
    if(!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    var r = el.getBoundingClientRect();
    return r.width >= 14 && r.height >= 12;
  }

  var bodyText = clean(document.body ? document.body.innerText : '');
  var lowerBody = bodyText.toLowerCase();
  var safetyFlag = null;
  if(/respondus|lockdown browser|honorlock|proctorio|proctoru|examity/.test(lowerBody)){
    safetyFlag = 'Proctored exam environment detected — flagged for manual completion.';
  } else if(document.querySelector('input[type="password"]') && /sign in|log in|duo|two-factor|verify your identity|sso/.test(lowerBody)){
    safetyFlag = 'Login or multi-factor authentication screen detected — sign in manually first.';
  } else if(document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')){
    safetyFlag = 'CAPTCHA verification detected — paused for user.';
  }

  var roots = [document];
  function collectRoots(root){
    try {
      var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for(var i = 0; i < all.length; i++){
        var el = all[i];
        if(el.shadowRoot){ roots.push(el.shadowRoot); collectRoots(el.shadowRoot); }
        if(el.tagName === 'IFRAME'){
          try { if(el.contentDocument && el.contentDocument.body){ roots.push(el.contentDocument); collectRoots(el.contentDocument); } } catch(e){}
        }
      }
    } catch(e){}
  }
  collectRoots(document);

  var elements = [];
  var seq = 0;
  var seenEl = new WeakSet();
  // Collect buttons & submit controls FIRST so action buttons (Submit Answer, Submit Assignment, Next)
  // are never crowded out by dozens of help/resource links on busy homework platforms like WebAssign!
  var selectors = [
    'button, input[type="submit"], input[type="button"], [role="button"], [role="tab"]',
    'a[href], [role="link"], [role="menuitem"]'
  ];

  for(var sIdx = 0; sIdx < selectors.length && seq < 180; sIdx++){
    for(var r = 0; r < roots.length && seq < 180; r++){
      var root = roots[r];
      if(!root.querySelectorAll) continue;
      var list = root.querySelectorAll(selectors[sIdx]);
      for(var i = 0; i < list.length && seq < 180; i++){
        var el = list[i];
        if(seenEl.has(el) || !isVisible(el)) continue;
        seenEl.add(el);

        var href = (el.tagName === 'A' && el.href && /^https?:\\/\\//i.test(el.href)) ? el.href : '';
        var label = clean(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '');
        if(!label || label.length < 2) continue;
        if(label.length > 120) label = label.slice(0, 120);

        var card = el.closest('li, tr, article, [class*="card" i], [class*="todo" i], [class*="item" i], [class*="question" i], form, section');
        var ctx = card ? clean(card.innerText || card.textContent || '').slice(0, 220) : label;

        var roleAttr = (el.getAttribute('role') || '').toLowerCase();
        var role = roleAttr === 'tab' ? 'tab' : (el.tagName === 'A' ? 'link' : 'button');
        var id = 'E' + (++seq);
        el.setAttribute('data-af-nav', id);
        var navEl = { id: id, role: role, label: label, href: href, context: ctx };
        // Structure: the control belongs to a form that takes payment details (persist-gate paymentForm)
        if(afPayInForm(el)) navEl.paymentForm = true;
        // Structure: the submit control of a POST form that holds answer fields sends those answers
        // whatever it is called (persist-gate postsAnswers)
        if(afPostSendsAnswers(el)) navEl.postsAnswers = true;
        // Structure: the scope the field extractor found for a question block's submit control
        // (browser/dom-extractor.ts data-af-qscope; persist-gate ControlScope). Absent: unknown.
        var qScope = el.getAttribute('data-af-qsubmit') ? el.getAttribute('data-af-qscope') : null;
        if(qScope === 'question' || qScope === 'page') navEl.scope = qScope;
        elements.push(navEl);
      }
    }
  }

  // Also record visible external/LTI iframes (excluding recaptcha/analytics) so LTI embeds are visible —
  // including frames inside (nested) shadow roots and readable frames.
  try {
    var iframes = [];
    for(var ri2 = 0; ri2 < roots.length; ri2++){
      if(!roots[ri2].querySelectorAll) continue;
      var frList = roots[ri2].querySelectorAll('iframe[src]');
      for(var fj = 0; fj < frList.length; fj++) iframes.push(frList[fj]);
    }
    for(var fi = 0; fi < iframes.length && seq < 125; fi++){
      var fr = iframes[fi];
      if(!isVisible(fr)) continue;
      var src = fr.src || '';
      if(!/^https?:\\/\\//i.test(src)) continue;
      if(/recaptcha|hcaptcha|turnstile|google-analytics|doubleclick|youtube|vimeo/i.test(src)) continue;
      var frLabel = clean(fr.title || fr.getAttribute('aria-label') || 'Embedded external tool');
      var frId = 'E' + (++seq);
      elements.push({ id: frId, role: 'iframe', label: frLabel.slice(0, 100), href: src, context: 'Embedded external tool iframe' });
    }
  } catch(e){}

  return JSON.stringify({
    url: window.location.href,
    title: document.title || '',
    pageSummary: bodyText.slice(0, 8000),
    elements: elements,
    safetyFlag: safetyFlag
  });
})();`
}

/** Smoothly scroll to, briefly highlight, and click a tagged [data-af-nav="E#"] element.
 * When `preferSameTab` is true (used for LTI external-tool launches), rewrites target="_blank"
 * on links/forms to "_self" and captures blocked `window.open(url)` targets so Chrome's
 * pop-up blocker can never silently drop an external courseware launch! */
export function buildLegacyClickNavElementScript(
  elementId: string,
  opts?: { preferSameTab?: boolean }
): string {
  const safeId = JSON.stringify(elementId)
  const preferSameTab = Boolean(opts?.preferSameTab)
  return `(function(){
  var targetId = ${safeId};
  var preferSameTab = ${preferSameTab ? 'true' : 'false'};
  function findIn(root){
    if(!root || !root.querySelector) return null;
    var hit = root.querySelector('[data-af-nav="' + targetId + '"]');
    if(hit) return hit;
    var all = root.querySelectorAll('*');
    for(var i = 0; i < all.length; i++){
      var el = all[i];
      if(el.shadowRoot){
        var sh = findIn(el.shadowRoot);
        if(sh) return sh;
      }
      if(el.tagName === 'IFRAME'){
        try {
          if(el.contentDocument){
            var fh = findIn(el.contentDocument);
            if(fh) return fh;
          }
        } catch(e){}
      }
    }
    return null;
  }

  var el = findIn(document);
  if(!el) return JSON.stringify({ ok: false, reason: 'Element no longer on page' });
  try {
    var win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    var prevOutline = el.style.outline;
    el.style.outline = '2px solid #5b8cff';
    setTimeout(function(){ try { el.style.outline = prevOutline; } catch(e){} }, 500);

    var openedUrl = '';
    var origOpen = win.open;
    if(preferSameTab){
      // Avoid Chrome's pop-up blocker on non-user-gesture clicks by steering _blank links/forms into this tab
      if(el.tagName === 'A' && el.getAttribute('target') && el.getAttribute('target').toLowerCase() === '_blank'){
        el.setAttribute('target', '_self');
      }
      var form = el.closest ? el.closest('form') : null;
      if(form && form.getAttribute('target') && form.getAttribute('target').toLowerCase() === '_blank'){
        form.setAttribute('target', '_self');
      }
      try {
        (el.ownerDocument || document).querySelectorAll('form[target="_blank"]').forEach(function(f){
          f.setAttribute('target', '_self');
        });
      } catch(e){}

      try {
        win.open = function(u){
          if(u){
            try { openedUrl = new URL(String(u), win.location.href).href; } catch(e){ openedUrl = String(u); }
          }
          var res = null;
          try { res = origOpen.apply(win, arguments); } catch(e){}
          return res;
        };
      } catch(e){}
    }

    var label = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80);
    var href = (el.tagName === 'A' && el.href && /^https?:\\/\\//i.test(el.href)) ? el.href : '';

    el.focus && el.focus();
    el.click();
    if(preferSameTab && origOpen){
      try { win.open = origOpen; } catch(e){}
    }

    return JSON.stringify({ ok: true, label: label, href: href, openedUrl: openedUrl });
  } catch(e){
    return JSON.stringify({ ok: false, reason: String(e && e.message || e) });
  }
})();`
}

// ── browser/dom-writer.ts @ 6e7d29a ───────────────────────────────────────────────────────────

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
const LEGACY_RICH_TEXT_WRITER_JS = String.raw`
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

export function buildLegacyFillerScript(answers: DomAnswerAction[]): string {
  const payloadJson = JSON.stringify(answers.map(withRich)).replace(/[\u2028\u2029]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16)}`
  )

  return `(function(){
  var ATTR = 'data-af-id';
  var ACTIONS = ${payloadJson};
  var filled = [];
  var failed = [];
  ${LEGACY_RICH_TEXT_WRITER_JS}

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
  ${LEGACY_RICH_TEXT_WRITER_JS}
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
export function buildLegacySingleFieldAsyncScript(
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
export function buildLegacySingleFieldAnimateStartScript(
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

export function buildLegacySingleFieldVerifyScript(answer: DomAnswerAction): string {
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

// ── browser/autosave-guard.ts @ 6e7d29a ───────────────────────────────────────────────────────

/** Autosave code in the page's own (inline) scripts: an autosave object, call or setting. */
export const LEGACY_AUTOSAVE_SCRIPT_RE_SOURCE =
  String.raw`new\s+[\w.$]*auto-?save\w*|\b\w*auto-?save\w*\s*\(|\bauto-?save\w*["']?\s*[:=]\s*(?:true|\d|\{|["']on)`
/** Status text that says the page saves by itself. */
export const LEGACY_AUTOSAVE_TEXT_RE_SOURCE =
  String.raw`\b(?:all changes (?:have been )?saved|changes (?:are |were )?saved automatically|(?:your )?(?:answers?|responses?|work|progress) (?:are|is|will be|gets?) (?:saved|recorded) automatically|saved automatically|auto-?saved|draft saved|last saved(?: at| on)?)\b|\bsaved at \d{1,2}:\d{2}`

/**
 * In-page probe (single expression returning a JSON string): collects inline scripts, visible text and
 * autosave-labelled elements across same-origin iframes, then classifies them with the same patterns.
 * Read-only. `<input type="search" autosave>` (a browser search-history hint) is ignored.
 */
export function buildLegacyAutosaveProbeScript(): string {
  return `(function(){
  var SCRIPT_RE = new RegExp(${JSON.stringify(LEGACY_AUTOSAVE_SCRIPT_RE_SOURCE)}, 'i');
  var TEXT_RE = new RegExp(${JSON.stringify(LEGACY_AUTOSAVE_TEXT_RE_SOURCE)}, 'i');
  var signals = [];
  var scriptHit = '', textHit = '', elHit = '';
  function scan(doc, depth){
    if (!doc || depth > 3) return;
    try {
      var ss = doc.querySelectorAll('script:not([src])');
      for (var i = 0; i < ss.length && !scriptHit; i++) {
        var m = SCRIPT_RE.exec(String(ss[i].text || '').slice(0, 400000));
        if (m) scriptHit = m[0];
      }
    } catch (e) {}
    try {
      if (!textHit && doc.body) {
        var t = TEXT_RE.exec(String(doc.body.innerText || '').slice(0, 300000).replace(/\\s+/g, ' '));
        if (t) textHit = t[0];
      }
    } catch (e) {}
    try {
      if (!elHit) {
        var els = doc.querySelectorAll('[data-autosave],[data-auto-save],[id*="autosave" i],[class*="autosave" i],[id*="auto-save" i],[class*="auto-save" i]');
        for (var k = 0; k < els.length; k++) {
          var e = els[k];
          if (e.tagName === 'INPUT' && String(e.type).toLowerCase() === 'search') continue;
          elHit = (e.id ? '#' + e.id : e.tagName.toLowerCase() + '.' + String(e.className || '').split(/\\s+/)[0]);
          break;
        }
      }
    } catch (e) {}
    try {
      var frames = doc.querySelectorAll('iframe');
      for (var f = 0; f < frames.length; f++) {
        try { if (frames[f].contentDocument) scan(frames[f].contentDocument, depth + 1); } catch (e) {}
      }
    } catch (e) {}
  }
  scan(document, 0);
  if (scriptHit) signals.push('page script sets up autosave ("' + scriptHit.replace(/\\s+/g, ' ').slice(0, 40) + '")');
  if (textHit) signals.push('page says "' + textHit.slice(0, 40) + '"');
  if (elHit) signals.push('autosave element (' + elHit.slice(0, 40) + ')');
  return JSON.stringify({ autosave: signals.length > 0, signals: signals });
})()`
}
