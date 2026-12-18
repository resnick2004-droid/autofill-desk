import { Type, type Schema } from '@google/genai'
import { parseSolverJsonWithRepair } from './calc-engine'
import { detectProviderFromKey, generateStructuredJson } from './llm-router'
import {
  isMockSolverEnabled,
  mockDecideDiscoveryTargets,
  mockDecideUniversalTaskStep,
  mockScoutPortalDashboard
} from './mock-solver'
import type {
  PortalCompletionMode,
  PortalItemBucket,
  PortalItemImportance,
  PortalMissionItem,
  PortalMissionPlan,
  PortalPacingMode,
  PortalSuggestedAction,
  WritingVoiceProfile
} from '@copilot/shared'
import {
  computeRateLimitWaitMs,
  transientRetryDelayMs,
  MAX_TRANSIENT_RETRIES,
  isRateLimitError,
  isTransientOverload,
  MAX_RATE_LIMIT_WAITS,
  waitWithCountdown
} from './rate-limit'
import { buildWritingVoiceBlock } from './voice-engine'
import type { DiscoveryTarget, PortalScoutSnapshot, UniversalActionMap, UniversalTaskDecision } from './portal/types'
import { classifyWorkLaneFromMetadata } from './portal/deliver/deliverable-engine'
import { deduplicatePortalItems, parsePortalDueTimestamp } from './portal/mission/mission-dedup'
import { DEFAULT_COMPLETION_MODE, executionPolicy } from './policy/execution-policy'

export * from './portal/types'
export * from './portal/mission/page-scripts'
export * from './portal/mission/mission-dedup'
export * from './portal/course/course-discovery'
export * from './portal/deliver/calendar-export'
export { classifyWorkLaneFromMetadata } from './portal/deliver/deliverable-engine'

const VALID_IMPORTANCE = new Set<PortalItemImportance>(['critical', 'high', 'standard', 'fyi'])
const VALID_BUCKETS = new Set<PortalItemBucket>(['task', 'upcoming', 'action_needed', 'note'])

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


const PORTAL_PLAN_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    summary: {
      type: Type.STRING,
      description: '1 concise plain-English sentence summarizing what was found on this school portal.'
    },
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          course: { type: Type.STRING },
          importance: { type: Type.STRING, enum: ['critical', 'high', 'standard', 'fyi'] },
          importanceReason: {
            type: Type.STRING,
            description: 'Short human explanation (e.g. "Final Exam · 30% of grade", "Due tonight", "Class room change")'
          },
          bucket: { type: Type.STRING, enum: ['task', 'upcoming', 'action_needed', 'note'] },
          itemType: {
            type: Type.STRING,
            description: 'e.g. Homework, Multi-Step Quiz, Discussion Post, Final Exam, Presentation, Professor Email, Announcement'
          },
          dueLabel: { type: Type.STRING, description: 'Human due date or time label, or empty string if none' },
          dueAt: {
            type: Type.STRING,
            description:
              'Exact local ISO due date/time YYYY-MM-DDTHH:mm (24-hour, e.g. "2026-12-09T23:59") derived from dueLabel for chronological sorting, or empty string if no due date is shown.'
          },
          summary: { type: Type.STRING, description: '1-2 concise sentences explaining what this item is or requires' },
          url: { type: Type.STRING, description: 'EXACT href copied from the provided links list, or empty string if no link' },
          recommendedMode: {
            type: Type.STRING,
            enum: ['fill-and-review', 'submit-steps', 'fill-and-submit'],
            description: 'Default to fill-and-review (Review First) so the student always chooses before any submission.'
          },
          suggestedAction: {
            type: Type.OBJECT,
            properties: {
              kind: { type: Type.STRING, enum: ['email', 'calendar', 'manual'] },
              label: { type: Type.STRING },
              recipient: { type: Type.STRING },
              subject: { type: Type.STRING },
              body: { type: Type.STRING },
              eventTitle: { type: Type.STRING },
              eventDate: { type: Type.STRING, description: 'YYYY-MM-DD if known or relative description' },
              eventTime: { type: Type.STRING, description: 'e.g. 14:00 or 2:00 PM' },
              eventLocation: { type: Type.STRING },
              eventNotes: { type: Type.STRING }
            },
            required: ['kind', 'label']
          }
        },
        required: [
          'title',
          'course',
          'importance',
          'importanceReason',
          'bucket',
          'itemType',
          'dueLabel',
          'summary',
          'url',
          'recommendedMode'
        ]
      }
    },
    enrolledCourses: {
      type: Type.ARRAY,
      description:
        'Every enrolled class/course card or course link visible on this dashboard (even classes that currently have 0 To-Do items). Empty array if this page is a single course or inbox rather than a multi-course dashboard.',
      items: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description: 'Short clean course name or code (e.g. "ECON 202", "Accounting 410")'
          },
          courseUrl: {
            type: Type.STRING,
            description: 'EXACT href from <portal_links> to open this course, or empty string if none'
          }
        },
        required: ['name', 'courseUrl']
      }
    }
  },
  required: ['summary', 'items']
}

export const PORTAL_SYSTEM_PROMPT = `You are the Portal Autopilot Triage Engine inside AutoFill Studio.
You analyze ANY student page — a school/university LMS dashboard (Canvas, Blackboard, Brightspace/D2L), a student email inbox (Gmail, Outlook), OR an external homework/textbook platform (WebAssign, Pearson MyLab, VitalSource, McGraw Hill Connect, Gradescope) — and organize EVERY specific assignment, deadline, email, and announcement from top to bottom into a crystal-clear Mission Queue & Daily Briefing.

CRITICAL TITLE, ROW-ACCURACY & FILTERING RULES:
- "title" MUST be the EXACT verbatim specific assignment, quiz, homework, reading, email subject, or announcement name as printed on the page (e.g., "Chapter 7 Homework", "Quiz #4: Hypothesis Testing") — NEVER paraphrase, invent, or merge text from another row!
- ROW-BY-ROW DATE ACCURACY (CRITICAL!): When reading tables (columns separated by "|") or lists, copy each assignment's "dueLabel" ONLY from the exact "Due" / "Deadline" column of THAT SAME ROW!
  * NEVER confuse a "Start Date", "Available Date", "Open Date", or "Posted Date" with the "Due Date"!
  * NEVER borrow a date from a neighboring row above or below!
  * If a row has NO explicit due date, set "dueLabel" to "" (empty string) — NEVER guess or fabricate a date!
- DEDUPLICATE ANNOUNCEMENTS & ASSIGNMENTS: If a course announcement is just a reminder/update about a project, paper, quiz, or exam that is ALSO listed as an assignment, DO NOT output two separate items! Output ONE single item for that assignment and fold any useful announcement details (like tips, rubric notes, or room info) into its "summary".
- NEVER output a bare course name, course section, or group label (like "ECON/WGSS-361 Group [FA26]", "ACCT 410", or "MAN.80303.202710-ECON-361") as an assignment "title"! Put the short course name/code in "course" (under 28 characters), and only include real specific assignments, quizzes, exams, or messages.
- EXCLUDE already completed, submitted, turned-in, or graded assignments! If an item shows a received grade/score (e.g. "18/20", "95%", "Graded"), "Submitted", "Turned in", "Completed", or a completed checkmark, DO NOT include it in the output.
- EXCLUDE generic navigation links, empty module/week headers, tabs, or portal chrome (such as "Modules", "Grades", "Home", "Dashboard", "Syllabus", "Assignments", "Calendar", "Inbox", "Files", "People", "Course Information", "Week 1", "Start Here", "Help", "Account"). Only include REAL actionable assignments, deadlines, professor emails, or meaningful announcements.
- Keep "summary" to 1 short, scannable plain-English sentence (under 140 characters). Do NOT repeat the title or course verbatim in the summary.
- Read ALL content from top to bottom — do not skip lower sections of the page.

Categorization rules:
1. "bucket":
   - "task": Any open, uncompleted homework, quiz, test, discussion post, worksheet, paper, reading check, or lab that needs to be completed (whether or not it has a direct URL in <portal_links> — copy the exact URL if available, otherwise leave url="").
   - "upcoming": Assignments, presentations, or projects due MORE than 14 days in the future (or explicitly locked / not open yet).
   - "action_needed": Non-homework items requiring the student directly — e.g., replying to a professor email, scheduling a meeting or office hours, or proctored/timed Final Exams.
   - "note": Important non-due announcements (room changes, class cancellations, study guides posted, extra credit, grading updates).

2. "importance" (Compare EVERY due date against Current Local Date & Day of Week carefully!):
   - "critical": Final exams, midterms, proctored exams, major presentations, capstone projects (>=15% grade), OVERDUE / PAST DUE / MISSING graded work, OR anything due TODAY (within 24 hours).
   - "high" (Urgent): Anything due within the next 3 days (tomorrow through +72 hours), active items in a "To Do" list due soon, professor messages requesting a reply/meeting, or urgent schedule/room changes.
   - "standard": Open homework, quizzes, or discussion posts due in 4 to 7 days (or active To-Do tasks with no date shown).
   - "fyi": General non-graded announcements, study guides, readings, or tasks due more than 7 days away.
   - Always state the exact reason & countdown in "importanceReason" (e.g., "Overdue — missing assignment", "Due tonight (today)", "Due in 2 days (Thursday)", "Final Exam · 30% of grade").

3. Links & Completion Mode:
   - ONLY put an EXACT URL copied verbatim from <portal_links> into "url". Never invent URLs.
   - Always recommend "fill-and-review" (Review First) so the student reviews answers and chooses whether to switch to Step-by-Step or Auto-Submit.
   - If a Final Exam or proctored/LockDown Browser exam is listed, classify it as importance="critical" and clearly note "Proctored" / "LockDown Browser" in itemType or importanceReason so it is kept unchecked for student-only completion.

4. Suggested Actions:
   - When an email or announcement asks to email/reply to a professor, attach suggestedAction with kind="email", a polite natural subject + body (matching <writing_voice> if provided!).
   - When an item mentions scheduling a meeting, office hours, Zoom check-in, or presentation slot with a date/time, attach suggestedAction with kind="calendar" and fill eventTitle, eventDate, eventTime, eventLocation, eventNotes.

5. Enrolled Courses Inventory ("enrolledCourses"):
   - Whenever this page is a multi-course home screen / dashboard, list ONLY CURRENTLY ACTIVE semester classes visible on the screen in "enrolledCourses" with their exact courseUrl from <portal_links>, INCLUDING active classes that have NO To-Do items shown on the home screen.
   - EXCLUDE past/previous semester classes (e.g. prior terms, Closed, Completed, Ended) and EXCLUDE future upcoming semester classes that haven't started yet! Compare semester labels/years carefully against Current Local Date.

6. Output JSON shape:
   - Return ONLY a valid JSON object with keys: "summary" (string), "items" (array of { "title", "course", "importance", "importanceReason", "bucket", "itemType", "dueLabel", "dueAt", "summary", "url", "recommendedMode", optional "suggestedAction" }), and "enrolledCourses" (array of { "name", "courseUrl" }).`

export type ScoutedPortalMission = PortalMissionPlan & {
  discoveredCourses?: Array<{ name: string; courseUrl: string }>
}

export async function scoutPortalDashboard(params: {
  apiKey: string
  backupApiKey?: string
  model: string
  scout: PortalScoutSnapshot
  sourceName?: string
  writingVoice: WritingVoiceProfile
  pacingMode: PortalPacingMode
  missionId: number
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<ScoutedPortalMission> {
  if (isMockSolverEnabled()) {
    return mockScoutPortalDashboard(params)
  }
  if (params.scout.links.length === 0 && params.scout.pageText.trim().length < 40) {
    return {
      id: params.missionId,
      portalTitle: params.scout.title || params.scout.url,
      portalUrl: params.scout.url,
      scannedAt: Date.now(),
      pacingMode: params.pacingMode,
      status: 'awaiting-approval',
      summary: 'No assignments or links found on this page.',
      currentItemId: null,
      items: [],
      discoveredCourses: []
    }
  }

  const linkLines = params.scout.links
    .map((l, i) => `[L${i + 1}] "${l.text}" -> ${l.href} (context: ${l.context})`)
    .join('\n')

  const cappedPageText = params.scout.pageText.slice(0, 14_000)
  const { block: voiceBlock } = buildWritingVoiceBlock(params.writingVoice, cappedPageText)

  const now = new Date()
  const localDateStr = now.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })
  const localTimeStr = now.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit'
  })

  const promptParts = [
    `Portal Title: ${params.scout.title}`,
    `Portal URL: ${params.scout.url}`,
    `Current Local Date & Time: ${localDateStr} at ${localTimeStr} (${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')})`
  ]
  if (voiceBlock) {
    promptParts.push('', voiceBlock)
  }
  promptParts.push(
    '',
    '<portal_links>',
    linkLines || '(no links found)',
    '</portal_links>',
    '',
    '<portal_content>',
    cappedPageText,
    '</portal_content>',
    '',
    'Analyze this school dashboard and return the structured Mission Queue & Briefing JSON.'
  )

  const modelCascade = [params.model, 'gemini-3.5-flash-lite', 'gemini-3.5-flash'].filter(
    (m, i, arr) => Boolean(m) && arr.indexOf(m) === i
  )
  let raw = ''
  let rateLimitWaits = 0
  let overloadAttempts = 0
  while (true) {
    const activeModel = modelCascade[Math.min(overloadAttempts, modelCascade.length - 1)]
    const timeoutSignal = AbortSignal.timeout(45_000)
    const requestSignal = AbortSignal.any([params.signal, timeoutSignal])
    try {
      const response = await generateStructuredJson({
        apiKey: params.apiKey,
        backupApiKey: params.backupApiKey,
        tier: 'turbo',
        taskRole: 'scan',
        geminiModelOverride: detectProviderFromKey(params.apiKey) === 'gemini' ? activeModel : undefined,
        systemInstruction: PORTAL_SYSTEM_PROMPT,
        promptText: promptParts.join('\n'),
        geminiSchema: PORTAL_PLAN_SCHEMA,
        thinkingLevel: 'LOW',
        maxOutputTokens: 8192,
        signal: requestSignal
      })
      raw = response.text?.trim() || ''
      if (!raw) throw new Error('Could not read dashboard items right now.')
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
      if (timedOut) {
        throw new Error('The AI engine timed out while reading this page — please try again.')
      }
      throw error
    }
  }

  const parsed = parseJsonObject<{
    summary?: string
    items?: Array<{
      title?: string
      course?: string
      importance?: string
      importanceReason?: string
      bucket?: string
      itemType?: string
      dueLabel?: string
      dueAt?: string
      summary?: string
      url?: string
      recommendedMode?: string
      suggestedAction?: Partial<PortalSuggestedAction>
    }>
    enrolledCourses?: Array<{
      name?: string
      courseUrl?: string
    }>
  }>(raw)
  if (!parsed) {
    throw new Error('Could not parse dashboard items from AI response.')
  }

  const validUrls = new Set(params.scout.links.map((l) => l.href))
  const rawItems = Array.isArray(parsed.items) ? parsed.items : []

  const NAV_JUNK_TITLES = new Set([
    'home',
    'dashboard',
    'courses',
    'all courses',
    'assignments',
    'modules',
    'grades',
    'syllabus',
    'announcements',
    'discussions',
    'quizzes',
    'calendar',
    'inbox',
    'people',
    'files',
    'pages',
    'settings',
    'account',
    'help',
    'library',
    'resources',
    'overview',
    'content',
    'start here',
    'course home',
    'course information',
    'to do',
    'to-do',
    'upcoming',
    'view all',
    'see all',
    'more'
  ])

  const seenKeys = new Set<string>()
  const nowMs = Date.now()
  const items: PortalMissionItem[] = deduplicatePortalItems(
    rawItems
      .filter((item) => {
        const title = String(item.title || '').trim()
        const course = String(item.course || '').trim()
        const normTitle = title.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim()
        if (!normTitle || normTitle.length < 3) return false
        if (NAV_JUNK_TITLES.has(normTitle)) return false
        // Drop bare course-section / group links (e.g. "ECON/WGSS-361 Group [FA26]", "MAN.80303.202710-ECON-361")
        if (/\bgroup\s*\[?(fa|sp|su)\d{2}\]?/i.test(title) || /\b[A-Z]{2,4}\.\d{4,6}\.\d{5,6}\b/.test(title)) {
          return false
        }
        // Drop items whose title is literally identical to the course name with no real assignment name
        const normCourse = course.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim()
        if (normCourse && (normTitle === normCourse || normTitle.startsWith(`${normCourse} fall `) || normTitle.startsWith(`${normCourse} spring `))) {
          return false
        }
        // Drop obvious already-completed / submitted items that slipped through
        const reasonText = `${item.importanceReason || ''} ${item.summary || ''} ${item.dueLabel || ''}`
        if (/\b(already submitted|already completed|graded:\s*\d|score:\s*\d+\s*\/\s*\d+)\b/i.test(reasonText)) {
          return false
        }
        const dedupeKey = `${normCourse}|${normTitle}`
        if (seenKeys.has(dedupeKey)) return false
        seenKeys.add(dedupeKey)
        return true
      })
      .map((item, idx): PortalMissionItem => {
        const dueLabel = String(item.dueLabel || '').trim()
        const dueAt = typeof item.dueAt === 'string' && item.dueAt.trim() ? item.dueAt.trim() : undefined
        const dueTs = parsePortalDueTimestamp(dueAt, dueLabel, nowMs)
        const hoursUntilDue = Number.isFinite(dueTs) ? (dueTs - nowMs) / 3_600_000 : Number.POSITIVE_INFINITY

        let importance: PortalItemImportance = VALID_IMPORTANCE.has(
          item.importance as PortalItemImportance
        )
          ? (item.importance as PortalItemImportance)
          : 'standard'
        // Deterministically guarantee urgency matches the real due date countdown
        if (hoursUntilDue <= 24) {
          importance = 'critical'
        } else if (hoursUntilDue <= 72 && importance !== 'critical') {
          importance = 'high'
        }

        const bucket: PortalItemBucket = VALID_BUCKETS.has(item.bucket as PortalItemBucket)
          ? (item.bucket as PortalItemBucket)
          : 'note'
        // Student Choice First: always default every task to Review First ('fill-and-review')
        // so the app never auto-submits unless the student explicitly switches the task mode.
        const completionMode: PortalCompletionMode = DEFAULT_COMPLETION_MODE

        const url = typeof item.url === 'string' && validUrls.has(item.url.trim()) ? item.url.trim() : ''
        const titleStr = String(item.title || 'Untitled item').trim()
        const itemTypeStr = String(item.itemType || 'Assignment').trim()
        const summaryStr = String(item.summary || '').trim()
        const importanceReasonStr = String(item.importanceReason || '').trim()

        const laneInfo =
          bucket !== 'note'
            ? classifyWorkLaneFromMetadata({
                title: titleStr,
                itemType: itemTypeStr,
                summary: summaryStr,
                importanceReason: importanceReasonStr
              })
            : null

        const isStudentOnly = laneInfo?.workLane === 'student-only'
        // Default student-only (proctored/LockDown/in-person) tasks to unchecked so "Run Selected"
        // can never accidentally launch a proctored exam!
        const selected = bucket === 'task' && Boolean(url) && !isStudentOnly

        const sa = item.suggestedAction
        const suggestedAction: PortalSuggestedAction | undefined =
          sa && (sa.kind === 'email' || sa.kind === 'calendar' || sa.kind === 'manual') && sa.label
            ? {
                kind: sa.kind,
                label: String(sa.label).trim(),
                recipient: sa.recipient ? String(sa.recipient).trim() : undefined,
                subject: sa.subject ? String(sa.subject).trim() : undefined,
                body: sa.body ? String(sa.body).trim() : undefined,
                eventTitle: sa.eventTitle ? String(sa.eventTitle).trim() : undefined,
                eventDate: sa.eventDate ? String(sa.eventDate).trim() : undefined,
                eventTime: sa.eventTime ? String(sa.eventTime).trim() : undefined,
                eventLocation: sa.eventLocation ? String(sa.eventLocation).trim() : undefined,
                eventNotes: sa.eventNotes ? String(sa.eventNotes).trim() : undefined
              }
            : undefined

        const resolvedSource =
          params.sourceName ||
          (() => {
            try {
              return new URL(params.scout.url).hostname.replace(/^www\./, '')
            } catch {
              return params.scout.title || 'Portal'
            }
          })()

        return {
          id: `pm_${params.missionId}_${idx + 1}`,
          title: titleStr,
          course: String(item.course || 'General').trim(),
          sourceName: resolvedSource,
          importance,
          importanceReason: importanceReasonStr,
          bucket,
          itemType: itemTypeStr,
          workLane: laneInfo?.workLane,
          appPartHint: laneInfo?.appPartHint,
          studentPartHint: laneInfo?.studentPartHint,
          dueLabel,
          dueAt,
          summary: summaryStr,
          url,
          selected,
          completionMode,
          status: isStudentOnly && bucket === 'task' ? 'flagged' : 'pending',
          filledCount: 0,
          totalFields: 0,
          note: isStudentOnly
            ? 'Student-only (proctored / in-person) — unchecked by default, so the app leaves it alone.'
            : undefined,
          suggestedAction
        }
      })
  )

  const seenCourses = new Set<string>()
  const discoveredCourses: Array<{ name: string; courseUrl: string }> = []
  for (const c of Array.isArray(parsed.enrolledCourses) ? parsed.enrolledCourses : []) {
    const name = String(c?.name || '').trim().slice(0, 48)
    const norm = name.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim()
    if (!norm || norm.length < 3 || NAV_JUNK_TITLES.has(norm) || seenCourses.has(norm)) continue
    seenCourses.add(norm)
    const href = typeof c?.courseUrl === 'string' && validUrls.has(c.courseUrl.trim()) ? c.courseUrl.trim() : ''
    discoveredCourses.push({ name, courseUrl: href })
  }

  return {
    id: params.missionId,
    portalTitle: params.scout.title || params.scout.url,
    portalUrl: params.scout.url,
    scannedAt: Date.now(),
    pacingMode: params.pacingMode,
    status: 'awaiting-approval',
    summary:
      typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : `Found ${items.filter((i) => i.bucket === 'task').length} task(s) and ${
            items.filter((i) => i.bucket !== 'task').length
          } alert(s)/updates.`,
    currentItemId: null,
    items,
    discoveredCourses
  }
}

const DISCOVERY_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    targets: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          elementId: { type: Type.STRING, description: 'Exact ID like E14 from <interactive_elements>' },
          reason: { type: Type.STRING, description: 'Why opening this reveals real assignments, due dates, or announcements' }
        },
        required: ['elementId', 'reason']
      }
    }
  },
  required: ['targets']
}

export const DISCOVERY_SYSTEM_INSTRUCTION =
  'You are a universal school portal discovery navigator. Return ONLY a JSON object with key "targets" (array of { "elementId": string, "reason": string }). Use exact E# IDs from <interactive_elements> and never invent IDs.'

/**
 * Universal Discovery Navigator (Zero hardcoded URL regexes):
 * Looks at any school portal's indexed [E1..E120] controls and selects the highest-value
 * tabs, course cards, assignment lists, or external tool links to inspect next.
 */
export async function decideDiscoveryTargets(params: {
  apiKey: string
  backupApiKey?: string
  model: string
  actionMap: UniversalActionMap
  visitedUrls: Set<string>
  maxTargets?: number
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<DiscoveryTarget[]> {
  const maxTargets = params.maxTargets ?? 5
  const unvisited = params.actionMap.elements.filter(
    (e) => !e.href || !params.visitedUrls.has(e.href.split('#')[0])
  )
  if (unvisited.length === 0) return []
  if (isMockSolverEnabled()) {
    return mockDecideDiscoveryTargets(params.signal)
  }

  const elLines = unvisited
    .slice(0, 100)
    .map(
      (e) =>
        `[${e.id}] (${e.role}) "${e.label}"${e.href ? ` -> ${e.href}` : ''}${
          e.context && e.context !== e.label ? ` | ctx: ${e.context}` : ''
        }`
    )
    .join('\n')

  const prompt = [
    `Page: ${params.actionMap.title} (${params.actionMap.url})`,
    `Pick up to ${maxTargets} interactive elements that lead to specific course assignment lists, To-Do/Calendar views, unread announcements, or external homework platforms (e.g. VitalSource, WebAssign, Pearson, McGraw Hill, Gradescope).`,
    'RULES:',
    '- NEVER pick logout, settings, help, profile, accessibility, privacy, or legal links.',
    '- Prefer distinct courses or dedicated Assignments/To-Do/Upcoming/Inbox views so we uncover exact assignment names and due dates.',
    '- Return an empty list if this page already shows all individual assignments directly.',
    '',
    '<interactive_elements>',
    elLines,
    '</interactive_elements>',
    '',
    '<page_excerpt>',
    params.actionMap.pageSummary.slice(0, 4500),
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
        systemInstruction: DISCOVERY_SYSTEM_INSTRUCTION,
        promptText: prompt,
        geminiSchema: DISCOVERY_SCHEMA,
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
      return []
    }
  }

  if (!raw) return []
  try {
    const parsed = parseJsonObject<{ targets?: Array<{ elementId?: string; reason?: string }> }>(raw)
    if (!parsed) return []
    const byId = new Map(unvisited.map((e) => [e.id, e]))
    const out: DiscoveryTarget[] = []
    const seen = new Set<string>()
    for (const t of parsed.targets ?? []) {
      const el = t.elementId ? byId.get(t.elementId) : undefined
      if (!el || seen.has(el.id)) continue
      seen.add(el.id)
      out.push({
        elementId: el.id,
        label: el.label,
        href: el.href,
        reason: String(t.reason || '').trim()
      })
      if (out.length >= maxTargets) break
    }
    return out
  } catch {
    return []
  }
}

const TASK_STEP_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    action: { type: Type.STRING, enum: ['click', 'flag', 'done'] },
    elementId: { type: Type.STRING, description: 'Required when action is "click": exact E# id' },
    reason: { type: Type.STRING }
  },
  required: ['action', 'reason']
}

export const TASK_STEP_SYSTEM_INSTRUCTION =
  'You are a universal interactive task step navigator. Return ONLY a JSON object with keys: "action" ("click" | "flag" | "done"), optional "elementId" (string, exact E# id when action is "click"), and "reason" (string).'

/** How the chooser's prompt opens its stage rules when it is asked to open a writing editor (`goal`). */
const OPEN_WRITING_EDITOR_STAGE = 'STAGE: This task is one written piece:'

/**
 * Whether a model request is the task chooser asked for the control that opens a writing editor
 * (`decideUniversalTaskStep` with `goal: open-writing-editor`). Read from the request the chooser
 * itself builds; the eval's stand-in uses it (eval/llm-tap.ts).
 */
export function isOpenWritingEditorStep(req: { systemInstruction?: string; promptText?: string }): boolean {
  return req.systemInstruction === TASK_STEP_SYSTEM_INSTRUCTION && (req.promptText || '').includes(`\n${OPEN_WRITING_EDITOR_STAGE} `)
}

/** The element ids a chooser request offers (its `<interactive_elements>` block), in the order listed. */
export function taskStepElementIds(promptText: string): string[] {
  const start = promptText.indexOf('\n<interactive_elements>\n')
  const end = promptText.indexOf('\n</interactive_elements>', start + 1)
  if (start < 0 || end < 0) return []
  const out: string[] = []
  for (const line of promptText.slice(start + '\n<interactive_elements>\n'.length, end).split('\n')) {
    const m = /^\[([^\]\s]+)\] \(/.exec(line)
    if (m && !out.includes(m[1])) out.push(m[1])
  }
  return out
}

const WIZARD_NEXT_RE = /\b(next\s*(question|page|step|section)|continue|save\s*&\s*next)\b/i
const WIZARD_EXCLUDE_RE = /\b(previous|back|grades)\b/i

/**
 * Universal Observe -> Decide -> Act Task Navigator:
 * Replaces site-specific button regexes. Works on ANY homework or LMS interface to launch
 * activities, advance multi-step questions, hand off to external tools, or flag unsafe gates.
 */
export async function decideUniversalTaskStep(params: {
  apiKey: string
  backupApiKey?: string
  model: string
  actionMap: UniversalActionMap
  taskTitle: string
  completionMode: PortalCompletionMode
  /**
   * `after-submit`: a control that hands the work in was just clicked (Fill and Submit only); the page
   * may ask to confirm or finish that hand-in, in any language.
   */
  stage: 'before-solve' | 'after-solve' | 'after-submit'
  unansweredCount: number
  /**
   * What the click is for, when the caller knows it: `open-writing-editor` — the task is one written
   * piece (`writingNoun`: "discussion post", "response"…) and no place to write is open yet. The
   * chooser is then asked for the control that opens it; inputs already on the page (a board's
   * search box) are not "questions already visible".
   */
  goal?: { kind: 'open-writing-editor'; writingNoun: string }
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<UniversalTaskDecision> {
  if (params.actionMap.safetyFlag) {
    return { action: 'flag', reason: params.actionMap.safetyFlag }
  }
  if (params.actionMap.elements.length === 0) {
    return { action: 'done', reason: 'No further navigation controls on page.' }
  }
  // A mode that never hands work in has no after-submit step (before the mock: they never differ)
  if (params.stage === 'after-submit' && !executionPolicy(params.completionMode).finalSubmit) {
    return { action: 'done', reason: 'This mode never hands the work in.' }
  }
  if (isMockSolverEnabled()) {
    return mockDecideUniversalTaskStep(params)
  }

  // Deterministic zero-cost fast-path 1 (before-solve): questions already visible on page
  if (params.stage === 'before-solve' && params.unansweredCount > 0 && !params.goal) {
    return { action: 'done', reason: 'Questions already visible on page.' }
  }

  const policy = executionPolicy(params.completionMode)
  // Deterministic zero-cost fast-path 2 (after-solve in a mode that never clicks a persisting control,
  // i.e. Review First / Prepare Only): skip LLM if no wizard next button exists
  if (params.stage === 'after-solve' && !policy.clickPersist) {
    const hasWizardNext = params.actionMap.elements.some((e) => {
      const label = (e.label || '').trim()
      return WIZARD_NEXT_RE.test(label) && !WIZARD_EXCLUDE_RE.test(label)
    })
    if (!hasWizardNext) {
      return {
        action: 'done',
        reason: 'Review First mode — filled answers ready for student review.'
      }
    }
  }

  const titleTokens = params.taskTitle
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2)
  const prioritized = [...params.actionMap.elements].sort((a, b) => {
    const aHay = `${a.label} ${a.context || ''}`.toLowerCase()
    const bHay = `${b.label} ${b.context || ''}`.toLowerCase()
    const aScore = titleTokens.reduce((acc, tk) => acc + (aHay.includes(tk) ? 1 : 0), 0)
    const bScore = titleTokens.reduce((acc, tk) => acc + (bHay.includes(tk) ? 1 : 0), 0)
    return bScore - aScore
  })
  const elLines = prioritized
    .slice(0, 110)
    .map(
      (e) =>
        `[${e.id}] (${e.role}) "${e.label}"${e.href ? ` -> ${e.href}` : ''}`
    )
    .join('\n')

  const modeRules = params.goal
    ? [
        `${OPEN_WRITING_EDITOR_STAGE} the student's own ${params.goal.writingNoun}. The page shows NO place to write it yet (no multi-line text box or rich-text editor is open).`,
        `- Return action="click" with the ONE control that opens the place where the student writes their own ${params.goal.writingNoun} answering the page's main prompt (it may be labelled in any language).`,
        '- Do NOT pick a control that replies to another student\'s entry, a search, sort, filter, subscribe, like, rate or settings control, a link that leaves this page, or anything that submits, posts or saves.',
        '- If no control on the page opens such a place, return action="done".'
      ]
    : params.stage === 'after-submit'
      ? [
          "STAGE: The student's work on this task was just saved or sent with a control that hands work in. The page may now ask to finish or confirm handing in that same work (in any language).",
          '- If the page asks to confirm handing in this same work, or still offers the one control that sends it for grading, return action="click" with that control.',
          '- If the page asks the student to state or agree to something about the work first (that it is their own work, an honor pledge, an integrity statement), return action="flag" with a short reason: only the student agrees to that.',
          '- If the page shows the work is handed in, or offers nothing that finishes handing it in, return action="done".',
          '- NEVER click Cancel, Back, Edit, Remove, Delete, Reset, Clear, Logout, or anything that changes or withdraws the work.'
        ]
      : params.stage === 'before-solve'
      ? [
          'STAGE: Just opened this task page. Currently unanswered inputs visible: ' + params.unansweredCount,
          '- If unanswered questions are ALREADY visible (>0), return action="done" immediately so the solver fills them.',
          '- If this page is a course/platform assignment list or dashboard (e.g. WebAssign, Cengage, Brightspace, Canvas) containing a link or button matching this exact Task title above, return action="click" with that assignment\'s elementId to open it.',
          '- If this is an intro/gate screen with a safe launch button (e.g., "Start Assignment", "Begin", "Resume", "Open Activity", "Launch External Tool", "Load in new window"), return action="click" with that elementId.',
          '- If this is a file-upload-only assignment (no online quiz/text questions to fill), timed proctored exam warning, or login/MFA screen, return action="flag" with a clear reason.'
        ]
      : [
          `STAGE: Finished filling all visible questions on this screen. User completion mode: "${params.completionMode}".`,
          !policy.submitSteps
            ? `- Mode is "${policy.mode}": Do NOT click Submit/Turn In. ONLY click a non-submitting "Next Page" / "Next Question" button if there are clearly more unanswered pages, otherwise return action="done".`
            : !policy.finalSubmit
              ? '- Mode is "submit-steps": If there is a step-unlock or next-part button (e.g., "Submit Answer & Continue", "Check Answer", "Save & Continue", "Next Question", "Continue"), return action="click" on it. Do NOT click the FINAL whole-assignment "Submit Assignment" / "Turn In" button — return action="done" so the user reviews first.'
              : '- Mode is "fill-and-submit": Click the next-step button if more steps remain, OR click the final "Submit Assignment" / "Submit Quiz" / "Turn In" button if all questions are complete. If already submitted/complete, return action="done".',
          '- NEVER click Reset, Clear, Cancel, Delete, Back to Dashboard, or Logout.'
        ]

  const prompt = [
    `Task: ${params.taskTitle}`,
    `Page: ${params.actionMap.title} (${params.actionMap.url})`,
    ...modeRules,
    '',
    '<interactive_elements>',
    elLines,
    '</interactive_elements>',
    '',
    '<page_excerpt>',
    params.actionMap.pageSummary.slice(0, 3500),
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
        systemInstruction: TASK_STEP_SYSTEM_INSTRUCTION,
        promptText: prompt,
        geminiSchema: TASK_STEP_SCHEMA,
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
      return { action: 'done', reason: 'Navigation step skipped.' }
    }
  }

  if (!raw) return { action: 'done', reason: 'No navigation action needed.' }
  try {
    const parsed = parseJsonObject<Partial<UniversalTaskDecision>>(raw)
    if (!parsed) return { action: 'done', reason: 'Step complete' }
    if (parsed.action === 'click' && parsed.elementId) {
      const exists = params.actionMap.elements.some((e) => e.id === parsed.elementId)
      if (exists) {
        return {
          action: 'click',
          elementId: parsed.elementId,
          reason: String(parsed.reason || 'Advancing step')
        }
      }
    }
    if (parsed.action === 'flag') {
      return { action: 'flag', reason: String(parsed.reason || 'Requires manual review') }
    }
    return { action: 'done', reason: String(parsed.reason || 'Step complete') }
  } catch {
    return { action: 'done', reason: 'Step complete' }
  }
}

