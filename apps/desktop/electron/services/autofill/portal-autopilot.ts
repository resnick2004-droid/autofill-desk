import { writeFileSync } from 'fs'
import { join } from 'path'
import { app, shell } from 'electron'
import { GoogleGenAI, ThinkingLevel, Type, type Schema } from '@google/genai'
import type {
  CourseWorkLocation,
  PortalCompletionMode,
  PortalItemBucket,
  PortalItemImportance,
  PortalMissionItem,
  PortalMissionPlan,
  PortalPacingMode,
  PortalSuggestedAction,
  WritingVoiceProfile
} from '@copilot/shared'
import type { DomPageSnapshot } from './browser-dom'
import {
  computeRateLimitWaitMs,
  isRateLimitError,
  isTransientOverload,
  MAX_RATE_LIMIT_WAITS,
  waitWithCountdown
} from './rate-limit'
import { buildWritingVoiceBlock } from './voice-engine'

export interface PortalScoutLink {
  text: string
  href: string
  context: string
}

export interface PortalScoutSnapshot {
  url: string
  title: string
  pageText: string
  links: PortalScoutLink[]
  formControlCount: number
  hasPasswordInput?: boolean
}

export interface PortalStepActionOutcome {
  kind: 'clicked' | 'gate-flagged' | 'none'
  label?: string
  reason?: string
}

export interface UniversalNavElement {
  id: string
  role: 'link' | 'button' | 'tab' | 'card' | 'iframe'
  label: string
  href: string
  context: string
}

export interface UniversalActionMap {
  url: string
  title: string
  pageSummary: string
  elements: UniversalNavElement[]
  safetyFlag: string | null
}

export interface DiscoveryTarget {
  elementId: string
  label: string
  href: string
  reason: string
}

export interface UniversalTaskDecision {
  action: 'click' | 'flag' | 'done'
  elementId?: string
  reason: string
}

const VALID_IMPORTANCE = new Set<PortalItemImportance>(['critical', 'high', 'standard', 'fyi'])
const VALID_BUCKETS = new Set<PortalItemBucket>(['task', 'upcoming', 'action_needed', 'note'])
const VALID_MODES = new Set<PortalCompletionMode>(['fill-and-review', 'submit-steps', 'fill-and-submit'])

/**
 * Async in-page scroll sweep for Study Browser: smoothly scrolls main window AND
 * any large scrollable inner pane (e.g. Outlook/Gmail/Canvas/Blackboard) top-to-bottom
 * so lazy-loaded To-Do lists, emails, and assignments render completely before extraction.
 */
export function buildPortalScrollSweepScript(): string {
  return `(async function(){
  function wait(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
  var origY = window.scrollY || 0;
  var docH = Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0);
  var vh = Math.max(400, window.innerHeight || 800);
  var maxSteps = Math.min(12, Math.ceil(docH / (vh * 0.85)));
  for(var i = 1; i <= maxSteps; i++){
    window.scrollTo(0, Math.min(docH, Math.round(i * vh * 0.85)));
    await wait(160);
    docH = Math.max(docH, document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0);
  }
  window.scrollTo(0, origY);

  // Also sweep the largest scrollable inner container (handles Gmail, Outlook, Blackboard Ultra, VitalSource)
  var bestPane = null;
  var bestExtra = 0;
  document.querySelectorAll('main, [role="main"], section, div').forEach(function(el){
    if(el === document.body || el === document.documentElement) return;
    var cs = window.getComputedStyle(el);
    if(!cs) return;
    if(cs.overflowY === 'auto' || cs.overflowY === 'scroll'){
      var extra = el.scrollHeight - el.clientHeight;
      if(el.clientHeight >= 260 && extra > 120 && extra > bestExtra){
        bestExtra = extra;
        bestPane = el;
      }
    }
  });
  if(bestPane){
    var origPaneTop = bestPane.scrollTop;
    var paneH = bestPane.scrollHeight;
    var paneSteps = Math.min(10, Math.ceil(paneH / Math.max(300, bestPane.clientHeight * 0.85)));
    for(var j = 1; j <= paneSteps; j++){
      bestPane.scrollTop = Math.min(paneH, Math.round(j * bestPane.clientHeight * 0.85));
      await wait(160);
      paneH = Math.max(paneH, bestPane.scrollHeight);
    }
    bestPane.scrollTop = origPaneTop;
  }
  await wait(120);
  return 'ok';
})();`
}

/**
 * Universal, portal-agnostic extractor: reads ALL visible text top-to-bottom (main doc +
 * Shadow DOM + same-origin iframes), hoists To-Do/Upcoming/Sidebar widgets, and captures
 * every clickable link with full surrounding row/card context.
 */
export function buildPortalScoutScript(): string {
  return `(function(){
  function cleanInline(s){ return String(s || '').replace(/\\u00a0/g, ' ').replace(/[ \\t\\r\\n]+/g, ' ').trim(); }
  function cleanMultiline(s){
    return String(s || '')
      .replace(/\\u00a0/g, ' ')
      .replace(/\\r\\n?/g, '\\n')
      .split('\\n')
      .map(function(line){ return line.replace(/\\t+/g, ' | ').replace(/ {2,}/g, ' ').trim(); })
      .filter(Boolean)
      .join('\\n');
  }
  function isHidden(el){
    if(!el || el.nodeType !== 1) return true;
    if(el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var cs = win.getComputedStyle(el);
    return !cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0';
  }

  // Walk main document + open Shadow Roots + same-origin iframes so modern LMS widgets are never missed
  var roots = [document];
  function collectRoots(root){
    try {
      var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for(var i = 0; i < all.length; i++){
        var el = all[i];
        if(el.shadowRoot){
          roots.push(el.shadowRoot);
          collectRoots(el.shadowRoot);
        }
        if(el.tagName === 'IFRAME'){
          try {
            if(el.contentDocument && el.contentDocument.body){
              roots.push(el.contentDocument);
              collectRoots(el.contentDocument);
            }
          } catch(e){}
        }
      }
    } catch(e){}
  }
  collectRoots(document);

  var formControlCount = 0;
  var hasPasswordInput = false;
  var links = [];
  var seenHref = new Set();
  var prioritySections = [];
  var structuredTables = [];

  for(var r = 0; r < roots.length; r++){
    var root = roots[r];
    if(!root.querySelectorAll) continue;

    root.querySelectorAll('input, textarea, select, [contenteditable="true"]').forEach(function(el){
      if(isHidden(el)) return;
      if(el.tagName === 'INPUT'){
        var t = (el.type || 'text').toLowerCase();
        if(t === 'password'){ hasPasswordInput = true; return; }
        if(['hidden','submit','button','reset','image','search'].indexOf(t) >= 0) return;
      }
      var nav = el.closest && el.closest('nav, [role="search"]');
      if(nav) return;
      formControlCount++;
    });

    // Preserve leaf structured assignment tables (skip outer layout wrappers that contain nested tables)
    root.querySelectorAll('table, [role="table"], [role="grid"]').forEach(function(tbl){
      if(isHidden(tbl)) return;
      if(tbl.tagName === 'TABLE' && tbl.querySelector('table')) return;
      var rows = tbl.querySelectorAll('tr, [role="row"]');
      if(!rows || rows.length < 2) return;
      var formatted = [];
      for(var ri = 0; ri < rows.length && ri < 80; ri++){
        var row = rows[ri];
        if(isHidden(row)) continue;
        var cells = row.querySelectorAll('th, td, [role="columnheader"], [role="cell"], [role="gridcell"]');
        var parts = [];
        var nonEmpty = 0;
        for(var ci = 0; ci < cells.length; ci++){
          var cellTxt = cleanInline(cells[ci].innerText || cells[ci].textContent || '');
          if(cellTxt) nonEmpty++;
          parts.push(cellTxt ? cellTxt.slice(0, 140) : '—');
        }
        if(nonEmpty >= 2) formatted.push(parts.join(' | '));
      }
      if(formatted.length >= 2){
        structuredTables.push(formatted.join('\\n').slice(0, 6000));
      }
    });

    // Hoist To-Do, Upcoming, Due, and Sidebar panels to the top with line breaks preserved
    root.querySelectorAll('aside, [class*="todo" i], [id*="todo" i], [class*="upcoming" i], [class*="planner" i], [aria-label*="to do" i], [aria-label*="coming up" i]').forEach(function(sec){
      if(isHidden(sec)) return;
      var txt = cleanMultiline(sec.innerText || sec.textContent || '');
      if(txt.length >= 20 && txt.length <= 5000){
        prioritySections.push(txt);
      }
    });

    root.querySelectorAll('a[href]').forEach(function(a){
      if(isHidden(a)) return;
      var href = a.href || '';
      if(!href || !/^https?:\\/\\//i.test(href)) return;
      if(href === window.location.href || href.endsWith('#')) return;
      var text = cleanInline(a.innerText || a.textContent || a.getAttribute('aria-label') || '');
      if(!text || text.length < 2) return;
      var card = a.closest('tr, [role="row"], li, article, [class*="todo" i], [class*="planner" i], [class*="assignment" i], [class*="upcoming" i], [class*="card" i], section');
      var ctx = '';
      if(card && (card.tagName === 'TR' || card.getAttribute('role') === 'row')){
        var rowCells = card.querySelectorAll('th, td, [role="cell"], [role="gridcell"]');
        var cParts = [];
        for(var k = 0; k < rowCells.length; k++){
          var ct = cleanInline(rowCells[k].innerText || rowCells[k].textContent || '');
          if(ct) cParts.push(ct);
        }
        ctx = cParts.join(' | ');
      } else if(card){
        ctx = cleanInline(card.innerText || card.textContent || '');
      }
      if(ctx.length < text.length + 12 && a.parentElement && a.parentElement.parentElement){
        ctx = cleanInline(a.parentElement.parentElement.innerText || a.parentElement.parentElement.textContent || '');
      }
      ctx = (ctx || text).slice(0, 320);
      var key = href + '|' + text.slice(0, 60);
      if(seenHref.has(key)) return;
      seenHref.add(key);
      links.push({ text: text.slice(0, 140), href: href, context: ctx });
    });
  }

  // Collect visible text from open Shadow Roots & same-origin iframes with line breaks preserved!
  var shadowChunks = [];
  var seenShadow = new Set();
  for(var sIdx = 1; sIdx < roots.length; sIdx++){
    var sRoot = roots[sIdx];
    try {
      var rawTxt = sRoot.body ? (sRoot.body.innerText || sRoot.body.textContent || '') : (sRoot.textContent || '');
      var cleaned = cleanMultiline(rawTxt);
      if(cleaned.length >= 16 && !seenShadow.has(cleaned.slice(0, 120))){
        seenShadow.add(cleaned.slice(0, 120));
        shadowChunks.push(cleaned.slice(0, 2500));
      }
    } catch(e){}
  }

  var tableBlock = structuredTables.length ? '[STRUCTURED ASSIGNMENT TABLES (COLUMNS SEPARATED BY |)]\\n' + Array.from(new Set(structuredTables)).join('\\n---\\n').slice(0, 12000) + '\\n\\n' : '';
  var hoisted = prioritySections.length ? '[PRIORITY TO-DO & SIDEBAR WIDGETS]\\n' + Array.from(new Set(prioritySections)).join('\\n---\\n').slice(0, 8000) + '\\n\\n' : '';
  var shadowText = shadowChunks.length ? '[EMBEDDED WIDGETS & SHADOW DOM]\\n' + shadowChunks.join('\\n---\\n').slice(0, 9000) + '\\n\\n' : '';
  var bodyText = cleanMultiline(document.body ? document.body.innerText : '').slice(0, 16000);
  var pageText = (tableBlock + hoisted + shadowText + '[FULL PAGE TOP-TO-BOTTOM]\\n' + bodyText).slice(0, 36000);
  return JSON.stringify({
    url: window.location.href,
    title: document.title || '',
    pageText: pageText,
    links: links.slice(0, 200),
    formControlCount: formControlCount,
    hasPasswordInput: hasPasswordInput
  });
})();`
}

/** Identify distinct course homepage URLs on a portal dashboard for optional Deep Course Scan */
export function extractCourseLinks(scout: PortalScoutSnapshot, maxCourses = 6): PortalScoutLink[] {
  const seen = new Set<string>()
  const out: PortalScoutLink[] = []
  for (const link of scout.links) {
    if (out.length >= maxCourses) break
    const isCourseUrl =
      /\/courses?\/[^/?#]+(?:\/?$|\?)/i.test(link.href) ||
      /course_id=|courseid=|\/d2l\/home\/\d+/i.test(link.href)
    if (!isCourseUrl) continue
    const cleanHref = link.href.split('#')[0]
    if (seen.has(cleanHref)) continue
    seen.add(cleanHref)
    out.push(link)
  }
  return out
}

/**
 * Parse an item's due date (preferring structured ISO `dueAt`, falling back to `dueLabel`)
 * into a comparable epoch timestamp in ms (Infinity when no due date is present).
 */
export function parsePortalDueTimestamp(
  dueAt?: string,
  dueLabel?: string,
  nowMs = Date.now()
): number {
  const tryIso = (s?: string): number | null => {
    if (!s) return null
    const clean = s.trim()
    if (!clean) return null
    const m = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/)
    if (!m) return null
    const y = Number(m[1])
    const mo = Number(m[2]) - 1
    const d = Number(m[3])
    const hr = m[4] !== undefined ? Number(m[4]) : 23
    const min = m[5] !== undefined ? Number(m[5]) : 59
    const dt = new Date(y, mo, d, hr, min, 0)
    return Number.isNaN(dt.getTime()) ? null : dt.getTime()
  }

  const isoTs = tryIso(dueAt)
  if (isoTs !== null) return isoTs

  const raw = (dueLabel || '').trim()
  if (!raw) return Number.POSITIVE_INFINITY
  const lower = raw.toLowerCase()
  const now = new Date(nowMs)

  if (/\b(overdue|past due|missing)\b/.test(lower)) {
    return nowMs - 60_000
  }

  const extractTime = (txt: string): [number, number] => {
    const tm = txt.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
    if (!tm) return [23, 59]
    let h = Number(tm[1])
    const mi = tm[2] ? Number(tm[2]) : 0
    const mer = tm[3].toLowerCase()
    if (mer === 'pm' && h < 12) h += 12
    if (mer === 'am' && h === 12) h = 0
    return [h, mi]
  }

  if (/\b(today|tonight)\b/.test(lower)) {
    const [h, mi] = extractTime(lower)
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, mi, 0).getTime()
  }
  if (/\btomorrow\b/.test(lower)) {
    const [h, mi] = extractTime(lower)
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, h, mi, 0).getTime()
  }
  const inDays = lower.match(/\bin\s+(\d+)\s+days?\b/)
  if (inDays) {
    const [h, mi] = extractTime(lower)
    return new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + Number(inDays[1]),
      h,
      mi,
      0
    ).getTime()
  }

  // Strip common prefixes ("Due ", "Closes ", "by ") and timezone tags ("HST", "EST", "PST")
  const stripped = raw
    .replace(/^(due|closes|deadline|by)\s*:?\s*/i, '')
    .replace(/\b(at)\b/gi, ' ')
    .replace(/\b(HST|PST|PDT|MST|MDT|CST|CDT|EST|EDT|UTC|GMT)\b/gi, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  const direct = Date.parse(stripped)
  if (!Number.isNaN(direct)) return direct

  // Handle "Dec 11 11:59 PM" without year by assuming current year
  const withYear = Date.parse(`${stripped} ${now.getFullYear()}`)
  if (!Number.isNaN(withYear)) return withYear

  return Number.POSITIVE_INFINITY
}

/** Sort items strictly top-down by soonest due date first, then importance as tie-breaker */
export function comparePortalItemsByDueDate(a: PortalMissionItem, b: PortalMissionItem): number {
  const tsA = parsePortalDueTimestamp(a.dueAt, a.dueLabel)
  const tsB = parsePortalDueTimestamp(b.dueAt, b.dueLabel)
  if (tsA !== tsB) return tsA - tsB

  const importanceRank: Record<PortalItemImportance, number> = {
    critical: 0,
    high: 1,
    standard: 2,
    fyi: 3
  }
  if (importanceRank[a.importance] !== importanceRank[b.importance]) {
    return importanceRank[a.importance] - importanceRank[b.importance]
  }
  return a.title.localeCompare(b.title)
}

const DEDUPE_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'about',
  'your',
  'this',
  'that',
  'reminder',
  'announcement',
  'update',
  'notice',
  'alert',
  'posted',
  'new',
  'upcoming',
  'due',
  'please',
  'submit',
  'complete',
  'check',
  'open',
  'info',
  'information',
  'details',
  'regarding',
  'assignment',
  'submission',
  'dropbox',
  'task'
])

function normalizeCourseId(course: string): string {
  return course
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function coursesCouldMatch(a: string, b: string): boolean {
  const na = normalizeCourseId(a)
  const nb = normalizeCourseId(b)
  if (!na || !nb || na === 'general' || nb === 'general') return true
  if (na === nb) return true
  if (na.length >= 4 && (nb.includes(na) || na.includes(nb))) return true
  // Compare numeric course numbers if present (e.g. "econ 321" vs "econ 321 351")
  const numA = na.match(/\b\d{3}\b/)?.[0]
  const numB = nb.match(/\b\d{3}\b/)?.[0]
  if (numA && numB && numA === numB) return true
  return false
}

function extractSemanticTokens(title: string, course: string): string[] {
  const expanded = title
    .toLowerCase()
    .replace(/\bh\.?\s*w\.?\b/g, 'homework')
    .replace(/\bch\.?\s*(\d+)\b/g, 'chapter $1')
    .replace(/\bchap\.?\s*(\d+)\b/g, 'chapter $1')
    .replace(/\bpt\.?\s*(\d+)\b/g, 'part $1')
    .replace(/[^a-z0-9\s]+/g, ' ')
  const courseWords = new Set(normalizeCourseId(course).split(/\s+/).filter(Boolean))
  return Array.from(
    new Set(
      expanded
        .split(/\s+/)
        .filter((w) => w.length >= 2 && !DEDUPE_STOP_WORDS.has(w) && !courseWords.has(w))
    )
  )
}

function itemsReferToSameWork(a: PortalMissionItem, b: PortalMissionItem): boolean {
  if (!coursesCouldMatch(a.course, b.course)) return false

  const normA = a.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const normB = b.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  if (normA === normB) return true

  // Same exact non-generic URL
  const urlA = a.url ? a.url.split('#')[0] : ''
  const urlB = b.url ? b.url.split('#')[0] : ''
  if (
    urlA &&
    urlB &&
    urlA === urlB &&
    !/\/(home|dashboard|index|dropbox\.d2l|worktodo)(\?|$)/i.test(urlA)
  ) {
    return true
  }

  const tokA = extractSemanticTokens(a.title, a.course)
  const tokB = extractSemanticTokens(b.title, b.course)
  if (tokA.length === 0 || tokB.length === 0) return false

  // If both contain explicit distinct numbers (e.g. "chapter 10" vs "chapter 11"), never merge!
  const numsA = tokA.filter((t) => /^\d+$/.test(t))
  const numsB = tokB.filter((t) => /^\d+$/.test(t))
  if (numsA.length > 0 && numsB.length > 0 && !numsA.some((n) => numsB.includes(n))) {
    return false
  }

  const setB = new Set(tokB)
  let shared = 0
  for (const t of tokA) {
    if (setB.has(t)) shared += 1
  }
  if (shared === 0) return false

  const minLen = Math.min(tokA.length, tokB.length)
  const unionLen = tokA.length + tokB.length - shared
  const containment = shared / minLen
  const jaccard = shared / unionLen

  // e.g. "FINAL PROJECT PRESENTATION" (3 tokens) inside "Final Project Presentation Announcement" (3 shared -> 1.0)
  if (minLen >= 2 && containment >= 0.75) return true
  if (jaccard >= 0.65) return true
  return false
}

function itemRichnessScore(item: PortalMissionItem): number {
  let score = 0
  if (item.bucket === 'task') score += 50
  else if (item.bucket === 'action_needed') score += 25
  else if (item.bucket === 'upcoming') score += 15
  if (item.url) {
    score += 20
    // Prefer direct assignment/external platform URLs over portal home links
    if (!/\/d2l\/home\/|\/news\/|\/announcements/i.test(item.url)) score += 15
  }
  if (item.dueAt) score += 10
  if (item.dueLabel) score += 5
  if (item.course && item.course.toLowerCase() !== 'general') score += 8
  return score
}

function mergeTwoDuplicateItems(a: PortalMissionItem, b: PortalMissionItem): PortalMissionItem {
  const [primary, secondary] =
    itemRichnessScore(a) >= itemRichnessScore(b) ? [a, b] : [b, a]
  const importanceRank: Record<PortalItemImportance, number> = {
    critical: 0,
    high: 1,
    standard: 2,
    fyi: 3
  }
  const bestImportance =
    importanceRank[primary.importance] <= importanceRank[secondary.importance]
      ? primary.importance
      : secondary.importance

  // Fold unique announcement details into the assignment's summary without duplicating text
  let mergedSummary = primary.summary
  if (
    secondary.summary &&
    secondary.summary.length > 12 &&
    !primary.summary.toLowerCase().includes(secondary.summary.toLowerCase().slice(0, 28))
  ) {
    mergedSummary = mergedSummary
      ? `${mergedSummary} (${secondary.summary})`.slice(0, 260)
      : secondary.summary
  }

  return {
    ...primary,
    id: a.id,
    course:
      primary.course && primary.course.toLowerCase() !== 'general'
        ? primary.course
        : secondary.course,
    importance: bestImportance,
    dueLabel: primary.dueLabel || secondary.dueLabel,
    dueAt: primary.dueAt || secondary.dueAt,
    url: primary.url || secondary.url,
    summary: mergedSummary,
    suggestedAction: primary.suggestedAction || secondary.suggestedAction
  }
}

/** Semantic deduplicator: merges announcement reminders + duplicate scans for the same assignment/project */
export function deduplicatePortalItems(items: PortalMissionItem[]): PortalMissionItem[] {
  const out: PortalMissionItem[] = []
  for (const item of items) {
    const matchIdx = out.findIndex((existing) => itemsReferToSameWork(existing, item))
    if (matchIdx === -1) {
      out.push(item)
    } else {
      out[matchIdx] = mergeTwoDuplicateItems(out[matchIdx], item)
    }
  }
  return out.sort(comparePortalItemsByDueDate)
}

/** Merge & deduplicate items from multiple scanned sources (Portal + Email + VitalSource + WebAssign) */
export function mergeMissionPlans(
  existing: PortalMissionPlan | null,
  incoming: PortalMissionPlan
): PortalMissionPlan {
  if (!existing || existing.items.length === 0) {
    return {
      ...incoming,
      items: deduplicatePortalItems(incoming.items)
    }
  }

  const mergedItems = deduplicatePortalItems([...existing.items, ...incoming.items])
  const cleanTitle =
    existing.portalTitle && !existing.portalTitle.startsWith('Unified Campus Queue')
      ? existing.portalTitle
      : incoming.portalTitle || 'School Portal'
  const taskCount = mergedItems.filter((i) => i.bucket === 'task').length
  const alertCount = mergedItems.filter((i) => i.bucket !== 'task').length

  return {
    ...incoming,
    id: existing.id,
    portalTitle: cleanTitle,
    summary: `${taskCount} assignment${taskCount === 1 ? '' : 's'} · ${alertCount} alert${
      alertCount === 1 ? '' : 's'
    }`,
    items: mergedItems
  }
}

/**
 * Decides whether the current page looks like a school/university home dashboard
 * (To-Do list, courses, announcements, links) rather than an active assignment form.
 */
export function looksLikePortalDashboard(
  snapshot: DomPageSnapshot | null,
  scout: PortalScoutSnapshot | null
): boolean {
  const fieldCount = snapshot?.fields.length ?? scout?.formControlCount ?? 0
  if (fieldCount > 3) return false
  if (!scout) return false
  if (scout.links.length < 2) return false
  if (fieldCount >= 2 && scout.links.length < 4) return false

  const hay = `${scout.title} ${scout.pageText.slice(0, 4000)}`.toLowerCase()
  const portalCues = [
    'to do',
    'to-do',
    'upcoming',
    'announcements',
    'courses',
    'assignments',
    'dashboard',
    'student portal',
    'due ',
    'canvas',
    'blackboard',
    'webassign',
    'pearson',
    'mylab',
    'brightspace',
    'syllab',
    'inbox',
    'professor'
  ]
  let score = 0
  for (const cue of portalCues) {
    if (hay.includes(cue)) score += 1
  }
  return score >= 2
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
            description: 'Use submit-steps for multi-step homework that locks next parts; fill-and-review by default'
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

const PORTAL_SYSTEM_PROMPT = `You are the Portal Autopilot Triage Engine inside AutoFill Studio.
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

3. Links:
   - ONLY put an EXACT URL copied verbatim from <portal_links> into "url". Never invent URLs.
   - If a Final Exam or proctored exam is listed, classify it as importance="critical" and bucket="action_needed" (or "task" with a clear warning in importanceReason) so the user explicitly reviews it first.

4. Suggested Actions:
   - When an email or announcement asks to email/reply to a professor, attach suggestedAction with kind="email", a polite natural subject + body (matching <writing_voice> if provided!).
   - When an item mentions scheduling a meeting, office hours, Zoom check-in, or presentation slot with a date/time, attach suggestedAction with kind="calendar" and fill eventTitle, eventDate, eventTime, eventLocation, eventNotes.

5. Enrolled Courses Inventory ("enrolledCourses"):
   - Whenever this page is a multi-course home screen / dashboard, list ONLY CURRENTLY ACTIVE semester classes visible on the screen in "enrolledCourses" with their exact courseUrl from <portal_links>, INCLUDING active classes that have NO To-Do items shown on the home screen.
   - EXCLUDE past/previous semester classes (e.g. prior terms, Closed, Completed, Ended) and EXCLUDE future upcoming semester classes that haven't started yet! Compare semester labels/years carefully against Current Local Date.`

export type ScoutedPortalMission = PortalMissionPlan & {
  discoveredCourses?: Array<{ name: string; courseUrl: string }>
}

export async function scoutPortalDashboard(params: {
  apiKey: string
  model: string
  scout: PortalScoutSnapshot
  sourceName?: string
  writingVoice: WritingVoiceProfile
  pacingMode: PortalPacingMode
  missionId: number
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<ScoutedPortalMission> {
  const client = new GoogleGenAI({ apiKey: params.apiKey })

  const linkLines = params.scout.links
    .map((l, i) => `[L${i + 1}] "${l.text}" -> ${l.href} (context: ${l.context})`)
    .join('\n')

  const { block: voiceBlock } = buildWritingVoiceBlock(params.writingVoice, params.scout.pageText)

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
    params.scout.pageText,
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
      const response = await client.models.generateContent({
        model: activeModel,
        contents: promptParts.join('\n'),
        config: {
          systemInstruction: PORTAL_SYSTEM_PROMPT,
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: PORTAL_PLAN_SCHEMA,
          abortSignal: requestSignal,
          ...(/gemini-(?:[3-9]|\d{2,})/.test(activeModel)
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {})
        }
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
      if ((timedOut || isTransientOverload(error)) && overloadAttempts < modelCascade.length) {
        overloadAttempts += 1
        await waitWithCountdown(1500 * overloadAttempts, params.signal)
        if (params.signal.aborted) throw error
        continue
      }
      if (timedOut) {
        throw new Error('The AI engine timed out while reading this page — please try again.')
      }
      throw error
    }
  }

  const parsed = JSON.parse(raw) as {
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
        const completionMode: PortalCompletionMode = VALID_MODES.has(
          item.recommendedMode as PortalCompletionMode
        )
          ? (item.recommendedMode as PortalCompletionMode)
          : 'fill-and-review'

        const url = typeof item.url === 'string' && validUrls.has(item.url.trim()) ? item.url.trim() : ''
        const titleAndMeta = `${item.title || ''} ${item.itemType || ''} ${item.importanceReason || ''}`
        const isProctoredOrFinal = /final exam|proctor|lockdown|midterm/i.test(titleAndMeta)
        const isUploadOrPresentation =
          /\b(presentation|slides|powerpoint|poster|video\s+submission|file\s+upload|upload\s+pdf|final\s+project|group\s+project|term\s+paper)\b/i.test(
            titleAndMeta
          )

        // Only auto-select fillable online assignments with real URLs (leave exams & file-upload presentations unchecked!)
        const selected =
          bucket === 'task' && Boolean(url) && !isProctoredOrFinal && !isUploadOrPresentation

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
          title: String(item.title || 'Untitled item').trim(),
          course: String(item.course || 'General').trim(),
          sourceName: resolvedSource,
          importance,
          importanceReason: String(item.importanceReason || '').trim(),
          bucket,
          itemType: String(item.itemType || 'Assignment').trim(),
          dueLabel,
          dueAt,
          summary: String(item.summary || '').trim(),
          url,
          selected,
          completionMode,
          status: isProctoredOrFinal && bucket === 'task' ? 'flagged' : 'pending',
          filledCount: 0,
          totalFields: 0,
          note: isProctoredOrFinal
            ? 'Flagged for manual review (high-stakes / proctored exam).'
            : isUploadOrPresentation
              ? 'Presentation / file upload — unchecked by default for manual submission.'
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

/**
 * In-page navigation script for multi-step homework & launch gates.
 * - Detects hard-stop gates (proctoring, CAPTCHA, login/MFA, file upload) and flags them safely.
 * - Clicks safe launch buttons ("Start Assignment", "Resume", "Begin") when phase === 'launch'.
 * - Clicks step-advance buttons ("Submit Answer & Continue", "Check Answer", "Next Question", "Continue")
 *   when phase === 'advance' and mode allows step submission.
 * - Clicks final submit ("Submit Assignment", "Finish & Submit") ONLY when phase === 'final-submit'
 *   and the user explicitly chose 'fill-and-submit'.
 */
export function buildStepNavigationScript(
  phase: 'launch' | 'advance' | 'final-submit'
): string {
  const safePhase = JSON.stringify(phase)
  return `(function(){
  var phase = ${safePhase};
  function clean(s){ return String(s || '').replace(/\\s+/g, ' ').trim(); }
  function isVisible(el){
    if(!el || el.nodeType !== 1) return false;
    if(el.hidden || el.disabled) return false;
    var cs = window.getComputedStyle(el);
    if(!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    var r = el.getBoundingClientRect();
    return r.width >= 16 && r.height >= 14;
  }

  var bodyText = clean(document.body ? document.body.innerText : '').toLowerCase();
  // Hard safety stops: never bypass proctoring, MFA, logins, or CAPTCHAs
  if(/respondus|lockdown browser|honorlock|proctorio|proctoru|examity/.test(bodyText)){
    return JSON.stringify({ kind: 'gate-flagged', reason: 'Proctored exam detected — skipped for manual handling.' });
  }
  if(document.querySelector('input[type="password"]') && /sign in|log in|duo|two-factor|verify your identity/.test(bodyText)){
    return JSON.stringify({ kind: 'gate-flagged', reason: 'Login or MFA screen detected — sign in first.' });
  }
  if(document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')){
    return JSON.stringify({ kind: 'gate-flagged', reason: 'CAPTCHA verification detected — paused for user.' });
  }

  var candidates = Array.from(document.querySelectorAll('button, input[type="button"], input[type="submit"], a[role="button"], a.btn'));
  var patterns =
    phase === 'launch'
      ? [/^(start|begin|resume|launch|take|open)\\b.*(assignment|quiz|homework|attempt|activity)?$/i, /^load .* in a new window$/i]
      : phase === 'advance'
        ? [
            /^(submit answer|check answer|save & continue|save and continue|submit & continue|submit and continue|submit part|next question|next step|next page|continue|next\\s*→?)$/i,
            /submit.*continue|next\\s+question|check\\s+my\\s+work/i
          ]
        : [/^(submit assignment|submit quiz|submit exam|finish & submit|finish and submit|grade\s+(assignment|quiz|exam|test|submission|my\s+work|all)|turn in|submit all|submit all and finish)$/i];

  for(var p = 0; p < patterns.length; p++){
    for(var i = 0; i < candidates.length; i++){
      var el = candidates[i];
      if(!isVisible(el)) continue;
      if(el.closest && el.closest('nav, header, [role="navigation"], [role="banner"]')) continue;
      var txt = clean(el.innerText || el.value || el.getAttribute('aria-label') || '');
      if(!txt || txt.length > 60) continue;
      if(/reset|clear|cancel|delete|drop|withdraw/i.test(txt)) continue;
      if(patterns[p].test(txt)){
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.click();
        return JSON.stringify({ kind: 'clicked', label: txt });
      }
    }
  }
  return JSON.stringify({ kind: 'none' });
})();`
}

/**
 * Universal Indexed Action Map (Zero site-specific selectors):
 * Walks main doc + open Shadow DOM + same-origin iframes and tags EVERY visible interactive
 * link, button, tab, menu item, and clickable card with `data-af-nav="E1..E120"`.
 */
export function buildUniversalActionMapScript(): string {
  return `(function(){
  function clean(s){ return String(s || '').replace(/\\u00a0/g, ' ').replace(/[ \\t\\r\\n]+/g, ' ').trim(); }
  function isVisible(el){
    if(!el || el.nodeType !== 1) return false;
    if(el.hidden || el.disabled || el.getAttribute('aria-hidden') === 'true') return false;
    var win = el.ownerDocument && el.ownerDocument.defaultView || window;
    var cs = win.getComputedStyle(el);
    if(!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    var r = el.getBoundingClientRect();
    return r.width >= 14 && r.height >= 12;
  }

  var bodyText = clean(document.body ? document.body.innerText : '');
  var lowerBody = bodyText.toLowerCase();
  var safetyFlag = null;
  if(/respondus|lockdown browser|honorlock|proctorio|proctoru|examity/.test(lowerBody)){
    safetyFlag = 'Proctored exam environment detected — flagged for manual completion.';
  } else if(document.querySelector('input[type="password"]') && /sign in|log in|duo|two-factor|verify your identity|sso/.test(lowerBody)){
    safetyFlag = 'Login or multi-factor authentication screen detected — sign in manually first.';
  } else if(document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]')){
    safetyFlag = 'CAPTCHA verification detected — paused for user.';
  }

  var roots = [document];
  function collectRoots(root){
    try {
      var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for(var i = 0; i < all.length; i++){
        var el = all[i];
        if(el.shadowRoot){ roots.push(el.shadowRoot); collectRoots(el.shadowRoot); }
        if(el.tagName === 'IFRAME'){
          try { if(el.contentDocument && el.contentDocument.body){ roots.push(el.contentDocument); collectRoots(el.contentDocument); } } catch(e){}
        }
      }
    } catch(e){}
  }
  collectRoots(document);

  var elements = [];
  var seq = 0;
  var seenEl = new WeakSet();
  // Collect buttons & submit controls FIRST so action buttons (Submit Answer, Submit Assignment, Next)
  // are never crowded out by dozens of help/resource links on busy homework platforms like WebAssign!
  var selectors = [
    'button, input[type="submit"], input[type="button"], [role="button"], [role="tab"]',
    'a[href], [role="link"], [role="menuitem"]'
  ];

  for(var sIdx = 0; sIdx < selectors.length && seq < 180; sIdx++){
    for(var r = 0; r < roots.length && seq < 180; r++){
      var root = roots[r];
      if(!root.querySelectorAll) continue;
      var list = root.querySelectorAll(selectors[sIdx]);
      for(var i = 0; i < list.length && seq < 180; i++){
        var el = list[i];
        if(seenEl.has(el) || !isVisible(el)) continue;
        seenEl.add(el);

        var href = (el.tagName === 'A' && el.href && /^https?:\\/\\//i.test(el.href)) ? el.href : '';
        var label = clean(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '');
        if(!label || label.length < 2) continue;
        if(label.length > 120) label = label.slice(0, 120);

        var card = el.closest('li, tr, article, [class*="card" i], [class*="todo" i], [class*="item" i], [class*="question" i], form, section');
        var ctx = card ? clean(card.innerText || card.textContent || '').slice(0, 220) : label;

        var roleAttr = (el.getAttribute('role') || '').toLowerCase();
        var role = roleAttr === 'tab' ? 'tab' : (el.tagName === 'A' ? 'link' : 'button');
        var id = 'E' + (++seq);
        el.setAttribute('data-af-nav', id);
        elements.push({ id: id, role: role, label: label, href: href, context: ctx });
      }
    }
  }

  // Also record visible external/LTI iframes (excluding recaptcha/analytics) so LTI embeds are visible
  try {
    var iframes = document.querySelectorAll('iframe[src]');
    for(var fi = 0; fi < iframes.length && seq < 125; fi++){
      var fr = iframes[fi];
      if(!isVisible(fr)) continue;
      var src = fr.src || '';
      if(!/^https?:\\/\\//i.test(src)) continue;
      if(/recaptcha|hcaptcha|turnstile|google-analytics|doubleclick|youtube|vimeo/i.test(src)) continue;
      var frLabel = clean(fr.title || fr.getAttribute('aria-label') || 'Embedded external tool');
      var frId = 'E' + (++seq);
      elements.push({ id: frId, role: 'iframe', label: frLabel.slice(0, 100), href: src, context: 'Embedded external tool iframe' });
    }
  } catch(e){}

  return JSON.stringify({
    url: window.location.href,
    title: document.title || '',
    pageSummary: bodyText.slice(0, 8000),
    elements: elements,
    safetyFlag: safetyFlag
  });
})();`
}

/** Smoothly scroll to, briefly highlight, and click a tagged [data-af-nav="E#"] element.
 * When `preferSameTab` is true (used for LTI external-tool launches), rewrites target="_blank"
 * on links/forms to "_self" and captures blocked `window.open(url)` targets so Chrome's
 * pop-up blocker can never silently drop an external courseware launch! */
export function buildClickNavElementScript(
  elementId: string,
  opts?: { preferSameTab?: boolean }
): string {
  const safeId = JSON.stringify(elementId)
  const preferSameTab = Boolean(opts?.preferSameTab)
  return `(function(){
  var targetId = ${safeId};
  var preferSameTab = ${preferSameTab ? 'true' : 'false'};
  function findIn(root){
    if(!root || !root.querySelector) return null;
    var hit = root.querySelector('[data-af-nav="' + targetId + '"]');
    if(hit) return hit;
    var all = root.querySelectorAll('*');
    for(var i = 0; i < all.length; i++){
      var el = all[i];
      if(el.shadowRoot){
        var sh = findIn(el.shadowRoot);
        if(sh) return sh;
      }
      if(el.tagName === 'IFRAME'){
        try {
          if(el.contentDocument){
            var fh = findIn(el.contentDocument);
            if(fh) return fh;
          }
        } catch(e){}
      }
    }
    return null;
  }

  var el = findIn(document);
  if(!el) return JSON.stringify({ ok: false, reason: 'Element no longer on page' });
  try {
    var win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    var prevOutline = el.style.outline;
    el.style.outline = '2px solid #5b8cff';
    setTimeout(function(){ try { el.style.outline = prevOutline; } catch(e){} }, 500);

    var openedUrl = '';
    var origOpen = win.open;
    if(preferSameTab){
      // Avoid Chrome's pop-up blocker on non-user-gesture clicks by steering _blank links/forms into this tab
      if(el.tagName === 'A' && el.getAttribute('target') && el.getAttribute('target').toLowerCase() === '_blank'){
        el.setAttribute('target', '_self');
      }
      var form = el.closest ? el.closest('form') : null;
      if(form && form.getAttribute('target') && form.getAttribute('target').toLowerCase() === '_blank'){
        form.setAttribute('target', '_self');
      }
      try {
        (el.ownerDocument || document).querySelectorAll('form[target="_blank"]').forEach(function(f){
          f.setAttribute('target', '_self');
        });
      } catch(e){}

      try {
        win.open = function(u){
          if(u){
            try { openedUrl = new URL(String(u), win.location.href).href; } catch(e){ openedUrl = String(u); }
          }
          var res = null;
          try { res = origOpen.apply(win, arguments); } catch(e){}
          return res;
        };
      } catch(e){}
    }

    el.focus && el.focus();
    el.click();
    if(preferSameTab && origOpen){
      try { win.open = origOpen; } catch(e){}
    }

    var label = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80);
    var href = (el.tagName === 'A' && el.href && /^https?:\\/\\//i.test(el.href)) ? el.href : '';
    return JSON.stringify({ ok: true, label: label, href: href, openedUrl: openedUrl });
  } catch(e){
    return JSON.stringify({ ok: false, reason: String(e && e.message || e) });
  }
})();`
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

/**
 * Universal Discovery Navigator (Zero hardcoded URL regexes):
 * Looks at any school portal's indexed [E1..E120] controls and selects the highest-value
 * tabs, course cards, assignment lists, or external tool links to inspect next.
 */
export async function decideDiscoveryTargets(params: {
  apiKey: string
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

  const client = new GoogleGenAI({ apiKey: params.apiKey })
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

  let raw = ''
  let rateLimitWaits = 0
  while (true) {
    const timeoutSignal = AbortSignal.timeout(30_000)
    const requestSignal = AbortSignal.any([params.signal, timeoutSignal])
    try {
      const resp = await client.models.generateContent({
        model: params.model,
        contents: prompt,
        config: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: DISCOVERY_SCHEMA,
          abortSignal: requestSignal,
          ...(/gemini-(?:[3-9]|\d{2,})/.test(params.model)
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {})
        }
      })
      raw = resp.text?.trim() || ''
      break
    } catch (error) {
      if (params.signal.aborted) throw error
      if (isRateLimitError(error) && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
        const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
        await waitWithCountdown(waitMs, params.signal, (sec) =>
          params.onRateLimitWait?.(sec, rateLimitWaits, MAX_RATE_LIMIT_WAITS)
        )
        if (params.signal.aborted) throw error
        continue
      }
      return []
    }
  }

  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as { targets?: Array<{ elementId?: string; reason?: string }> }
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

/**
 * Universal Observe -> Decide -> Act Task Navigator:
 * Replaces site-specific button regexes. Works on ANY homework or LMS interface to launch
 * activities, advance multi-step questions, hand off to external tools, or flag unsafe gates.
 */
export async function decideUniversalTaskStep(params: {
  apiKey: string
  model: string
  actionMap: UniversalActionMap
  taskTitle: string
  completionMode: PortalCompletionMode
  stage: 'before-solve' | 'after-solve'
  unansweredCount: number
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<UniversalTaskDecision> {
  if (params.actionMap.safetyFlag) {
    return { action: 'flag', reason: params.actionMap.safetyFlag }
  }
  if (params.actionMap.elements.length === 0) {
    return { action: 'done', reason: 'No further navigation controls on page.' }
  }

  const client = new GoogleGenAI({ apiKey: params.apiKey })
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

  const modeRules =
    params.stage === 'before-solve'
      ? [
          'STAGE: Just opened this task page. Currently unanswered inputs visible: ' + params.unansweredCount,
          '- If unanswered questions are ALREADY visible (>0), return action="done" immediately so the solver fills them.',
          '- If this page is a course/platform assignment list or dashboard (e.g. WebAssign, Cengage, Brightspace, Canvas) containing a link or button matching this exact Task title above, return action="click" with that assignment\'s elementId to open it.',
          '- If this is an intro/gate screen with a safe launch button (e.g., "Start Assignment", "Begin", "Resume", "Open Activity", "Launch External Tool", "Load in new window"), return action="click" with that elementId.',
          '- If this is a file-upload-only assignment (no online quiz/text questions to fill), timed proctored exam warning, or login/MFA screen, return action="flag" with a clear reason.'
        ]
      : [
          `STAGE: Finished filling all visible questions on this screen. User completion mode: "${params.completionMode}".`,
          params.completionMode === 'fill-and-review'
            ? '- Mode is "fill-and-review": Do NOT click Submit/Turn In. ONLY click a non-submitting "Next Page" / "Next Question" button if there are clearly more unanswered pages, otherwise return action="done".'
            : params.completionMode === 'submit-steps'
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

  let raw = ''
  let rateLimitWaits = 0
  while (true) {
    const timeoutSignal = AbortSignal.timeout(25_000)
    const requestSignal = AbortSignal.any([params.signal, timeoutSignal])
    try {
      const resp = await client.models.generateContent({
        model: params.model,
        contents: prompt,
        config: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: TASK_STEP_SCHEMA,
          abortSignal: requestSignal,
          ...(/gemini-(?:[3-9]|\d{2,})/.test(params.model)
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {})
        }
      })
      raw = resp.text?.trim() || ''
      break
    } catch (error) {
      if (params.signal.aborted) throw error
      if (isRateLimitError(error) && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
        const waitMs = computeRateLimitWaitMs(error, rateLimitWaits++)
        await waitWithCountdown(waitMs, params.signal, (sec) =>
          params.onRateLimitWait?.(sec, rateLimitWaits, MAX_RATE_LIMIT_WAITS)
        )
        if (params.signal.aborted) throw error
        continue
      }
      return { action: 'done', reason: 'Navigation step skipped.' }
    }
  }

  if (!raw) return { action: 'done', reason: 'No navigation action needed.' }
  try {
    const parsed = JSON.parse(raw) as Partial<UniversalTaskDecision>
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

/**
 * Universal Course Inventory (Zero site templates):
 * Scans BOTH <interactive_elements> (clickable JS cards/buttons/tabs, Shadow DOM, iframes)
 * AND <portal_links> to list courses and classify each as active (current semester), past, or future.
 */
export async function extractCoursesFromActionMap(params: {
  apiKey: string
  model: string
  scout: PortalScoutSnapshot
  actionMap: UniversalActionMap | null
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<CourseInventoryResult> {
  const client = new GoogleGenAI({ apiKey: params.apiKey })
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
      const resp = await client.models.generateContent({
        model: activeModel,
        contents: prompt,
        config: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: COURSE_INVENTORY_SCHEMA,
          abortSignal: requestSignal,
          ...(/gemini-(?:[3-9]|\d{2,})/.test(activeModel)
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {})
        }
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
      if ((timedOut || isTransientOverload(error)) && overloadAttempts < modelCascade.length) {
        overloadAttempts += 1
        await waitWithCountdown(1500 * overloadAttempts, params.signal)
        if (params.signal.aborted) throw error
        continue
      }
      return { courses: [] }
    }
  }

  try {
    const parsed = JSON.parse(raw) as {
      courses?: Array<{
        name?: string
        courseUrl?: string
        elementId?: string
        termLabel?: string
        termStatus?: string
      }>
      coursesMenuUrl?: string
      coursesMenuElementId?: string
    }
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
 * Detect whether a captured page is a real sign-in / 2FA wall (and NOT merely an LTI launch
 * airlock page that mentions "single sign-on" in its explanatory text with a Launch button!).
 */
export function isLoginWallSnapshot(scout: PortalScoutSnapshot): boolean {
  const hay = `${scout.title} ${scout.url} ${scout.pageText.slice(0, 1200)}`.toLowerCase()
  const hasAssignmentContent =
    /\b(due\s|assignment|homework|quiz|module|syllabus|exam|chapter\s+\d|submit)\b/.test(hay)
  if (hasAssignmentContent) return false

  // A visible password input on a non-assignment page is a genuine login wall
  if (scout.hasPasswordInput) return true

  // Explicit 2FA / Duo / verification gate or login URL with an active form (and no external launch button)
  const hasLaunchCue = /\b(launch|open external|load in a new|go to courseware|access tool)\b/.test(hay)
  if (hasLaunchCue) return false

  const isAuthPage =
    /\/(login|signin|sign-in|cas\/login|idp|sso\/login|auth\/login)/i.test(scout.url) ||
    /\b(enter your password|forgot password|verify your identity|two-factor|duo security)\b/.test(hay)
  return isAuthPage && scout.formControlCount > 0
}

/**
 * Universal Course Inspector (Zero vendor hardcoding):
 * Examines a single course page + Universal Action Map to determine WHERE that course's
 * homework actually lives — whether on a native Assignments/Modules tab, an external LTI
 * homework platform (Cengage, WebAssign, Pearson, McGraw Hill, VitalSource, etc.), email, or in-person.
 */
export async function analyzeCourseWorkspace(params: {
  apiKey: string
  model: string
  courseName: string
  scout: PortalScoutSnapshot
  actionMap: UniversalActionMap | null
  portalDomain: string
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number, waitIndex: number, maxWaits: number) => void
}): Promise<CourseWorkspaceAnalysis> {
  const client = new GoogleGenAI({ apiKey: params.apiKey })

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
      const resp = await client.models.generateContent({
        model: activeModel,
        contents: prompt,
        config: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: COURSE_WORKSPACE_SCHEMA,
          abortSignal: requestSignal,
          ...(/gemini-(?:[3-9]|\d{2,})/.test(activeModel)
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {})
        }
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
      if ((timedOut || isTransientOverload(error)) && overloadAttempts < modelCascade.length) {
        overloadAttempts += 1
        await waitWithCountdown(1500 * overloadAttempts, params.signal)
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
    const parsed = JSON.parse(raw) as Partial<CourseWorkspaceAnalysis>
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

/**
 * Universal LTI / External Courseware Launch Agent (Zero vendor hardcoding):
 * Crosses portal LTI wrapper pages and intermediate courseware/bookshelf screens
 * (e.g. Lamaku Content -> VitalSource -> WebAssign Cengage) until reaching the live
 * external assignments & due dates list (or pausing cleanly at a login wall).
 */
export async function decideExternalLaunchStep(params: {
  apiKey: string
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

  const client = new GoogleGenAI({ apiKey: params.apiKey })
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
    '- Return action="ready" ONLY if we are ALREADY on the live external platform AND actual assignments / homework / quizzes / due dates are visible on this page.',
    '- Return action="click" + exact elementId if this is a school portal wrapper page, LTI airlock, or intermediate bookshelf/dashboard screen with a launch button/link specifically matching "' + params.expectedPlatform + '" (e.g., "Launch ' + params.expectedPlatform + '", "Open External Resource", "Load in a new window", "Go to Courseware").',
    '- NEVER click an unrelated external tool (such as Video Assignment / Bongo / Zoom / Library / Tutoring / Help) when looking for "' + params.expectedPlatform + '"!',
    '- Return action="open-url" + exact url if there is an external link or embedded (iframe) URL pointing to "' + params.expectedPlatform + '" that cannot be clicked directly.',
    '- Return action="login-needed" ONLY if there is an actual password/login/2FA form blocking access — NOT merely because the page mentions "single sign-on" next to a Launch button.',
    '- Return action="stop" if there is no launch control or external destination visible here.',
    '- NEVER click Logout, Settings, Profile, Help, Accessibility, or Back to Home.',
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
      const resp = await client.models.generateContent({
        model: activeModel,
        contents: prompt,
        config: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: EXTERNAL_LAUNCH_SCHEMA,
          abortSignal: requestSignal,
          ...(/gemini-(?:[3-9]|\d{2,})/.test(activeModel)
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {})
        }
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
      if ((timedOut || isTransientOverload(error)) && overloadAttempts < modelCascade.length) {
        overloadAttempts += 1
        await waitWithCountdown(1500 * overloadAttempts, params.signal)
        if (params.signal.aborted) throw error
        continue
      }
      return { action: 'stop', reason: 'Could not evaluate launch step right now.' }
    }
  }

  try {
    const parsed = JSON.parse(raw) as Partial<ExternalLaunchDecision>
    if (parsed.action === 'click' && parsed.elementId && validElIds.has(parsed.elementId)) {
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

/**
 * Syllabus "Tool Radar" (Platform discovery ONLY — never trusts static syllabus due dates!):
 * Checks a course's Syllabus / Overview page purely to see if homework/quizzes are hosted on
 * an external platform that wasn't obvious on the portal home screen.
 */
export async function detectExternalToolFromSyllabus(params: {
  apiKey: string
  model: string
  courseName: string
  portalDomain: string
  scout: PortalScoutSnapshot
  signal: AbortSignal
}): Promise<SyllabusToolRadarResult> {
  const client = new GoogleGenAI({ apiKey: params.apiKey })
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

  try {
    const resp = await client.models.generateContent({
      model: params.model,
      contents: prompt,
      config: {
        temperature: 0,
        responseMimeType: 'application/json',
        responseSchema: SYLLABUS_RADAR_SCHEMA,
        abortSignal: AbortSignal.any([params.signal, AbortSignal.timeout(22_000)]),
        ...(/gemini-(?:[3-9]|\d{2,})/.test(params.model)
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {})
      }
    })
    const raw = resp.text?.trim() || ''
    if (!raw) return { hasExternalTool: false, platformName: '', note: '' }
    const parsed = JSON.parse(raw) as Partial<SyllabusToolRadarResult>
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

function escapeIcsText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

function formatIcsDateTime(dateStr?: string, timeStr?: string): { start: string; end: string } {
  const now = new Date()
  let year = now.getFullYear()
  let month = now.getMonth()
  let day = now.getDate() + 1

  const iso = dateStr?.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (iso) {
    year = Number(iso[1])
    month = Number(iso[2]) - 1
    day = Number(iso[3])
  }

  let hour = 14
  let minute = 0
  const tm = timeStr?.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i)
  if (tm) {
    hour = Number(tm[1])
    minute = tm[2] ? Number(tm[2]) : 0
    const meridiem = tm[3]?.toLowerCase()
    if (meridiem === 'pm' && hour < 12) hour += 12
    if (meridiem === 'am' && hour === 12) hour = 0
  }

  const startDate = new Date(year, month, day, hour, minute, 0)
  const endDate = new Date(startDate.getTime() + 30 * 60 * 1000)

  const fmt = (d: Date): string =>
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}00`

  return { start: fmt(startDate), end: fmt(endDate) }
}

/** Generate a native .ics calendar invite file and open it in Apple Calendar / Outlook */
export async function exportIcsCalendarInvite(
  item: PortalMissionItem
): Promise<{ ok: boolean; error?: string }> {
  const sa = item.suggestedAction
  if (!sa) return { ok: false, error: 'No calendar event details found for this item.' }

  const title = sa.eventTitle || `${item.course}: ${item.title}`
  const { start, end } = formatIcsDateTime(sa.eventDate, sa.eventTime)
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const description = [sa.eventNotes, item.summary, item.url ? `Portal: ${item.url}` : '']
    .filter(Boolean)
    .join('\n')

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AutoFill Studio//Portal Autopilot//EN',
    'BEGIN:VEVENT',
    `UID:${item.id}@autofill-studio.local`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SUMMARY:${escapeIcsText(title)}`,
    sa.eventLocation ? `LOCATION:${escapeIcsText(sa.eventLocation)}` : '',
    description ? `DESCRIPTION:${escapeIcsText(description)}` : '',
    'END:VEVENT',
    'END:VCALENDAR'
  ]
    .filter(Boolean)
    .join('\r\n')

  const safeSlug = title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'meeting'
  const filePath = join(app.getPath('temp'), `autofill_${safeSlug}_${Date.now()}.ics`)
  writeFileSync(filePath, ics, 'utf8')
  const openErr = await shell.openPath(filePath)
  if (openErr) return { ok: false, error: openErr }
  return { ok: true }
}

