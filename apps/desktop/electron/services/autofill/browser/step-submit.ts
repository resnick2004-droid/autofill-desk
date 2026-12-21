import { requireTicket, type GateTicket } from '../portal/safety/action-gate'
import { buildClickNavElementScript, buildStepNavigationScript } from '../portal/mission/page-scripts'
import type { PortalStepActionOutcome } from '../portal/types'
import {
  DEFAULT_VISUAL,
  type BrowserTabTarget,
  type DomAnswerAction,
  type DomAnsweredControl,
  type DomCaptureOutcome,
  type DomFieldDescriptor,
  type DomFigureDescriptor,
  type DomFillReport,
  type DomPageSnapshot,
  type DomSingleFillResult,
  type DomStepSubmitGroup,
  type DomVisualConfig
} from './types'
import { buildExtractorScript } from './dom-extractor'
import { PAGE_PAGE_ERRORS, PAGE_QUESTION_SUBMIT_CLICK, PAGE_QUESTION_SUBMIT_PROBE } from './page-bundle.generated'
import { pageScriptCall } from './page-script-call'
import { isMockBrowserEnabled, mockBrowser } from '../mock-browser'
import { stripSelfTrackingControls } from '../portal/safety/self-tracking'
import { stripNonAnswerControls } from '../portal/safety/non-answer-controls'
import {
  buildFillerScript,
  buildSingleFieldAnimateStartScript,
  buildSingleFieldVerifyScript
} from './dom-writer'
import {
  classifyAppleScriptError,
  detectActiveBrowserTab,
  detectActiveExternalBrowserTab,
  executeInLockedTab,
  getActiveBrowserTransport
} from './transport'
import { isEvalMode } from '../eval/eval-mode'

export async function captureBrowserDomSnapshot(): Promise<DomCaptureOutcome> {
  if (process.platform !== 'darwin') {
    return { ok: false, reason: 'unsupported-platform', message: 'Direct DOM bridge is macOS-only.' }
  }

  let target = await detectActiveBrowserTab()
  // In default `app-browser` mode, `"Fill this page"` should also work cleanly on whatever page
  // the student has open in Chrome/Safari/Arc/Brave/Edge if no app-browser tab is active.
  if (!target && getActiveBrowserTransport() === 'app-browser' && !isEvalMode() && !isMockBrowserEnabled()) {
    target = await detectActiveExternalBrowserTab()
  }
  if (!target) {
    return {
      ok: false,
      reason: 'no-browser',
      message: 'No active browser tab detected — open an assignment page in Chrome, Safari, or AutoFill Desk first.'
    }
  }

  if (/^(chrome|chrome-extension|about|edge|brave|arc|safari-extension):/i.test(target.url)) {
    return {
      ok: false,
      reason: 'restricted-page',
      browserName: target.appName,
      message: `Cannot read internal browser page (${target.url}).`
    }
  }

  try {
    const rawJson = await executeInLockedTab(target, buildExtractorScript())
    if (!rawJson) {
      return {
        ok: false,
        reason: 'error',
        browserName: target.appName,
        message: 'Browser returned an empty DOM snapshot.'
      }
    }

    const parsed = JSON.parse(rawJson) as {
      url?: string
      title?: string
      documentText?: string
      contentText?: string
      fields?: DomFieldDescriptor[]
      figures?: DomFigureDescriptor[]
      totalControlsOnPage?: number
      alreadyAnsweredCount?: number
      answeredControls?: DomAnsweredControl[]
      embeddedFrames?: DomPageSnapshot['embeddedFrames']
      stepSubmitGroups?: DomStepSubmitGroup[]
      pageInstructions?: string
      hasFinalSubmit?: boolean
      hasFileUpload?: boolean
      hasTimer?: boolean
      paymentFieldCount?: number
    }

    return {
      ok: true,
      snapshot: stripSelfTrackingControls(stripNonAnswerControls({
        target,
        url: parsed.url || target.url,
        title: parsed.title || target.title,
        documentText: parsed.documentText || '',
        ...(typeof parsed.contentText === 'string' ? { contentText: parsed.contentText } : {}),
        fields: Array.isArray(parsed.fields) ? parsed.fields : [],
        figures: Array.isArray(parsed.figures) ? parsed.figures : [],
        totalControlsOnPage: Number(parsed.totalControlsOnPage) || 0,
        alreadyAnsweredCount: Number(parsed.alreadyAnsweredCount) || 0,
        answeredControls: Array.isArray(parsed.answeredControls) ? parsed.answeredControls : [],
        embeddedFrames: parsed.embeddedFrames && Array.isArray(parsed.embeddedFrames.frames) ? parsed.embeddedFrames : undefined,
        stepSubmitGroups: Array.isArray(parsed.stepSubmitGroups) ? parsed.stepSubmitGroups : [],
        ...(typeof parsed.pageInstructions === 'string' && parsed.pageInstructions.trim() ? { pageInstructions: parsed.pageInstructions } : {}),
        hasFinalSubmit: Boolean(parsed.hasFinalSubmit),
        hasFileUpload: Boolean(parsed.hasFileUpload),
        ...(parsed.hasTimer ? { hasTimer: true } : {}),
        paymentFieldCount: Number(parsed.paymentFieldCount) || 0
      }))
    }
  } catch (error) {
    return classifyAppleScriptError(error, target.appName)
  }
}

export async function recaptureBrowserDomSnapshot(
  target: BrowserTabTarget
): Promise<DomPageSnapshot | null> {
  try {
    const rawJson = await executeInLockedTab(target, buildExtractorScript())
    if (!rawJson) return null
    const parsed = JSON.parse(rawJson) as {
      url?: string
      title?: string
      documentText?: string
      contentText?: string
      fields?: DomFieldDescriptor[]
      figures?: DomFigureDescriptor[]
      totalControlsOnPage?: number
      alreadyAnsweredCount?: number
      answeredControls?: DomAnsweredControl[]
      embeddedFrames?: DomPageSnapshot['embeddedFrames']
      stepSubmitGroups?: DomStepSubmitGroup[]
      pageInstructions?: string
      hasFinalSubmit?: boolean
      hasFileUpload?: boolean
      hasTimer?: boolean
      paymentFieldCount?: number
    }
    return stripSelfTrackingControls(stripNonAnswerControls({
      target,
      url: parsed.url || target.url,
      title: parsed.title || target.title,
      documentText: parsed.documentText || '',
      ...(typeof parsed.contentText === 'string' ? { contentText: parsed.contentText } : {}),
      fields: Array.isArray(parsed.fields) ? parsed.fields : [],
      figures: Array.isArray(parsed.figures) ? parsed.figures : [],
      totalControlsOnPage: Number(parsed.totalControlsOnPage) || 0,
      alreadyAnsweredCount: Number(parsed.alreadyAnsweredCount) || 0,
      answeredControls: Array.isArray(parsed.answeredControls) ? parsed.answeredControls : [],
      embeddedFrames: parsed.embeddedFrames && Array.isArray(parsed.embeddedFrames.frames) ? parsed.embeddedFrames : undefined,
      stepSubmitGroups: Array.isArray(parsed.stepSubmitGroups) ? parsed.stepSubmitGroups : [],
      ...(typeof parsed.pageInstructions === 'string' && parsed.pageInstructions.trim() ? { pageInstructions: parsed.pageInstructions } : {}),
      hasFinalSubmit: Boolean(parsed.hasFinalSubmit),
      hasFileUpload: Boolean(parsed.hasFileUpload),
        ...(parsed.hasTimer ? { hasTimer: true } : {}),
      paymentFieldCount: Number(parsed.paymentFieldCount) || 0
    }))
  } catch {
    return null
  }
}


export async function applyBrowserDomAnswerAnimated(
  target: BrowserTabTarget,
  answer: DomAnswerAction,
  signal: AbortSignal,
  ticket: GateTicket,
  visual: DomVisualConfig = DEFAULT_VISUAL
): Promise<DomSingleFillResult> {
  requireTicket(ticket, 'answer')
  if (signal.aborted) return { ok: false, id: answer.id, value: '', reason: 'Cancelled' }
  if (answer.action === 'skip') return { ok: false, id: answer.id, value: '', reason: 'Skipped' }

  // 1. Kick off smooth in-page scroll, glow highlight, and character-by-character typing
  const startRaw = await executeInLockedTab(
    target,
    buildSingleFieldAnimateStartScript(answer, visual)
  )
  if (!startRaw) {
    return { ok: false, id: answer.id, value: '', reason: 'No response from browser' }
  }

  const startInfo = JSON.parse(startRaw) as { ok?: boolean; durationMs?: number; reason?: string }
  if (!startInfo.ok) {
    return { ok: false, id: answer.id, value: '', reason: startInfo.reason || 'Element not found' }
  }

  // Wait for the in-page typing animation + green verified flash to finish (abortable anytime)
  const waitMs = Math.max(visual.speed === 'instant' ? 60 : 140, Math.min(2400, Number(startInfo.durationMs) || 260))
  await new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const onAbort = (): void => {
      clearTimeout(t)
      resolve()
    }
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, waitMs)
    signal.addEventListener('abort', onAbort, { once: true })
  })

  if (signal.aborted) return { ok: false, id: answer.id, value: '', reason: 'Cancelled' }

  // 2. Read back verified status & final DOM value from the browser
  const verifyRaw = await executeInLockedTab(target, buildSingleFieldVerifyScript(answer))
  if (!verifyRaw) {
    return { ok: false, id: answer.id, value: '', reason: 'Could not verify field' }
  }
  const verified = JSON.parse(verifyRaw) as Partial<DomSingleFillResult>
  return {
    ok: verified.ok === true,
    id: answer.id,
    value: typeof verified.value === 'string' ? verified.value : '',
    reason: typeof verified.reason === 'string' ? verified.reason : undefined
  }
}


export async function clickBrowserNavElement(
  target: BrowserTabTarget,
  elementId: string,
  signal: AbortSignal,
  ticket: GateTicket
): Promise<{ ok: boolean; label?: string; href?: string; navigated: boolean; url: string; reason?: string }> {
  requireTicket(ticket, 'click', elementId)
  if (process.platform !== 'darwin' || signal.aborted) {
    return { ok: false, navigated: false, url: target.url, reason: 'Unavailable' }
  }
  const prevUrl = target.url
  // eval seam (docs/quality/process.md §0): in the dev mock browser an offline eval run may replay a
  // saved after-click state for this click (mock-browser.ts MockClickInterceptor); never in the product
  if (isMockBrowserEnabled()) {
    const taken = await mockBrowser.interceptClick(elementId)
    if (taken) return { ok: true, label: taken.label || undefined, navigated: true, url: taken.url }
  }
  try {
    const raw = await executeInLockedTab(target, buildClickNavElementScript(elementId))
    const parsed = raw
      ? (JSON.parse(raw) as { ok?: boolean; label?: string; href?: string; reason?: string })
      : { ok: false, reason: 'No response' }
    if (!parsed.ok) {
      return { ok: false, navigated: false, url: prevUrl, reason: parsed.reason }
    }

    // Wait briefly for navigation or SPA DOM settle
    const waitMs = parsed.href && parsed.href !== prevUrl ? 1800 : 800
    await new Promise<void>((r) => {
      if (signal.aborted) return r()
      const onAbort = (): void => {
        clearTimeout(t)
        r()
      }
      const t = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        r()
      }, waitMs)
      signal.addEventListener('abort', onAbort, { once: true })
    })

    let nextUrl = prevUrl
    try {
      const cur = await executeInLockedTab(target, `window.location.href`)
      if (cur) nextUrl = cur
    } catch {
      // Mid-load
    }
    return {
      ok: true,
      label: parsed.label,
      href: parsed.href,
      navigated: nextUrl !== prevUrl,
      url: nextUrl
    }
  } catch (error) {
    return {
      ok: false,
      navigated: false,
      url: prevUrl,
      reason: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function runBrowserStepNavigation(
  target: BrowserTabTarget,
  phase: 'launch' | 'advance' | 'final-submit',
  ticket: GateTicket
): Promise<PortalStepActionOutcome> {
  requireTicket(ticket, phase === 'final-submit' ? 'final-submit' : 'click')
  if (process.platform !== 'darwin') return { kind: 'none' }
  try {
    const raw = await executeInLockedTab(target, buildStepNavigationScript(phase))
    if (!raw) return { kind: 'none' }
    return JSON.parse(raw) as PortalStepActionOutcome
  } catch {
    return { kind: 'none' }
  }
}

/** How long the page is watched after a hand-in click for an error it draws in reply; a slower reply is missed and the course's record decides. */
export const HAND_IN_ERROR_WAIT_MS = 3_000
const HAND_IN_ERROR_POLL_MS = 400

/**
 * The first error message the page shows (page-scripts/src/submit/page-error.ts), read again every
 * `HAND_IN_ERROR_POLL_MS` for up to `waitMs` so an error drawn after a click is seen; null when
 * none shows. A page that cannot be read (mid-navigation) is read again on the next pass.
 */
export async function readBrowserPageError(target: BrowserTabTarget, signal: AbortSignal, waitMs: number): Promise<string | null> {
  const deadline = Date.now() + waitMs
  for (;;) {
    if (signal.aborted) return null
    try {
      const raw = await executeInLockedTab(target, pageScriptCall(PAGE_PAGE_ERRORS))
      const messages = raw ? (JSON.parse(raw) as { messages?: string[] }).messages : undefined
      if (messages && messages.length > 0) return messages[0]
    } catch {
      /* mid-navigation: no page to read on this pass */
    }
    if (Date.now() + HAND_IN_ERROR_POLL_MS > deadline) return null
    await new Promise<void>((r) => setTimeout(r, HAND_IN_ERROR_POLL_MS))
  }
}

/**
 * The click of a question block's own submit control (`[data-af-qsubmit="<group>"]`, searched
 * through open shadow roots and same-origin frames): outlines it, focuses and clicks it once.
 * In-page code: page-scripts/src/submit/question-submit.ts. Only `clickBrowserQuestionSubmit` runs it.
 */
function buildQuestionSubmitClickScript(groupId: string): string {
  return pageScriptCall(PAGE_QUESTION_SUBMIT_CLICK, { gid: groupId })
}

/**
 * The page state read while a question submit is answered (ready state, address, controls, text
 * length, whether the stamped control is still there, a busy page). Reads only. The group id is
 * matched with its double quotes removed, as the string script did.
 */
function buildQuestionSubmitProbeScript(groupId: string): string {
  return pageScriptCall(PAGE_QUESTION_SUBMIT_PROBE, { gid: groupId.replace(/"/g, '') })
}

/**
 * Click a tagged per-question / per-part submit button (`[data-af-qsubmit="Q#"]`, e.g. WebAssign
 * "Submit Answer", Pearson "Check Answer", McGraw Hill "Submit Part") and wait cleanly for
 * EITHER a full-page form POST reload OR an in-place AJAX DOM update (e.g. answer-wall Part B reveal).
 */
export async function clickBrowserQuestionSubmit(
  target: BrowserTabTarget,
  groupId: string,
  signal: AbortSignal,
  ticket: GateTicket
): Promise<{ ok: boolean; label?: string; updatedDom: boolean; target: BrowserTabTarget }> {
  requireTicket(ticket, 'question-submit', groupId)
  if (process.platform !== 'darwin' || signal.aborted) {
    return { ok: false, updatedDom: false, target }
  }
  const clickScript = buildQuestionSubmitClickScript(groupId)

  let clicked: {
    ok?: boolean
    label?: string
    beforeInputs?: number
    beforeTextLen?: number
    beforeUrl?: string
    tagOnTopDoc?: boolean
  } = {}
  try {
    const raw = await executeInLockedTab(target, clickScript)
    if (raw) clicked = JSON.parse(raw)
  } catch {
    return { ok: false, updatedDom: false, target }
  }
  if (!clicked.ok) return { ok: false, updatedDom: false, target }

  // Wait cleanly for EITHER a full-page form POST reload (common on WebAssign/Brightspace/Moodle)
  // OR an in-place AJAX submission update. NEVER return while a submit button is disabled or
  // "Submitting..." / "Saving..." is visible, otherwise the next question's click can abort an in-flight POST!
  const startedAt = Date.now()
  const deadline = startedAt + 16_000
  let sawReload = false
  let updatedDom = false
  let stableCompleteHits = 0
  let latestUrl = target.url
  let latestTitle = target.title

  while (!signal.aborted && Date.now() < deadline) {
    await new Promise<void>((r) => {
      if (signal.aborted) return r()
      const onAbort = (): void => {
        clearTimeout(t)
        r()
      }
      const t = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        r()
      }, 320)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    if (signal.aborted) break

    try {
      const probeRaw = await executeInLockedTab(target, buildQuestionSubmitProbeScript(groupId))
      const p = JSON.parse(probeRaw) as {
        ready?: string
        url?: string
        title?: string
        inputs?: number
        textLen?: number
        hasTag?: boolean
        isBusy?: boolean
      }
      if (p.ready !== 'complete' || !p.url || p.url === 'about:blank') {
        sawReload = true
        stableCompleteHits = 0
        continue
      }
      latestUrl = p.url || latestUrl
      latestTitle = p.title || latestTitle

      // Never return while the page is actively submitting/loading!
      if (p.isBusy) {
        sawReload = true
        stableCompleteHits = 0
        continue
      }

      const tagDisappeared = Boolean(clicked.tagOnTopDoc) && !p.hasTag
      const urlChanged = Boolean(clicked.beforeUrl && p.url !== clicked.beforeUrl)
      const inputsChanged = typeof p.inputs === 'number' && p.inputs !== clicked.beforeInputs
      const textChanged = typeof p.textLen === 'number' && Math.abs(p.textLen - (clicked.beforeTextLen ?? 0)) > 20

      // Full reload completed (our data-af-qsubmit tag was wiped by fresh HTML load!)
      if (tagDisappeared || sawReload || urlChanged) {
        updatedDom = true
        stableCompleteHits += 1
        if (stableCompleteHits >= 2) {
          await new Promise((r) => setTimeout(r, 350))
          break
        }
        continue
      }

      // Pure AJAX in-place update (no reload): wait at least 2.4s from click AND confirm not busy
      // so a slower full-POST server response (taking 1.5-2.5s before starting unload) is NEVER cut off!
      if ((inputsChanged || textChanged) && Date.now() - startedAt >= 2400) {
        updatedDom = true
        stableCompleteHits += 1
        if (stableCompleteHits >= 2) {
          await new Promise((r) => setTimeout(r, 300))
          break
        }
        continue
      }

      // Silent fallback after 5.0s if neither reload nor DOM change occurred
      if (Date.now() - startedAt >= 5000) {
        break
      }
    } catch {
      // Page mid-reload after form POST — keep polling until new page is ready!
      sawReload = true
      stableCompleteHits = 0
    }
  }

  return {
    ok: true,
    label: clicked.label,
    updatedDom,
    target: { ...target, url: latestUrl, title: latestTitle }
  }
}

/** List every open tab in the target browser's window (used to read already-open external tabs & detect new LTI tabs) */

export async function applyBrowserDomAnswers(
  target: BrowserTabTarget,
  answers: DomAnswerAction[],
  ticket: GateTicket
): Promise<DomFillReport> {
  requireTicket(ticket, 'answer')
  if (answers.length === 0) return { filled: [], failed: [] }

  const rawJson = await executeInLockedTab(target, buildFillerScript(answers))
  if (!rawJson) {
    return {
      filled: [],
      failed: answers.map((a) => ({ id: a.id, reason: 'No confirmation returned from browser' }))
    }
  }

  const parsed = JSON.parse(rawJson) as Partial<DomFillReport>
  return {
    filled: Array.isArray(parsed.filled) ? parsed.filled : [],
    failed: Array.isArray(parsed.failed) ? parsed.failed : []
  }
}

// =============================================================================
// In-page JavaScript: DOM Extractor & Verified Filler
// =============================================================================

/**
 * Walks the active webpage (plus same-origin iframes and open Shadow Roots),
 * extracts clean reading-order text (including tables and MathJax/KaTeX formulas),
 * tags every unanswered control with `data-af-id`, and returns compact JSON.
 */
