import { Type, type Schema } from '@google/genai'
import { parseSolverJsonWithRepair } from '../../calc-engine'
import { detectProviderFromKey, generateStructuredJson } from '../../llm-router'
import {
  isMockSolverEnabled,
  mockAnalyzeCourseWorkspace,
  mockDecideExternalLaunchStep,
  mockDetectExternalToolFromSyllabus,
  mockExtractCourses
} from '../../mock-solver'
import type { CourseWorkLocation } from '@copilot/shared'
import {
  computeRateLimitWaitMs,
  transientRetryDelayMs,
  MAX_TRANSIENT_RETRIES,
  isRateLimitError,
  isTransientOverload,
  MAX_RATE_LIMIT_WAITS,
  waitWithCountdown
} from '../../rate-limit'
import type { PortalScoutSnapshot, UniversalActionMap } from '../types'

export interface DiscoveredCourseLink {
  name: string
  courseUrl: string
  elementId?: string
  termLabel?: string
  termStatus: 'active' | 'past' | 'future'
}

export interface CourseInventoryResult {
  courses: DiscoveredCourseLink[]
  coursesMenuUrl?: string
  coursesMenuElementId?: string
}

const COURSE_INVENTORY_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    courses: {
      type: Type.ARRAY,
      description: 'ALL courses visible on this page, tagged by whether they are currently active this semester, past, or future.',
      items: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description: 'Clean short course code/name (e.g. "ECON-321-351", "ANTH/SUST-335")'
          },
          courseUrl: {
            type: Type.STRING,
            description: 'Exact href from <interactive_elements> or <portal_links>, or empty string if clickable JS card'
          },
          elementId: {
            type: Type.STRING,
            description: 'Exact [E#] ID from <interactive_elements> to open this course (especially if courseUrl is empty)'
          },
          termLabel: {
            type: Type.STRING,
            description: 'Semester/term shown on the card if visible (e.g. "Fall 2026", "Spring 2026", "Spring 2027", "Closed"), or empty string'
          },
          termStatus: {
            type: Type.STRING,
            enum: ['active', 'past', 'future'],
            description: 'Compare the term/dates on the course card against Today’s Date: "active" = current semester right now, "past" = previous/ended/closed semester, "future" = upcoming semester that has not started yet.'
          }
        },
        required: ['name', 'courseUrl', 'termStatus']
      }
    },
    coursesMenuUrl: {
      type: Type.STRING,
      description: 'If there is a "Courses", "All Courses", or "My Courses" navigation link showing the full class list, its exact href; else empty string.'
    },
    coursesMenuElementId: {
      type: Type.STRING,
      description: 'If opening the "Courses" / "All Courses" drawer/menu requires clicking an element from <interactive_elements>, its exact ID like "E5"; else empty string.'
    }
  },
  required: ['courses']
}

function getCurrentAcademicTermHint(now = new Date()): string {
  const year = now.getFullYear()
  const month = now.getMonth() + 1 // 1..12
  if (month >= 1 && month <= 5) return `Spring ${year}`
  if (month >= 6 && month <= 7) return `Summer ${year}`
  return `Fall ${year}`
}

function parseJsonObject<T>(raw: string): T | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed
  try {
    const direct = JSON.parse(candidate)
    if (direct && typeof direct === 'object') return direct as T
  } catch {
    // Fall through to brace extraction / repair
  }
  const firstBrace = candidate.indexOf('{')
  const lastBrace = candidate.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const sliced = JSON.parse(candidate.slice(firstBrace, lastBrace + 1))
      if (sliced && typeof sliced === 'object') return sliced as T
    } catch {
      // Fall through to solver JSON repair
    }
  }
  const { parsed } = parseSolverJsonWithRepair(candidate)
  return parsed && typeof parsed === 'object' ? (parsed as T) : null
}

export const COURSE_INVENTORY_SYSTEM_INSTRUCTION =
  'You are a universal academic portal course inventory extractor. Return ONLY a JSON object with keys: "courses" (array of { "name": string, "courseUrl": string, "elementId"?: string, "termLabel"?: string, "termStatus": "active" | "past" | "future" }), optional "coursesMenuUrl" (string), and optional "coursesMenuElementId" (string). Never invent URLs or elementIds.'

/**
 * Universal Course Inventory (Zero site templates):
 * Scans BOTH <interactive_elements> (clickable JS cards/buttons/tabs, Shadow DOM, iframes)
 * AND <portal_links> to list courses and classify each as active (current semester), past, or future.
 */
export async function extractCoursesFromActionMap(params: {
  apiKey: string
  backupApiKey?: string
  model: string
  scout: PortalScoutSnapshot
  actionMap: UniversalActionMap | null
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<CourseInventoryResult> {
  if (isMockSolverEnabled()) {
    return mockExtractCourses(params.scout, params.actionMap, params.signal)
  }
  const validUrls = new Set<string>(params.scout.links.map((l) => l.href))
  const validElIds = new Set<string>()
  const elLines = (params.actionMap?.elements ?? [])
    .slice(0, 115)
    .map((e) => {
      validElIds.add(e.id)
      if (e.href) validUrls.add(e.href)
      return `[${e.id}] (${e.role}) "${e.label}"${e.href ? ` -> ${e.href}` : ''}`
    })
    .join('\n')

  const linkLines = params.scout.links
    .slice(0, 120)
    .map((l, i) => `[L${i + 1}] "${l.text}" -> ${l.href} (${l.context})`)
    .join('\n')

  const now = new Date()
  const currentTerm = getCurrentAcademicTermHint(now)
  const todayStr = now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })

  const prompt = [
    `Page: ${params.scout.title} (${params.scout.url})`,
    `Today's Date: ${todayStr} (Likely Current Term: ${currentTerm})`,
    'Extract courses visible on this page and carefully classify each course’s termStatus:',
    `- "active": Currently running right now (matches ${currentTerm}, pinned/current tab, or active dates including today).`,
    '- "past": From a previous semester/year (e.g. earlier term/year, marked Closed, Completed, Ended, Past).',
    '- "future": From a future upcoming semester/year (e.g. next semester, Starts in a future month, Not yet available).',
    '- Include active courses even if they have 0 To-Do items right now or are clickable cards without an href (copy exact elementId like "E14").',
    '- Exclude generic nav links (Dashboard, Calendar, Inbox, Grades, Help, Settings, Account, Logout, University Homepage).',
    '- NEVER invent URLs or elementIds.',
    '',
    '<interactive_elements>',
    elLines || '(none)',
    '</interactive_elements>',
    '',
    '<portal_links>',
    linkLines || '(none)',
    '</portal_links>',
    '',
    '<page_excerpt>',
    params.scout.pageText.slice(0, 5500),
    '</page_excerpt>'
  ].join('\n')

  const modelCascade = [params.model, 'gemini-3.5-flash-lite', 'gemini-3.5-flash'].filter(
    (m, i, arr) => Boolean(m) && arr.indexOf(m) === i
  )
  let raw = ''
  let rateLimitWaits = 0
  let overloadAttempts = 0
  while (true) {
    const activeModel = modelCascade[Math.min(overloadAttempts, modelCascade.length - 1)]
    const timeoutSignal = AbortSignal.timeout(30_000)
    const requestSignal = AbortSignal.any([params.signal, timeoutSignal])
    try {
      const resp = await generateStructuredJson({
        apiKey: params.apiKey,
        backupApiKey: params.backupApiKey,
        tier: 'turbo',
        taskRole: 'scan',
        geminiModelOverride: detectProviderFromKey(params.apiKey) === 'gemini' ? activeModel : undefined,
        systemInstruction: COURSE_INVENTORY_SYSTEM_INSTRUCTION,
        promptText: prompt,
        geminiSchema: COURSE_INVENTORY_SCHEMA,
        thinkingLevel: 'LOW',
        maxOutputTokens: 4096,
        signal: requestSignal
      })
      raw = resp.text?.trim() || ''
      break
    } catch (error) {
      if (params.signal.aborted) throw error
      const timedOut = timeoutSignal.aborted
      if (!timedOut && isRateLimitError(error) && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
        const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
        await waitWithCountdown(waitMs, params.signal, (sec) =>
          params.onRateLimitWait?.(sec, rateLimitWaits, MAX_RATE_LIMIT_WAITS)
        )
        if (params.signal.aborted) throw error
        continue
      }
      if ((timedOut || isTransientOverload(error)) && overloadAttempts < MAX_TRANSIENT_RETRIES) {
        overloadAttempts += 1
        await waitWithCountdown(transientRetryDelayMs(error, overloadAttempts), params.signal)
        if (params.signal.aborted) throw error
        continue
      }
      return { courses: [] }
    }
  }

  try {
    const parsed = parseJsonObject<{
      courses?: Array<{
        name?: string
        courseUrl?: string
        elementId?: string
        termLabel?: string
        termStatus?: string
      }>
      coursesMenuUrl?: string
      coursesMenuElementId?: string
    }>(raw)
    if (!parsed) return { courses: [] }
    const seen = new Set<string>()
    const courses: DiscoveredCourseLink[] = []
    for (const c of Array.isArray(parsed.courses) ? parsed.courses : []) {
      const name = String(c?.name || '').trim().slice(0, 48)
      const norm = name.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim()
      if (!norm || norm.length < 3 || seen.has(norm)) continue
      seen.add(norm)
      const rawUrl = typeof c?.courseUrl === 'string' ? c.courseUrl.trim() : ''
      const courseUrl = rawUrl && validUrls.has(rawUrl) ? rawUrl : ''
      const rawEl = typeof c?.elementId === 'string' ? c.elementId.trim() : ''
      const elementId = rawEl && validElIds.has(rawEl) ? rawEl : undefined
      const termStatus: 'active' | 'past' | 'future' =
        c?.termStatus === 'past' || c?.termStatus === 'future' ? c.termStatus : 'active'
      const termLabel = typeof c?.termLabel === 'string' ? c.termLabel.trim().slice(0, 28) : undefined
      courses.push({ name, courseUrl, elementId, termLabel, termStatus })
    }
    const menuUrl =
      typeof parsed.coursesMenuUrl === 'string' && validUrls.has(parsed.coursesMenuUrl.trim())
        ? parsed.coursesMenuUrl.trim()
        : undefined
    const menuEl =
      typeof parsed.coursesMenuElementId === 'string' &&
      validElIds.has(parsed.coursesMenuElementId.trim())
        ? parsed.coursesMenuElementId.trim()
        : undefined
    return { courses, coursesMenuUrl: menuUrl, coursesMenuElementId: menuEl }
  } catch {
    return { courses: [] }
  }
}

export interface CourseWorkspaceAnalysis {
  location: CourseWorkLocation
  workUrl: string
  secondaryWorkUrl?: string
  syllabusUrl?: string
  workLabel: string
  nextClickElementId?: string
  notes: string
  needsFollowUp: boolean
}

const COURSE_WORKSPACE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    location: {
      type: Type.STRING,
      enum: ['course-page', 'external', 'dashboard', 'email', 'in-person', 'unknown']
    },
    workUrl: {
      type: Type.STRING,
      description:
        'EXACT href from <portal_links> or <interactive_elements> where this course’s primary homework/assignments live (either a course Assignments/Dropbox/Modules/Content URL OR an external courseware/LTI URL like Cengage, WebAssign, Pearson, McGraw Hill, VitalSource, Gradescope, etc.), or empty string if none.'
    },
    secondaryWorkUrl: {
      type: Type.STRING,
      description:
        'Optional second EXACT href from <portal_links> or <interactive_elements> if this course ALSO has a separate Quizzes/Exams or Content/External Tool tab worth checking (e.g. Assignments + Quizzes, or Assignments + Content), else empty string.'
    },
    syllabusUrl: {
      type: Type.STRING,
      description:
        'Optional EXACT href from <portal_links> or <interactive_elements> to this course’s Syllabus / Course Overview / Course Info page if visible, else empty string.'
    },
    workLabel: {
      type: Type.STRING,
      description:
        'Short human-readable label for where work lives (e.g. "Cengage MindTap", "Course Assignments", "Modules Tab", "WebAssign", "In-Person Only").'
    },
    nextClickElementId: {
      type: Type.STRING,
      description:
        'If reaching the assignments or launching the external homework tool requires clicking an element from <interactive_elements> (e.g. an LTI launch button or Assignments/Modules tab), put its exact ID like "E14", otherwise empty string.'
    },
    notes: {
      type: Type.STRING,
      description: '1 concise plain-English sentence describing where this class hosts its assignments.'
    },
    needsFollowUp: {
      type: Type.BOOLEAN,
      description:
        'true if navigating to workUrl or clicking nextClickElementId should be done right now to inspect the actual assignments/deadlines (or resolve the final external URL after SSO launch).'
    }
  },
  required: ['location', 'workUrl', 'workLabel', 'notes', 'needsFollowUp']
}

/**
 * Detect whether a captured page is a real sign-in / SSO / 2FA wall (and NOT merely an LTI launch
 * airlock page that mentions "single sign-on" in its explanatory text with a Launch button!).
 */
export function isLoginWallSnapshot(scout: PortalScoutSnapshot): boolean {
  return loginWallReason(scout) !== null
}

/** Which rule calls a page a sign-in wall (for the log: a wrong call must be traceable), or null. */
export type LoginWallReason = 'password-field' | 'signed-out-address' | 'signed-out-text' | 'sign-in-address' | 'sign-in-text'

export function loginWallReason(scout: PortalScoutSnapshot): LoginWallReason | null {
  // 1. Check password input FIRST so SSO / Shibboleth / Okta forms containing a "Submit" button
  //    are always recognized as a genuine sign-in wall.
  if (scout.hasPasswordInput) return 'password-field'

  const hay = `${scout.title} ${scout.url} ${scout.pageText.slice(0, 1400)}`.toLowerCase()

  // 1b. Detect signed-out / logged-out / session-expired pages (e.g. /logout/success) so a stale
  //     logged-out browser tab NEVER hijacks an external platform LTI launch or saves as workUrl!
  if (
    /\/(logout|logged[-_]?out|signout|sign[-_]?out|signed[-_]?out|session[-_]?expired|session[-_]?timeout|goodbye|sso\/error)\b/i.test(
      scout.url
    )
  ) {
    return 'signed-out-address'
  }
  if (
    /\b(you have been (logged|signed) out|logged out|signed out|logout successful|session has expired|your session (?:has )?expired|log back in|sign back in)\b/i.test(
      hay
    )
  ) {
    return 'signed-out-text'
  }

  // 2. Do not confuse an LTI airlock page ("launch external tool via single sign-on") with a login wall
  const hasLaunchCue = /\b(launch|open external|load in a new|go to courseware|access tool|proceed to)\b/.test(hay)
  if (hasLaunchCue) return null

  // 3. Explicit SSO / Duo / Shibboleth / Okta / 2FA verification wall (even without a password field)
  const authAddress = /\/(login|signin|sign-in|cas\/login|idp\/|shibboleth|okta|duo|sso\/login|auth\/login|login-wall)/i.test(
    scout.url
  )
  const isAuthPage =
    authAddress ||
    /\b(enter your password|forgot password|verify your identity|two-factor|2fa|duo security|duo push|shibboleth|okta verify|single sign-on|university sso|sign in with your)\b/.test(
      hay
    )
  if (isAuthPage) {
    const hasRichCoursework =
      /\b(due\s+(?:date|by|today|tomorrow|in\s+\d)|homework\s+\d|quiz\s+#?\d|chapter\s+\d|syllabus)\b/.test(hay)
    if (
      !hasRichCoursework &&
      (scout.formControlCount > 0 || /\b(duo|two-factor|2fa|okta|shibboleth|verify your identity)\b/.test(hay))
    ) {
      return authAddress ? 'sign-in-address' : 'sign-in-text'
    }
  }

  return null
}

export const COURSE_WORKSPACE_SYSTEM_INSTRUCTION =
  'You are a universal course workspace analyzer. Return ONLY a JSON object with keys: "location" ("course-page" | "external" | "dashboard" | "email" | "in-person" | "unknown"), "workUrl" (string), optional "secondaryWorkUrl" (string), optional "syllabusUrl" (string), "workLabel" (string), optional "nextClickElementId" (string), "notes" (string), and "needsFollowUp" (boolean). Never invent URLs or elementIds.'

/**
 * Universal Course Inspector (Zero vendor hardcoding):
 * Examines a single course page + Universal Action Map to determine WHERE that course's
 * homework actually lives — whether on a native Assignments/Modules tab, an external LTI
 * homework platform (Cengage, WebAssign, Pearson, McGraw Hill, VitalSource, etc.), email, or in-person.
 */
export async function analyzeCourseWorkspace(params: {
  apiKey: string
  backupApiKey?: string
  model: string
  courseName: string
  scout: PortalScoutSnapshot
  actionMap: UniversalActionMap | null
  portalDomain: string
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<CourseWorkspaceAnalysis> {
  if (isMockSolverEnabled()) {
    return mockAnalyzeCourseWorkspace(params.courseName, params.scout, params.actionMap, params.signal)
  }

  const validUrls = new Set<string>(params.scout.links.map((l) => l.href))
  const validElIds = new Set<string>()
  const elLines = (params.actionMap?.elements ?? [])
    .slice(0, 90)
    .map((e) => {
      validElIds.add(e.id)
      if (e.href) validUrls.add(e.href)
      return `[${e.id}] (${e.role}) "${e.label}"${e.href ? ` -> ${e.href}` : ''}`
    })
    .join('\n')

  const linkLines = params.scout.links
    .slice(0, 90)
    .map((l, i) => `[L${i + 1}] "${l.text}" -> ${l.href} (${l.context})`)
    .join('\n')

  const prompt = [
    `You are mapping where a college student's assignments actually live for ONE class: "${params.courseName}".`,
    `Current Page: ${params.scout.title} (${params.scout.url})`,
    `School Portal Domain: ${params.portalDomain}`,
    '',
    'Rules (ZERO hardcoded school/vendor assumptions):',
    '- Look carefully at the course syllabus/home text, sidebar navigation tabs, and outbound/LTI tool links.',
    '- If this course mentions or links to an EXTERNAL homework/courseware platform (e.g., Cengage / MindTap / WebAssign / Pearson MyLab / McGraw Hill Connect / VitalSource / ZyBooks / ALEKS / Gradescope / TopHat / Perusall / standalone course website), ALWAYS set location="external" (even if the portal also has an Assignments tab!), copy the exact Content/launch/external URL into workUrl (or nextClickElementId if it is a button/LTI launch), put the portal Assignments tab into secondaryWorkUrl if one exists, set workLabel to the platform name, and set needsFollowUp=true.',
    '- If assignments are already visible right here on this page, set location="course-page", workUrl to the current page URL, needsFollowUp=false.',
    '- If assignments live under a specific tab inside this course (e.g., "Assignments", "Modules", "Coursework", "Quizzes", "Content", "Weekly Schedule"), set location="course-page", set workUrl to the primary tab (e.g. Assignments), AND if there is ALSO a separate Quizzes/Exams/Content tab worth checking, put its exact href into secondaryWorkUrl, and set needsFollowUp=true.',
    '- Always populate syllabusUrl if a Syllabus / Course Overview / Course Info link is visible.',
    '- NEVER pick an unrelated distractor tool (like Video Assignment / Bongo / Zoom / Library / Tutoring) when the course announcements/content point to a different platform (e.g. WebAssign / Cengage / Pearson / Gradescope).',
    '- If the syllabus/home clearly says homework is sent via email, set location="email" and needsFollowUp=false.',
    '- If this appears to be an in-person / attendance-only / non-homework class with no online assignments or external tools, set location="in-person" and needsFollowUp=false.',
    '- NEVER invent URLs or element IDs.',
    '',
    '<interactive_elements>',
    elLines || '(none)',
    '</interactive_elements>',
    '',
    '<portal_links>',
    linkLines || '(none)',
    '</portal_links>',
    '',
    '<page_content>',
    params.scout.pageText.slice(0, 6500),
    '</page_content>'
  ].join('\n')

  const modelCascade = [params.model, 'gemini-3.5-flash-lite', 'gemini-3.5-flash'].filter(
    (m, i, arr) => Boolean(m) && arr.indexOf(m) === i
  )
  let raw = ''
  let rateLimitWaits = 0
  let overloadAttempts = 0
  while (true) {
    const activeModel = modelCascade[Math.min(overloadAttempts, modelCascade.length - 1)]
    const timeoutSignal = AbortSignal.timeout(30_000)
    const requestSignal = AbortSignal.any([params.signal, timeoutSignal])
    try {
      const resp = await generateStructuredJson({
        apiKey: params.apiKey,
        backupApiKey: params.backupApiKey,
        tier: 'turbo',
        taskRole: 'scan',
        geminiModelOverride: detectProviderFromKey(params.apiKey) === 'gemini' ? activeModel : undefined,
        systemInstruction: COURSE_WORKSPACE_SYSTEM_INSTRUCTION,
        promptText: prompt,
        geminiSchema: COURSE_WORKSPACE_SCHEMA,
        thinkingLevel: 'LOW',
        maxOutputTokens: 2048,
        signal: requestSignal
      })
      raw = resp.text?.trim() || ''
      break
    } catch (error) {
      if (params.signal.aborted) throw error
      const timedOut = timeoutSignal.aborted
      if (!timedOut && isRateLimitError(error) && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
        const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
        await waitWithCountdown(waitMs, params.signal, (sec) =>
          params.onRateLimitWait?.(sec, rateLimitWaits, MAX_RATE_LIMIT_WAITS)
        )
        if (params.signal.aborted) throw error
        continue
      }
      if ((timedOut || isTransientOverload(error)) && overloadAttempts < MAX_TRANSIENT_RETRIES) {
        overloadAttempts += 1
        await waitWithCountdown(transientRetryDelayMs(error, overloadAttempts), params.signal)
        if (params.signal.aborted) throw error
        continue
      }
      return {
        location: 'course-page',
        workUrl: params.scout.url,
        workLabel: 'Course Page',
        notes: 'Could not inspect deeper right now.',
        needsFollowUp: false
      }
    }
  }

  try {
    const parsed = parseJsonObject<Partial<CourseWorkspaceAnalysis>>(raw)
    if (!parsed) {
      return {
        location: 'course-page',
        workUrl: params.scout.url,
        workLabel: 'Course Page',
        notes: '',
        needsFollowUp: false
      }
    }
    const validLocs = new Set<CourseWorkLocation>([
      'course-page',
      'external',
      'dashboard',
      'email',
      'in-person',
      'unknown'
    ])
    const location: CourseWorkLocation = validLocs.has(parsed.location as CourseWorkLocation)
      ? (parsed.location as CourseWorkLocation)
      : 'course-page'
    const candidateUrl = typeof parsed.workUrl === 'string' ? parsed.workUrl.trim() : ''
    const workUrl =
      candidateUrl && (validUrls.has(candidateUrl) || candidateUrl === params.scout.url)
        ? candidateUrl
        : location === 'course-page'
          ? params.scout.url
          : ''
    const secUrlRaw = typeof parsed.secondaryWorkUrl === 'string' ? parsed.secondaryWorkUrl.trim() : ''
    const secondaryWorkUrl =
      secUrlRaw && validUrls.has(secUrlRaw) && secUrlRaw !== workUrl ? secUrlRaw : undefined
    const sylUrlRaw = typeof parsed.syllabusUrl === 'string' ? parsed.syllabusUrl.trim() : ''
    const syllabusUrl = sylUrlRaw && validUrls.has(sylUrlRaw) ? sylUrlRaw : undefined
    const nextClickElementId =
      typeof parsed.nextClickElementId === 'string' && validElIds.has(parsed.nextClickElementId.trim())
        ? parsed.nextClickElementId.trim()
        : undefined
    const urlDiffers = Boolean(workUrl && workUrl.split('#')[0] !== params.scout.url.split('#')[0])
    return {
      location,
      workUrl,
      secondaryWorkUrl,
      syllabusUrl,
      workLabel: String(parsed.workLabel || (location === 'external' ? 'External Platform' : 'Course Page')).trim().slice(0, 42),
      nextClickElementId,
      notes: String(parsed.notes || '').trim(),
      needsFollowUp: Boolean((parsed.needsFollowUp || urlDiffers) && (workUrl || nextClickElementId))
    }
  } catch {
    return {
      location: 'course-page',
      workUrl: params.scout.url,
      workLabel: 'Course Page',
      notes: '',
      needsFollowUp: false
    }
  }
}

export interface ExternalLaunchDecision {
  action: 'click' | 'open-url' | 'ready' | 'login-needed' | 'stop'
  elementId?: string
  url?: string
  reason: string
}

const EXTERNAL_LAUNCH_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    action: { type: Type.STRING, enum: ['click', 'open-url', 'ready', 'login-needed', 'stop'] },
    elementId: { type: Type.STRING },
    url: { type: Type.STRING },
    reason: { type: Type.STRING }
  },
  required: ['action', 'reason']
}

export const EXTERNAL_LAUNCH_SYSTEM_INSTRUCTION =
  'You are a universal external courseware launch navigator. Return ONLY a JSON object with keys: "action" ("click" | "open-url" | "ready" | "login-needed" | "stop"), optional "elementId" (string), optional "url" (string), and "reason" (string). Never invent URLs or elementIds.'

/**
 * Universal LTI / External Courseware Launch Agent (Zero vendor hardcoding):
 * Crosses portal LTI wrapper pages and intermediate courseware/bookshelf screens
 * (e.g. Lamaku Content -> VitalSource -> WebAssign Cengage) until reaching the live
 * external assignments & due dates list (or pausing cleanly at a login wall).
 */
export async function decideExternalLaunchStep(params: {
  apiKey: string
  backupApiKey?: string
  model: string
  courseName: string
  expectedPlatform: string
  portalDomain: string
  scout: PortalScoutSnapshot
  actionMap: UniversalActionMap | null
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<ExternalLaunchDecision> {
  if (isLoginWallSnapshot(params.scout) || params.actionMap?.safetyFlag) {
    return { action: 'login-needed', reason: params.actionMap?.safetyFlag || 'Sign-in screen detected.' }
  }
  if (isMockSolverEnabled() && params.actionMap) {
    return mockDecideExternalLaunchStep(params.actionMap, params.signal)
  }

  const validUrls = new Set<string>(params.scout.links.map((l) => l.href))
  const validElIds = new Set<string>()
  const elLines = (params.actionMap?.elements ?? [])
    .slice(0, 100)
    .map((e) => {
      if (e.role !== 'iframe') validElIds.add(e.id)
      if (e.href) validUrls.add(e.href)
      return `[${e.id}] (${e.role}) "${e.label}"${e.href ? ` -> ${e.href}` : ''}`
    })
    .join('\n')

  const prompt = [
    `Goal: Reach the LIVE assignments & due dates screen on "${params.expectedPlatform}" for "${params.courseName}".`,
    `Current Page: ${params.scout.title} (${params.scout.url})`,
    `School Portal Domain: ${params.portalDomain}`,
    '',
    'Decide the single best next action:',
    '- Return action="ready" ONLY if we are ALREADY on the live external platform (off the school portal domain) AND actual assignments / homework / quizzes / due dates (or an explicit "no upcoming assignments" message) are visible on this page.',
    '- Return action="click" + exact elementId if:',
    '  (a) this is a school portal wrapper page, LTI airlock, or intermediate bookshelf/dashboard screen with a launch button/link leading toward "' + params.expectedPlatform + '" (e.g., "Launch ' + params.expectedPlatform + '", "Open External Resource", "Load in a new window", "View content in new window", "Go to Courseware"), OR',
    '  (b) we are ALREADY on the external platform (off ' + params.portalDomain + '), no assignment due dates are visible yet, and there is a course card/button for "' + params.courseName + '" (e.g. "Open Course", "Enter", "Go to Course", or the course title) OR a navigation tab like "Assignments", "My Assignments", "Homework", "Coursework", "Activities", "To Do", or "Upcoming" that reveals the assignments list.',
    '- NEVER click an unrelated external tool (such as Video Assignment / Bongo / Zoom / Library / Tutoring / Help) when looking for "' + params.expectedPlatform + '"!',
    '- Return action="open-url" + exact url if there is an external link or embedded (iframe) URL pointing to "' + params.expectedPlatform + '" that cannot be clicked directly.',
    '- Return action="login-needed" ONLY if there is an actual password/login/2FA/logged-out screen blocking access — NOT merely because the page mentions "single sign-on" next to a Launch button.',
    '- Return action="stop" if there is no launch control, course link, or assignments tab visible here.',
    '- NEVER click Logout, Sign Out, Settings, Profile, Help, Accessibility, Submit, or Back to Home.',
    '',
    '<interactive_elements>',
    elLines || '(none)',
    '</interactive_elements>',
    '',
    '<page_excerpt>',
    params.scout.pageText.slice(0, 4500),
    '</page_excerpt>'
  ].join('\n')

  const modelCascade = [params.model, 'gemini-3.5-flash-lite', 'gemini-3.5-flash'].filter(
    (m, i, arr) => Boolean(m) && arr.indexOf(m) === i
  )
  let raw = ''
  let rateLimitWaits = 0
  let overloadAttempts = 0
  while (true) {
    const activeModel = modelCascade[Math.min(overloadAttempts, modelCascade.length - 1)]
    const timeoutSignal = AbortSignal.timeout(25_000)
    const requestSignal = AbortSignal.any([params.signal, timeoutSignal])
    try {
      const resp = await generateStructuredJson({
        apiKey: params.apiKey,
        backupApiKey: params.backupApiKey,
        tier: 'turbo',
        taskRole: 'scan',
        geminiModelOverride: detectProviderFromKey(params.apiKey) === 'gemini' ? activeModel : undefined,
        systemInstruction: EXTERNAL_LAUNCH_SYSTEM_INSTRUCTION,
        promptText: prompt,
        geminiSchema: EXTERNAL_LAUNCH_SCHEMA,
        thinkingLevel: 'LOW',
        maxOutputTokens: 1024,
        signal: requestSignal
      })
      raw = resp.text?.trim() || ''
      break
    } catch (error) {
      if (params.signal.aborted) throw error
      const timedOut = timeoutSignal.aborted
      if (!timedOut && isRateLimitError(error) && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
        const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
        await waitWithCountdown(waitMs, params.signal, (sec) =>
          params.onRateLimitWait?.(sec, rateLimitWaits, MAX_RATE_LIMIT_WAITS)
        )
        if (params.signal.aborted) throw error
        continue
      }
      if ((timedOut || isTransientOverload(error)) && overloadAttempts < MAX_TRANSIENT_RETRIES) {
        overloadAttempts += 1
        await waitWithCountdown(transientRetryDelayMs(error, overloadAttempts), params.signal)
        if (params.signal.aborted) throw error
        continue
      }
      return { action: 'stop', reason: 'Could not evaluate launch step right now.' }
    }
  }

  try {
    const parsed = parseJsonObject<Partial<ExternalLaunchDecision>>(raw)
    if (!parsed) return { action: 'stop', reason: 'Unreadable launch decision' }
    if (parsed.action === 'click' && parsed.elementId && validElIds.has(parsed.elementId)) {
      const targetEl = (params.actionMap?.elements ?? []).find((e) => e.id === parsed.elementId)
      const labelHay = (targetEl?.label || '').toLowerCase()
      // NEVER click assignment submission or LockDown exam buttons during external platform discovery/mapping!
      if (/\b(submit|turn\s+in|finish\s*&?\s*submit|grade|lockdown|proctor)\b/i.test(labelHay)) {
        return {
          action: 'ready',
          reason: `Already on external homework page — blocked accidental click on "${targetEl?.label}".`
        }
      }
      return {
        action: 'click',
        elementId: parsed.elementId,
        reason: String(parsed.reason || 'Launching external tool')
      }
    }
    if (parsed.action === 'open-url' && parsed.url && validUrls.has(parsed.url)) {
      return {
        action: 'open-url',
        url: parsed.url,
        reason: String(parsed.reason || 'Opening external platform URL')
      }
    }
    if (parsed.action === 'ready' || parsed.action === 'login-needed') {
      return { action: parsed.action, reason: String(parsed.reason || '') }
    }
    return { action: 'stop', reason: String(parsed.reason || 'No launch link found') }
  } catch {
    return { action: 'stop', reason: 'Unreadable launch decision' }
  }
}

export interface SyllabusToolRadarResult {
  hasExternalTool: boolean
  platformName: string
  externalUrl?: string
  note: string
}

const SYLLABUS_RADAR_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    hasExternalTool: { type: Type.BOOLEAN },
    platformName: {
      type: Type.STRING,
      description: 'Name of external homework/quiz/lab platform mentioned (e.g. "WebAssign Cengage", "Gradescope", "Pearson MyLab", "ZyBooks"), or empty string if none.'
    },
    externalUrl: {
      type: Type.STRING,
      description: 'EXACT external href from <portal_links> if the syllabus links to it, else empty string.'
    },
    note: {
      type: Type.STRING,
      description: '1 concise plain-English sentence stating where homework lives (DO NOT extract static due dates from the syllabus).'
    }
  },
  required: ['hasExternalTool', 'platformName', 'note']
}

export const SYLLABUS_RADAR_SYSTEM_INSTRUCTION =
  'You are a syllabus external-platform detector. Return ONLY a JSON object with keys: "hasExternalTool" (boolean), "platformName" (string), optional "externalUrl" (string), and "note" (string). Never invent URLs and never extract static due dates.'

const SYLLABUS_EXTERNAL_CUE_RE =
  /\b(external|courseware|platform|homework\s+(site|portal|system)|online\s+homework|access\s+code|companion\s+site|third[- ]party|launch\s+tool|webassign|cengage|mindtap|pearson|mylab|mcgraw|connect|gradescope|zybooks|aleks|perusall|piazza|tophat|wiley|macmillan|achieve|vitalsource|panopto|voicethread)\b/i

/**
 * Syllabus "Tool Radar" (Platform discovery ONLY — never trusts static syllabus due dates!):
 * Checks a course's Syllabus / Overview page purely to see if homework/quizzes are hosted on
 * an external platform that wasn't obvious on the portal home screen.
 */
export async function detectExternalToolFromSyllabus(params: {
  apiKey: string
  backupApiKey?: string
  model: string
  courseName: string
  portalDomain: string
  scout: PortalScoutSnapshot
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<SyllabusToolRadarResult> {
  if (isMockSolverEnabled()) {
    return mockDetectExternalToolFromSyllabus(params.scout, params.signal)
  }

  // Deterministic zero-cost fast-path: skip LLM call if syllabus has neither an external-host link
  // nor any generic external-courseware concept mention.
  const normalizedPortalHost = (params.portalDomain || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^www\./, '')
  const hasExternalHostLink = params.scout.links.some((l) => {
    try {
      const parsedUrl = new URL(l.href)
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return false
      const linkHost = parsedUrl.hostname.toLowerCase().replace(/^www\./, '')
      if (!linkHost) return false
      if (!normalizedPortalHost) return true
      return linkHost !== normalizedPortalHost
    } catch {
      return false
    }
  })
  const hasExternalCoursewareCue = SYLLABUS_EXTERNAL_CUE_RE.test(params.scout.pageText)
  if (!hasExternalHostLink && !hasExternalCoursewareCue) {
    return {
      hasExternalTool: false,
      platformName: '',
      note: 'No external homework platform mentioned in syllabus.'
    }
  }

  const validUrls = new Set<string>(params.scout.links.map((l) => l.href))
  const linkLines = params.scout.links
    .slice(0, 60)
    .map((l, i) => `[L${i + 1}] "${l.text}" -> ${l.href}`)
    .join('\n')

  const prompt = [
    `Analyze the syllabus / course overview for "${params.courseName}" (${params.portalDomain}).`,
    'ONLY answer one question: Does this class require students to complete graded homework, quizzes, readings, or labs on an EXTERNAL platform outside the main school portal (e.g. Cengage/WebAssign/MindTap, Pearson MyLab, McGraw Hill Connect, VitalSource, Gradescope, ZyBooks, ALEKS, TopHat, Perusall, Piazza, custom course website)?',
    '- Do NOT extract or list assignment due dates from the syllabus (professors frequently change dates).',
    '- Ignore Zoom links, bookstore links, university policy links, and campus tutoring links.',
    '- NEVER invent URLs.',
    '',
    '<portal_links>',
    linkLines || '(none)',
    '</portal_links>',
    '',
    '<syllabus_text>',
    params.scout.pageText.slice(0, 7000),
    '</syllabus_text>'
  ].join('\n')

  const modelCascade = [params.model, 'gemini-3.5-flash-lite', 'gemini-3.5-flash'].filter(
    (m, i, arr) => Boolean(m) && arr.indexOf(m) === i
  )
  let raw = ''
  let rateLimitWaits = 0
  let overloadAttempts = 0
  while (true) {
    const activeModel = modelCascade[Math.min(overloadAttempts, modelCascade.length - 1)]
    const timeoutSignal = AbortSignal.timeout(22_000)
    const requestSignal = AbortSignal.any([params.signal, timeoutSignal])
    try {
      const resp = await generateStructuredJson({
        apiKey: params.apiKey,
        backupApiKey: params.backupApiKey,
        tier: 'turbo',
        taskRole: 'scan',
        geminiModelOverride: detectProviderFromKey(params.apiKey) === 'gemini' ? activeModel : undefined,
        systemInstruction: SYLLABUS_RADAR_SYSTEM_INSTRUCTION,
        promptText: prompt,
        geminiSchema: SYLLABUS_RADAR_SCHEMA,
        thinkingLevel: 'LOW',
        maxOutputTokens: 1024,
        signal: requestSignal
      })
      raw = resp.text?.trim() || ''
      break
    } catch (error) {
      if (params.signal.aborted) throw error
      const timedOut = timeoutSignal.aborted
      if (!timedOut && isRateLimitError(error) && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
        const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
        await waitWithCountdown(waitMs, params.signal, (sec) =>
          params.onRateLimitWait?.(sec, rateLimitWaits, MAX_RATE_LIMIT_WAITS)
        )
        if (params.signal.aborted) throw error
        continue
      }
      if ((timedOut || isTransientOverload(error)) && overloadAttempts < MAX_TRANSIENT_RETRIES) {
        overloadAttempts += 1
        await waitWithCountdown(transientRetryDelayMs(error, overloadAttempts), params.signal)
        if (params.signal.aborted) throw error
        continue
      }
      return { hasExternalTool: false, platformName: '', note: '' }
    }
  }

  try {
    if (!raw) return { hasExternalTool: false, platformName: '', note: '' }
    const parsed = parseJsonObject<Partial<SyllabusToolRadarResult>>(raw)
    if (!parsed) return { hasExternalTool: false, platformName: '', note: '' }
    const rawUrl = typeof parsed.externalUrl === 'string' ? parsed.externalUrl.trim() : ''
    return {
      hasExternalTool: Boolean(parsed.hasExternalTool && parsed.platformName?.trim()),
      platformName: String(parsed.platformName || '').trim().slice(0, 42),
      externalUrl: rawUrl && validUrls.has(rawUrl) ? rawUrl : undefined,
      note: String(parsed.note || '').trim()
    }
  } catch {
    return { hasExternalTool: false, platformName: '', note: '' }
  }
}

