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
  executeInLockedTab
} from './transport'

export async function captureBrowserDomSnapshot(): Promise<DomCaptureOutcome> {
  if (process.platform !== 'darwin') {
    return { ok: false, reason: 'unsupported-platform', message: 'Direct DOM bridge is macOS-only.' }
  }

  const target = await detectActiveBrowserTab()
  if (!target) {
    return {
      ok: false,
      reason: 'no-browser',
      message: 'No active Chrome/Safari/Edge/Brave/Arc window detected.'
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
      paymentFieldCount?: number
    }

    return {
      ok: true,
      snapshot: stripSelfTrackingControls(stripNonAnswerControls({
        target,
        url: parsed.url || target.url,
        title: parsed.title || target.title,
        documentText: parsed.documentText || '',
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
      paymentFieldCount?: number
    }
    return stripSelfTrackingControls(stripNonAnswerControls({
      target,
      url: parsed.url || target.url,
      title: parsed.title || target.title,
      documentText: parsed.documentText || '',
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
  visual: DomVisualConfig = DEFAULT_VISUAL
): Promise<DomSingleFillResult> {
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
  signal: AbortSignal
): Promise<{ ok: boolean; label?: string; href?: string; navigated: boolean; url: string; reason?: string }> {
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
  phase: 'launch' | 'advance' | 'final-submit'
): Promise<PortalStepActionOutcome> {
  if (process.platform !== 'darwin') return { kind: 'none' }
  try {
    const raw = await executeInLockedTab(target, buildStepNavigationScript(phase))
    if (!raw) return { kind: 'none' }
    return JSON.parse(raw) as PortalStepActionOutcome
  } catch {
    return { kind: 'none' }
  }
}

/**
 * Click a tagged per-question / per-part submit button (`[data-af-qsubmit="Q#"]`, e.g. WebAssign
 * "Submit Answer", Pearson "Check Answer", McGraw Hill "Submit Part") and wait cleanly for
 * EITHER a full-page form POST reload OR an in-place AJAX DOM update (e.g. answer-wall Part B reveal).
 */
export async function clickBrowserQuestionSubmit(
  target: BrowserTabTarget,
  groupId: string,
  signal: AbortSignal
): Promise<{ ok: boolean; label?: string; updatedDom: boolean; target: BrowserTabTarget }> {
  if (process.platform !== 'darwin' || signal.aborted) {
    return { ok: false, updatedDom: false, target }
  }
  const safeGroup = JSON.stringify(groupId)
  const clickScript = `(function(){
  var gid = ${safeGroup};
  function findBtn(root){
    if(!root || !root.querySelector) return null;
    var hit = root.querySelector('[data-af-qsubmit="' + gid + '"]');
    if(hit) return hit;
    var all = root.querySelectorAll('*');
    for(var i = 0; i < all.length; i++){
      if(all[i].shadowRoot){
        var sh = findBtn(all[i].shadowRoot);
        if(sh) return sh;
      }
      if(all[i].tagName === 'IFRAME'){
        try {
          if(all[i].contentDocument){
            var fh = findBtn(all[i].contentDocument);
            if(fh) return fh;
          }
        } catch(e){}
      }
    }
    return null;
  }
  var btn = findBtn(document);
  if(!btn || btn.disabled) return JSON.stringify({ ok: false });
  var beforeInputs = document.querySelectorAll('input, textarea, select, [contenteditable="true"]').length;
  var beforeTextLen = document.body && document.body.innerText ? document.body.innerText.length : 0;
  var tagOnTopDoc = Boolean(document.querySelector('[data-af-qsubmit="' + gid + '"]'));
  var label = String(btn.innerText || btn.value || btn.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  try { btn.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch(e){}
  var prevOutline = btn.style.outline;
  btn.style.outline = '3px solid #3ecf8e';
  setTimeout(function(){ try { btn.style.outline = prevOutline; } catch(e){} }, 550);
  btn.focus && btn.focus();
  btn.click();
  return JSON.stringify({
    ok: true,
    label: label.slice(0, 80),
    beforeInputs: beforeInputs,
    beforeTextLen: beforeTextLen,
    beforeUrl: window.location.href,
    tagOnTopDoc: tagOnTopDoc
  });
})();`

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
      const probeRaw = await executeInLockedTab(
        target,
        `(function(){
          var btn = document.querySelector('[data-af-qsubmit="${groupId.replace(/"/g, '')}"]');
          var btnTxt = btn ? String(btn.innerText || btn.value || '').toLowerCase() : '';
          var busyText = /submitting|saving|grading|loading|please wait/.test(btnTxt);
          var busyAttr = Boolean(btn && (btn.disabled || btn.getAttribute('aria-busy') === 'true'));
          var spinner = Boolean(document.querySelector('[aria-busy="true"], .loading:not([hidden]), .spinner:not([hidden]), [class*="submitting" i]'));
          return JSON.stringify({
            ready: document.readyState,
            url: window.location.href,
            title: document.title || '',
            inputs: document.querySelectorAll('input, textarea, select, [contenteditable="true"]').length,
            textLen: document.body && document.body.innerText ? document.body.innerText.length : 0,
            hasTag: Boolean(btn),
            isBusy: busyText || busyAttr || spinner
          });
        })()`
      )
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
  answers: DomAnswerAction[]
): Promise<DomFillReport> {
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
