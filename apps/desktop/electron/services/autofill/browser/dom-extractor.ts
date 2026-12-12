import { EMBEDDED_FRAME_SCAN_FN } from '../portal/embedded-frames'
import { PAYMENT_PAGE_FNS } from '../policy/payment-signals'

/**
 * The one in-page extractor: a self-contained expression returning a JSON string (it also runs
 * through AppleScript). Walks the rendered page in reading order and writes `documentText` with
 * inline `[[INPUT …]]` / `[[RADIO …]]` / `[[FIGURE …]]` markers.
 *
 * Accessible descriptions (structure first, no keyword rules): a control's description is the text
 * of the elements its `aria-describedby` / `aria-details` name (ids resolved in the control's own
 * root, read even when the referenced element is hidden, as the accessibility standard does), plus
 * its `title` when that differs from its label. An image's description is the same references, the
 * references of the one-image `figure` that holds it, and that figure's rendered `figcaption`. Both appear on the marker as
 * `description="…"`, bounded by DESCRIPTION_MAX_CHARS. Hidden text that nothing references stays
 * out; no description is read from a control.
 *
 * Page instructions: when the page has question blocks (per-question submit groups; without them,
 * the field-holding branches of the fields' nearest common container and the siblings built like
 * them), the rendered text of the page's main content outside every block and outside navigation / banner / footer /
 * complementary / search landmarks is returned as `pageInstructions` (bounded by
 * PAGE_INSTRUCTIONS_MAX_CHARS); the solver carries it into every answer call. Hidden there means
 * hidden from the accessibility tree (display, visibility, `hidden`, `inert`, `aria-hidden`):
 * opacity alone does not hide it, so a panel caught before its opening animation ran is read.
 */

/** Upper bound of one accessible description (a control's or an image's), in characters. */
export const DESCRIPTION_MAX_CHARS = 2000
/** Upper bound of the page's own instructions text carried into every answer call, in characters. */
export const PAGE_INSTRUCTIONS_MAX_CHARS = 4000

export function buildExtractorScript(idPrefix = 'af'): string {
  const safePrefix = idPrefix.replace(/[^a-zA-Z0-9_]/g, '') || 'af'
  return `(function(){
  ${EMBEDDED_FRAME_SCAN_FN}
  ${PAYMENT_PAGE_FNS}
  var DESCRIPTION_MAX = ${DESCRIPTION_MAX_CHARS};
  var INSTRUCTIONS_MAX = ${PAGE_INSTRUCTIONS_MAX_CHARS};
  // Elements whose text was placed at a marker as a description (not repeated where they sit)
  var consumedDesc = new WeakSet();
  // One figure id per image element, however often its label is read
  var figIdByEl = new WeakMap();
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
    if (figIdByEl.has(el)) return figIdByEl.get(el);
    var capturedId = captureFigureElementOnce(el);
    figIdByEl.set(el, capturedId);
    if (capturedId) {
      var capDesc = imageDescription(el);
      if (capDesc) {
        for (var cf = figures.length - 1; cf >= 0; cf--) {
          if (figures[cf].id === capturedId) { figures[cf].description = capDesc; break; }
        }
      }
    }
    return capturedId;
  }

  function captureFigureElementOnce(el) {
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

  // ── Accessible descriptions ────────────────────────────────────────────────────────────────
  var CONTROL_ROLES = { textbox:1, searchbox:1, combobox:1, listbox:1, radio:1, checkbox:1, button:1, slider:1, spinbutton:1, 'switch':1, menuitemcheckbox:1, menuitemradio:1 };
  var EMBED_SELECTOR = 'input, textarea, select, button, img, canvas, svg, iframe, object, embed, video, audio, [contenteditable="true"], [contenteditable=""], [role="img"]';
  var descByEl = new WeakMap();

  function isControlEl(n) {
    if (!n || n.nodeType !== 1) return false;
    var t = n.tagName;
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || t === 'BUTTON') return true;
    if (n.getAttribute('contenteditable') !== null && n.getAttribute('contenteditable') !== 'false') return true;
    var role = (n.getAttribute('role') || '').toLowerCase();
    return Boolean(role && CONTROL_ROLES[role]);
  }

  function attrSafe(s) {
    return String(s || '').replace(/"/g, "'").split('[[').join('[ [').split(']]').join('] ]');
  }

  function clip(s, max) {
    var t = clean(s);
    return t.length > max ? t.slice(0, max - 1) + '…' : t;
  }

  function sameText(a, b) {
    return clean(a).toLowerCase() === clean(b).toLowerCase();
  }

  // The id's element in the element's own root (its document or its shadow root), as the standard resolves it
  function byIdInRoot(el, id) {
    if (!id) return null;
    try {
      var root = el.getRootNode ? el.getRootNode() : el.ownerDocument;
      if (root && root.getElementById) return root.getElementById(id);
      if (root && root.querySelector) return root.querySelector('#' + CSS.escape(id));
    } catch (e) {}
    return null;
  }

  // Text of a referenced element, hidden parts included (the standard reads referenced content
  // whether or not it is shown). Never the text of a control; an embedded image gives its alt.
  function refText(node, depth) {
    if (!node || depth > 60) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1 && node.nodeType !== 11) return '';
    var buf = '';
    if (node.nodeType === 1) {
      var tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') return '';
      if (isControlEl(node)) return '';
      if (tag === 'IMG') return ' ' + (node.getAttribute('alt') || '') + ' ';
      if (tag === 'BR') return ' ';
      var tex = node.querySelector && node.querySelector('annotation[encoding="application/x-tex"]');
      if (tex && ((node.classList && node.classList.contains('katex')) || tag === 'MATH')) return ' ' + clean(tex.textContent) + ' ';
      if (node.shadowRoot) buf += refText(node.shadowRoot, depth + 1);
    }
    for (var i = 0; i < node.childNodes.length; i++) buf += refText(node.childNodes[i], depth + 1);
    return node.nodeType === 1 && BLOCK_TAGS[node.tagName] ? ' ' + buf + ' ' : buf;
  }

  // Rendered text only (hidden parts skipped): for captions nothing references
  function renderedText(node, depth) {
    if (!node || depth > 60) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1 && node.nodeType !== 11) return '';
    if (node.nodeType === 1) {
      var tag = node.tagName;
      if (IGNORE_TAGS[tag] || tag === 'TEMPLATE' || isHidden(node) || isControlEl(node)) return '';
      if (tag === 'IMG') return ' ' + (node.getAttribute('alt') || '') + ' ';
    }
    var buf = '';
    if (node.nodeType === 1 && node.shadowRoot) buf += renderedText(node.shadowRoot, depth + 1);
    for (var i = 0; i < node.childNodes.length; i++) buf += renderedText(node.childNodes[i], depth + 1);
    return node.nodeType === 1 && BLOCK_TAGS[node.tagName] ? ' ' + buf + ' ' : buf;
  }

  // Placed at a marker: not repeated where it sits, unless it holds controls or embedded content
  function consumeDesc(el) {
    try {
      if (el && el.nodeType === 1 && !(el.querySelector && el.querySelector(EMBED_SELECTOR))) consumedDesc.add(el);
    } catch (e) {}
  }

  // Elements named by aria-describedby and aria-details (several ids each), in order
  function describedByElements(el) {
    var out = [];
    var attrs = ['aria-describedby', 'aria-details'];
    for (var a = 0; a < attrs.length; a++) {
      var v = el.getAttribute && el.getAttribute(attrs[a]);
      if (!v) continue;
      var ids = clean(v).split(' ');
      for (var i = 0; i < ids.length; i++) {
        var ref = byIdInRoot(el, ids[i]);
        if (!ref || ref === el || isControlEl(ref) || out.indexOf(ref) !== -1) continue;
        out.push(ref);
      }
    }
    return out;
  }

  // Parts are strings or { text, el }. An element whose text is given whole in the description is
  // not repeated where it sits; one dropped (it only repeats the label) stays where it is.
  function joinDescription(parts, label) {
    var kept = [];
    var keptEls = [];
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      var p = clean(typeof part === 'string' ? part : part && part.text);
      if (!p || (label && sameText(p, label))) continue;
      var dup = false;
      for (var k = 0; k < kept.length; k++) { if (sameText(kept[k], p)) { dup = true; break; } }
      if (!dup) kept.push(p);
      if (part && typeof part !== 'string' && part.el) keptEls.push(part.el);
    }
    var joined = kept.join(' ');
    if (joined.length <= DESCRIPTION_MAX) for (var e = 0; e < keptEls.length; e++) consumeDesc(keptEls[e]);
    return clip(joined, DESCRIPTION_MAX);
  }

  // Accessible description of a control: referenced text (hidden or not) + a title that is not its label
  function controlDescription(el, label) {
    if (!el || el.nodeType !== 1) return '';
    var parts = [];
    var refs = describedByElements(el);
    for (var i = 0; i < refs.length; i++) parts.push({ text: refText(refs[i], 0), el: refs[i] });
    var title = el.getAttribute('title');
    if (title && !(label && sameText(title, label))) parts.push(title);
    return joinDescription(parts, label);
  }

  // Accessible name of an image-like element (img alt, role="img" / svg labels, an svg's own title)
  function imageName(el) {
    if (!el || el.nodeType !== 1) return '';
    var al = clean(el.getAttribute('aria-label'));
    if (al) return al;
    var lb = el.getAttribute('aria-labelledby');
    if (lb) {
      var ids = clean(lb).split(' '), parts = [];
      for (var i = 0; i < ids.length; i++) {
        var ref = byIdInRoot(el, ids[i]);
        if (ref && ref !== el) parts.push(refText(ref, 0));
      }
      var t = clean(parts.join(' '));
      if (t) return t;
    }
    if (el.tagName === 'IMG') return clean(el.getAttribute('alt') || el.getAttribute('title'));
    var svgTitle = svgChild(el, 'title');
    if (svgTitle) return clean(svgTitle.textContent);
    return clean(el.getAttribute('title'));
  }

  // An svg's own <title> / <desc> child
  function svgChild(el, name) {
    if (String(el.tagName).toLowerCase() !== 'svg') return null;
    for (var c = 0; c < el.children.length; c++) {
      if (String(el.children[c].tagName).toLowerCase() === name) return el.children[c];
    }
    return null;
  }

  function isImageLike(n) {
    if (!n || n.nodeType !== 1) return false;
    var t = String(n.tagName).toLowerCase();
    return t === 'img' || t === 'canvas' || t === 'svg' || (n.getAttribute('role') || '').toLowerCase() === 'img';
  }

  // Accessible description of an image: referenced text (hidden or not), an svg's own desc, and
  // the rendered caption of the figure it alone illustrates
  function imageDescription(el) {
    if (!el || el.nodeType !== 1) return '';
    if (descByEl.has(el)) return descByEl.get(el);
    var name = imageName(el);
    var parts = [];
    var refs = describedByElements(el);
    for (var i = 0; i < refs.length; i++) parts.push({ text: refText(refs[i], 0), el: refs[i] });
    var svgDesc = svgChild(el, 'desc');
    if (svgDesc) parts.push({ text: svgDesc.textContent, el: svgDesc });
    try {
      var fig = el.closest ? el.closest('figure') : null;
      if (fig) {
        var imgs = fig.querySelectorAll('img, canvas, svg, [role="img"]');
        var own = 0;
        for (var m = 0; m < imgs.length; m++) {
          // an svg inside a role="img" (or another svg) is part of that one picture
          var par = imgs[m].parentElement, nested = false;
          while (par && par !== fig) { if (isImageLike(par)) { nested = true; break; } par = par.parentElement; }
          if (!nested) own++;
        }
        // The description the figure itself names (aria-describedby / aria-details on the figure)
        // is its one picture's description
        if (own === 1) {
          var figRefs = describedByElements(fig);
          for (var fr = 0; fr < figRefs.length; fr++) {
            if (refs.indexOf(figRefs[fr]) !== -1 || figRefs[fr].contains(el)) continue;
            refs.push(figRefs[fr]);
            parts.push({ text: refText(figRefs[fr], 0), el: figRefs[fr] });
          }
        }
        var cap = null;
        for (var k = 0; k < fig.children.length; k++) { if (fig.children[k].tagName === 'FIGCAPTION') { cap = fig.children[k]; break; } }
        var capReferenced = false;
        for (var r = 0; cap && r < refs.length; r++) { if (refs[r] === cap || refs[r].contains(cap) || cap.contains(refs[r])) capReferenced = true; }
        if (cap && own === 1 && !capReferenced && !isHidden(cap)) parts.push({ text: renderedText(cap, 0), el: cap });
      }
    } catch (e) {}
    if (el.tagName !== 'IMG' && el.tagName !== 'CANVAS') {
      var t = el.getAttribute('title');
      if (t && !sameText(t, name)) parts.push(t);
    }
    var d = joinDescription(parts, name);
    descByEl.set(el, d);
    return d;
  }

  // Text marker for an image that is not captured as a figure
  function imageTextMarker(name, desc) {
    if (!name && !desc) return '';
    return ' [IMG: ' + (name || '') + (desc ? (name ? ' | ' : '') + 'description: ' + desc : '') + '] ';
  }

  // A label that carries an image description may run longer than a plain text label
  function labelCap(label, plainMax) {
    var s = String(label || '');
    var max = s.indexOf('description="') !== -1 || s.indexOf('description: ') !== -1 ? DESCRIPTION_MAX + 240 : plainMax;
    return s.slice(0, max);
  }

  function withoutDescriptions(s) {
    return String(s || '').replace(/ description="[^"]*"/g, '').replace(/ ?\\|? ?description: [^\\]]*\\]/g, ']');
  }

  function descAttr(desc) {
    return desc ? ' description="' + attrSafe(desc) + '"' : '';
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
        var ref = byIdInRoot(el, id) || doc.getElementById(id);
        return ref ? extractMathAwareText(ref) : '';
      }).filter(Boolean);
      if (parts.length) return clean(parts.join(' '));
    }

    if (el.id && doc) {
      try {
        var ownRoot = el.getRootNode ? el.getRootNode() : doc;
        var lbl = (ownRoot && ownRoot !== doc && ownRoot.querySelector ? ownRoot.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null) ||
          doc.querySelector('label[for="' + CSS.escape(el.id) + '"]');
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
        // A picture's description does not count toward the 'short sibling text' limit
        if (sibText && withoutDescriptions(sibText).length <= 260) return sibText;
      }
    }

    return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.name || '');
  }

  function extractMathAwareText(root, skipEl, nested) {
    if (!root) return '';
    if (root === skipEl) return '';
    if (root.nodeType === 3) return root.nodeValue || '';
    if (root.nodeType !== 1) return '';
    var tag = root.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return '';
    if (nested && consumedDesc.has(root)) return '';
    if (tag === 'IMG' || tag === 'CANVAS') {
      var optFigId = captureFigureElement(root);
      var altTxt = root.getAttribute && (root.getAttribute('alt') || root.getAttribute('title')) || '';
      var optDesc = imageDescription(root);
      if (optFigId) return ' [[FIGURE id="' + optFigId + '"' + (altTxt ? ' alt="' + clean(altTxt).replace(/"/g, "'").slice(0, 80) + '"' : '') + descAttr(optDesc) + ']] ';
      if (optDesc) return imageTextMarker(clean(altTxt || imageName(root)), optDesc);
      return altTxt;
    }
    // An svg / role="img" picture inside a label: its name and description stand for it
    if (String(tag).toLowerCase() === 'svg' || (root.getAttribute && (root.getAttribute('role') || '').toLowerCase() === 'img')) {
      var pName = imageName(root);
      var pDesc = imageDescription(root);
      if (pName || pDesc) return imageTextMarker(pName, pDesc);
    }
    // Prefer TeX annotation inside KaTeX / MathML when present
    var tex = root.querySelector && root.querySelector('annotation[encoding="application/x-tex"]');
    if (tex && root.classList && (root.classList.contains('katex') || root.tagName === 'MATH')) {
      return ' ' + clean(tex.textContent) + ' ';
    }
    var buf = '';
    for (var i = 0; i < root.childNodes.length; i++) {
      buf += extractMathAwareText(root.childNodes[i], skipEl, true);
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
      var optDescs = [];
      for (var i = 0; i < allInGroup.length; i++) {
        var r = allInGroup[i];
        seenElements.add(r);
        if (r.disabled || isHidden(r)) continue;
        var optId = groupId + '_' + i;
        r.setAttribute(ATTR, optId);
        var rLabel = getLabelText(r) || clean(r.value) || ('Option ' + (i + 1));
        opts.push({ id: optId, label: labelCap(rLabel, 220) });
        optDescs.push(controlDescription(r, rLabel));
      }
      if (opts.length === 0) return;

      var groupLabel = '';
      var fs = el.closest && el.closest('fieldset');
      if (fs) {
        var leg = fs.querySelector('legend');
        if (leg) groupLabel = clean(extractMathAwareText(leg)).slice(0, 140);
      }
      if (!groupLabel) groupLabel = clean(el.getAttribute('aria-label') || name).slice(0, 100);

      // The group's description: its container's (fieldset / radiogroup) and one every option shares;
      // a description of one option only goes with that option
      var groupDescParts = [];
      var grpEl = el.closest && el.closest('fieldset, [role="radiogroup"]');
      if (grpEl) groupDescParts.push(controlDescription(grpEl, groupLabel));
      var sharedDesc = optDescs.every(function(d) { return d === optDescs[0]; });
      if (sharedDesc) {
        if (optDescs[0]) groupDescParts.push(optDescs[0]);
      } else {
        for (var od = 0; od < opts.length; od++) {
          if (optDescs[od]) opts[od].label = labelCap(opts[od].label + ' | description: ' + optDescs[od], 220);
        }
      }
      var radioGroupDesc = joinDescription(groupDescParts, groupLabel);

      var rDesc = { id: groupId, kind: 'radio-group', label: groupLabel || 'Multiple choice', options: opts };
      if (radioGroupDesc) rDesc.description = radioGroupDesc;
      var prevWrongRadio = '';
      if (checkedEl && radioFeedback === 'incorrect') {
        prevWrongRadio = getLabelText(checkedEl) || clean(checkedEl.value);
        rDesc.previousWrongValue = prevWrongRadio;
      }
      fields.push(rDesc);
      seenRadioGroups.set(key, { answered: false, groupId: groupId });
      out.push(
        ' [[RADIO id="' + groupId + '"' +
        descAttr(radioGroupDesc) +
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
        var cbField = { id: cbId, kind: 'checkbox', label: labelCap(cbLabel || 'Checkbox', 180), signals: controlSignals(el) };
        var cbDescText = controlDescription(el, cbLabel);
        if (cbDescText) cbField.description = cbDescText;
        fields.push(cbField);
        out.push(' [[CHECKBOX id="' + cbId + '" label="' + labelCap((cbLabel || 'Checkbox').replace(/"/g, "'"), 180) + '"' + descAttr(cbDescText) + ']] ');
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
      var inDescText = controlDescription(el, lbl);
      if (inDescText) desc.description = inDescText;
      fields.push(desc);
      out.push(
        ' [[INPUT id="' + id + '" type="' + type + '"' +
        (desc.placeholder ? ' placeholder="' + desc.placeholder.replace(/"/g, "'") + '"' : '') +
        descAttr(inDescText) +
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
      var taDescText = controlDescription(el, taLbl);
      if (taDescText) taDesc.description = taDescText;
      fields.push(taDesc);
      out.push(
        ' [[TEXTAREA id="' + taId + '"' +
        descAttr(taDescText) +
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
      var selDescText = controlDescription(el, selLbl);
      if (selDescText) selDesc.description = selDescText;
      fields.push(selDesc);
      out.push(
        ' [[SELECT id="' + selId + '"' +
        descAttr(selDescText) +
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
      var ceField = { id: ceId, kind: 'contenteditable', label: (ceLbl || 'Rich text answer').slice(0, 160), signals: controlSignals(el) };
      var ceDescText = controlDescription(el, ceLbl);
      if (ceDescText) ceField.description = ceDescText;
      fields.push(ceField);
      out.push(' [[TEXTAREA id="' + ceId + '"' + descAttr(ceDescText) + ']] ');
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
      // Already given at a marker as a description (a figure caption, a referenced hint)
      if (consumedDesc.has(node)) return;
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
        var imgDesc = imageDescription(node);
        if (figId) {
          out.push(' [[FIGURE id="' + figId + '"' + (alt ? ' alt="' + alt.replace(/"/g, "'").slice(0, 100) + '"' : '') + descAttr(imgDesc) + ']] ');
        } else if (imgDesc) {
          out.push(imageTextMarker(alt || imageName(node), imgDesc));
        } else if (alt) {
          out.push(' [IMG: ' + alt + '] ');
        }
        return;
      }

      // An inline svg or a role="img" picture: its accessible name and description at an image
      // marker, when it is described or figure-sized (small named icons stay as they were)
      var isSvgPic = String(tag).toLowerCase() === 'svg';
      var isRoleImg = (node.getAttribute('role') || '').toLowerCase() === 'img';
      if (isSvgPic || isRoleImg) {
        var picDesc = imageDescription(node);
        var picName = imageName(node);
        var picRect = node.getBoundingClientRect ? node.getBoundingClientRect() : { width: 0, height: 0 };
        if (picDesc || (picName && picRect.width >= 55 && picRect.height >= 36)) {
          out.push(imageTextMarker(picName, picDesc));
          // A role="img" picture's own parts are presentational once it is named
          if (isRoleImg && (picName || picDesc)) return;
          // The svg's own title (and labels inside it) are now given at the marker
          var ownTitle = svgChild(node, 'title');
          if (ownTitle) consumedDesc.add(ownTitle);
          var picLb = clean(node.getAttribute('aria-labelledby')).split(' ');
          for (var pl = 0; pl < picLb.length; pl++) {
            var plRef = picLb[pl] ? byIdInRoot(node, picLb[pl]) : null;
            if (plRef && node.contains(plRef)) consumedDesc.add(plRef);
          }
        }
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
            var mqLabel = getLabelText(node);
            var mqField = { id: mqId, kind: 'text', label: (mqLabel || 'Math input').slice(0, 160) };
            var mqDescText = controlDescription(node, mqLabel) || controlDescription(mqTa, mqLabel);
            if (mqDescText) mqField.description = mqDescText;
            fields.push(mqField);
            out.push(' [[INPUT id="' + mqId + '" type="math"' + descAttr(mqDescText) + ']] ');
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
      for (var q = 0; q < prevQ.length; q++) { prevQ[q].removeAttribute('data-af-qsubmit'); prevQ[q].removeAttribute('data-af-qscope'); }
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
  var questionBoxes = [];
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
      var wholePageBox = false;
      if (!bestBox && stepBtnEls.length === 1) {
        bestBox = sb.el.closest('form, main') || sb.el.ownerDocument.body;
        wholePageBox = true;
      }
      sb.box = wholePageBox ? null : bestBox;

      var groupFieldIds = [];
      var groupIncorrectIds = [];
      if (bestBox) questionBoxes.push(bestBox);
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
        remainingAttempts: remainingAttempts,
        scope: 'page',
        paymentForm: afPayInForm(sb.el)
      });
    }

    // Scope of each block's submit control, from structure only (portal/persist-gate.ts ControlScope;
    // the gate lets a mode that never makes the final submit click a 'question' control only). The
    // blocks above are disjoint by construction (each is the largest container around its control
    // that holds no other block's control). A block is per-question when the page holds at least two
    // blocks that each hold answer fields and carry their own submit control, and this block holds a
    // strict subset of the page's answer fields. One block, the form / main / body fallback, or a
    // block without fields covers the page (or nothing) and stays 'page'. The control is stamped so
    // the action map carries the same scope (data-af-qscope, cleared with data-af-qsubmit).
    var SCOPE_FIELD_SEL = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select, [contenteditable="true"]';
    var scopeFieldCount = function(root) {
      var n = 0;
      try {
        var list = root.querySelectorAll ? root.querySelectorAll(SCOPE_FIELD_SEL) : [];
        for (var li = 0; li < list.length; li++) { if (!isHidden(list[li])) n++; }
      } catch (e) {}
      return n;
    };
    var pageAnswerFields = 0;
    for (var pr = 0; pr < allRoots.length; pr++) pageAnswerFields += scopeFieldCount(allRoots[pr]);
    var boxFieldCounts = [];
    var blocksWithFields = 0;
    for (var bc = 0; bc < stepBtnEls.length; bc++) {
      var cnt = stepBtnEls[bc].box ? scopeFieldCount(stepBtnEls[bc].box) : 0;
      boxFieldCounts.push(cnt);
      if (cnt > 0) blocksWithFields++;
    }
    for (var sc = 0; sc < stepBtnEls.length; sc++) {
      var perQuestion = blocksWithFields >= 2 && boxFieldCounts[sc] > 0 && boxFieldCounts[sc] < pageAnswerFields;
      stepSubmitGroups[sc].scope = perQuestion ? 'question' : 'page';
      try { stepBtnEls[sc].el.setAttribute('data-af-qscope', stepSubmitGroups[sc].scope); } catch (e) {}
    }
  }

  // ── The page's own instructions: main content outside every question block ─────────────────
  // Decided by structure only: landmark roles (and their HTML equivalents), the question blocks
  // found above, reading order. Only when the page has question blocks.
  var SKIP_LANDMARK_ROLES = { navigation:1, banner:1, contentinfo:1, complementary:1, search:1 };
  function isSkippedLandmark(el) {
    var role = (el.getAttribute('role') || '').toLowerCase();
    if (role) return Boolean(SKIP_LANDMARK_ROLES[role]);
    var tg = el.tagName;
    if (tg === 'NAV' || tg === 'ASIDE' || tg === 'SEARCH') return true;
    if (tg === 'HEADER' || tg === 'FOOTER') {
      // banner / contentinfo unless scoped to a sectioning element or the main content
      var up = el.parentElement;
      while (up) {
        var ut = up.tagName, ur = (up.getAttribute('role') || '').toLowerCase();
        if (ut === 'ARTICLE' || ut === 'ASIDE' || ut === 'MAIN' || ut === 'NAV' || ut === 'SECTION' || ur === 'main' || ur === 'article' || ur === 'region') return false;
        up = up.parentElement;
      }
      return true;
    }
    return false;
  }
  // Hidden as the accessibility tree has it: not rendered (display / visibility), hidden, inert or
  // aria-hidden. Opacity does not hide text from it — a panel whose opening animation never ran
  // (a tab in the background) still holds its text, and the page says it is open.
  function hiddenFromAccessibility(el) {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('inert')) return true;
    var win = el.ownerDocument && el.ownerDocument.defaultView;
    var cs = win ? win.getComputedStyle(el) : null;
    return Boolean(cs && (cs.display === 'none' || cs.visibility === 'hidden'));
  }
  function instructionsRoot(box) {
    var bdoc = box.ownerDocument || document;
    try {
      var mains = bdoc.querySelectorAll('main, [role="main"]');
      for (var mi = 0; mi < mains.length; mi++) {
        if (!isHidden(mains[mi]) && mains[mi].contains(box)) return mains[mi];
      }
    } catch (e) {}
    return bdoc.body || bdoc.documentElement;
  }
  function collectInstructions(root) {
    var parts = [];
    var size = 0;
    function visit(n, depth) {
      if (!n || depth > 200 || size > INSTRUCTIONS_MAX * 2) return;
      if (n.nodeType === 3) {
        var tt = clean(n.nodeValue);
        if (tt) { parts.push(tt + ' '); size += tt.length + 1; }
        return;
      }
      if (n.nodeType !== 1 && n.nodeType !== 11) return;
      if (n.nodeType === 1) {
        var ntag = n.tagName;
        if (IGNORE_TAGS[ntag] || ntag === 'TEMPLATE' || ntag === 'IFRAME' || ntag === 'FRAME') return;
        if (instructionBlocks.indexOf(n) !== -1) return;
        if (hiddenFromAccessibility(n) || isSkippedLandmark(n) || isControlEl(n)) return;
        if (ntag === 'IMG' || ntag === 'CANVAS' || String(ntag).toLowerCase() === 'svg') return;
        if (BLOCK_TAGS[ntag]) parts.push('\\n');
        if (n.shadowRoot) visit(n.shadowRoot, depth + 1);
      }
      for (var ci = 0; ci < n.childNodes.length; ci++) visit(n.childNodes[ci], depth + 1);
      if (n.nodeType === 1 && BLOCK_TAGS[n.tagName]) parts.push('\\n');
    }
    visit(root, 0);
    var joined = parts.join('').replace(/[ \\t]+\\n/g, '\\n').replace(/\\n[ \\t]+/g, '\\n').replace(/\\n{2,}/g, '\\n').trim();
    return joined.length > INSTRUCTIONS_MAX ? joined.slice(0, INSTRUCTIONS_MAX - 1).trimEnd() + '…' : joined;
  }
  // The question blocks the instructions stand outside of. With per-question submit controls they
  // are those controls' blocks. Without (one submit for the page, or none left): the branches of
  // the fields' nearest common container that hold a field, and the siblings built like them (same
  // element, role and class — questions already answered, which hold no field any more).
  var instructionBlocks = questionBoxes.slice();
  if (instructionBlocks.length === 0) {
    try {
      var repEls = [];
      for (var rk in fieldRepEl) { if (fieldRepEl[rk]) repEls.push(fieldRepEl[rk]); }
      if (repEls.length >= 2) {
        var common = repEls[0].parentElement;
        while (common) {
          var holdsAll = true;
          for (var rc = 1; rc < repEls.length; rc++) { if (!common.contains(repEls[rc])) { holdsAll = false; break; } }
          if (holdsAll) break;
          common = common.parentElement;
        }
        if (common) {
          var builtLike = function(el) { return el.tagName + '|' + (el.getAttribute('role') || '') + '|' + clean(el.getAttribute('class')); };
          var blockKinds = {};
          var kids = common.children;
          for (var kc = 0; kc < kids.length; kc++) {
            for (var rd = 0; rd < repEls.length; rd++) {
              if (kids[kc].contains(repEls[rd])) { instructionBlocks.push(kids[kc]); blockKinds[builtLike(kids[kc])] = 1; break; }
            }
          }
          for (var kd = 0; kd < kids.length; kd++) {
            if (instructionBlocks.indexOf(kids[kd]) === -1 && blockKinds[builtLike(kids[kd])]) instructionBlocks.push(kids[kd]);
          }
        }
      }
    } catch (e) { instructionBlocks = []; }
  }
  var pageInstructions = '';
  if (instructionBlocks.length > 0) {
    try { pageInstructions = collectInstructions(instructionsRoot(instructionBlocks[0])); } catch (e) { pageInstructions = ''; }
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
    pageInstructions: pageInstructions || undefined,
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
