/**
 * Zero-setup voice, one page read (electron/.../portal/writing/voice-learning.ts
 * `buildVoiceLearningPageScript`, which parses the result as `VoicePageScan`). Walks the document,
 * open shadow roots and same-origin frames, reads only:
 *   1. who is signed in: accessible names of the account / avatar control in the page chrome, or a
 *      "logged in as <Name>" text (falls back to the name the caller knows);
 *   2. author bylines ("<Name> posted <date>", "Posted by <Name>", "by <Name> - <date>", or the bare
 *      name heading a post structure);
 *   3. the prose under the student's own bylines (nested replies with their own byline skipped);
 *   4. the page's links with the row around each (to find discussions, topics and threads).
 * The patterns are the ones the string script had, moved unchanged.
 */

export interface VoicePageArgs {
  /** The student's name when the caller already knows it (<= 80 chars; '' when not) */
  known: string
}

interface Vote {
  name: string
  score: number
  source: string
}

interface Byline {
  name: string
  rest: string
  verb: string
  bare: boolean
  el?: any
  mine?: boolean
  listOnly?: boolean
}

interface ProseLine {
  text: string
  el: any
  w?: number
  prose?: boolean
}

const UI_NAME =
  /^(?:account|profile|menu|user|users|avatar|me|guest|student|instructor|teacher|home|settings|my|logout|log out|sign out|help|notifications?|messages?|inbox|admin|anonymous|unknown|course|courses|dashboard)$/i
const CHROME_SEL = 'header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"], [role="menu"], [role="menubar"], [role="toolbar"]'
const MAIN_SEL = 'main, [role="main"], article, [role="article"]'
const ID_ATTR_RES = [
  /^(.{2,60}?),?\s+(?:avatar|profile\s+(?:picture|photo|image|pic))$/i,
  /^(?:avatar|profile\s+(?:picture|photo|image|pic)|account(?:\s+(?:menu|options|navigation))?|user(?:\s+(?:menu|options|account))?|profile(?:\s+menu)?|my\s+account|personal\s+menu)\s*(?:for|of|:|-|–)\s*(.{2,60})$/i,
  /^(?:signed|logged)\s+in\s+as\s*:?\s*(.{2,60}?)\.?$/i,
  /^(.{2,60}?)(?:'s|’s)\s+(?:account|profile|avatar)(?:\s+menu)?$/i
]
const NAME_PART = "[\\p{L}][\\p{L}'’.\\-]*(?:\\s+[\\p{L}][\\p{L}'’.\\-]*){0,4}"
const DATE_RE =
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?,?(?:\s+\d{4})?(?:[ ,]+(?:at\s+)?\d{1,2}:\d{2}\s*(?:[ap]\.?m\.?)?)?|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:,?\s+\d{4})?(?:,?\s+\d{1,2}:\d{2}\s*(?:[ap]\.?m\.?)?)?|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\b(?:today|yesterday)\b|\b\d+\s+(?:minutes?|hours?|days?|weeks?|months?)\s+ago\b/i
const SKIP_TAGS = /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|TEXTAREA|SELECT|OPTION|INPUT|BUTTON)$/
const POST_SEL = 'article, [role="article"], [role="comment"], [role="listitem"], li, [role="treeitem"], tr, [role="row"]'
const BLOCK_TAGS =
  /^(?:P|DIV|LI|UL|OL|H[1-6]|BLOCKQUOTE|PRE|SECTION|ARTICLE|TD|TH|TR|TABLE|HEADER|FOOTER|MAIN|ASIDE|FIGURE|FIGCAPTION|DD|DT|DL|BR|HR|NAV|FORM|FIELDSET)$/
const UI_LINE =
  /^(?:reply|quote|edit|delete|flag|report|like|unlike|share|permalink|link|subscribe|subscribed|unsubscribe|mark as (?:read|unread)|unread|read|show more|show less|read more|see more|collapse|expand|view (?:replies|profile|thread)|\d+\s+(?:replies|reply|views?|likes?|posts?|unread)|actions(?: for .*)?|more options|rate|rating|\d+\s*\/\s*\d+|attachments?|print|email author)$/i

/** A name token: letters, then letters, apostrophes, dots or hyphens (Unicode letters, `u` flag). */
const NAME_TOKEN_RE = new RegExp("^[\\p{L}][\\p{L}'’.\\-]*$", 'u')
/** A word: letters, digits, apostrophes (Unicode letters, `u` flag). */
const WORD_SOURCE = "[\\p{L}0-9']+"

function wordCount(s: string): number {
  return (s.match(new RegExp(WORD_SOURCE, 'gu')) || []).length
}

function clean(s: unknown): string {
  return String(s || '').replace(/ /g, ' ').replace(/[ \t\r\n]+/g, ' ').trim()
}

function norm(s: unknown): string {
  return clean(s)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9' -]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function nameLike(n: unknown): string {
  const s = clean(n).replace(/[,:;]+$/, '')
  if (s.length < 2 || s.length > 60) return ''
  if (/[0-9@#/\\|<>{}\[\]=+*_]/.test(s)) return ''
  const toks = s.split(' ')
  if (toks.length > 5) return ''
  for (let i = 0; i < toks.length; i++) {
    if (!NAME_TOKEN_RE.test(toks[i])) return ''
  }
  if (UI_NAME.test(s) || UI_NAME.test(toks[0])) return ''
  return s
}

function namesMatch(a: unknown, b: unknown): boolean {
  const x = norm(a)
  const y = norm(b)
  if (!x || !y) return false
  if (x === y) return true
  const xs = x.split(' ')
  const ys = y.split(' ')
  if (xs.length < 2 || ys.length < 2) return false
  const short = xs.length <= ys.length ? xs : ys
  const long = xs.length <= ys.length ? ys : xs
  if (short[0] !== long[0] || short[short.length - 1] !== long[long.length - 1]) return false
  return short.every(function (t) {
    return long.indexOf(t) >= 0
  })
}

/** The composed parent: light DOM parent, a shadow root's host, a frame document's frame element. */
function parentOf(n: any): any {
  if (!n) return null
  const p = n.parentNode
  if (p && p.nodeType === 11 && p.host) return p.host
  if (p && p.nodeType === 9) {
    const fe = p.defaultView && p.defaultView.frameElement
    return fe || null
  }
  return p && p.nodeType === 1 ? p : null
}

function closestComposed(el: any, test: (e: any) => any): any {
  let e = el
  while (e) {
    if (e.nodeType === 1 && test(e)) return e
    e = parentOf(e)
  }
  return null
}

function contains(a: any, b: any): boolean {
  let e = b
  while (e) {
    if (e === a) return true
    e = parentOf(e)
  }
  return false
}

function isHidden(el: any): boolean {
  if (!el || el.nodeType !== 1) return false
  if (el.hidden) return true
  const win = (el.ownerDocument && el.ownerDocument.defaultView) || window
  const cs = win.getComputedStyle ? win.getComputedStyle(el) : null
  return !!cs && (cs.display === 'none' || cs.visibility === 'hidden')
}

function inChrome(el: any): boolean {
  const c = closestComposed(el, function (e) {
    return e.matches && e.matches(CHROME_SEL)
  })
  if (!c) return false
  // a header INSIDE the main region / a post is that content's own header, not page chrome
  const m = closestComposed(el, function (e) {
    return e.matches && e.matches(MAIN_SEL)
  })
  return !(m && contains(m, c))
}

function precedes(a: any, b: any): boolean {
  try {
    return !!(a.compareDocumentPosition(b) & 4)
  } catch (e) {
    return false
  }
}

function headingsIn(unit: any): any[] {
  const found: any[] = []
  ;(function walk(n: any): void {
    if (!n) return
    const kids =
      n.nodeType === 1 && n.shadowRoot
        ? Array.prototype.slice.call(n.shadowRoot.childNodes).concat(Array.prototype.slice.call(n.childNodes))
        : n.childNodes
          ? Array.prototype.slice.call(n.childNodes)
          : []
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i]
      if (k.nodeType !== 1) continue
      if ((/^H[1-6]$/.test(k.tagName) || k.getAttribute('role') === 'heading') && clean(k.textContent || '') && !isHidden(k)) {
        found.push(k)
        continue
      }
      walk(k)
    }
  })(unit)
  return found
}

function headingIn(unit: any): any {
  return headingsIn(unit)[0] || null
}

/** The post's title: the last heading before its byline, else the first one after it. */
function headingFor(unit: any, bylineEl: any): any {
  const hs = headingsIn(unit)
  const before = hs.filter(function (h) {
    return precedes(h, bylineEl)
  })
  return before.length ? before[before.length - 1] : hs[0] || null
}

function linksIn(el: any): any[] {
  const out: any[] = []
  ;(function walk(n: any): void {
    if (!n) return
    if (n.nodeType === 1 && n.tagName === 'A' && n.href) out.push(n)
    if (n.nodeType === 1 && n.shadowRoot) walk(n.shadowRoot)
    const kids = n.childNodes || []
    for (let i = 0; i < kids.length; i++) if (kids[i].nodeType === 1 || kids[i].nodeType === 11) walk(kids[i])
  })(el)
  return out
}

function httpHref(a: any): string {
  const h = a.href || ''
  return /^https?:\/\//i.test(h) && !/^javascript:/i.test(a.getAttribute('href') || '') ? h.split('#')[0] : ''
}

function postContainer(el: any): any {
  return closestComposed(parentOf(el), function (e) {
    return e.matches && e.matches(POST_SEL)
  })
}

export function voicePage(args: VoicePageArgs): string {
  const KNOWN = args.known

  // ---- roots: document + open shadow roots + same-origin frames
  const roots: any[] = [document]
  ;(function collect(root: any): void {
    const all = root.querySelectorAll ? root.querySelectorAll('*') : []
    for (let i = 0; i < all.length; i++) {
      const el = all[i]
      if (el.shadowRoot) {
        roots.push(el.shadowRoot)
        collect(el.shadowRoot)
      }
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        try {
          if (el.contentDocument && el.contentDocument.body) {
            roots.push(el.contentDocument)
            collect(el.contentDocument)
          }
        } catch (e) {}
      }
    }
  })(document)
  function eachElement(fn: (el: any) => void): void {
    for (let r = 0; r < roots.length; r++) {
      const all = roots[r].querySelectorAll ? roots[r].querySelectorAll('*') : []
      for (let i = 0; i < all.length; i++) fn(all[i])
    }
  }

  // ---- 1. who is signed in (page chrome only)
  const votes: Record<string, Vote> = {}
  function vote(name: unknown, w: number, src: string): void {
    const n = nameLike(name)
    if (!n) return
    const k = norm(n)
    if (!votes[k]) votes[k] = { name: n, score: 0, source: src }
    votes[k].score += w
  }
  eachElement(function (el) {
    const attrs = el.attributes
    if (!attrs) return
    let chrome: boolean | null = null
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i]
      if (!/^(?:aria-label|title|alt|label|[a-z-]*-label)$/i.test(a.name)) continue
      const v = clean(a.value)
      if (!v || v.length > 90) continue
      for (let j = 0; j < ID_ATTR_RES.length; j++) {
        const m = v.match(ID_ATTR_RES[j])
        if (!m) continue
        if (chrome === null) chrome = inChrome(el)
        const menu = !!closestComposed(el, function (e) {
          return e.getAttribute && (e.getAttribute('aria-haspopup') || /^(?:menu|menubar)$/.test(e.getAttribute('role') || ''))
        })
        const inPost = !!closestComposed(el, function (e) {
          return e.matches && e.matches('article, [role="article"], [role="comment"], li, [role="listitem"], tr, [role="row"], blockquote')
        })
        if (!chrome && !menu) continue
        if (inPost && !chrome) continue
        vote(m[1], (chrome ? 2 : 0) + (menu ? 1 : 0) + (j === 2 ? 2 : 1), 'account control')
        break
      }
    }
  })
  // "You are logged in as <Name> (Log out)" text anywhere
  for (let tr = 0; tr < roots.length; tr++) {
    try {
      const tw = (roots[tr].ownerDocument || roots[tr]).createTreeWalker(roots[tr], NodeFilter.SHOW_TEXT)
      let tn
      while ((tn = tw.nextNode())) {
        const tv = tn.nodeValue || ''
        if (tv.length > 200 || !/(?:logged|signed)\s+in\s+as/i.test(tv)) continue
        const holder = tn.parentElement
        const full = clean(holder ? holder.textContent || '' : tv).slice(0, 200)
        const mm = full.match(/(?:logged|signed)\s+in\s+as\s*:?\s*([^()\n|]{2,60}?)\s*(?:\(|\||$|\.\s)/i)
        if (mm) vote(mm[1], 4, 'signed-in text')
      }
    } catch (e) {}
  }
  let identity: Vote | null = null
  Object.keys(votes).forEach(function (k) {
    const v = votes[k]
    if (v.score >= 2 && (!identity || v.score > identity.score)) identity = v
  })
  const id = identity as Vote | null
  const meName = id ? id.name : nameLike(KNOWN) || ''
  // (when the page says someone else is signed in, the page is trusted over KNOWN)

  // ---- 2. bylines
  const BYLINE_RES: Array<{ re: RegExp; verbIdx?: number; restIdx: number }> = [
    { re: new RegExp('^(' + NAME_PART + '?)\\s+(posted|replied|wrote|commented|responded|said|started)\\b(.*)$', 'iu'), verbIdx: 2, restIdx: 3 },
    {
      re: new RegExp(
        '^(?:posted|written|submitted|created|started|added|replied|reply|response|authored)\\s+by\\s*:?\\s+(' +
          NAME_PART +
          '?)(?:\\s*[-–—,|·•(]\\s*|\\s+on\\s+|\\s+at\\s+|$)(.*)$',
        'iu'
      ),
      restIdx: 2
    },
    { re: new RegExp('^by\\s+(' + NAME_PART + '?)(?:\\s*[-–—,|·•(]\\s*|\\s+on\\s+|\\s+at\\s+|$)(.*)$', 'iu'), restIdx: 2 },
    { re: new RegExp('^(?:author|from)\\s*:\\s*(' + NAME_PART + '?)(?:\\s*[-–—,|·•(]\\s*|$)(.*)$', 'iu'), restIdx: 2 }
  ]
  let bylines: Byline[] = []
  eachElement(function (el) {
    if (SKIP_TAGS.test(el.tagName)) return
    const txt = clean(el.textContent || '')
    if (txt.length < 3 || txt.length > 160) return
    if (
      closestComposed(el, function (e) {
        return /^(?:BLOCKQUOTE|Q|BUTTON|TEXTAREA)$/.test(e.tagName) || e.isContentEditable || (e.getAttribute && e.getAttribute('role') === 'button')
      })
    )
      return
    let hit: Byline | null = null
    for (let i = 0; i < BYLINE_RES.length && !hit; i++) {
      const m = txt.match(BYLINE_RES[i].re)
      if (!m) continue
      const nm = nameLike(m[1])
      if (!nm) continue
      const rest = clean(m[BYLINE_RES[i].restIdx] || '')
      // "<Name> posted" needs a date or nothing after it ("Jane posted Oct 3"), not a sentence
      if (i === 0 && rest && !DATE_RE.test(rest) && rest.split(' ').length > 6) continue
      const verbIdx = BYLINE_RES[i].verbIdx
      const verb = verbIdx ? String(m[verbIdx]).toLowerCase() : /^(?:replied|reply|response)/i.test(txt) ? 'replied' : 'posted'
      hit = { name: nm, rest: rest, verb: verb, bare: false }
    }
    if (!hit && meName && namesMatch(txt, meName) && nameLike(txt)) {
      hit = { name: nameLike(txt), rest: '', verb: 'posted', bare: true }
    }
    if (!hit) return
    if (isHidden(el)) return
    hit.el = el
    hit.mine = !!meName && namesMatch(hit.name, meName)
    bylines.push(hit)
  })
  // keep the deepest element per byline (an ancestor with the same text is the same byline)
  bylines = bylines.filter(function (b) {
    return !bylines.some(function (o) {
      return o !== b && norm(o.name) === norm(b.name) && contains(b.el, o.el)
    })
  })
  // bare-name bylines: only inside a post structure, never in page chrome, and before any prose
  bylines = bylines.filter(function (b) {
    if (
      inChrome(b.el) &&
      !closestComposed(b.el, function (e) {
        return e.matches && e.matches('article, [role="article"], [role="comment"]')
      })
    )
      return false
    if (!b.bare) return true
    const c = postContainer(b.el)
    if (!c) return false
    // an author line is short ("Sam Rivera, Sep 23"); a name inside a sentence is a mention
    for (let up = b.el; up && up !== c; up = parentOf(up)) {
      if (/^(?:P|BLOCKQUOTE|Q)$/.test(up.tagName)) return false
    }
    const blk = closestComposed(parentOf(b.el), function (e) {
      return /^(?:DIV|P|HEADER|SECTION|TD|LI|ARTICLE|SPAN)$/.test(e.tagName)
    })
    if (blk && blk !== c && contains(c, blk) && wordCount(clean(blk.textContent || '')) > 14) return false
    // A bare name in a list/table row (an index's "started by" / "last post" column) only says the
    // student posted in that thread: follow its link, never read the row as their text. A bare name
    // heading an article/comment structure is a real byline.
    b.listOnly = !closestComposed(b.el, function (e) {
      return e.matches && e.matches('article, [role="article"], [role="comment"]')
    })
    return true
  })

  function bylineCount(root: any): number {
    let n = 0
    for (let i = 0; i < bylines.length; i++) if (contains(root, bylines[i].el)) n++
    return n
  }

  // ---- 3. prose under a byline (composed walk; nested posts with their own byline are skipped)
  function excludedEl(e: any, unit: any, self: Byline | null): boolean {
    if (SKIP_TAGS.test(e.tagName) || e.tagName === 'SVG' || e.tagName === 'svg') return true
    if (/^H[1-6]$/.test(e.tagName) || e.getAttribute('role') === 'heading') return true
    const role = e.getAttribute('role') || ''
    if (/^(?:button|status|alert|navigation|menu|menubar|toolbar|dialog|search|tooltip|img)$/.test(role)) return true
    if (e.getAttribute('aria-hidden') === 'true') return true
    if (e.isContentEditable || e.tagName === 'LABEL' || e.tagName === 'NAV' || e.tagName === 'BLOCKQUOTE') return true
    if (e.tagName === 'A') {
      const lt = clean(e.textContent || '')
      if (UI_LINE.test(lt) || !lt) return true
    }
    if (self && e === self.el) return true
    if (e !== unit && self && !contains(e, self.el)) {
      // someone else's post inside this one (a nested reply): it carries its own byline...
      for (let i = 0; i < bylines.length; i++) {
        if (bylines[i] !== self && contains(e, bylines[i].el)) return true
      }
      // ...or is a nested article/comment (a reply), or a list item holding one or a timestamp
      if (e.matches && e.matches('article, [role="article"], [role="comment"]')) return true
      if (e.matches && e.matches('li, [role="listitem"], [role="treeitem"]') && e.querySelector && e.querySelector('article, [role="article"], [role="comment"], time'))
        return true
    }
    return isHidden(e)
  }
  function readUnit(unit: any, self: Byline): string {
    const lines: ProseLine[] = []
    let cur = ''
    let curEl: any = null
    function flush(): void {
      const t = clean(cur)
      if (t) lines.push({ text: t, el: curEl })
      cur = ''
      curEl = null
    }
    function walk(node: any, blockEl: any): void {
      if (node.nodeType === 3) {
        if (!curEl) curEl = blockEl
        cur += node.nodeValue
        return
      }
      if (node.nodeType !== 1 && node.nodeType !== 11) return
      if (node.nodeType === 1) {
        if (excludedEl(node, unit, self)) return
        if (node.tagName === 'BR' || node.tagName === 'HR') {
          flush()
          return
        }
      }
      const isBlock =
        node.nodeType === 1 &&
        (BLOCK_TAGS.test(node.tagName) ||
          (function (): boolean {
            try {
              const d = (node.ownerDocument.defaultView || window).getComputedStyle(node).display
              return /^(?:block|flex|grid|list-item|table)/.test(d)
            } catch (e) {
              return false
            }
          })())
      if (isBlock) flush()
      const nextBlock = isBlock ? node : blockEl
      if (node.nodeType === 1 && node.shadowRoot) {
        const sk = node.shadowRoot.childNodes
        for (let s = 0; s < sk.length; s++) walk(sk[s], nextBlock)
      }
      if (node.nodeType === 1 && node.tagName === 'IFRAME') {
        try {
          if (node.contentDocument && node.contentDocument.body) walk(node.contentDocument.body, node)
        } catch (e) {}
        return
      }
      const kids = node.childNodes
      for (let k = 0; k < kids.length; k++) walk(kids[k], nextBlock)
      if (isBlock) flush()
    }
    walk(unit, unit)
    flush()
    // prose lines: real sentences, not labels or metadata
    lines.forEach(function (l) {
      l.w = wordCount(l.text)
      l.prose = (l.w >= 8 && /[.!?;:,]/.test(l.text)) || l.w >= 14
    })
    const prose = lines.filter(function (l) {
      return l.prose
    })
    if (!prose.length) return ''
    // The post body = the element around the heaviest paragraph, widened only while that adds a
    // real paragraph (15+ words). Page notices ("This page marks posts as read", "There are no
    // replies") are short sentences and do not widen it into the page UI.
    const heavy = prose.reduce(function (a, b) {
      return (b.w as number) > (a.w as number) ? b : a
    })
    function proseIn(el: any): number {
      let pw = 0
      for (let q = 0; q < prose.length; q++) if (contains(el, prose[q].el)) pw += prose[q].w as number
      return pw
    }
    let best = heavy.el
    let bestPW = proseIn(heavy.el)
    let cand = heavy.el === unit ? null : parentOf(heavy.el)
    while (cand) {
      const pw = proseIn(cand)
      if (pw > bestPW) {
        let maxAdded = 0
        for (let q2 = 0; q2 < prose.length; q2++) {
          if (contains(cand, prose[q2].el) && !contains(best, prose[q2].el)) maxAdded = Math.max(maxAdded, prose[q2].w as number)
        }
        if (maxAdded >= 15) {
          best = cand
          bestPW = pw
        }
      }
      if (cand === unit) break
      cand = parentOf(cand)
    }
    const root = best || unit
    const kept = lines.filter(function (l) {
      return contains(root, l.el) && !UI_LINE.test(l.text) && !DATE_RE.test(l.text.length < 40 ? l.text : '~')
    })
    return kept
      .map(function (l) {
        return l.text
      })
      .join('\n')
      .slice(0, 8000)
  }

  const posts: unknown[] = []
  let others = 0
  bylines.forEach(function (b) {
    if (!b.mine) {
      others++
      return
    }
    // unit: the nearest post structure that holds prose or a title link, else the largest
    // ancestor (below <body>, up to the main region) that holds no other byline
    let unit: any = null
    let c = postContainer(b.el)
    let firstC = true
    while (c) {
      const n = bylineCount(c)
      // A container whose first byline is someone else's is THEIR post (ours is a reply inside it)
      const cc = c
      const leadsWithOther = bylines.some(function (o) {
        return o !== b && contains(cc, o.el) && precedes(o.el, b.el)
      })
      if (leadsWithOther || (n > 1 && !firstC)) break
      if (n > 1 || readUnit(c, b) || headingIn(c)) {
        unit = c
        break
      }
      c = postContainer(c)
      firstC = false
    }
    if (!unit) {
      let u = parentOf(b.el)
      while (u) {
        const up = parentOf(u)
        if (!up || /^(?:BODY|HTML)$/.test(up.tagName) || bylineCount(up) > 1) break
        if (u.matches && u.matches('main, [role="main"]')) break
        u = up
      }
      unit = u || b.el
    }
    const body = b.listOnly ? '' : readUnit(unit, b)
    const h = headingFor(unit, b.el)
    let title = h ? clean(h.textContent || '').slice(0, 160) : ''
    let thread = ''
    if (h) {
      const hl = linksIn(h).map(httpHref).filter(Boolean)
      thread = hl[0] || ''
    }
    if (!thread) {
      const ls = linksIn(unit).filter(function (a) {
        const t = clean(a.textContent || '')
        return t && !UI_LINE.test(t) && !namesMatch(t, b.name) && httpHref(a)
      })
      if (ls.length) {
        thread = httpHref(ls[0])
        if (!title) title = clean(ls[0].textContent || '').slice(0, 160)
      }
    }
    const dm = (b.rest || '').match(DATE_RE) || clean(unit.textContent || '').slice(0, 600).match(DATE_RE)
    const outer = postContainer(unit)
    const nestedReply =
      (!!outer &&
        bylines.some(function (o) {
          return o !== b && contains(outer, o.el) && precedes(o.el, b.el)
        })) ||
      !!closestComposed(parentOf(unit), function (e) {
        return e.matches && e.matches('article, [role="article"], [role="comment"]')
      })
    posts.push({
      author: b.name,
      title: title,
      dateText: dm ? clean(dm[0]).slice(0, 40) : '',
      isReply: /^(?:replied|responded)$/.test(b.verb) || /^re\s*:/i.test(title) || nestedReply,
      body: body,
      words: wordCount(body),
      threadHref: thread
    })
  })

  // ---- 4. links (for finding the discussion index, topics and threads)
  const links: unknown[] = []
  const seen: Record<string, number> = {}
  for (let lr = 0; lr < roots.length && links.length < 400; lr++) {
    const as = roots[lr].querySelectorAll ? roots[lr].querySelectorAll('a[href]') : []
    for (let li = 0; li < as.length && links.length < 400; li++) {
      const a = as[li]
      const href = httpHref(a)
      if (!href) continue
      const text = clean(a.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '').slice(0, 160)
      if (!text) continue
      const key = href + '|' + text
      if (seen[key]) continue
      seen[key] = 1
      if (isHidden(a)) continue
      const row =
        closestComposed(a, function (e) {
          return e.matches && e.matches('tr, [role="row"]')
        }) ||
        closestComposed(a, function (e) {
          return e.matches && e.matches('li, [role="listitem"], article, [role="article"]')
        })
      const rowText = row ? clean(row.textContent || '').slice(0, 300) : ''
      links.push({
        text: text,
        href: href,
        inChrome: inChrome(a),
        rowText: rowText,
        rowMentionsMe: !!meName && rowText.length > 0 && norm(rowText).indexOf(norm(meName)) >= 0
      })
    }
  }

  return JSON.stringify({
    url: location.href,
    title: document.title || '',
    identity: id ? { name: id.name, source: id.source } : meName ? { name: meName, source: 'known' } : null,
    posts: posts,
    otherBylines: others,
    links: links
  })
}
