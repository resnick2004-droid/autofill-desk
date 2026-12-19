/**
 * FALLBACK ONLY (roadmap R2): part of the click-navigation course lookup
 * (portal/fallback/reactive-grounding.ts), used for portals with no course connector or when the course
 * tree had nothing for the task. A run whose course-first step handed over a package never calls
 * this; the eval fails a case that does (`fallback-helper`).
 */
import { Type, type Schema } from '@google/genai'
import { detectProviderFromKey, generateStructuredJson } from '../../llm-router'
import { withRateLimitPause } from '../../rate-limit'
import { redactUrlForTrace } from '../../flight-recorder'
import type { PortalScoutLink } from '../types'
import { actWithTicket, classifyControl, gateReadingWalkAddress, gateReadingWalkControl } from '../safety/persist-gate'
import { PAGE_NAVIGATOR_CLICK, PAGE_NAVIGATOR_SNAPSHOT } from '../../browser/page-bundle.generated'
import { pageScriptCall } from '../../browser/page-script-call'

/**
 * AI course navigator — the fallback when rule-based grounding finds no readable course material.
 *
 * Works on layouts we have never seen: each step snapshots the page's clickable elements by their
 * accessibility labels (which school platforms must expose by law), removes anything that could change
 * state (submit/post/delete/start-attempt/log-out/form submits/off-site links), and lets a small model
 * pick ONE action: open up to 3 material pages, click one element that leads toward them, or stop.
 * Bounded (max steps), read-only, and platform-agnostic by construction.
 */

export interface NavItem {
  n: number
  label: string
  href: string
  kind: 'link' | 'expander' | 'tab' | 'button'
  region: 'main' | 'page' | 'nav'
  submit: boolean
  expanded: string
  context: string
}

export interface NavSnapshot {
  url: string
  title: string
  text: string
  items: NavItem[]
}

export interface NavigatorDecision {
  action: 'open' | 'click' | 'stop'
  element: number
  documents: number[]
  reason: string
}

/** Minimal browser surface so the same loop runs on AppleScript tabs and headless test windows. */
export interface NavigatorBrowser {
  /** Read-only page scripts (the snapshot) */
  execute: (js: string) => Promise<string>
  navigate: (url: string) => Promise<boolean>
  /** Scripts that change the page (expanding an entry); defaults to `execute` */
  act?: (js: string) => Promise<string>
  /** Settle wait after an expand; defaults to a real timer */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
}

export type NavigatorDecide = (prompt: { systemInstruction: string; promptText: string; signal: AbortSignal }) => Promise<NavigatorDecision>

export interface AiCourseNavigatorParams {
  browser: NavigatorBrowser
  /** The course home URL: links must stay on this school's site */
  courseUrl: string
  assignmentTitle: string
  courseName: string
  cues: string[]
  alreadyHave: string[]
  /** Specific material still missing, named by the grounding judge (portal/fallback/grounding-judge.ts) */
  lookingFor?: string[]
  maxTargets: number
  signal: AbortSignal
  onLog?: (level: 'info' | 'warn', msg: string) => void
}

export type AiCourseNavigator = (params: AiCourseNavigatorParams) => Promise<PortalScoutLink[]>

const MAX_NAV_STEPS = 5

/** Anything whose label suggests it changes state, posts, starts an attempt or leaves the session. */
const UNSAFE_LABEL_REGEX =
  /\b(submit|turn in|hand in|post|publish|reply|send|e-?mail|compose|delete|remove|drop|unenroll|withdraw|archive|dismiss|unsubscribe|log ?out|sign ?out|log ?off|pay|purchase|buy|checkout|upload|save|edit|accept|agree|confirm|reset|request|enroll|register|record|join|leave|vote|like|follow|share|rate)\b|\b(start|begin|take|resume|retake|continue)\s+(the\s+)?(quiz|exam|test|attempt|assessment|assignment|survey)\b|\bmark(ed)?\s+(as\s+)?(complete|done|read|unread)\b|\b(new|create|add)\s+(post|thread|topic|entry|submission|reply|discussion)\b/i

const UNSAFE_HREF_REGEX =
  /log-?out|sign-?out|logoff|\/delete|\/remove|unenroll|\/submit|submission|attempt|start_?quiz|take_?quiz|checkout|payment|mailto:/i

function siteKey(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    const parts = host.split('.')
    return parts.length <= 2 ? host : parts.slice(-2).join('.')
  } catch {
    return ''
  }
}

/** True for a label that could change state (submit/post/mark done/start attempt/log out…). */
export function isUnsafeNavLabel(label: string, href = ''): boolean {
  if (!label || UNSAFE_LABEL_REGEX.test(label)) return true
  return classifyControl({ label, href }).effect === 'persist'
}

/** Read-only safety gate applied BEFORE the model sees any element. */
export function isSafeNavigationItem(item: NavItem, courseUrl: string): boolean {
  if (item.submit) return false
  if (!item.label || UNSAFE_LABEL_REGEX.test(item.label)) return false
  // The universal persist gate (portal/safety/persist-gate.ts) as a second opinion: never a control that saves.
  if (classifyControl({ label: item.label, href: item.href }).effect === 'persist') return false
  if (item.href) {
    if (!/^https?:\/\//i.test(item.href) || UNSAFE_HREF_REGEX.test(item.href)) return false
    // Stay inside the school's site (course pages, its file host): no off-site browsing
    const course = siteKey(courseUrl)
    if (course && siteKey(item.href) !== course) return false
  }
  return true
}

export function buildNavigatorSnapshotScript(): string {
  return pageScriptCall(PAGE_NAVIGATOR_SNAPSHOT)
}

export function buildNavigatorClickScript(n: number): string {
  return pageScriptCall(PAGE_NAVIGATOR_CLICK, { want: String(n) })
}

export const NAVIGATOR_SYSTEM_INSTRUCTION = `You navigate a student's course website to find the course's own materials for one assignment: the syllabus, the assignment's instructions/rubric, and assigned readings or lecture slides related to it.
You only READ. Every element you are shown is already safe to click.
Each turn you get the current page and a numbered element list. Reply with exactly one action:
- "open": up to 3 element numbers that ARE material pages or files worth reading now (syllabus, a reading, slides, a rubric/instructions page). Only [link] elements can be opened; to see inside an [expander] or [button], use "click".
- "click": ONE element number most likely to lead to or reveal those materials (e.g. Modules, Content, Syllabus, Files, Readings, a week/unit folder, an expandable section).
- "stop": nothing here leads to course materials.
Prefer the syllabus and materials whose titles match the assignment or its course topics. Never pick an element already clicked. Return JSON: {"action": "...", "element": n, "documents": [n,...], "reason": "short"}`

export function formatNavigatorPrompt(params: {
  assignmentTitle: string
  courseName: string
  cues: string[]
  alreadyHave: string[]
  lookingFor?: string[]
  clicked: string[]
  snapshot: NavSnapshot
  safeItems: NavItem[]
}): string {
  const { assignmentTitle, courseName, cues, alreadyHave, lookingFor, clicked, snapshot, safeItems } = params
  const lines = safeItems.map((it) => {
    const extra = [it.expanded ? `expanded=${it.expanded}` : '', it.context ? `in "${it.context}"` : '', it.region === 'nav' ? 'site menu' : '']
      .filter(Boolean)
      .join(', ')
    return `${it.n}. [${it.kind}] ${it.label}${extra ? ` (${extra})` : ''}`
  })
  return [
    `Assignment: ${assignmentTitle}`,
    `Course: ${courseName || 'unknown'}`,
    cues.length ? `Assignment cues: ${cues.slice(0, 6).join('; ')}` : '',
    lookingFor?.length ? `Still needed — find these first: ${lookingFor.slice(0, 4).join('; ')}` : '',
    alreadyHave.length ? `Materials already collected (don't re-open): ${alreadyHave.slice(0, 8).join('; ')}` : '',
    clicked.length ? `Already clicked: ${clicked.join('; ')}` : '',
    `Current page: ${snapshot.title} — ${redactUrlForTrace(snapshot.url)}`,
    `Page text (start): ${snapshot.text.slice(0, 700)}`,
    'Elements:',
    ...lines
  ]
    .filter(Boolean)
    .join('\n')
}

export function parseNavigatorDecision(raw: string): NavigatorDecision {
  try {
    const d = JSON.parse(raw) as Partial<NavigatorDecision>
    const action = d.action === 'open' || d.action === 'click' ? d.action : 'stop'
    return {
      action,
      element: Number.isFinite(Number(d.element)) ? Number(d.element) : 0,
      documents: Array.isArray(d.documents) ? d.documents.map(Number).filter((x) => Number.isFinite(x)) : [],
      reason: String(d.reason || '').slice(0, 160)
    }
  } catch {
    return { action: 'stop', element: 0, documents: [], reason: 'unparseable decision' }
  }
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
  })
}

/** The bounded navigate-and-choose loop, independent of browser transport and model provider. */
export async function runCourseNavigatorLoop(
  params: AiCourseNavigatorParams & { decide: NavigatorDecide; maxSteps?: number; settleMs?: number }
): Promise<PortalScoutLink[]> {
  const { browser, courseUrl, assignmentTitle, courseName, cues, alreadyHave, lookingFor, maxTargets, signal, onLog, decide } = params
  const maxSteps = params.maxSteps ?? MAX_NAV_STEPS
  const settleMs = params.settleMs ?? 2500
  const clicked: string[] = []
  const targets: PortalScoutLink[] = []
  const targetHrefs = new Set<string>()

  for (let step = 1; step <= maxSteps && !signal.aborted && targets.length < maxTargets; step++) {
    let snapshot: NavSnapshot
    try {
      snapshot = JSON.parse(await browser.execute(buildNavigatorSnapshotScript())) as NavSnapshot
    } catch {
      onLog?.('warn', '[Grounding] AI navigator could not read the page')
      break
    }
    const safeItems = snapshot.items.filter(
      (it) => isSafeNavigationItem(it, courseUrl) && !clicked.includes(it.label)
    )
    if (safeItems.length === 0) break

    const decision = await decide({
      systemInstruction: NAVIGATOR_SYSTEM_INSTRUCTION,
      promptText: formatNavigatorPrompt({ assignmentTitle, courseName, cues, alreadyHave, lookingFor, clicked, snapshot, safeItems }),
      signal
    })
    const byN = new Map(safeItems.map((it) => [it.n, it]))

    if (decision.action === 'open') {
      for (const n of decision.documents) {
        const it = byN.get(n)
        if (!it || !it.href || targetHrefs.has(it.href)) continue
        targetHrefs.add(it.href)
        targets.push({ text: it.label, href: it.href, context: it.context })
        if (targets.length >= maxTargets) break
      }
      if (targets.length > 0) {
        onLog?.('info', `[Grounding] AI navigator step ${step}: open ${targets.map((t) => `"${t.text}"`).join(', ')}`)
        break
      }
      // The model asked to "open" something that is an expander/script entry, not a link: clicking
      // it is the only way to see what it holds, so treat it as a click rather than wasting the step.
      const expandable = decision.documents.map((n) => byN.get(n)).find((x) => x && !x.href)
      if (!expandable) {
        onLog?.('info', `[Grounding] AI navigator step ${step}: open (nothing valid)`)
        continue
      }
      decision.action = 'click'
      decision.element = expandable.n
    }
    if (decision.action !== 'click') {
      onLog?.('info', `[Grounding] AI navigator step ${step}: stop (${decision.reason || 'no route to materials'})`)
      break
    }
    const it = byN.get(decision.element)
    if (!it) {
      onLog?.('warn', `[Grounding] AI navigator step ${step}: chose an unavailable element — stopping`)
      break
    }
    clicked.push(it.label)
    onLog?.('info', `[Grounding] AI navigator step ${step}: ${it.href ? 'open' : 'expand'} "${it.label}"`)
    // Course reading is a read-only walk: the same gate as the sweep's, so a pick the classifier
    // cannot place (or one that saves, posts or starts an attempt) is not clicked, and the decision is logged
    if (it.href) {
      const addr = gateReadingWalkAddress(it.href, { path: 'grounding', stage: 'navigator' })
      if (!addr.allowed) {
        onLog?.('warn', `[Grounding] ${addr.reason}`)
        continue
      }
      const ok = await browser.navigate(it.href)
      if (!ok) break
    } else {
      const gate = gateReadingWalkControl(
        // An expander declares its own state (aria-expanded, or a <details> summary): that is what places it as a disclosure
        { label: it.label, context: it.context, role: it.kind === 'tab' ? 'tab' : 'button', ...(it.kind === 'expander' || it.expanded ? { evidence: 'disclosure' as const } : {}) },
        { path: 'grounding', stage: 'navigator' }
      )
      if (!gate.allowed) {
        onLog?.('warn', `[Grounding] ${gate.reason}`)
        continue
      }
      const res = await actWithTicket(gate.ticket, () => (browser.act ?? browser.execute)(buildNavigatorClickScript(it.n))).catch(() => '')
      if (!String(res).includes('clicked')) continue
      await (browser.wait ?? waitMs)(settleMs, signal)
    }
  }
  return targets
}

const DECISION_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    action: { type: Type.STRING, enum: ['open', 'click', 'stop'] },
    element: { type: Type.INTEGER },
    documents: { type: Type.ARRAY, items: { type: Type.INTEGER } },
    reason: { type: Type.STRING }
  },
  required: ['action', 'element', 'documents', 'reason']
}

/** Production navigator on the app's own key (cheap scan-tier model; ≤5 small calls per run). */
export function createAiCourseNavigator(
  apiKey: string | undefined,
  backupApiKey?: string
): ((params: AiCourseNavigatorParams) => Promise<PortalScoutLink[]>) | undefined {
  const key = (apiKey || '').trim()
  if (!key) return undefined
  const decide: NavigatorDecide = async ({ systemInstruction, promptText, signal }) => {
    // Free-tier quotas pause the navigator until the window resets; they never end the lookup.
    const res = await withRateLimitPause(
      () =>
        generateStructuredJson({
          apiKey: key,
          backupApiKey: backupApiKey && backupApiKey.trim() ? backupApiKey : undefined,
          tier: 'turbo',
          taskRole: 'scan',
          systemInstruction,
          promptText,
          geminiSchema: detectProviderFromKey(key) === 'gemini' ? DECISION_SCHEMA : undefined,
          thinkingLevel: 'LOW',
          maxOutputTokens: 512,
          signal
        }),
      signal
    )
    return parseNavigatorDecision(res.text)
  }
  return (params) => runCourseNavigatorLoop({ ...params, decide })
}
