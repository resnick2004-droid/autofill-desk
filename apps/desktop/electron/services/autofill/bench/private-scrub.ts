/**
 * Dev bench (bench/past-course-read.ts): takes the student's own name, classmates' names and the
 * student's own grades out of what a read of a real course saves, before anything is written. The
 * words come from the portal's own record of the student (connectors/d2l-student.ts) and are held in
 * memory only; nothing here prints or saves them.
 *
 *  - Names become fixed stand-ins: the student is "Student One", classmate k "Peer Classmate<k>"
 *    (first name "Peer", last name "Classmate<k>"), so a page keeps its shape. A sign-in name,
 *    student number or email becomes "student1" / "classmate<k>".
 *  - A first or last name alone (each word of it, and of the name the person goes by) is replaced
 *    only as a whole word written as the record writes it or in capitals (a classmate named Will
 *    leaves "will" alone); a longer name, sign-in name or email in any case.
 *  - A written list of names (a group roster) that holds a known name has every name in it
 *    replaced: a student who has left the course is no longer on the class list.
 *  - The student's initials are replaced where an element holds nothing else ("SO").
 *  - A grade is replaced where it is written as points scored over points possible ("8.5 / 10"
 *    keeps "/ 10", and so does a page that draws each part in its own element) or as the grade the
 *    portal shows when that holds a digit ("85 %"). A grade shown as letters only is not searched
 *    for: a single letter is everywhere in a page.
 *  - In a JSON answer, a key that holds a grade or remarks on the student's work is kept with null.
 *  - Only a body whose type is text, JSON, XML or JavaScript and whose bytes are UTF-8 is rewritten.
 *    Anything else (a PDF, a Word file or a slide deck, whose type names XML though it is a ZIP
 *    archive) comes back null and is the caller's to check: rewriting it as text destroys it.
 */

export interface PrivatePerson {
  first: string
  last: string
  /** Sign-in name, student number, email, a display name that is not "first last". */
  others: string[]
}

export interface PrivateWords {
  self: PrivatePerson
  classmates: PrivatePerson[]
  grades: Array<{ points?: number; outOf?: number; shown?: string }>
}

export interface ScrubCounts {
  self: number
  classmates: number
  grades: number
  /** JSON values emptied because their key holds a grade or remarks. */
  gradeKeys: number
}

export interface Scrubber {
  text(s: string): string
  json(v: unknown): unknown
  /** A saved body: JSON and text scrubbed; null for a body that is neither, untouched (the caller checks it). */
  body(bytes: Buffer, mime: string): Buffer | null
  /** How many private words are still in `s` (0 after `text`). */
  residue(s: string): number
  readonly counts: ScrubCounts
}

interface Rule {
  re: RegExp
  to: string | ((m: string, ...groups: string[]) => string)
  who: 'self' | 'classmates' | 'grades'
}

// a percent escape ends in a letter or digit: "Ana%20Lee" in an address has "Lee" as a word
const NOT_WORD_BEFORE = '(?<!(?<!%[0-9A-Fa-f])[\\p{L}\\p{N}_])'
const NOT_WORD_AFTER = '(?![\\p{L}\\p{N}_])'
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Shorter words are not searched for: an initial or a two-letter name would match everywhere. */
const MIN_WORD = 3

function wordRe(word: string, anyCase: boolean): RegExp {
  // a run of spaces in a longer name matches any run of white space (a page may break the line)
  const body = word.trim().split(/\s+/).map(escape).join('\\s+')
  return new RegExp(`${NOT_WORD_BEFORE}${body}${NOT_WORD_AFTER}`, anyCase ? 'giu' : 'gu')
}

function personRules(p: PrivatePerson, first: string, last: string, other: string, who: Rule['who']): Rule[] {
  const rules: Rule[] = []
  const full = [p.first, p.last].filter(Boolean).join(' ')
  const longer = [...p.others, full, [p.last, p.first].filter(Boolean).join(', ')].filter((w) => w.trim().length >= MIN_WORD && /\s|[@\d]/.test(w.trim()))
  for (const w of longer) rules.push({ re: wordRe(w, true), to: /\s|,/.test(w.trim()) && !/[@\d]/.test(w) ? `${first} ${last}` : other, who })
  for (const w of p.others.filter((x) => x.trim().length >= MIN_WORD && !/\s|[@\d]/.test(x.trim()))) rules.push({ re: wordRe(w, true), to: other, who })
  // each word of a name alone: a two-word first name, and the name the person goes by (a display
  // name that is not "first last" names them as they wrote it)
  const words = (s: string): string[] => s.trim().split(/\s+/).filter(Boolean)
  const lastWords = new Set(words(p.last))
  const displayWords = p.others.filter((x) => /\s/.test(x.trim()) && !/[@\d,]/.test(x)).flatMap(words).filter((w) => !lastWords.has(w))
  const single = new Map<string, string>()
  for (const w of [...words(p.first), ...displayWords]) single.set(w, first)
  for (const w of lastWords) single.set(w, last)
  for (const [w, to] of single) {
    if (w.length < MIN_WORD) continue
    rules.push({ re: wordRe(w, false), to, who })
    if (w !== w.toUpperCase()) rules.push({ re: wordRe(w.toUpperCase(), false), to: to.toUpperCase(), who })
  }
  return rules
}

// A list of names written out (a group roster: "Group 2: Ana K., Ben, Peer L., ..."): once one of
// its names is a known person's, the others are people too, known or not (a student who left the
// course, a nickname). Items are split at commas, semicolons, colons and line ends (LIST_SEPARATOR);
// a list runs on across the first three only.
const NAME_TOKEN = '(?:\\p{Lu}[\\p{L}\'’\\-]*\\p{Ll}[\\p{L}\'’\\-]*\\.?|\\p{Lu}\\.?)'
const NAME_ITEM = new RegExp(`^${NAME_TOKEN}(?:\\s+${NAME_TOKEN}){0,2}$`, 'u')
const INITIAL = /^\p{Lu}\.?$/u
/** What separates the items of a written list: a comma, semicolon, colon or line end, with any white space, non-breaking space or markup tags around it. */
const LIST_SEPARATOR = /((?:\s|&#160;|&nbsp;|<[^>]*>)*[,;:\n](?:\s|&#160;|&nbsp;|<[^>]*>)*)/
/** Least items in a list taken as a roster. */
const MIN_ROSTER = 3

/**
 * The student's initials where a page draws them alone in an element (a profile picture without a
 * photo: "<div>MK</div>" beside the name). Two capitals are too common to replace anywhere else.
 */
function initialsRules(p: PrivatePerson, to: string): Rule[] {
  const initials = `${p.first.trim().charAt(0)}${p.last.trim().charAt(0)}`.toUpperCase()
  if (!/^\p{Lu}{2}$/u.test(initials)) return []
  return [{ re: new RegExp(`(?<=>|-->)(\\s*)${initials}(\\s*)(?=<)`, 'gu'), to: (_m, before, after) => `${before}${to}${after}`, who: 'self' }]
}

function numberForms(n: number): string[] {
  return [...new Set([String(n), n.toFixed(1), n.toFixed(2)])]
}

/**
 * What may stand between the points scored, the slash and the points possible: white space,
 * non-breaking spaces and markup tags. A D2L assignment list draws a score as
 * `<label>96</label><label> / </label><label>100</label>`.
 */
const GRADE_GAP = '(?:\\s|&#160;|&nbsp;|<[^>]*>)*'

function gradeRules(grades: PrivateWords['grades']): Rule[] {
  const rules: Rule[] = []
  for (const g of grades) {
    if (g.points !== undefined && g.outOf !== undefined && g.outOf > 0) {
      const p = numberForms(g.points).map(escape).join('|')
      const o = numberForms(g.outOf).map(escape).join('|')
      rules.push({ re: new RegExp(`(?<![\\d.])(?:${p})(${GRADE_GAP}/${GRADE_GAP}(?:${o}))(?![\\d])`, 'g'), to: (_m, rest) => `–${rest}`, who: 'grades' })
    }
    const shown = (g.shown || '').trim()
    if (shown.length >= MIN_WORD && /\d/.test(shown) && !/^\d+(?:\.\d+)?$/.test(shown)) {
      // "85 %" is also written "85%": any white space between its parts, or none
      const body = shown.split(/\s+/).map(escape).join('\\s*')
      rules.push({ re: new RegExp(`(?<![\\d.])${body}(?![\\d])`, 'gu'), to: '–', who: 'grades' })
    }
  }
  return rules
}

/**
 * How a body of this type is read as text: JSON, markup (HTML, XML and the `+xml` types), other
 * text, or null when it is not text. The type is matched by its parts, not by the letters in it:
 * an Office file's type ("application/vnd.openxmlformats-officedocument.presentationml.presentation")
 * names XML, but the file is a ZIP archive.
 */
function textType(mime: string): 'json' | 'markup' | 'text' | null {
  const [type = '', subtype = ''] = mime.split(';')[0].trim().toLowerCase().split('/')
  const suffix = subtype.slice(subtype.lastIndexOf('+') + 1)
  if (suffix === 'json') return 'json'
  if (suffix === 'xml' || subtype === 'html') return 'markup'
  if (type === 'text' || ['javascript', 'x-javascript', 'ecmascript', 'csv'].includes(subtype)) return 'text'
  return null
}

// ignoreBOM: a byte order mark is kept, so a text body with nothing to replace is saved as it came
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** The body as text, or null when its bytes are not UTF-8 (a binary file whatever its type says). */
function utf8(bytes: Buffer): string | null {
  try {
    return UTF8.decode(bytes)
  } catch {
    return null
  }
}

/** `gradeKeys`: keys of the portal's JSON answers that hold a grade or remarks (e.g. D2L_GRADE_KEYS). */
export function createScrubber(words: PrivateWords, gradeKeys: ReadonlySet<string>): Scrubber {
  const rules: Rule[] = [
    ...personRules(words.self, 'Student', 'One', 'student1', 'self'),
    ...words.classmates.flatMap((p, i) => personRules(p, 'Peer', `Classmate${i + 1}`, `classmate${i + 1}`, 'classmates')),
    ...gradeRules(words.grades),
    ...initialsRules(words.self, 'SO')
  ]
  // longer words first: a full name is replaced whole before its first name alone
  rules.sort((a, b) => b.re.source.length - a.re.source.length)
  const standIns = new Set(['Student', 'One', 'STUDENT', 'ONE', 'Peer', 'PEER', ...words.classmates.flatMap((_, i) => [`Classmate${i + 1}`, `CLASSMATE${i + 1}`])])
  const counts: ScrubCounts = { self: 0, classmates: 0, grades: 0, gradeKeys: 0 }

  const itemWords = (item: string): string[] => item.trim().split(/\s+/).filter(Boolean)
  const allInitials = (item: string): boolean => itemWords(item).length > 0 && itemWords(item).every((w) => INITIAL.test(w))
  const standInItem = (item: string): boolean => itemWords(item).length > 0 && itemWords(item).every((w) => standIns.has(w.replace(/\.$/, '')) || INITIAL.test(w))
  // "Student" alone is also a common word: a roster is known by a stand-in that names someone
  const knownPerson = (item: string): boolean => standInItem(item) && !/^(?:Student|STUDENT|One|ONE)\.?$/.test(item.trim())
  const roster = (s: string): string => {
    // even indexes are items, odd ones what separates them; an item's own leading and trailing
    // markup is kept as it is
    const parts = s.split(LIST_SEPARATOR)
    const split = (item: string): [string, string, string] => {
      const m = item.match(/^((?:\s|&#160;|&nbsp;|<[^>]*>)*)([\s\S]*?)((?:\s|&#160;|&nbsp;|<[^>]*>)*)$/)
      return m ? [m[1], m[2], m[3]] : ['', item, '']
    }
    const core = (i: number): string => split(parts[i])[1]
    // punctuation inside a tag or an entity is not the list's own: a menu's links carry
    // onclick="f(&quot;a&quot;,0)" and are separated by line ends only
    const listGoesOn = (sep: string): boolean => /[,;:]/.test(sep.replace(/<[^>]*>/g, '').replace(/&#?\w+;/g, ''))
    const isName = (i: number): boolean => !allInitials(core(i)) && (NAME_ITEM.test(core(i)) || standInItem(core(i)))
    const inRun = (i: number): boolean => isName(i) || allInitials(core(i))
    let i = 0
    while (i < parts.length) {
      let j = i
      // a list goes on past a comma, semicolon or colon; a line end without one ends it ("…, Ana Y.\nDue Friday")
      while (j < parts.length && inRun(j) && (j === i || listGoesOn(parts[j - 1]))) j += 2
      const items = Array.from({ length: (j - i) / 2 }, (_, k) => i + 2 * k)
      if (items.filter(isName).length >= MIN_ROSTER && items.some((k) => knownPerson(core(k)))) {
        for (const k of items) {
          if (!isName(k) || standInItem(core(k))) continue
          const [lead, name, trail] = split(parts[k])
          const dot = (w: string): string => (w.endsWith('.') ? '.' : '')
          parts[k] = `${lead}${itemWords(name).map((w, n) => (n > 0 && INITIAL.test(w) ? w : `${n === 0 ? 'Peer' : 'Classmate'}${dot(w)}`)).join(' ')}${trail}`
          counts.classmates += 1
        }
      }
      i = j === i ? i + 2 : j
    }
    return parts.join('')
  }
  const text = (s: string): string => {
    let out = s
    for (const r of rules) {
      out = out.replace(r.re, (...args: unknown[]) => {
        counts[r.who] += 1
        return typeof r.to === 'string' ? r.to : r.to(String(args[0]), ...(args.slice(1).filter((a): a is string => typeof a === 'string')))
      })
    }
    return out === s ? out : roster(out)
  }

  const json = (v: unknown): unknown => {
    if (typeof v === 'string') return text(v)
    if (Array.isArray(v)) return v.map(json)
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (gradeKeys.has(k) && x !== null) {
          counts.gradeKeys += 1
          o[k] = null
        } else {
          o[k] = json(x)
        }
      }
      return o
    }
    return v
  }

  const body = (bytes: Buffer, mime: string): Buffer | null => {
    const raw = utf8(bytes)
    if (raw === null) return null
    const type = textType(mime)
    const trimmed = raw.replace(/^﻿/, '').replace(/^\s*while\s*\(\s*1\s*\)\s*;/, '').trim()
    if (type === 'json' || ((trimmed[0] === '{' || trimmed[0] === '[') && type !== 'markup')) {
      try {
        return Buffer.from(JSON.stringify(json(JSON.parse(trimmed))), 'utf8')
      } catch {
        // not JSON after all: scrubbed as text below when it is text
      }
    }
    if (type) return Buffer.from(text(raw), 'utf8')
    return null
  }

  const residue = (s: string): number => rules.reduce((n, r) => n + (s.match(new RegExp(r.re.source, r.re.flags)) || []).length, 0)

  return { text, json, body, residue, counts }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The words of the courses read in this run of the app, by course name (memory only)
// ─────────────────────────────────────────────────────────────────────────────────────────────

const byCourse = new Map<string, Scrubber>()

export function setCourseScrubber(course: string, scrubber: Scrubber): void {
  byCourse.set(course, scrubber)
}

/** The scrubber a past-course read left for this course in this run of the app, if any. */
export function courseScrubber(course: string): Scrubber | undefined {
  return byCourse.get(course)
}
