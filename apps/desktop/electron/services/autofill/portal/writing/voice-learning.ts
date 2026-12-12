/**
 * Zero-setup writing voice: learn how the student writes from their OWN past posts in a course's
 * discussions (read-only), so a drafted post sounds like them without any Voice-tab setup.
 *
 * Reactive and cached per course (AGENTS.md principle 4): runs only when an open-writing task needs
 * it and the course has no fresh learned voice. Universal signals only — never a site's ids,
 * classes or URL paths:
 *   - who is signed in: accessible names of the account/avatar control in the page chrome
 *     ("<Name>, avatar", "Account menu for <Name>", "Logged in as <Name>");
 *   - who wrote a post: author bylines ("<Name> posted <date>", "Posted by <Name>", "by <Name> - <date>",
 *     or the bare name heading a post inside article / listitem / comment / row structures);
 *   - where the post text is: the prose under that byline (shadow roots included), never a reply
 *     nested under it with another byline;
 *   - where the discussions are: a "Discussions" / "Forums" link, then topic links in the content
 *     (not the chrome), then the thread link next to the student's byline.
 *
 * Navigation only: every page is opened by its link address in a temporary tab after the persist
 * gate says the link only navigates; nothing is ever clicked. Post text stays in userData (via the
 * caller's store); logs carry counts and short titles only.
 */
import { classifyControl } from '../safety/persist-gate'

export interface VoicePageLink {
  text: string
  href: string
  /** Inside header / nav / banner / menus (page chrome), not the content */
  inChrome: boolean
  /** Text of the row/list item around the link (<= 300 chars) */
  rowText: string
  /** The signed-in student's name appears in that row (e.g. "last post by <Name>", "Started by <Name>") */
  rowMentionsMe: boolean
}

export interface VoicePagePost {
  author: string
  title: string
  dateText: string
  isReply: boolean
  /** Post text (prose under the byline), '' when the page only lists the post */
  body: string
  words: number
  /** Link to the post's own page (thread) when the body is not shown here */
  threadHref: string
}

export interface VoicePageScan {
  url: string
  title: string
  identity: { name: string; source: string } | null
  /** The student's own posts on this page */
  posts: VoicePagePost[]
  /** Bylines by anyone else (counted only, never kept) */
  otherBylines: number
  links: VoicePageLink[]
}

/**
 * Read-only page script (single expression returning a JSON string). Walks the document, open
 * shadow roots and same-origin frames.
 */
export function buildVoiceLearningPageScript(knownName = ''): string {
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

// ---------------------------------------------------------------------------------------------
// Pure helpers (main process)

export function normalizePersonName(name: string): string {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9' -]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Course key for per-course voice data ("ECON-320-351: Intro…" and "econ 320 351 intro…" match). */
export function courseVoiceKey(course: string): string {
  return String(course || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function pathOf(url: string): { host: string; path: string } | null {
  try {
    const u = new URL(url)
    return { host: u.host.toLowerCase(), path: u.pathname.replace(/\/+$/, '') || '/' }
  } catch {
    return null
  }
}

function sameDoc(a: string, b: string): boolean {
  const x = pathOf(a)
  const y = pathOf(b)
  if (!x || !y) return false
  if (x.host !== y.host || x.path !== y.path) return false
  // Same path, different query = a different page on query-routed portals (?id=1 vs ?id=2)
  const qa = new URL(a).searchParams
  const qb = new URL(b).searchParams
  const keys = new Set([...qa.keys(), ...qb.keys()])
  for (const k of keys) if (qa.get(k) !== qb.get(k) && /^(?:id|d|f|t|forum|topic|thread|discussion|tid|fid)$/i.test(k)) return false
  return true
}

/** Link is safe to open: plain navigation by the persist gate, http(s), not the account/sign-out. */
export function isReadOnlyLink(link: { text: string; href: string }): boolean {
  if (!/^https?:\/\//i.test(link.href)) return false
  const cls = classifyControl({ label: link.text, role: 'link', href: link.href })
  return cls.effect === 'navigate'
}

const INDEX_LABEL_RE =
  /^(?:(?:all|course|class|my)\s+)?(?:discussions?|discussion\s+(?:boards?|forums?|lists?|topics|area)|forums?|forum\s+list|message\s+boards?|boards?|discussions?\s+list|discussions?\s+home)(?:\s+(?:selected|current page))?$/i

/** The course's discussion index link ("Discussions", "Forums", "Discussion Board"…), or null. Pure. */
export function findDiscussionIndexLink(links: VoicePageLink[], currentUrl: string): VoicePageLink | null {
  const cur = pathOf(currentUrl)
  const cands = links.filter((l) => {
    const label = l.text.replace(/\(\s*\d+\s*\)|\d+\s+unread/gi, ' ').replace(/\s+/g, ' ').trim()
    if (!INDEX_LABEL_RE.test(label)) return false
    const p = pathOf(l.href)
    if (!p || (cur && p.host !== cur.host)) return false
    return isReadOnlyLink(l)
  })
  if (!cands.length) return null
  // Prefer an in-content/breadcrumb link (course-scoped) over a global chrome link, then "list"/"discussions"
  const score = (l: VoicePageLink): number =>
    (l.inChrome ? 0 : 2) + (/\b(?:list|board|forums?)\b/i.test(l.text) ? 1 : 0) + (/^discussions?$/i.test(l.text.trim()) ? 1 : 0)
  return [...cands].sort((a, b) => score(b) - score(a))[0]
}

const TOPIC_UI_LABEL_RE =
  /^(?:unread\b|subscribe|subscriptions?|unsubscribe|mark\b|rss|settings|preferences|help|print|export|search|filter|sort|expand|collapse|show|hide|view\s+(?:all|history|statistics)|statistics|manage|edit|delete|(?:new|start|create|add)\s+(?:a\s+)?(?:thread|post|topic|discussion|forum)|compose|reply\b|discussions?\s+list|forums?\s+list|discussions?$|forums?$|grades?$|content$|assignments?$|quizzes$|calendar$|classlist$|groups?$|attendance$|home$|syllabus$|announcements?$|modules?$|files$|people$|pages$)/i
const FORUMISH_PATH_RE = /discuss|forum|topic|thread|board|post|conversation|message/i
const FORUMISH_TEXT_RE = /\b(?:discussion|discuss|forum|topic|thread|week|module|unit|post|reflection|journal|introduc)/i

export interface TopicLinkPick {
  href: string
  text: string
  mentionsMe: boolean
}

/** Topic/forum links on a discussion index (content area, same site, navigation only). Pure. */
export function pickTopicLinks(
  links: VoicePageLink[],
  indexUrl: string,
  opts: { skipUrls?: string[]; max?: number } = {}
): TopicLinkPick[] {
  const idx = pathOf(indexUrl)
  if (!idx) return []
  const idxDir = idx.path.replace(/\/[^/]*$/, '/')
  const skip = opts.skipUrls ?? []
  const byUrl = new Map<string, TopicLinkPick & { score: number; order: number }>()
  links.forEach((l, order) => {
    if (l.inChrome) return
    const p = pathOf(l.href)
    if (!p || p.host !== idx.host) return
    const text = l.text.trim()
    if (TOPIC_UI_LABEL_RE.test(text) || text.length < 3) return
    if (!isReadOnlyLink(l)) return
    if (sameDoc(l.href, indexUrl) || skip.some((s) => sameDoc(l.href, s))) return
    let score = 0
    if (FORUMISH_PATH_RE.test(p.path) || FORUMISH_PATH_RE.test(new URL(l.href).search)) score += 3
    if (p.path.startsWith(idxDir) && p.path !== idx.path) score += 2
    if (l.rowText) score += 1
    if (FORUMISH_TEXT_RE.test(`${text} ${l.rowText}`)) score += 1
    if (score < 4) return
    const key = `${p.host}${p.path}?${new URL(l.href).searchParams.toString()}`.replace(/[?&](?:sort|filter|page|unread|ou)=[^&]*/gi, '')
    const prev = byUrl.get(key)
    const pick = { href: l.href.split('#')[0], text: text.slice(0, 120), mentionsMe: l.rowMentionsMe, score, order }
    if (!prev) byUrl.set(key, pick)
    else if (pick.mentionsMe && !prev.mentionsMe) byUrl.set(key, { ...prev, mentionsMe: true })
  })
  return [...byUrl.values()]
    .sort((a, b) => Number(b.mentionsMe) - Number(a.mentionsMe) || a.order - b.order)
    .slice(0, opts.max ?? 10)
    .map(({ href, text, mentionsMe }) => ({ href, text, mentionsMe }))
}

export interface LearnedPost {
  title: string
  dateText: string
  isReply: boolean
  text: string
  words: number
  /** Fingerprint of the normalized opening (a list preview and the full post dedupe), never the text */
  fingerprint: string
}

export const MIN_POST_WORDS = 25
export const MAX_POST_WORDS = 1400

export function fingerprintText(text: string): string {
  const n = normalizePersonName(text).replace(/[^a-z0-9 ]/g, '').slice(0, 2000)
  let h1 = 0x811c9dc5
  let h2 = 0
  for (let i = 0; i < n.length; i++) {
    h1 = Math.imul(h1 ^ n.charCodeAt(i), 0x01000193) >>> 0
    h2 = (h2 * 31 + n.charCodeAt(i)) >>> 0
  }
  return `${h1.toString(36)}${h2.toString(36)}`
}

/** Validates a scanned own post as a voice sample (real prose, sane length). Pure. */
export function toLearnedPost(p: VoicePagePost, fallbackTitle = ''): LearnedPost | null {
  const text = String(p.body || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n\n')
    .trim()
  const words = (text.match(/[\p{L}0-9']+/gu) || []).length
  if (words < MIN_POST_WORDS || words > MAX_POST_WORDS) return null
  // Mostly letters (not a table of numbers / a pasted grade list)
  const letters = (text.match(/\p{L}/gu) || []).length
  if (letters / Math.max(1, text.length) < 0.55) return null
  return {
    title: (p.title || fallbackTitle || 'Discussion post').replace(/\s+/g, ' ').trim().slice(0, 140),
    dateText: p.dateText || '',
    isReply: Boolean(p.isReply),
    text: text.slice(0, 4000),
    words,
    fingerprint: fingerprintText(text.slice(0, 240))
  }
}

/** Short, log-safe preview of a sample (never the full text). */
export function snippet(text: string, max = 60): string {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`
}

// ---------------------------------------------------------------------------------------------
// Crawl (injectable browser ops so tests can drive it with local pages)

export interface VoiceLearningOps {
  /** Reads the task page itself (already open; read-only script) */
  scanCurrentPage: (script: string) => Promise<string | null>
  /** Opens a temporary tab at url and returns a handle, or null */
  openTemp: (url: string) => Promise<unknown | null>
  /** Navigates the temporary tab; false on failure */
  navigateTemp: (tab: unknown, url: string) => Promise<unknown | null>
  scanTemp: (tab: unknown, script: string) => Promise<string | null>
  closeTemp: (tab: unknown) => Promise<void>
}

export interface VoiceLearningParams {
  currentUrl: string
  courseUrl?: string
  courseName: string
  ops: VoiceLearningOps
  signal?: AbortSignal
  onLog?: (level: 'info' | 'warn', msg: string) => void
  maxPosts?: number
  maxPageLoads?: number
  timeBudgetMs?: number
}

export type VoiceLearningStatus = 'learned' | 'none-found' | 'no-identity' | 'no-discussions' | 'failed'

export interface VoiceLearningResult {
  status: VoiceLearningStatus
  posts: LearnedPost[]
  identityFound: boolean
  pagesRead: number
  topicsVisited: number
  classmatePostsSeen: number
  reason: string
}

function parseScan(raw: string | null): VoicePageScan | null {
  if (!raw) return null
  try {
    const s = JSON.parse(raw) as VoicePageScan
    return s && Array.isArray(s.posts) && Array.isArray(s.links) ? s : null
  } catch {
    return null
  }
}

/**
 * Finds the student's own past posts in this course's discussions. Read-only: links are opened by
 * address in one temporary tab (persist gate checked), nothing is clicked or typed.
 */
export async function learnVoiceFromPortal(params: VoiceLearningParams): Promise<VoiceLearningResult> {
  const { ops, signal, onLog } = params
  const maxPosts = params.maxPosts ?? 8
  const maxLoads = params.maxPageLoads ?? 14
  const deadline = Date.now() + (params.timeBudgetMs ?? 100_000)
  const result: VoiceLearningResult = {
    status: 'none-found',
    posts: [],
    identityFound: false,
    pagesRead: 0,
    topicsVisited: 0,
    classmatePostsSeen: 0,
    reason: ''
  }
  const seenFp = new Set<string>()
  let name = ''
  const absorb = (scan: VoicePageScan, fallbackTitle: string): VoicePagePost[] => {
    result.classmatePostsSeen += scan.otherBylines || 0
    const needThread: VoicePagePost[] = []
    for (const p of scan.posts) {
      const lp = toLearnedPost(p, fallbackTitle)
      if (lp) {
        if (!seenFp.has(lp.fingerprint) && result.posts.length < maxPosts) {
          seenFp.add(lp.fingerprint)
          result.posts.push(lp)
        }
      } else if (p.threadHref) {
        needThread.push(p)
      }
    }
    return needThread
  }
  const stop = (): boolean => Boolean(signal?.aborted) || Date.now() > deadline || result.posts.length >= maxPosts

  // 1. The task page: who is signed in, and the way to the discussion index
  const here = parseScan(await ops.scanCurrentPage(buildVoiceLearningPageScript()).catch(() => null))
  if (here?.identity) name = here.identity.name
  let index = here ? findDiscussionIndexLink(here.links, params.currentUrl) : null
  if (here) absorb(here, here.title)

  let tab: unknown | null = null
  const visited = new Set<string>()
  const load = async (url: string): Promise<VoicePageScan | null> => {
    if (stop() || result.pagesRead >= maxLoads) return null
    tab = tab ? await ops.navigateTemp(tab, url) : await ops.openTemp(url)
    if (!tab) return null
    result.pagesRead++
    visited.add(url)
    const scan = parseScan(await ops.scanTemp(tab, buildVoiceLearningPageScript(name)).catch(() => null))
    if (scan?.identity && !name) name = scan.identity.name
    return scan
  }

  try {
    let indexScan: VoicePageScan | null = null
    if (!index && params.courseUrl && /^https?:\/\//i.test(params.courseUrl)) {
      const home = await load(params.courseUrl)
      if (home) index = findDiscussionIndexLink(home.links, params.courseUrl)
    }
    if (!index) {
      result.status = 'no-discussions'
      result.reason = 'no Discussions/Forums link found for this course'
      return result
    }
    indexScan = await load(index.href)
    if (!indexScan) {
      result.status = 'failed'
      result.reason = 'the discussion list did not load'
      return result
    }
    if (!name) {
      result.status = 'no-identity'
      result.reason = "couldn't tell which name is yours from the page (no account/avatar label)"
      return result
    }
    result.identityFound = true
    const indexUrl = /^https?:\/\//i.test(indexScan.url || '') ? indexScan.url : index.href
    const topics = pickTopicLinks(indexScan.links, indexUrl, { skipUrls: [params.currentUrl], max: 10 })
    onLog?.(
      'info',
      `[Voice] Discussion list has ${topics.length} topic(s)${topics.some((t) => t.mentionsMe) ? ` (${topics.filter((t) => t.mentionsMe).length} show your name)` : ''} — looking for your past posts`
    )
    const threadQueue: Array<{ href: string; title: string }> = []
    // Own posts on the index itself (some portals show posts inline)
    for (const p of absorb(indexScan, '')) threadQueue.push({ href: p.threadHref, title: p.title })

    for (const t of topics) {
      if (stop() || result.pagesRead >= maxLoads) break
      // Visit queued threads first (they are certain hits)
      while (threadQueue.length && !stop() && result.pagesRead < maxLoads) {
        const th = threadQueue.shift()!
        if (visited.has(th.href)) continue
        const ts = await load(th.href)
        if (ts) absorb(ts, th.title)
      }
      if (stop() || visited.has(t.href)) continue
      const ts = await load(t.href)
      if (!ts) continue
      result.topicsVisited++
      for (const p of absorb(ts, t.text)) {
        if (!visited.has(p.threadHref) && isReadOnlyLink({ text: p.title || 'thread', href: p.threadHref })) {
          threadQueue.push({ href: p.threadHref, title: p.title || t.text })
        }
      }
    }
    while (threadQueue.length && !stop() && result.pagesRead < maxLoads) {
      const th = threadQueue.shift()!
      if (visited.has(th.href)) continue
      const ts = await load(th.href)
      if (ts) absorb(ts, th.title)
    }
    result.status = result.posts.length ? 'learned' : 'none-found'
    result.reason = result.posts.length
      ? `found ${result.posts.length} of your past post(s)`
      : `no posts by you found in ${result.topicsVisited} topic(s)`
    return result
  } catch (err) {
    result.status = result.posts.length ? 'learned' : 'failed'
    result.reason = `lookup stopped: ${err instanceof Error ? err.message.slice(0, 100) : String(err).slice(0, 100)}`
    return result
  } finally {
    if (tab) await ops.closeTemp(tab).catch(() => undefined)
  }
}
