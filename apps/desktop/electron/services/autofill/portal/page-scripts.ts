import { EMBEDDED_FRAME_SCAN_FN } from './embedded-frames'
import type { PortalScoutLink, PortalScoutSnapshot } from './types'
import { ANSWER_POST_PAGE_FNS, PAYMENT_PAGE_FNS } from '../policy/payment-signals'

/**
 * Async in-page scroll sweep for Study Browser: smoothly scrolls main window AND
 * any large scrollable inner pane (e.g. Outlook/Gmail/Canvas/Blackboard) top-to-bottom
 * so lazy-loaded To-Do lists, emails, and assignments render completely before extraction.
 */
export function buildPortalScrollSweepScript(): string {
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
export function buildPortalScoutScript(): string {
  return `(function(){
  ${EMBEDDED_FRAME_SCAN_FN}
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

/** Identify distinct course homepage URLs on a portal dashboard for optional Deep Course Scan */
export function extractCourseLinks(scout: PortalScoutSnapshot, maxCourses = 6): PortalScoutLink[] {
  const seen = new Set<string>()
  const out: PortalScoutLink[] = []
  for (const link of scout.links) {
    if (out.length >= maxCourses) break
    const isCourseUrl =
      /\/courses?\/[^/?#]+(?:\/?$|\?)/i.test(link.href) ||
      /course_id=|courseid=|\/d2l\/home\/\d+/i.test(link.href)
    if (!isCourseUrl) continue
    const cleanHref = link.href.split('#')[0]
    if (seen.has(cleanHref)) continue
    seen.add(cleanHref)
    out.push(link)
  }
  return out
}

/**
 * Universal step-navigation script:
 * - Clicks safe launch buttons ("Start Assignment", "Resume", "Begin") when phase === 'launch'.
 * - Clicks step-advance buttons ("Submit Answer & Continue", "Check Answer", "Next Question", "Continue")
 *   when phase === 'advance' and mode allows step submission.
 * - Clicks final submit ("Submit Assignment", "Finish & Submit") ONLY when phase === 'final-submit'
 *   and the user explicitly chose 'fill-and-submit'.
 */
export function buildStepNavigationScript(
  phase: 'launch' | 'advance' | 'final-submit'
): string {
  const safePhase = JSON.stringify(phase)
  return `(function(){
  ${PAYMENT_PAGE_FNS}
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
export function buildUniversalActionMapScript(): string {
  return `(function(){
  ${PAYMENT_PAGE_FNS}
  ${ANSWER_POST_PAGE_FNS}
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
export function buildClickNavElementScript(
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

