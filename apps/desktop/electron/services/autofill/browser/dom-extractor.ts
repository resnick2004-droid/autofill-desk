import { EMBEDDED_FRAME_SCAN_FN } from '../portal/embedded-frames'
import { PAYMENT_PAGE_FNS } from '../policy/payment-signals'

export function buildExtractorScript(idPrefix = 'af'): string {
  const safePrefix = idPrefix.replace(/[^a-zA-Z0-9_]/g, '') || 'af'
  return `(function(){
  ${EMBEDDED_FRAME_SCAN_FN}
  ${PAYMENT_PAGE_FNS}
  // Payment fields are never filled in any mode (policy makePayments); counted so the task is flagged.
  var paymentFieldCount = 0;
  var ATTR = 'data-af-id';
  var ID_PREFIX = '${safePrefix}';
  var IGNORE_TAGS = { SCRIPT:1, STYLE:1, NOSCRIPT:1, TEMPLATE:1, META:1, LINK:1, HEAD:1, IFRAME:0 };
  var BLOCK_TAGS = { P:1, DIV:1, SECTION:1, ARTICLE:1, MAIN:1, LI:1, TR:1, H1:1, H2:1, H3:1, H4:1, H5:1, H6:1, BLOCKQUOTE:1, PRE:1, BR:1, HR:1, FIELDSET:1, LEGEND:1, FORM:1 };
  var SENSITIVE_RE = /password|passcode|otp|2fa|cvv|cvc|card.?num|credit.?card|ssn|social.?security|captcha|recaptcha|turnstile|hcaptcha/i;
  var PLACEHOLDER_SELECT_RE = /^(-+\\s*)?(select|choose|pick|please select|none|—|--).*$/i;

  var seq = 0;
  var figSeq = 0;
  var fields = [];
  var figures = [];
  var MAX_FIGURES = 40;
  var totalControls = 0;
  var alreadyAnswered = 0;
  // What each "already answered" control is, so non-answer controls (a search box with text, a sort
  // dropdown, a page number) can be discounted later instead of making a page look like a question page.
  var answeredControls = [];
  function noteAnswered(el, kind, label, value, options) {
    alreadyAnswered++;
    if (answeredControls.length >= 60) return;
    var d = { kind: kind, label: String(label || '').slice(0, 160), value: String(value || '').slice(0, 80) };
    try { if (el) d.signals = controlSignals(el); } catch (e) {}
    if (el && el.placeholder) d.placeholder = clean(el.placeholder).slice(0, 80);
    if (options) d.options = options;
    answeredControls.push(d);
  }
  var seenElements = new WeakSet();
  var seenRadioGroups = new Map(); // doc+name -> { groupId, fieldIndex, answered, options[] }
  var out = [];

  function captureFigureElement(el) {
    if (figures.length >= MAX_FIGURES) return null;
    var tag = el.tagName;
    var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
    var w = Math.round(rect.width || el.naturalWidth || el.width || 0);
    var h = Math.round(rect.height || el.naturalHeight || el.height || 0);
    var rawSrc = (tag === 'IMG' ? (el.currentSrc || el.src || '') : '');
    var rawAlt = clean(el.getAttribute && (el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title')) || '');
    // Ignore tiny decorative icons/spacers/bullets AND generic tool-launch button images (e.g. "Use SALT" button)
    var looksLikeMathImg = /math|eqn|eq_|formula|tex|latex|graph|plot|chart|fig|table|stat|dist|hist|curve/i.test(rawSrc + ' ' + rawAlt);
    var isUiIcon = /icon|logo|avatar|check|correct|incorrect|mark|spinner|arrow|chevron|close|help|info|flag|badge|button\\s+hyperlink|use\\s+salt/i.test(rawSrc + ' ' + rawAlt);
    if (isUiIcon && (w < 180 || /button\\s+hyperlink|use\\s+salt/i.test(rawAlt))) return null;
    if (looksLikeMathImg ? (w < 28 || h < 16) : (w < 55 || h < 36)) return null;

    var figId = ID_PREFIX + '_fig_' + (++figSeq);
    var alt = clean(el.getAttribute && (el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title')) || '');
    var maxEdge = 768;
    var scale = Math.min(1, maxEdge / Math.max(w, h));
    var cw = Math.max(1, Math.round(w * scale));
    var ch = Math.max(1, Math.round(h * scale));

    if (tag === 'CANVAS') {
      try {
        var c = el.ownerDocument.createElement('canvas');
        c.width = cw; c.height = ch;
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(el, 0, 0, cw, ch);
        var b64 = c.toDataURL('image/jpeg', 0.82).split(',')[1];
        if (b64) {
          figures.push({ id: figId, alt: alt, dataBase64: b64, mimeType: 'image/jpeg' });
          return figId;
        }
      } catch (e) {}
      return null;
    }

    if (tag === 'IMG') {
      var src = el.currentSrc || el.src || '';
      if (!src || /^data:image\\/svg/i.test(src)) return null;
      // Try direct canvas export first (works for same-origin and data: URLs)
      try {
        if (el.complete && el.naturalWidth > 0) {
          var ic = el.ownerDocument.createElement('canvas');
          ic.width = cw; ic.height = ch;
          var ictx = ic.getContext('2d');
          ictx.fillStyle = '#ffffff';
          ictx.fillRect(0, 0, cw, ch);
          ictx.drawImage(el, 0, 0, cw, ch);
          var ib64 = ic.toDataURL('image/jpeg', 0.82).split(',')[1];
          if (ib64) {
            figures.push({ id: figId, alt: alt, dataBase64: ib64, mimeType: 'image/jpeg' });
            return figId;
          }
        }
      } catch (e) {
        // Cross-origin canvas taint — record srcUrl so Electron's authenticated session fetches it
      }
      if (/^https?:\\/\\//i.test(src)) {
        figures.push({ id: figId, alt: alt, srcUrl: src });
        return figId;
      }
    }
    return null;
  }

  function clean(s) {
    return String(s || '').replace(/\\u00a0/g, ' ').replace(/[ \\t\\r\\n]+/g, ' ').trim();
  }

  function isHidden(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') {
      // Don't skip MathJax/KaTeX assistive elements when we extract them explicitly below
      if (!el.classList || (!el.classList.contains('mjx-assistive-mml') && !el.classList.contains('katex-mathml'))) {
        return true;
      }
    }
    var win = el.ownerDocument && el.ownerDocument.defaultView;
    if (!win) return false;
    var cs = win.getComputedStyle(el);
    if (!cs) return false;
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return true;
    return false;
  }

  function isInsideNavOrSearch(el) {
    var cur = el;
    while (cur && cur.nodeType === 1) {
      var tag = cur.tagName;
      var role = (cur.getAttribute('role') || '').toLowerCase();
      if (tag === 'NAV' || role === 'navigation' || role === 'search') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isSensitive(el, label) {
    if (el.tagName === 'INPUT') {
      var t = (el.type || 'text').toLowerCase();
      if (t === 'password' || t === 'hidden' || t === 'file' || t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return true;
    }
    if (afPayIsField(el)) { paymentFieldCount++; return true; }
    var sig = [el.name, el.id, el.getAttribute('autocomplete'), el.getAttribute('aria-label'), label].join(' ');
    return SENSITIVE_RE.test(sig);
  }

  // Structural facts used (outside the page) to keep non-answer controls out of answer slots:
  // portal/non-answer-controls.ts. Roles, input types and ARIA labels only — never site markup.
  function controlSignals(el) {
    var s = {};
    try {
      if (el.tagName === 'INPUT') s.inputType = String(el.type || 'text').toLowerCase();
      if (el.getAttribute('name')) s.name = String(el.getAttribute('name')).slice(0, 60);
      var ac = el.getAttribute('autocomplete');
      if (ac) s.autocomplete = String(ac).slice(0, 40);
      var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      var win = el.ownerDocument && el.ownerDocument.defaultView;
      var cs = win && win.getComputedStyle ? win.getComputedStyle(el) : null;
      var clipped = Boolean(cs && (
        /rect\\(\\s*(0|1)px[ ,]+(0|1)px[ ,]+(0|1)px[ ,]+(0|1)px\\s*\\)|rect\\(\\s*0[ ,]+0[ ,]+0[ ,]+0\\s*\\)/.test(String(cs.clip || '')) ||
        /inset\\(\\s*(50%|100%)/.test(String(cs.clipPath || ''))
      ));
      if (r && (r.width <= 2 || r.height <= 2 || r.right < -200 || r.bottom < -200)) s.visuallyHidden = true;
      if (clipped) s.visuallyHidden = true;
      var cur = el;
      for (var d = 0; d < 14 && cur; d++) {
        var next = cur.parentElement;
        if (!next && cur.getRootNode) {
          var rn = cur.getRootNode();
          next = rn && rn.host ? rn.host : null;
        }
        cur = next;
        if (!cur || cur.nodeType !== 1) break;
        var role = (cur.getAttribute('role') || '').toLowerCase();
        if (role === 'search' || cur.tagName === 'SEARCH') s.inSearch = true;
        if (!s.region && (role || /^(NAV|FORM|SECTION|FIELDSET|ASIDE|HEADER|FOOTER)$/.test(cur.tagName))) {
          var al = cur.getAttribute('aria-label');
          if (al && clean(al)) s.region = clean(al).slice(0, 80);
        }
      }
      var form = el.form || (el.closest ? el.closest('form') : null);
      if (form && form.querySelector && form.querySelector('input[type="password"]')) s.inLoginForm = true;
    } catch (e) {}
    return s;
  }

  function getLabelText(el) {
    var doc = el.ownerDocument;
    var aria = el.getAttribute('aria-label');
    if (aria && clean(aria)) return clean(aria);

    var labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy && doc) {
      var parts = labelledBy.split(/\\s+/).map(function(id) {
        var ref = doc.getElementById(id);
        return ref ? extractMathAwareText(ref) : '';
      }).filter(Boolean);
      if (parts.length) return clean(parts.join(' '));
    }

    if (el.id && doc) {
      try {
        var lbl = doc.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (lbl) {
          var t = clean(extractMathAwareText(lbl));
          if (t) return t;
        }
      } catch (e) {}
    }

    var parentLabel = el.closest && el.closest('label');
    if (parentLabel) {
      var cloneText = clean(extractMathAwareText(parentLabel, el));
      if (cloneText) return cloneText;
    }

    // For radio/checkbox inputs sitting next to sibling text/span in a table cell or list item
    if (el.tagName === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
      var p = el.parentElement;
      if (p) {
        var sibText = clean(extractMathAwareText(p, el));
        if (sibText && sibText.length <= 260) return sibText;
      }
    }

    return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.name || '');
  }

  function extractMathAwareText(root, skipEl) {
    if (!root) return '';
    if (root === skipEl) return '';
    if (root.nodeType === 3) return root.nodeValue || '';
    if (root.nodeType !== 1) return '';
    var tag = root.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return '';
    if (tag === 'IMG' || tag === 'CANVAS') {
      var optFigId = captureFigureElement(root);
      var altTxt = root.getAttribute && (root.getAttribute('alt') || root.getAttribute('title')) || '';
      if (optFigId) return ' [[FIGURE id="' + optFigId + '"' + (altTxt ? ' alt="' + clean(altTxt).replace(/"/g, "'").slice(0, 80) + '"' : '') + ']] ';
      return altTxt;
    }
    // Prefer TeX annotation inside KaTeX / MathML when present
    var tex = root.querySelector && root.querySelector('annotation[encoding="application/x-tex"]');
    if (tex && root.classList && (root.classList.contains('katex') || root.tagName === 'MATH')) {
      return ' ' + clean(tex.textContent) + ' ';
    }
    var buf = '';
    for (var i = 0; i < root.childNodes.length; i++) {
      buf += extractMathAwareText(root.childNodes[i], skipEl);
    }
    return buf;
  }

  function detectFieldFeedback(el) {
    function classifyMarker(node) {
      if (!node || node.nodeType !== 1 || isHidden(node)) return null;
      var r = node.getBoundingClientRect ? node.getBoundingClientRect() : { width: 0, height: 0 };
      if (r.width < 4 || r.height < 4) return null;
      var sig = (
        (node.getAttribute('alt') || '') + ' ' +
        (node.getAttribute('aria-label') || '') + ' ' +
        (node.getAttribute('title') || '') + ' ' +
        (typeof node.className === 'string' ? node.className : '')
      ).toLowerCase();
      if (/\\b(incorrect|wrong|mark-?wrong|mark-?incorrect|icon-?incorrect|wa-?incorrect|red-?x)\\b/.test(sig)) return 'incorrect';
      if (/\\b(correct|mark-?correct|icon-?correct|wa-?correct)\\b/.test(sig) && !/incorrect/.test(sig)) return 'correct';
      return null;
    }

    function scanForMarker(node) {
      if (!node || node.nodeType !== 1) return null;
      var selfRes = classifyMarker(node);
      if (selfRes) return selfRes;
      if (node.querySelectorAll && !node.querySelector('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="radio"]), textarea, select')) {
        var sub = node.querySelectorAll('img, span, svg, i, [aria-label], [title]');
        for (var k = 0; k < sub.length; k++) {
          var kRes = classifyMarker(sub[k]);
          if (kRes) return kRes;
        }
      }
      return null;
    }

    var direct = classifyMarker(el);
    if (direct) return direct;

    var sibs = [el.nextElementSibling, el.previousElementSibling];
    for (var s = 0; s < sibs.length; s++) {
      var sm = scanForMarker(sibs[s]);
      if (sm) return sm;
    }

    // Walk up up to 4 tight wrapper levels (e.g. WebAssign wraps <input> in 2-3 nested spans before the sibling [IMG: Incorrect]!)
    // while strictly stopping if a wrapper encloses >1 distinct text/select input so sibling feedback never leaks.
    var p = el.parentElement;
    for (var lvl = 0; lvl < 4 && p && p !== el.ownerDocument.body; lvl++) {
      var otherControls = p.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="radio"]), textarea, select');
      if (otherControls.length > 1) break;
      var pm = classifyMarker(p);
      if (pm) return pm;
      var marks = p.querySelectorAll('img, span, svg, i, [aria-label], [title]');
      for (var m = 0; m < marks.length; m++) {
        var mRes = classifyMarker(marks[m]);
        if (mRes) return mRes;
      }
      // Also check this wrapper's immediate next sibling (common when feedback icon sits right after the input wrapper span)
      var nextSibMark = scanForMarker(p.nextElementSibling);
      if (nextSibMark) return nextSibMark;
      p = p.parentElement;
    }
    return null;
  }

  function handleRadio(el) {
    if (seenElements.has(el)) return;
    seenElements.add(el);
    if (el.disabled) return;
    var doc = el.ownerDocument;
    var name = el.name || ('__anon_' + (++seq));
    var key = (doc.__afDocId || (doc.__afDocId = ++seq)) + '::' + name;
    var optLabel = getLabelText(el) || clean(el.value);

    if (!seenRadioGroups.has(key)) {
      totalControls++;
      var allInGroup = [];
      try {
        allInGroup = el.name ? Array.from(doc.querySelectorAll('input[type="radio"][name="' + CSS.escape(el.name) + '"]')) : [el];
      } catch (e) {
        allInGroup = [el];
      }
      var checkedEl = allInGroup.find(function(r) { return r.checked; });
      var radioFeedback = checkedEl ? detectFieldFeedback(checkedEl) : null;
      if (checkedEl && radioFeedback !== 'incorrect') {
        var checkedLbl = getLabelText(checkedEl) || clean(checkedEl.value);
        noteAnswered(checkedEl, 'radio-group', '', checkedLbl, allInGroup.slice(0, 20).map(function(r, ri) { return { id: String(ri), label: (getLabelText(r) || clean(r.value)).slice(0, 80) }; }));
        seenRadioGroups.set(key, { answered: true });
        out.push(radioFeedback === 'correct' ? ' [ALREADY CORRECT: "' + checkedLbl + '"] ' : ' [ALREADY SELECTED: "' + checkedLbl + '"] ');
        return;
      }

      var groupId = ID_PREFIX + '_' + (++seq);
      var opts = [];
      for (var i = 0; i < allInGroup.length; i++) {
        var r = allInGroup[i];
        seenElements.add(r);
        if (r.disabled || isHidden(r)) continue;
        var optId = groupId + '_' + i;
        r.setAttribute(ATTR, optId);
        var rLabel = getLabelText(r) || clean(r.value) || ('Option ' + (i + 1));
        opts.push({ id: optId, label: rLabel.slice(0, 220) });
      }
      if (opts.length === 0) return;

      var groupLabel = '';
      var fs = el.closest && el.closest('fieldset');
      if (fs) {
        var leg = fs.querySelector('legend');
        if (leg) groupLabel = clean(extractMathAwareText(leg)).slice(0, 140);
      }
      if (!groupLabel) groupLabel = clean(el.getAttribute('aria-label') || name).slice(0, 100);

      var rDesc = { id: groupId, kind: 'radio-group', label: groupLabel || 'Multiple choice', options: opts };
      var prevWrongRadio = '';
      if (checkedEl && radioFeedback === 'incorrect') {
        prevWrongRadio = getLabelText(checkedEl) || clean(checkedEl.value);
        rDesc.previousWrongValue = prevWrongRadio;
      }
      fields.push(rDesc);
      seenRadioGroups.set(key, { answered: false, groupId: groupId });
      out.push(
        ' [[RADIO id="' + groupId + '"' +
        (prevWrongRadio ? ' PREVIOUS_WRONG_ANSWER="' + prevWrongRadio.replace(/"/g, "'") + '" (GRADED INCORRECT — PICK A DIFFERENT CORRECT CHOICE)' : '') +
        ' options=[' + opts.map(function(o){ return o.id + ': "' + o.label.replace(/"/g, "'") + '"'; }).join(' | ') + ']]] '
      );
    }
  }

  function handleControl(el) {
    if (seenElements.has(el)) return;
    if (el.disabled || el.readOnly) return;
    if (isInsideNavOrSearch(el)) return;

    var tag = el.tagName;
    if (tag === 'INPUT') {
      var type = (el.type || 'text').toLowerCase();
      if (type === 'radio') { handleRadio(el); return; }
      if (type === 'checkbox') {
        seenElements.add(el);
        var cbLabel = getLabelText(el);
        if (isSensitive(el, cbLabel)) return;
        totalControls++;
        if (el.checked) {
          noteAnswered(el, 'checkbox', cbLabel, 'checked');
          out.push(' [CHECKED: "' + cbLabel + '"] ');
          return;
        }
        var cbId = ID_PREFIX + '_' + (++seq);
        el.setAttribute(ATTR, cbId);
        fields.push({ id: cbId, kind: 'checkbox', label: (cbLabel || 'Checkbox').slice(0, 180), signals: controlSignals(el) });
        out.push(' [[CHECKBOX id="' + cbId + '" label="' + (cbLabel || 'Checkbox').replace(/"/g, "'").slice(0, 180) + '"]] ');
        return;
      }
      if (['text', 'number', 'email', 'search', 'tel', 'url', 'date', ''].indexOf(type) === -1) return;
      seenElements.add(el);
      var lbl = getLabelText(el);
      if (isSensitive(el, lbl)) return;
      totalControls++;
      var curVal = clean(el.value);
      var inpFeedback = curVal ? detectFieldFeedback(el) : null;
      if (curVal && inpFeedback !== 'incorrect') {
        noteAnswered(el, 'text', lbl, curVal);
        out.push(inpFeedback === 'correct' ? ' [ALREADY CORRECT: "' + curVal + '"] ' : ' [ALREADY FILLED: "' + curVal + '"] ');
        return;
      }
      var id = ID_PREFIX + '_' + (++seq);
      el.setAttribute(ATTR, id);
      var desc = { id: id, kind: 'text', label: (lbl || 'Text input').slice(0, 160), signals: controlSignals(el) };
      if (el.placeholder) desc.placeholder = clean(el.placeholder).slice(0, 80);
      if (el.maxLength && el.maxLength > 0 && el.maxLength < 10000) desc.maxLength = el.maxLength;
      if (curVal && inpFeedback === 'incorrect') desc.previousWrongValue = curVal;
      fields.push(desc);
      out.push(
        ' [[INPUT id="' + id + '" type="' + type + '"' +
        (desc.placeholder ? ' placeholder="' + desc.placeholder.replace(/"/g, "'") + '"' : '') +
        (desc.previousWrongValue ? ' PREVIOUS_WRONG_ANSWER="' + desc.previousWrongValue.replace(/"/g, "'") + '" (GRADED INCORRECT — RECOMPUTE)' : '') +
        ']] '
      );
      return;
    }

    if (tag === 'TEXTAREA') {
      seenElements.add(el);
      var taLbl = getLabelText(el);
      if (isSensitive(el, taLbl)) return;
      totalControls++;
      var taVal = clean(el.value);
      var taFeedback = taVal ? detectFieldFeedback(el) : null;
      if (taVal && taFeedback !== 'incorrect') {
        noteAnswered(el, 'textarea', taLbl, taVal);
        out.push(taFeedback === 'correct' ? ' [ALREADY CORRECT: "' + taVal.slice(0, 120) + '"] ' : ' [ALREADY FILLED: "' + taVal.slice(0, 120) + '"] ');
        return;
      }
      var taId = ID_PREFIX + '_' + (++seq);
      el.setAttribute(ATTR, taId);
      var taDesc = { id: taId, kind: 'textarea', label: (taLbl || 'Text area').slice(0, 160), signals: controlSignals(el) };
      if (taVal && taFeedback === 'incorrect') taDesc.previousWrongValue = taVal.slice(0, 200);
      fields.push(taDesc);
      out.push(
        ' [[TEXTAREA id="' + taId + '"' +
        (taDesc.previousWrongValue ? ' PREVIOUS_WRONG_ANSWER="' + taDesc.previousWrongValue.replace(/"/g, "'") + '" (GRADED INCORRECT — RECOMPUTE)' : '') +
        ']] '
      );
      return;
    }

    if (tag === 'SELECT') {
      seenElements.add(el);
      var selLbl = getLabelText(el);
      if (isSensitive(el, selLbl)) return;
      totalControls++;
      var selOpts = Array.from(el.options || []).map(function(o, idx) {
        return { id: String(idx), value: o.value, label: clean(o.textContent || o.label || o.value), disabled: o.disabled };
      });
      var selectedOpt = el.selectedIndex >= 0 ? selOpts[el.selectedIndex] : null;
      var isPlaceholder = !selectedOpt || !clean(selectedOpt.value) || PLACEHOLDER_SELECT_RE.test(selectedOpt.label);
      var selFeedback = !isPlaceholder ? detectFieldFeedback(el) : null;
      if (!isPlaceholder && selFeedback !== 'incorrect') {
        noteAnswered(el, 'select', selLbl, selectedOpt.label, selOpts.slice(0, 30).map(function(o) { return { id: o.id, label: String(o.label || '').slice(0, 80) }; }));
        out.push(selFeedback === 'correct' ? ' [ALREADY CORRECT: "' + selectedOpt.label + '"] ' : ' [ALREADY SELECTED: "' + selectedOpt.label + '"] ');
        return;
      }
      var validOpts = selOpts.filter(function(o) {
        return !o.disabled && clean(o.label) && !PLACEHOLDER_SELECT_RE.test(o.label);
      }).map(function(o) { return { id: o.value || o.label, label: o.label.slice(0, 180) }; });
      if (validOpts.length === 0) return;

      var selId = ID_PREFIX + '_' + (++seq);
      el.setAttribute(ATTR, selId);
      var selDesc = { id: selId, kind: 'select', label: (selLbl || 'Dropdown').slice(0, 160), options: validOpts, signals: controlSignals(el) };
      if (!isPlaceholder && selectedOpt && selFeedback === 'incorrect') {
        selDesc.previousWrongValue = selectedOpt.label;
      }
      fields.push(selDesc);
      out.push(
        ' [[SELECT id="' + selId + '"' +
        (selDesc.previousWrongValue ? ' PREVIOUS_WRONG_ANSWER="' + selDesc.previousWrongValue.replace(/"/g, "'") + '" (GRADED INCORRECT — PICK A DIFFERENT OPTION)' : '') +
        ' options=[' + validOpts.map(function(o){ return '"' + o.label.replace(/"/g, "'") + '"'; }).join(' | ') + ']]] '
      );
      return;
    }

    if (el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox') {
      seenElements.add(el);
      var ceLbl = getLabelText(el);
      if (isSensitive(el, ceLbl)) return;
      totalControls++;
      var ceVal = clean(el.innerText || el.textContent);
      if (ceVal) {
        noteAnswered(el, 'contenteditable', ceLbl, ceVal);
        out.push(' [ALREADY FILLED: "' + ceVal.slice(0, 120) + '"] ');
        return;
      }
      var ceId = ID_PREFIX + '_' + (++seq);
      el.setAttribute(ATTR, ceId);
      fields.push({ id: ceId, kind: 'contenteditable', label: (ceLbl || 'Rich text answer').slice(0, 160), signals: controlSignals(el) });
      out.push(' [[TEXTAREA id="' + ceId + '"]] ');
      return;
    }
  }

  function walk(node) {
    if (!node) return;
    if (node.nodeType === 3) {
      var t = clean(node.nodeValue);
      if (t) out.push(t + ' ');
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;

    if (node.nodeType === 1) {
      var tag = node.tagName;
      if (IGNORE_TAGS[tag]) return;
      if (isHidden(node)) return;

      // KaTeX / MathJax TeX extraction so equations aren't garbled
      if ((node.classList && node.classList.contains('katex')) || tag === 'MATH') {
        var tex = node.querySelector('annotation[encoding="application/x-tex"]');
        if (tex && clean(tex.textContent)) {
          out.push(' ' + clean(tex.textContent) + ' ');
          return;
        }
      }
      if (node.classList && (node.classList.contains('MathJax') || node.tagName === 'MJX-CONTAINER')) {
        var mml = node.querySelector('mjx-assistive-mml, math');
        if (mml) {
          var mt = clean(extractMathAwareText(mml));
          if (mt) { out.push(' ' + mt + ' '); return; }
        }
      }

      if (tag === 'IMG' || tag === 'CANVAS') {
        var figId = captureFigureElement(node);
        var alt = clean(node.getAttribute('alt') || node.getAttribute('title') || node.getAttribute('aria-label'));
        if (figId) {
          out.push(' [[FIGURE id="' + figId + '"' + (alt ? ' alt="' + alt.replace(/"/g, "'").slice(0, 100) + '"' : '') + ']] ');
        } else if (alt) {
          out.push(' [IMG: ' + alt + '] ');
        }
        return;
      }

      // MathQuill / custom math editor wrappers (common on WebAssign/Pearson/Cengage)
      if (node.classList && node.classList.contains('mq-editable-field')) {
        var mqTa = node.querySelector('textarea');
        if (mqTa && !seenElements.has(mqTa)) {
          seenElements.add(mqTa);
          totalControls++;
          var mqRoot = node.querySelector('.mq-root-block');
          var mqVal = clean(mqRoot ? mqRoot.textContent : '');
          if (mqVal) {
            noteAnswered(mqTa, 'text', getLabelText(node), mqVal);
            out.push(' [ALREADY FILLED: "' + mqVal + '"] ');
          } else {
            var mqId = ID_PREFIX + '_' + (++seq);
            mqTa.setAttribute(ATTR, mqId);
            fields.push({ id: mqId, kind: 'text', label: (getLabelText(node) || 'Math input').slice(0, 160) });
            out.push(' [[INPUT id="' + mqId + '" type="math"]] ');
          }
          return;
        }
      }

      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable || (node.getAttribute('role') || '').toLowerCase() === 'textbox') {
        handleControl(node);
        return;
      }

      if (tag === 'TD' || tag === 'TH') {
        out.push(' | ');
      } else if (tag === 'SUP') {
        var supTxt = clean(node.textContent);
        if (supTxt && supTxt.length <= 24 && !node.querySelector('input, textarea, select')) {
          if (out.length > 0 && / $/.test(out[out.length - 1])) out[out.length - 1] = out[out.length - 1].replace(/ +$/, '');
          out.push('^(' + supTxt + ') ');
          return;
        }
      } else if (tag === 'SUB') {
        var subTxt = clean(node.textContent);
        if (subTxt && subTxt.length <= 24 && !node.querySelector('input, textarea, select')) {
          if (out.length > 0 && / $/.test(out[out.length - 1])) out[out.length - 1] = out[out.length - 1].replace(/ +$/, '');
          out.push('_' + subTxt + ' ');
          return;
        }
      } else if (BLOCK_TAGS[tag]) {
        out.push('\\n');
      }

      // Same-origin iframe support
      if (tag === 'IFRAME') {
        try {
          if (node.contentDocument && node.contentDocument.body) {
            out.push('\\n');
            walk(node.contentDocument.body);
            out.push('\\n');
          }
        } catch (e) {}
        return;
      }

      // Open Shadow DOM support
      if (node.shadowRoot) {
        walk(node.shadowRoot);
      }
    }

    var children = node.childNodes;
    for (var i = 0; i < children.length; i++) {
      walk(children[i]);
    }

    if (node.nodeType === 1 && BLOCK_TAGS[node.tagName]) {
      out.push('\\n');
    }
  }

  // Clear old tags before re-scanning so IDs are fresh
  function clearTags(doc) {
    try {
      var prev = doc.querySelectorAll('[' + ATTR + ']');
      for (var i = 0; i < prev.length; i++) prev[i].removeAttribute(ATTR);
      var prevQ = doc.querySelectorAll('[data-af-qsubmit]');
      for (var q = 0; q < prevQ.length; q++) prevQ[q].removeAttribute('data-af-qsubmit');
      var frames = doc.querySelectorAll('iframe');
      for (var j = 0; j < frames.length; j++) {
        try { if (frames[j].contentDocument) clearTags(frames[j].contentDocument); } catch (e) {}
      }
    } catch (e) {}
  }

  clearTags(document);
  walk(document.body || document.documentElement);

  // Detect per-question / per-part submit buttons (e.g. WebAssign "Submit Answer", Pearson "Check Answer")
  // and map each unanswered field to its enclosing question block so Autopilot can submit one-by-one
  // and automatically unlock hidden answer-walled parts!
  var STEP_SUBMIT_RE = /^(submit\\s+(answer|part|question|response|work|solution|this\\s+question|and\\s+continue|&\\s+continue)|check\\s+(answer|my\\s+work|work)|save\\s+(and\\s+continue|&\\s+continue|answer)|grade\\s+question|verify\\s+answer)$/i;
  var FINAL_SUBMIT_RE = /^(submit\\s+(assignment|quiz|exam|test|all|homework|for\\s+grading)|finish\\s*(and|&)\\s*submit|turn\\s+in|submit\\s+all\\s+and\\s+finish)$/i;
  var EXCLUDE_BTN_RE = /reset|clear|cancel|delete|practice|show\\s+answer|view\\s+key|hint|help|ask\\s+your/i;

  var allRoots = [document];
  function collectRootsForSubmit(root) {
    try {
      var els = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (var i = 0; i < els.length; i++) {
        if (els[i].shadowRoot) { allRoots.push(els[i].shadowRoot); collectRootsForSubmit(els[i].shadowRoot); }
        if (els[i].tagName === 'IFRAME') {
          try { if (els[i].contentDocument) { allRoots.push(els[i].contentDocument); collectRootsForSubmit(els[i].contentDocument); } } catch (e) {}
        }
      }
    } catch (e) {}
  }
  collectRootsForSubmit(document);

  var stepBtnEls = [];
  var hasFinalSubmit = false;
  var seenBtns = new WeakSet();
  for (var ri = 0; ri < allRoots.length; ri++) {
    var r = allRoots[ri];
    if (!r.querySelectorAll) continue;
    var btns = r.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]');
    for (var bi = 0; bi < btns.length; bi++) {
      var b = btns[bi];
      if (seenBtns.has(b) || b.disabled || isHidden(b)) continue;
      seenBtns.add(b);
      var bRect = b.getBoundingClientRect ? b.getBoundingClientRect() : { width: 0, height: 0 };
      if (bRect.width < 14 || bRect.height < 12) continue;
      var bTxt = clean(b.innerText || b.value || b.getAttribute('aria-label') || '');
      if (!bTxt || bTxt.length > 56 || EXCLUDE_BTN_RE.test(bTxt)) continue;
      if (FINAL_SUBMIT_RE.test(bTxt)) {
        hasFinalSubmit = true;
        continue;
      }
      if (STEP_SUBMIT_RE.test(bTxt)) {
        stepBtnEls.push({ el: b, label: bTxt });
      }
    }
  }

  // Build map of fieldId -> representative DOM element for fast ancestor containment check
  var fieldRepEl = {};
  for (var fi = 0; fi < fields.length; fi++) {
    var fd = fields[fi];
    var lookupId = (fd.kind === 'radio-group' && fd.options && fd.options.length > 0) ? fd.options[0].id : fd.id;
    for (var rj = 0; rj < allRoots.length; rj++) {
      try {
        var found = allRoots[rj].querySelector && allRoots[rj].querySelector('[' + ATTR + '="' + lookupId + '"]');
        if (found) { fieldRepEl[fd.id] = found; break; }
      } catch (e) {}
    }
  }

  var stepSubmitGroups = [];
  if (stepBtnEls.length > 0) {
    for (var si = 0; si < stepBtnEls.length; si++) {
      var sb = stepBtnEls[si];
      var gid = 'Q' + (si + 1);
      sb.el.setAttribute('data-af-qsubmit', gid);

      // Walk up to find the largest container around this button that does NOT swallow another step submit button
      var box = sb.el.parentElement;
      var bestBox = null;
      while (box && box !== sb.el.ownerDocument.body && box !== sb.el.ownerDocument.documentElement) {
        var containsOther = false;
        for (var oj = 0; oj < stepBtnEls.length; oj++) {
          if (oj !== si && box.contains(stepBtnEls[oj].el)) { containsOther = true; break; }
        }
        if (containsOther) break;
        if (box.querySelector('input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select, [contenteditable="true"]')) {
          bestBox = box;
        }
        box = box.parentElement;
      }
      if (!bestBox && stepBtnEls.length === 1) {
        bestBox = sb.el.closest('form, main') || sb.el.ownerDocument.body;
      }

      var groupFieldIds = [];
      var groupIncorrectIds = [];
      if (bestBox) {
        for (var fk = 0; fk < fields.length; fk++) {
          var fObj = fields[fk];
          if (fObj.qGroup) continue;
          var rep = fieldRepEl[fObj.id];
          if (rep && bestBox.contains(rep)) {
            fObj.qGroup = gid;
            if (fObj.previousWrongValue) {
              groupIncorrectIds.push(fObj.id);
            } else {
              groupFieldIds.push(fObj.id);
            }
          }
        }
      }

      var heading = '';
      var filledInputCount = 0;
      var submissionState = 'unknown';
      var remainingAttempts = null;
      if (bestBox) {
        var hEl = bestBox.querySelector('h1, h2, h3, h4, legend, [class*="question-number" i], [class*="qnum" i], [class*="header" i]');
        if (hEl) heading = clean(hEl.innerText || hEl.textContent).slice(0, 60);
        if (!heading) {
          var firstLine = String(bestBox.innerText || '').split(/\\r?\\n/).map(clean).find(function(l) { return l.length >= 3; }) || '';
          heading = firstLine.slice(0, 48);
        }

        // Count already-filled (e.g. Review-mode autosaved) controls inside this question block
        var boxControls = bestBox.querySelectorAll('input, textarea, select, [contenteditable="true"]');
        var countedRadios = {};
        for (var ci = 0; ci < boxControls.length; ci++) {
          var ctrl = boxControls[ci];
          if (ctrl.disabled || isHidden(ctrl)) continue;
          if (ctrl.tagName === 'INPUT') {
            var ct = (ctrl.type || 'text').toLowerCase();
            if (ct === 'hidden' || ct === 'submit' || ct === 'button' || ct === 'reset' || ct === 'image' || ct === 'file' || ct === 'password') continue;
            if (ct === 'radio') {
              var rn = ctrl.name || ('r' + ci);
              if (ctrl.checked && !countedRadios[rn]) { countedRadios[rn] = true; filledInputCount++; }
            } else if (ct === 'checkbox') {
              if (ctrl.checked) filledInputCount++;
            } else if (clean(ctrl.value)) {
              filledInputCount++;
            }
          } else if (ctrl.tagName === 'TEXTAREA') {
            if (clean(ctrl.value)) filledInputCount++;
          } else if (ctrl.tagName === 'SELECT') {
            var sOpt = ctrl.selectedIndex >= 0 ? ctrl.options[ctrl.selectedIndex] : null;
            if (sOpt && clean(sOpt.value) && !PLACEHOLDER_SELECT_RE.test(clean(sOpt.textContent || sOpt.value))) {
              filledInputCount++;
            }
          } else if (ctrl.isContentEditable && clean(ctrl.innerText || ctrl.textContent)) {
            filledInputCount++;
          }
        }

        // Determine universally whether this question block is NOT YET SUBMITTED vs ALREADY SUBMITTED/GRADED
        var boxText = clean(bestBox.innerText || bestBox.textContent || '');
        var hasBlankDashScore = /\\[\\s*[\\u2013\\u2014\\-]+\\s*\\/\\s*\\d+(?:\\.\\d+)?\\s*(?:points?|pts?)\\s*\\]/i.test(boxText) ||
          /\\b0\\s*(?:of|\\/)\\s*\\d+\\s*submissions?\\s*used\\b/i.test(boxText) ||
          /\\b(not\\s+submitted|unsubmitted|saved\\s+only|not\\s+yet\\s+graded)\\b/i.test(boxText);
        var hasNumericScore = /\\[\\s*\\d+(?:\\.\\d+)?\\s*\\/\\s*\\d+(?:\\.\\d+)?\\s*(?:points?|pts?)\\s*\\]/i.test(boxText) ||
          /\\b[1-9]\\d*\\s*(?:of|\\/)\\s*\\d+\\s*submissions?\\s*used\\b/i.test(boxText) ||
          /\\b(already\\s+submitted|graded|score:\\s*\\d)/i.test(boxText);

        // Parse remaining submission attempts when displayed (e.g. "2 of 5 submissions used" -> 3, "4 attempts remaining" -> 4)
        var usedOfMatch = boxText.match(/\\b(\\d+)\\s*(?:of|\\/)\\s*(\\d+)\\s*(?:submissions?|attempts?)\\s*used\\b/i);
        var remMatch = boxText.match(/\\b(\\d+)\\s*(?:submissions?|attempts?)\\s*(?:remaining|left)\\b/i);
        if (usedOfMatch) {
          remainingAttempts = Math.max(0, Number(usedOfMatch[2]) - Number(usedOfMatch[1]));
        } else if (remMatch) {
          remainingAttempts = Math.max(0, Number(remMatch[1]));
        } else if (/\\b(final\\s+attempt|last\\s+attempt|last\\s+submission)\\b/i.test(boxText)) {
          remainingAttempts = 1;
        }

        // Only count VISIBLE grade icons (WebAssign and other LMSs often keep hidden template grade icons in the DOM!)
        var gradeEls = bestBox.querySelectorAll(
          'img[alt*="correct" i], img[alt*="incorrect" i], [aria-label*="correct" i], [aria-label*="incorrect" i], [title*="correct" i], [title*="incorrect" i], [class*="correct-icon" i], [class*="incorrect-icon" i], [class*="mark-correct" i], [class*="mark-incorrect" i], [class*="icon-correct" i], [class*="icon-incorrect" i]'
        );
        var hasVisibleGradeIcon = false;
        for (var gi = 0; gi < gradeEls.length; gi++) {
          var gEl = gradeEls[gi];
          if (isHidden(gEl)) continue;
          var gRect = gEl.getBoundingClientRect ? gEl.getBoundingClientRect() : { width: 0, height: 0 };
          if (gRect.width >= 6 && gRect.height >= 6) {
            hasVisibleGradeIcon = true;
            break;
          }
        }

        // An explicit blank-dash score like "[– / 5 Points]" ALWAYS means unsubmitted, even if hidden template icons exist
        if (hasBlankDashScore) {
          submissionState = 'unsubmitted';
        } else if (hasNumericScore || hasVisibleGradeIcon) {
          submissionState = 'submitted';
        }
      }
      stepSubmitGroups.push({
        groupId: gid,
        label: sb.label,
        heading: heading || ('Question ' + (si + 1)),
        unansweredFieldIds: groupFieldIds,
        incorrectFieldIds: groupIncorrectIds,
        filledInputCount: filledInputCount,
        submissionState: submissionState,
        remainingAttempts: remainingAttempts
      });
    }
  }

  var text = out.join('')
    .replace(/[ \\t]+\\n/g, '\\n')
    .replace(/\\n{3,}/g, '\\n\\n')
    .trim();

  return JSON.stringify({
    url: location.href,
    title: document.title || '',
    documentText: text,
    fields: fields,
    figures: figures,
    totalControlsOnPage: totalControls,
    alreadyAnsweredCount: alreadyAnswered,
    answeredControls: answeredControls,
    stepSubmitGroups: stepSubmitGroups,
    hasFinalSubmit: hasFinalSubmit,
    hasFileUpload: Boolean(document.querySelector('input[type="file"]')),
    paymentFieldCount: paymentFieldCount,
    embeddedFrames: (function(){ try { return afScanEmbeddedFrames(); } catch (e) { return undefined; } })()
  });
})()`
}

/**
 * Applies Gemini's answers directly to the tagged DOM elements inside the locked tab,
 * using React/Vue/Angular-safe native setters + event dispatching, and verifies each
 * change by reading the DOM back.
 */
