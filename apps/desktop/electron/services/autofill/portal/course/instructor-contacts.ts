/**
 * Syllabus & Course-Cache Instructor Email Scraper (`portal/course/instructor-contacts.ts`).
 *
 * Pure Node/TS (0 LLM tokens, <15 ms). Scans each mapped course's already-cached syllabus,
 * overview pages, and course snapshots to harvest every professor and TA email address + name
 * (e.g., `rinafuku@hawaii.edu`, `Prof. ...`) while filtering out campus helpdesk, IT, library,
 * and publisher support addresses.
 *
 * Used by the Universal School Email Scanner (`email-sweep.ts`) to pinpoint professor emails
 * even when the subject line omits the course title ("Quick note for Friday", "Homework update").
 */
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { courseSnapshotKey } from './course-snapshot-store'

export interface InstructorContact {
  email: string
  name?: string
  role: 'instructor' | 'ta' | 'course-contact'
  courseName: string
  sourceTitle?: string
}

export interface CourseContactEntry {
  courseName: string
  emails: string[]
  names: string[]
  codeTokens: string[]
  contacts: InstructorContact[]
}

export interface CourseContactBook {
  courses: CourseContactEntry[]
  /** Lowercased instructor/TA email -> courseName. */
  emailToCourse: Map<string, string>
  /** All known professor/TA emails across mapped courses (lowercased). */
  allEmails: Set<string>
}

const EMAIL_RE = /\b([A-Za-z0-9._%+-]{2,64}@[A-Za-z0-9.-]{2,120}\.[A-Za-z]{2,12})\b/g

/** Non-instructor addresses frequently listed in university syllabus boilerplate. */
const BOILERPLATE_LOCAL_RE =
  /^(?:help|helpdesk|support|it|its|oit|tech|techsupport|service|servicedesk|noreply|no-reply|donotreply|admin|info|contact|office|registrar|admissions|bursar|billing|financialaid|finaid|library|lib|bookstore|accessibility|disability|kokua|dss|ada|titleix|eeo|counseling|health|security|police|safety|parking|housing|dining|careers|writingcenter|tutoring|advising|canvas|d2l|lamaku|blackboard|moodle|webmaster|privacy|legal|copyright|abuse|feedback|marketing|news|events)$/i

const BOILERPLATE_DOMAIN_RE =
  /(?:^|\.)(?:cengage|webassign|pearson|mheducation|mcgraw-hill|turnitin|zoom|google|gmail\.com$|microsoft|apple|adobe|vitalsource|instructure|d2l|blackboard|panopto|kaltura|wiley|macmillan|springer|elsevier|jstor|doi|example|test|localhost)\./i

const INSTRUCTOR_CUE_RE =
  /\b(?:instructor|professor|prof\.?|dr\.?|lecturer|faculty|teacher|coordinator|teaching\s+assistant|grad(?:uate)?\s+assistant|\bta\b|office\s+hours?|e-?mail|contact)\b/i

const BOILERPLATE_CONTEXT_RE =
  /\b(?:help\s*desk|tech(?:nical)?\s+support|it\s+support|accessibility|disability|accommodation|title\s*ix|counseling|mental\s+health|bookstore|financial\s+aid|registrar|writing\s+center|tutoring|emergency|campus\s+security|academic\s+dishonesty|student\s+conduct|ombuds)\b/i

const NAME_LINE_RE =
  /(?:^|\n)\s*(?:instructor|professor|lecturer|faculty|teaching\s+assistant|ta)\s*[:\-–]\s*(?:(?:dr|prof|mr|ms|mrs)\.?\s+)?([A-Z][A-Za-z'’-]{1,24}(?:\s+[A-Z]\.?)?\s+[A-Z][A-Za-z'’-]{1,28})/gi

function isIgnoredEmail(email: string, localContext: string): boolean {
  const low = email.toLowerCase().trim()
  const at = low.indexOf('@')
  if (at <= 0) return true
  const local = low.slice(0, at)
  const domain = low.slice(at + 1)
  if (BOILERPLATE_LOCAL_RE.test(local)) return true
  if (BOILERPLATE_DOMAIN_RE.test(domain)) return true
  if (/\.(?:png|jpe?g|gif|svg|pdf|docx|pptx)$/i.test(low)) return true
  if (BOILERPLATE_CONTEXT_RE.test(localContext) && !INSTRUCTOR_CUE_RE.test(localContext)) return true
  return false
}

/** Extracts normalized course-code tokens like `["econ 320", "econ320", "econ-320"]` from a course title. */
export function extractCourseCodeTokens(courseName: string): string[] {
  const tokens = new Set<string>()
  const raw = String(courseName || '').trim()
  if (!raw) return []
  const matches = raw.matchAll(/\b([A-Za-z]{2,6})[\s\-_/]*(\d{2,4}[A-Za-z]?)\b/g)
  for (const m of matches) {
    const dept = m[1].toLowerCase()
    const num = m[2].toLowerCase()
    tokens.add(`${dept} ${num}`)
    tokens.add(`${dept}-${num}`)
    tokens.add(`${dept}${num}`)
  }
  // Handle cross-listed codes like "ANTH/SUST-335" or "ECON/WGSS-361"
  const cross = raw.matchAll(/\b([A-Za-z]{2,6})\s*\/\s*([A-Za-z]{2,6})[\s\-_]*(\d{2,4}[A-Za-z]?)\b/g)
  for (const m of cross) {
    const d1 = m[1].toLowerCase()
    const d2 = m[2].toLowerCase()
    const num = m[3].toLowerCase()
    tokens.add(`${d1} ${num}`)
    tokens.add(`${d2} ${num}`)
    tokens.add(`${d1}/${d2} ${num}`)
    tokens.add(`${d1}/${d2}-${num}`)
  }
  return [...tokens]
}

/**
 * Extracts professor & TA emails and names from a syllabus or course overview document.
 */
export function extractInstructorContactsFromText(
  text: string,
  courseName: string,
  sourceTitle?: string
): { contacts: InstructorContact[]; names: string[] } {
  const src = String(text || '')
  if (!src.trim()) return { contacts: [], names: [] }

  const seenEmails = new Map<string, { contact: InstructorContact; score: number }>()
  const names = new Set<string>()

  // 1. Harvest explicit "Instructor: Jane Doe" / "TA: John Smith" lines
  for (const m of src.slice(0, 6000).matchAll(NAME_LINE_RE)) {
    const candidate = (m[1] || '').trim()
    if (candidate.length >= 4 && candidate.length <= 48 && !/\b(?:email|office|hours|room|hall|tba|tbd|online|zoom|email)\b/i.test(candidate)) {
      names.add(candidate)
    }
  }

  // 2. Harvest and score email addresses
  const isSyllabusDoc = /\b(?:syllabus|course\s+(?:info|information|overview|outline|policies)|welcome|instructor)\b/i.test(
    `${sourceTitle || ''} ${src.slice(0, 400)}`
  )
  for (const m of src.matchAll(EMAIL_RE)) {
    const email = m[1].toLowerCase().trim()
    const idx = m.index ?? 0
    const ctxStart = Math.max(0, idx - 160)
    const ctxEnd = Math.min(src.length, idx + email.length + 120)
    const ctx = src.slice(ctxStart, ctxEnd)
    if (isIgnoredEmail(email, ctx)) continue

    let score = 0
    if (INSTRUCTOR_CUE_RE.test(ctx)) score += 4
    if (isSyllabusDoc && idx < 2800) score += 3
    if (/\.edu$/i.test(email)) score += 2
    if (BOILERPLATE_CONTEXT_RE.test(ctx)) score -= 4

    // Require either a clear instructor cue or top-of-syllabus placement
    if (score < 3) continue

    const isTa = /\b(?:teaching\s+assistant|grad(?:uate)?\s+assistant|\bta\b)\b/i.test(ctx)
    const role: InstructorContact['role'] = isTa
      ? 'ta'
      : INSTRUCTOR_CUE_RE.test(ctx)
        ? 'instructor'
        : 'course-contact'

    // Try pairing a nearby capitalized name on the same or preceding line
    let pairedName: string | undefined
    const before = src.slice(Math.max(0, idx - 120), idx)
    const nameMatch = before.match(/(?:(?:dr|prof|professor|instructor|ta)\.?\s*[:\-]?\s+)([A-Z][A-Za-z'’-]+(?:\s+[A-Z]\.?)?\s+[A-Z][A-Za-z'’-]+)/i)
    if (nameMatch?.[1]) {
      pairedName = nameMatch[1].trim()
      names.add(pairedName)
    }

    const prev = seenEmails.get(email)
    if (!prev || score > prev.score) {
      seenEmails.set(email, {
        score,
        contact: {
          email,
          name: pairedName,
          role,
          courseName,
          sourceTitle
        }
      })
    }
  }

  const contacts = [...seenEmails.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((v) => v.contact)

  return { contacts, names: [...names].slice(0, 6) }
}

interface PersistedContactsFile {
  version: 1
  updatedAt: number
  courses: CourseContactEntry[]
}

/**
 * Scans all cached course snapshots + `course-context.json` + previously persisted contacts
 * to produce the complete professor/TA contact book for every mapped course.
 */
export function harvestInstructorContactsForCourses(params: {
  userDataDir: string
  courseNames: string[]
}): CourseContactBook {
  const { userDataDir, courseNames } = params
  const byCourse = new Map<string, { contacts: Map<string, InstructorContact>; names: Set<string> }>()

  const ensure = (courseName: string) => {
    let slot = byCourse.get(courseName)
    if (!slot) {
      slot = { contacts: new Map(), names: new Set() }
      byCourse.set(courseName, slot)
    }
    return slot
  }

  const ingest = (courseName: string, text: string, sourceTitle?: string) => {
    const slot = ensure(courseName)
    const { contacts, names } = extractInstructorContactsFromText(text, courseName, sourceTitle)
    for (const c of contacts) {
      if (!slot.contacts.has(c.email)) slot.contacts.set(c.email, c)
    }
    for (const n of names) slot.names.add(n)
  }

  // 1. Seed from previously persisted contacts (if present)
  const cachePath = join(userDataDir, 'instructor-contacts.json')
  try {
    if (existsSync(cachePath)) {
      const saved = JSON.parse(readFileSync(cachePath, 'utf8')) as Partial<PersistedContactsFile>
      if (saved && Array.isArray(saved.courses)) {
        for (const c of saved.courses) {
          if (!c?.courseName) continue
          const slot = ensure(c.courseName)
          for (const ct of c.contacts || []) {
            if (ct?.email) slot.contacts.set(ct.email.toLowerCase(), ct)
          }
          for (const n of c.names || []) if (n) slot.names.add(n)
        }
      }
    }
  } catch {
    /* ignore corrupt cache */
  }

  // 2. Scan cached course snapshots (`course-snapshots/<key>/tree.json` + `items/*.json`)
  const snapshotsRoot = join(userDataDir, 'course-snapshots')
  for (const courseName of courseNames) {
    ensure(courseName)
    const key = courseSnapshotKey(courseName)
    const courseDir = join(snapshotsRoot, key)
    if (!existsSync(courseDir)) continue

    // Read node titles from tree.json (syllabus/overview nodes get scanned first)
    const titleById = new Map<string, string>()
    try {
      const treeFile = join(courseDir, 'tree.json')
      if (existsSync(treeFile)) {
        const tree = JSON.parse(readFileSync(treeFile, 'utf8')) as {
          nodes?: Array<{ id?: string; title?: string; description?: string }>
        }
        for (const n of tree.nodes || []) {
          if (n.id && n.title) titleById.set(n.id, n.title)
          if (n.description) ingest(courseName, n.description, n.title || 'Course module')
        }
      }
    } catch {
      /* ignore */
    }

    const itemsDir = join(courseDir, 'items')
    if (existsSync(itemsDir)) {
      try {
        const files = readdirSync(itemsDir).filter((f) => f.endsWith('.json')).slice(0, 60)
        for (const f of files) {
          try {
            const parsed = JSON.parse(readFileSync(join(itemsDir, f), 'utf8')) as {
              nodeId?: string
              doc?: { text?: string }
            }
            const title = (parsed.nodeId && titleById.get(parsed.nodeId)) || f
            const text = parsed.doc?.text || ''
            if (!text) continue
            // Prioritize full syllabus/overview docs; only inspect the opening 2,500 chars of regular readings
            const isSyllabus = /\b(?:syllabus|overview|welcome|course\s+info|start\s+here|instructor|schedule)\b/i.test(title)
            ingest(courseName, isSyllabus ? text.slice(0, 20_000) : text.slice(0, 2500), title)
          } catch {
            /* skip unreadable item */
          }
        }
      } catch {
        /* ignore */
      }
    }
  }

  // 3. Scan `course-context.json` snippets (captures syllabi read via fallback navigation)
  try {
    const ctxPath = join(userDataDir, 'course-context.json')
    if (existsSync(ctxPath)) {
      const parsed = JSON.parse(readFileSync(ctxPath, 'utf8')) as {
        courses?: Record<
          string,
          {
            courseName?: string
            snippets?: Array<{ title?: string; excerpt?: string }>
          }
        >
      }
      if (parsed?.courses && typeof parsed.courses === 'object') {
        for (const entry of Object.values(parsed.courses)) {
          const matchedName =
            courseNames.find((cn) => courseSnapshotKey(cn) === courseSnapshotKey(entry.courseName || '')) ||
            entry.courseName
          if (!matchedName) continue
          for (const sn of entry.snippets || []) {
            if (sn?.excerpt) ingest(matchedName, sn.excerpt, sn.title)
          }
        }
      }
    }
  } catch {
    /* ignore */
  }

  // 4. Build normalized contact book and persist atomically
  const entries: CourseContactEntry[] = []
  const emailToCourse = new Map<string, string>()
  const allEmails = new Set<string>()

  for (const courseName of courseNames) {
    const slot = ensure(courseName)
    const contacts = [...slot.contacts.values()]
    const emails = contacts.map((c) => c.email)
    for (const e of emails) {
      allEmails.add(e)
      if (!emailToCourse.has(e)) emailToCourse.set(e, courseName)
    }
    entries.push({
      courseName,
      emails,
      names: [...slot.names],
      codeTokens: extractCourseCodeTokens(courseName),
      contacts
    })
  }

  try {
    const tmp = `${cachePath}.tmp`
    const payload: PersistedContactsFile = { version: 1, updatedAt: Date.now(), courses: entries }
    writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
    renameSync(tmp, cachePath)
  } catch {
    /* non-fatal */
  }

  return { courses: entries, emailToCourse, allEmails }
}

