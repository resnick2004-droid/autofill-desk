/**
 * What the course assigns to this one student.
 *
 * Universal pattern ("per-student split"): an instructor divides the class and writes who gets what
 * — "Group 3: Ana, Ben, Cy", "Reading A – assigned to: Ana B., Ben C." — and often writes each
 * student's question beside their name on a shared board ("Ana: Discuss …"). A person reads their
 * own name and knows which board, reading and question are theirs. This module does the same from
 * plain text: who the student is (the name the portal shows beside its sign-out control), which list
 * names them, which sources carry that list's label, and which lines address them by name.
 *
 * Pure: no browser, no file system, no model call. Nothing here knows a site's markup, and no rule
 * names a site, a label or a course. Never throws. Names are never logged by this module.
 */

export interface StudentIdentity {
  first: string
  last: string
}

/** Marks put after a source's title in the package; the eval's context scorer looks for them. */
export const OWN_SHARE_MARK = '(assigned to this student)'
export const OTHERS_SHARE_MARK = '(assigned to other students)'
/** Title of the note the package opens with when a split was resolved. */
export const STUDENT_SHARE_NOTE_TITLE = 'What the course assigns to this student'

export interface PeopleList {
  /** What the instructor wrote in front of the names ("GROUP 3", a reading's title). */
  label: string
  items: string[]
}

export interface ShareSource {
  title: string
  /** The text of the link that led to the source, when it came from a link. */
  linkText?: string
  text: string
  /** A page of posts or questions shared by the class (a board), as opposed to a document. */
  isBoard?: boolean
  /** Host of the page, to tell boards of one family from other outside pages. */
  host?: string
}

export interface StudentShare {
  /** Labels of the lists that name the student. */
  listLabels: string[]
  /** Per source, same order as given: the student's, other students', or not part of a split. */
  flags: Array<'own' | 'others' | undefined>
  /** Lines written to the student by name, with the source they are on. */
  addressed: Array<{ sourceIndex: number; line: string }>
  /** Plain text for the top of the package. */
  note: string
}

const MAX_LINE_CHARS = 2400
const MAX_ADDRESSED_CHARS = 1200
const MIN_LIST_ITEMS = 3
const SIGN_OUT_RE = /^(?:log\s?out|sign\s?out|sign\s?off|log\s?off)$/i
const NAME_TOKEN = "\\p{Lu}[\\p{L}'’\\-]*\\.{0,2}"
const PERSON_ITEM_RE = new RegExp(`^${NAME_TOKEN}(?:\\s+${NAME_TOKEN}){0,3}$`, 'u')
const FULL_NAME_LINE_RE = new RegExp(`^\\p{Lu}[\\p{L}'’\\-]+(?:\\s+${NAME_TOKEN}){1,3}$`, 'u')
const LIST_INTRO_RE = /^(?:assigned\s+to|members?|students?|names?|team\s+members?)\s*[:\-–—]\s*/i
const LABEL_TAIL_RE = /[\s\-–—:,;]*(?:(?:is\s+)?assigned\s+to|members?|students?)?[\s\-–—:,;]*$/i

function lines(text: string): string[] {
  return (text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function fold(s: string): string {
  return (s || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
}

/**
 * Names the page shows beside its sign-out control: an account menu lists the signed-in person's
 * name near "Log out" on every portal. Several lines there can look like a name ("Account
 * Settings"); all are returned and the caller keeps the one the course's lists actually use.
 */
export function identityCandidatesFromPage(pageText: string): StudentIdentity[] {
  const out: StudentIdentity[] = []
  try {
    const ls = lines(pageText)
    const seen = new Set<string>()
    for (let i = 0; i < ls.length; i++) {
      if (!SIGN_OUT_RE.test(ls[i])) continue
      for (let j = Math.max(0, i - 16); j <= Math.min(ls.length - 1, i + 3); j++) {
        const l = ls[j]
        if (j === i || l.length > 48 || !FULL_NAME_LINE_RE.test(l)) continue
        const tokens = l.split(' ')
        const first = tokens[0]
        const last = tokens[tokens.length - 1].replace(/\.+$/, '')
        if (first.length < 2 || last.length < 2) continue
        const k = fold(`${first} ${last}`)
        if (seen.has(k)) continue
        seen.add(k)
        out.push({ first, last })
      }
    }
  } catch {
    /* no identity */
  }
  return out
}

/**
 * Names in the text of an account menu (the small container around a page's sign-out control, read
 * with its hidden parts): every line that reads as a person's name. As above, the caller keeps the
 * one the course's lists actually use.
 */
export function identityCandidatesFromMenu(menuText: string): StudentIdentity[] {
  const out: StudentIdentity[] = []
  try {
    const seen = new Set<string>()
    for (const l of lines(menuText)) {
      if (l.length > 48 || SIGN_OUT_RE.test(l) || !FULL_NAME_LINE_RE.test(l)) continue
      const tokens = l.split(' ')
      const first = tokens[0]
      const last = tokens[tokens.length - 1].replace(/\.+$/, '')
      if (first.length < 2 || last.length < 2) continue
      const k = fold(`${first} ${last}`)
      if (seen.has(k)) continue
      seen.add(k)
      out.push({ first, last })
    }
  } catch {
    /* no identity */
  }
  return out
}

function splitItems(s: string): string[] {
  return s
    .replace(LIST_INTRO_RE, '')
    .split(/[,;]|\s+(?:and|&)\s+/)
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function isPersonItem(item: string): boolean {
  return item.length <= 40 && PERSON_ITEM_RE.test(item)
}

function isPeopleList(items: string[]): boolean {
  if (items.length < MIN_LIST_ITEMS) return false
  const people = items.filter(isPersonItem).length
  return people >= MIN_LIST_ITEMS && people / items.length >= 0.8
}

function cleanLabel(s: string): string {
  return s
    .replace(LABEL_TAIL_RE, '')
    .replace(/^[\s\-–—•*·]+/, '')
    .trim()
}

/**
 * Lines that are a label followed by a list of people. The label is what stands before the first
 * colon or dash after which the rest of the line reads as names; a list on a line of its own takes
 * the line above as its label.
 */
export function findPeopleLists(text: string): PeopleList[] {
  const out: PeopleList[] = []
  try {
    const ls = lines(text)
    const seen = new Set<string>()
    for (let i = 0; i < ls.length; i++) {
      const line = ls[i]
      if (line.length > MAX_LINE_CHARS || !/[,;]/.test(line)) continue
      let found: PeopleList | null = null
      const sepRe = /\s*:\s*|\s+[-–—]\s+/g
      let m: RegExpExecArray | null
      while ((m = sepRe.exec(line))) {
        if (m.index === 0) continue
        const items = splitItems(line.slice(m.index + m[0].length))
        if (!isPeopleList(items)) continue
        const label = cleanLabel(line.slice(0, m.index))
        if (label && label.length <= 200) found = { label, items }
        break
      }
      if (!found) {
        const items = splitItems(line)
        const above = i > 0 ? cleanLabel(ls[i - 1]) : ''
        if (isPeopleList(items) && above && above.length <= 160 && !isPeopleList(splitItems(above))) found = { label: above, items }
      }
      if (!found) continue
      const k = fold(`${found.label}\u0000${found.items.join(',')}`)
      if (seen.has(k)) continue
      seen.add(k)
      out.push(found)
    }
  } catch {
    /* no lists */
  }
  return out
}

/** How surely a list item is this student: 3 full name, 2 first name + last initial, 1 first name alone. */
export function itemStrength(item: string, id: StudentIdentity): 0 | 1 | 2 | 3 {
  const tokens = fold(item)
    .replace(/\./g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  const first = fold(id.first)
  const last = fold(id.last)
  if (tokens.length === 0 || !first) return 0
  if (tokens[0] === first) {
    if (tokens.length === 1) return 1
    const rest = tokens[tokens.length - 1]
    if (rest === last) return 3
    if (rest.length === 1 && last.startsWith(rest)) return 2
    return 0
  }
  // "Last First" / "Last, F"
  if (tokens[0] === last && tokens.length >= 2) {
    const rest = tokens[tokens.length - 1]
    if (rest === first) return 3
    if (rest.length === 1 && first.startsWith(rest)) return 2
  }
  return 0
}

/** Indexes of the lists that name the student, or [] when none does or the naming is ambiguous. */
export function listsNaming(lists: PeopleList[], id: StudentIdentity): number[] {
  const strengths = lists.map((l) => l.items.reduce<number>((best, it) => Math.max(best, itemStrength(it, id)), 0))
  const top = Math.max(0, ...strengths)
  if (top === 0) return []
  const hit = strengths.map((s, i) => (s === top ? i : -1)).filter((i) => i >= 0)
  // A first name alone in two different lists is two students with that first name
  if (top === 1 && hit.length > 1) return []
  return hit
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Lines of a page written to the student by name: "Ana: Discuss …", "Ana B. – Explain …". */
export function addressedLines(text: string, id: StudentIdentity): string[] {
  const out: string[] = []
  try {
    const first = escapeRe(id.first)
    const last = escapeRe(id.last)
    const initial = escapeRe(id.last.slice(0, 1))
    const re = new RegExp(`^${first}(?:\\s+(?:${last}|${initial}\\.?))?\\s*(?::|\\s[-–—])\\s*(\\S.{19,})$`, 'iu')
    const seen = new Set<string>()
    for (const l of lines(text)) {
      if (l.length > MAX_ADDRESSED_CHARS || !re.test(l)) continue
      const k = fold(l)
      if (seen.has(k)) continue
      seen.add(k)
      out.push(l)
    }
  } catch {
    /* none */
  }
  return out
}

const LABEL_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'your', 'you', 'are', 'was', 'were', 'not', 'but', 'its', 'their',
  'into', 'about', 'assigned', 'reading', 'readings', 'module', 'week', 'unit', 'chapter', 'discussion', 'board', 'video'
])
const NUMBERED_KEY_RE = /\b(group|team|section|squad|cohort|pod|table|option|topic|track|panel|reading|article|question|prompt|case)\s*#?\s*(\d{1,3}|[a-h])\b/i

function words(s: string): string[] {
  return fold(s)
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 3 && !LABEL_STOPWORDS.has(w))
}

/**
 * How well a list's label fits a source's title, 0…1. A numbered label ("Group 3") fits only the
 * same word and number; any other label fits by the share of its own words the title holds.
 */
export function labelFit(label: string, title: string): number {
  const key = NUMBERED_KEY_RE.exec(label)
  if (key) {
    const re = new RegExp(`\\b${escapeRe(key[1])}\\s*#?\\s*${escapeRe(key[2])}\\b`, 'i')
    return re.test(title) ? 1 : 0
  }
  const lw = [...new Set(words(label))]
  if (lw.length < 2) return 0
  const tw = new Set(words(title))
  const shared = lw.filter((w) => tw.has(w)).length
  return shared >= 2 ? shared / lw.length : 0
}

const MIN_LABEL_FIT = 0.6

/** The split as the instructions state it: the lists, and which of them name the student. */
export interface ListShare {
  identity: StudentIdentity
  lists: PeopleList[]
  /** Indexes into `lists`. */
  mine: number[]
  /** How surely the student is named: 3 full name, 2 first name + last initial, 1 first name alone. */
  strength: 1 | 2 | 3
}

/**
 * The lists of who gets what in the instructions and the ones naming the student; null when there
 * is no split or the student is in none (or in all) of the lists. Needs no source to have been read.
 */
export function resolveListShare(identities: StudentIdentity[], instructions: string): ListShare | null {
  try {
    const lists = findPeopleLists(instructions)
    if (lists.length < 2) return null
    let best: ListShare | null = null
    for (const identity of identities) {
      if (!identity.first || !identity.last) continue
      const mine = listsNaming(lists, identity)
      if (mine.length === 0 || mine.length === lists.length) continue
      const strength = Math.max(...mine.map((i) => Math.max(...lists[i].items.map((it) => itemStrength(it, identity))))) as 1 | 2 | 3
      if (!best || strength > best.strength) best = { identity, lists, mine, strength }
    }
    return best
  } catch {
    return null
  }
}

/**
 * Whose part a link or a source title belongs to: the student's, other students', or (undefined) no
 * part of the split. A link whose own text is one of the lists ("GROUP 3: Ana, Ben, …") is that
 * list's; otherwise the label that fits the text best decides, when one clearly does.
 */
export function shareOfText(text: string, ls: ListShare): 'own' | 'others' | undefined {
  try {
    const mine = new Set(ls.mine)
    for (const own of findPeopleLists(text)) {
      const i = ls.lists.findIndex((l) => fold(l.label) === fold(own.label))
      if (i >= 0) return mine.has(i) ? 'own' : 'others'
    }
    let top = 0
    let topIdx = -1
    let tie = false
    ls.lists.forEach((l, li) => {
      const fit = labelFit(l.label, text)
      if (fit > top) {
        top = fit
        topIdx = li
        tie = false
      } else if (fit === top && fit > 0 && mine.has(li) !== mine.has(topIdx)) {
        tie = true
      }
    })
    if (top >= MIN_LABEL_FIT && !tie) return mine.has(topIdx) ? 'own' : 'others'
  } catch {
    /* undecided */
  }
  return undefined
}

/**
 * Works out the student's share of a split. Returns null when the course splits nothing, or when it
 * cannot be told which part is the student's (the caller then changes nothing).
 */
export function resolveStudentShare(p: { identities: StudentIdentity[]; instructions: string; sources: ShareSource[] }): StudentShare | null {
  try {
    const lists = findPeopleLists(p.instructions)
    let best: { id: StudentIdentity; mine: number[]; addressed: Array<{ sourceIndex: number; line: string }>; score: number } | null = null
    for (const id of p.identities) {
      if (!id.first || !id.last) continue
      const mine = lists.length >= 2 ? listsNaming(lists, id) : []
      const addressed: Array<{ sourceIndex: number; line: string }> = []
      p.sources.forEach((s, i) => {
        if (!s.isBoard) return
        for (const line of addressedLines(s.text, id)) addressed.push({ sourceIndex: i, line })
      })
      const score = mine.length * 10 + addressed.length
      if (score > 0 && (!best || score > best.score)) best = { id, mine, addressed, score }
    }
    if (!best) return null

    const mineSet = new Set(best.mine)
    const flags: StudentShare['flags'] = p.sources.map(() => undefined)
    if (mineSet.size > 0 && mineSet.size < lists.length) {
      p.sources.forEach((s, i) => {
        const name = `${s.title} ${s.linkText || ''}`
        let top = 0
        let topIdx = -1
        let tie = false
        lists.forEach((l, li) => {
          const fit = labelFit(l.label, name)
          if (fit > top) {
            top = fit
            topIdx = li
            tie = false
          } else if (fit === top && fit > 0 && mineSet.has(li) !== mineSet.has(topIdx)) {
            tie = true
          }
        })
        if (top >= MIN_LABEL_FIT && !tie) flags[i] = mineSet.has(topIdx) ? 'own' : 'others'
      })
    }
    // Boards of one family (same host): those holding a line addressed to the student are theirs
    const addressedOn = new Set(best.addressed.map((a) => a.sourceIndex))
    if (addressedOn.size > 0) {
      const hosts = new Set([...addressedOn].map((i) => p.sources[i].host || ''))
      p.sources.forEach((s, i) => {
        if (!s.isBoard) return
        if (addressedOn.has(i)) {
          if (flags[i] !== 'others') flags[i] = 'own'
        } else if (flags[i] === undefined && s.host && hosts.has(s.host)) {
          flags[i] = 'others'
        }
      })
    }
    const addressed = best.addressed.filter((a) => flags[a.sourceIndex] === 'own')
    if (!flags.some(Boolean) && addressed.length === 0) return null

    const listLabels = best.mine.map((i) => lists[i].label)
    const noteLines: string[] = []
    if (listLabels.length > 0) {
      noteLines.push(`The instructions split the class into ${lists.length} lists. This student is listed under: ${listLabels.map((l) => `“${l}”`).join(', ')}.`)
    }
    const ownTitles = p.sources.filter((_, i) => flags[i] === 'own').map((s) => s.title)
    if (ownTitles.length > 0) noteLines.push(`Sources that belong to this student's part: ${ownTitles.map((t) => `“${t}”`).join('; ')}.`)
    for (const a of addressed) noteLines.push(`Written to this student by name on “${p.sources[a.sourceIndex].title}”: ${a.line}`)
    if (flags.some((f) => f === 'others')) {
      noteLines.push(`Sources marked ${OTHERS_SHARE_MARK} belong to other students' parts: the student's own work is not about them.`)
    }
    return { listLabels, flags, addressed, note: noteLines.join('\n') }
  } catch {
    return null
  }
}
