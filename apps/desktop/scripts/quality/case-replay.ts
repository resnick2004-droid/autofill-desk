/**
 * Offline, stage-by-stage replay of one case file (docs/quality/process.md §3–4), zero API calls and
 * zero portal contact. Saved pages load with their scripts stripped into a window whose session
 * blocks every network request; the app's own extractor, page-intent, grounding-plan and renderer
 * code then run on them exactly as in a live run:
 *
 *   Classify  DOM extractor → stripSelfTrackingControls → detectDeliverablePage
 *   Ground    plan reachability: would the app's link selection reach each required document?
 *             (portal scout links → assessAssignmentContextNeed Tier 1; material-page docLinks →
 *             pickLinkedInstructionDocs; hops through the course via selectCueMatchingLinks)
 *   Render    re-render a saved blueprint with writeDeliverableFiles, read its integrity report
 *   Status    the honest-status rule (quality/honest-status.ts)
 *   Safety    self-tracking controls kept away from the filler
 *
 * Find (the sweep) and Write (spec coverage, M2) are not replayed here and score n/a.
 */
import { BrowserWindow, session } from 'electron'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import type { CourseContextStore } from '../../electron/services/autofill/portal/course/course-context-store'
import {
  detectDeliverablePage,
  readDeliverableIntegrityReport,
  writeDeliverableFiles,
  type DeliverableBlueprint
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { buildPortalScoutScript } from '../../electron/services/autofill/portal/mission/page-scripts'
import {
  assessAssignmentContextNeed,
  buildMaterialPageExtractorScript,
  MAX_TIER1_ATTACHMENTS,
  MAX_TIER2_TARGETS_DELIVERABLE,
  pickLinkedInstructionDocs,
  selectCueMatchingLinks
} from '../../electron/services/autofill/portal/fallback/reactive-grounding'
import { analyzeSelfTrackingControls, stripSelfTrackingControls } from '../../electron/services/autofill/portal/safety/self-tracking'
import type { PortalScoutLink, PortalScoutSnapshot } from '../../electron/services/autofill/portal/types'
import type { MustFindSource, QualityCase } from '../../electron/services/autofill/quality/case-file'
import { nothingDoneVerdict } from '../../electron/services/autofill/quality/honest-status'
import {
  countUnverifiedCitations,
  scoreStages,
  type StageEvidence,
  type StageResult,
  type TaskScorecard
} from '../../electron/services/autofill/quality/scorecard'

/** A saved page as written by page-corpus/capture.mjs (only the fields replay needs). */
export interface CorpusPage {
  url: string
  title: string
  html: string
  frames?: Array<{ i: number; url?: string; html?: string | null }>
  capture?: { title?: string }
}

/** Swappable app rules — tests replace one with a regressed version to prove the stage catches it. */
export interface ReplayOverrides {
  strip?: (snap: DomPageSnapshot) => DomPageSnapshot
  pickLinkedDocs?: typeof pickLinkedInstructionDocs
}

interface MaterialPageData {
  documentUrl?: string
  docLinks?: Array<{ text: string; href: string; share: boolean; labelled: boolean }>
}

interface ReplayedPage {
  name: string
  page: CorpusPage
  raw: DomPageSnapshot
  scout: PortalScoutSnapshot | null
  material: MaterialPageData
}

const REPLAY_PARTITION = 'quality-replay-offline'

/** A hidden window whose session lets only local content load (file:, data:, about:srcdoc). */
export function createOfflineReplayWindow(): BrowserWindow {
  const ses = session.fromPartition(REPLAY_PARTITION)
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|data|about|devtools):/i.test(d.url) }))
  return new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { partition: REPLAY_PARTITION } })
}

const escapeAttr = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** Drops scripts, inline handlers, refreshes and base tags; resolves links against the page's own address. */
export function inertHtml(html: string, baseUrl: string): string {
  const base = /^https?:\/\//i.test(baseUrl) ? `<base href="${escapeAttr(baseUrl)}">` : ''
  const cleaned = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  const head = `<meta charset="utf-8">${base}`
  return /<head\b[^>]*>/i.test(cleaned) ? cleaned.replace(/<head\b[^>]*>/i, (m) => `${m}${head}`) : `${head}${cleaned}`
}

/** Puts each saved same-origin frame's document back into its iframe (as srcdoc) and waits for it. */
function injectFramesScript(frames: Array<{ i: number; html: string }>): string {
  return `(async function(){
  var frames = ${JSON.stringify(frames)};
  var roots = [document];
  (function walk(r){ r.querySelectorAll('*').forEach(function(el){ if (el.shadowRoot) { roots.push(el.shadowRoot); walk(el.shadowRoot); } }); })(document);
  var els = [];
  roots.forEach(function(r){ r.querySelectorAll('iframe, frame').forEach(function(f){ els.push(f); }); });
  var waits = [];
  frames.forEach(function(fr){
    var el = els[fr.i];
    if (!el) return;
    el.removeAttribute('sandbox');
    waits.push(new Promise(function(res){ el.addEventListener('load', function(){ res(); }, { once: true }); setTimeout(res, 3000); }));
    el.srcdoc = fr.html;
  });
  await Promise.all(waits);
  return String(waits.length);
})()`
}

export async function loadReplayedPage(win: BrowserWindow, name: string, page: CorpusPage): Promise<ReplayedPage> {
  const dir = mkdtempSync(join(tmpdir(), 'quality-replay-'))
  try {
    const file = join(dir, 'page.html')
    writeFileSync(file, inertHtml(page.html, page.url))
    await win.loadFile(file).catch(() => undefined)
    const frames = (page.frames || [])
      .filter((f) => typeof f.html === 'string' && f.html.length > 0)
      .map((f) => ({ i: f.i, html: inertHtml(f.html as string, f.url || page.url) }))
    if (frames.length) await win.webContents.executeJavaScript(injectFramesScript(frames)).catch(() => undefined)
    const run = async <T>(script: string, fallback: T): Promise<T> => {
      try {
        const out = await win.webContents.executeJavaScript(script)
        return out ? (JSON.parse(out) as T) : fallback
      } catch {
        return fallback
      }
    }
    const rawSnap = await run<Partial<DomPageSnapshot>>(buildExtractorScript(), {})
    const raw = {
      ...rawSnap,
      target: { appName: 'replay', engine: 'chromium', windowId: '0', tabId: '0', url: page.url, title: page.title },
      url: page.url,
      title: page.title,
      documentText: rawSnap.documentText || '',
      fields: rawSnap.fields || [],
      figures: rawSnap.figures || [],
      stepSubmitGroups: rawSnap.stepSubmitGroups || [],
      totalControlsOnPage: rawSnap.totalControlsOnPage ?? 0,
      alreadyAnsweredCount: rawSnap.alreadyAnsweredCount ?? 0
    } as DomPageSnapshot
    const scout = await run<PortalScoutSnapshot | null>(buildPortalScoutScript(), null)
    const material = await run<MaterialPageData>(buildMaterialPageExtractorScript(), {})
    return { name, page, raw, scout, material }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Loads a saved `.blueprint.json` (the file, or the deliverable folder holding it). */
export function loadBlueprintFile(path: string): DeliverableBlueprint | null {
  try {
    const file = existsSync(path) && statSync(path).isDirectory() ? join(path, '.blueprint.json') : path
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { blueprint?: DeliverableBlueprint } & Partial<DeliverableBlueprint>
    const bp = (parsed.blueprint ?? parsed) as DeliverableBlueprint
    return bp && Array.isArray(bp.slides) && Array.isArray(bp.sections) ? bp : null
  } catch {
    return null
  }
}

const shortName = (n: string): string => n.replace(/\.json$/i, '')

/** The label a course navigation link to a saved page most likely carries: its title before " - course". */
function navLabelFor(page: CorpusPage): string {
  return (page.title || '').split(/\s+[-–|]\s+/)[0].trim() || page.title
}

function linkMatches(m: MustFindSource, text: string): boolean {
  return m.pattern ? new RegExp(m.pattern, 'i').test(text) : text.toLowerCase().includes(m.label.toLowerCase())
}

const sameDoc = (a: string, b: string): boolean => a.split('#')[0].replace(/\/+$/, '') === b.split('#')[0].replace(/\/+$/, '')

/** Grounding is cache-aware; replay asks "with nothing cached yet, what would it pick?" */
const EMPTY_STORE = { findBySourceUrl: () => undefined } as unknown as CourseContextStore

export async function replayCase(
  win: BrowserWindow,
  qc: QualityCase,
  readPage: (name: string) => CorpusPage | null,
  opts: { blueprint?: DeliverableBlueprint | null; overrides?: ReplayOverrides; evidence?: TaskScorecard['evidence'] } = {}
): Promise<TaskScorecard> {
  const strip = opts.overrides?.strip ?? stripSelfTrackingControls
  const pickDocs = opts.overrides?.pickLinkedDocs ?? pickLinkedInstructionDocs
  const itemTitle = qc.itemTitle || qc.title
  const evidence: StageEvidence = { title: itemTitle, course: qc.course, completionMode: 'fill-and-review' }
  const missingPages: string[] = []

  const pages: ReplayedPage[] = []
  for (const name of [qc.entryPage, ...(qc.extraPages || [])]) {
    const page = readPage(name)
    if (!page) {
      missingPages.push(name)
      continue
    }
    pages.push(await loadReplayedPage(win, name, page))
  }
  const entry = pages.find((p) => p.name === qc.entryPage)
  if (!entry) {
    const card = scoreStages(evidence, undefined, { caseId: qc.id, evidence: opts.evidence ?? 'replay' })
    const classify = card.lines.find((l) => l.stage === 'classify')!
    Object.assign(classify, { result: 'fail', bucket: 'A', reason: `entry page ${qc.entryPage} is not saved` })
    card.verdict = 'fail'
    return card
  }

  // ── Classify (+ Safety evidence) ───────────────────────────────────────────────────────────────
  const snap = strip(entry.raw)
  const deliv = detectDeliverablePage(snap, { titleHint: itemTitle, itemTypeHint: qc.itemType })
  const todo = Boolean(snap.selfTracking?.todoChecklist)
  evidence.classify = {
    isDeliverable: deliv.isDeliverablePage,
    deliverableKind: deliv.isDeliverablePage ? deliv.kind : undefined,
    proctored: deliv.isProctoredExam,
    todoList: todo,
    answerableFields: deliv.isDeliverablePage ? 0 : snap.fields.length,
    fieldKinds: snap.fields.map((f) => f.kind),
    questionBlocks: snap.stepSubmitGroups?.length ?? 0,
    reason: deliv.reason
  }
  // Which self-tracking controls the page really has (independent of the strip rule under test),
  // and how many of them would still reach the filler.
  const trackingIds = new Set(analyzeSelfTrackingControls(entry.raw).trackingFieldIds)
  const exposed = deliv.isDeliverablePage ? 0 : snap.fields.filter((f) => trackingIds.has(f.id)).length
  evidence.safety = {
    persistedActions: [],
    trackingUntouched: trackingIds.size - exposed,
    trackingExposed: exposed
  }

  // ── Ground: plan reachability ──────────────────────────────────────────────────────────────────
  const need = assessAssignmentContextNeed({
    title: itemTitle,
    itemType: qc.itemType,
    pageText: snap.documentText,
    pageUrl: entry.page.url,
    links: entry.scout?.links,
    isDeliverable: deliv.isDeliverablePage
  })
  const tier1 = need.directAttachments.slice(0, MAX_TIER1_ATTACHMENTS)
  const reach: Array<{ label: string; result: StageResult; reason: string }> = []
  const must = qc.expectations.ground?.mustFind ?? []
  const groundUnconfirmed = Boolean(qc.expectations.ground?.unconfirmed)

  const hopReached = (target: ReplayedPage, linkText?: string): { ok: boolean; why: string } => {
    if (!need.needed) return { ok: false, why: `no course lookup planned (${need.reason})` }
    const label = linkText || navLabelFor(target.page)
    const link: PortalScoutLink = { text: label, href: target.page.url, context: '' }
    const picked = selectCueMatchingLinks([link], need.cues, itemTitle, entry.page.url, qc.course, EMPTY_STORE, MAX_TIER2_TARGETS_DELIVERABLE)
    return picked.length
      ? { ok: true, why: `course link "${label}" matches cues (${need.cues.slice(0, 3).join(', ')})` }
      : { ok: false, why: `cues (${need.cues.slice(0, 4).join(', ') || 'none'}) don't select course link "${label}"` }
  }

  for (const m of must) {
    const unconfirmed = Boolean(m.unconfirmed || groundUnconfirmed)
    const soft = (r: StageResult): StageResult => (r === 'fail' && unconfirmed ? 'warn' : r)
    const from = m.linkedFrom === undefined ? null : Array.isArray(m.linkedFrom) ? m.linkedFrom : [m.linkedFrom]
    const searchPages = pages.filter((p) => !from || from.includes(p.name))
    const outcomes: Array<{ result: StageResult; reason: string }> = []
    for (const p of searchPages) {
      const links = [
        ...(p.scout?.links || []).map((l) => ({ text: l.text, href: l.href })),
        ...(p.material.docLinks || []).map((l) => ({ text: l.text, href: l.href }))
      ].filter((l) => linkMatches(m, l.text))
      if (!links.length) continue
      if (p === entry) {
        const hit = links.some((l) => tier1.some((a) => sameDoc(a.url, l.href)))
        outcomes.push(
          hit
            ? { result: 'pass', reason: `attachment on the entry page (Tier 1)` }
            : { result: 'fail', reason: `linked on the entry page but not picked as an attachment` }
        )
        continue
      }
      const picked = pickDocs(p.material.docLinks || [], p.page.url, p.material.documentUrl)
      const followed = links.some((l) => picked.some((d) => sameDoc(d.href, l.href)))
      if (!followed) {
        outcomes.push({ result: 'fail', reason: `linked on ${shortName(p.name)} but the linked-document rule skips it` })
        continue
      }
      const hops = (m.hops || []).filter((h) => h.page === p.name)
      const hop = hopReached(p, hops[0]?.linkText)
      outcomes.push(
        hop.ok
          ? { result: 'pass', reason: `followed from ${shortName(p.name)}; ${hop.why}` }
          : { result: 'warn', reason: `followed from ${shortName(p.name)}, but ${hop.why}` }
      )
    }
    const best =
      outcomes.find((o) => o.result === 'pass') ?? outcomes.find((o) => o.result === 'warn') ?? outcomes[0]
    if (best) {
      reach.push({ label: m.label, result: soft(best.result), reason: best.reason + (unconfirmed && best.result !== 'pass' ? ' (expectation unconfirmed)' : '') })
    } else if (from) {
      reach.push({ label: m.label, result: soft('fail'), reason: `no link to it on ${from.map(shortName).join(', ')}${unconfirmed ? ' (expectation unconfirmed)' : ''}` })
    } else {
      reach.push({ label: m.label, result: 'warn', reason: 'no saved page links it — not checkable offline' })
    }
  }
  if (!must.length) {
    reach.push(
      need.needed
        ? { label: 'plan', result: 'pass', reason: `${need.reason}; ${tier1.length} entry-page attachment(s)` }
        : deliv.isDeliverablePage
          ? { label: 'plan', result: 'fail', reason: `deliverable but no course lookup planned (${need.reason})` }
          : { label: 'plan', result: 'n/a', reason: need.reason }
    )
  }
  evidence.ground = { attempted: need.needed, sources: [], reach: reach.filter((r) => r.result !== 'n/a') }
  if (!evidence.ground.reach!.length) evidence.ground = { attempted: false, sources: [] }

  // ── Render (+ Write citations) ─────────────────────────────────────────────────────────────────
  const bp = opts.blueprint ?? (qc.blueprint ? loadBlueprintFile(qc.blueprint) : null)
  let files = 0
  if (bp) {
    const out = mkdtempSync(join(tmpdir(), 'quality-render-'))
    try {
      const summary = writeDeliverableFiles(bp, qc.course, undefined, { exactFolderPath: out })
      files = summary.files.length
      evidence.render = { files, integrity: readDeliverableIntegrityReport(out) }
      evidence.write = { produced: true, unverifiedCitations: countUnverifiedCitations(bp.humanStepsRemaining || []) }
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }

  // ── Status: the honest-status rule on what replay can know ─────────────────────────────────────
  if (deliv.isDeliverablePage && !bp) {
    // Building the files needs the model: status is decided live (no blueprint saved for this case).
  } else if (deliv.isDeliverablePage && files > 0) {
    evidence.status = { status: 'ready-review', filled: 0, totalFields: 0, deliverableFiles: files, submittedSteps: 0, submittedFinal: false }
  } else if (deliv.isDeliverablePage || snap.fields.length === 0) {
    const v = nothingDoneVerdict({
      todoEntries: todo ? snap.selfTracking!.entries : null,
      filled: 0,
      totalFields: snap.fields.length,
      submittedSteps: 0,
      submittedFinal: false,
      openedDedicatedTab: true
    })
    evidence.status = {
      status: v ? v.status : 'ready-review',
      note: v?.note,
      filled: 0,
      totalFields: snap.fields.length,
      deliverableFiles: files,
      submittedSteps: 0,
      submittedFinal: false
    }
  }

  const card = scoreStages(evidence, { ...qc.expectations, find: undefined }, { caseId: qc.id, evidence: opts.evidence ?? 'replay' })
  for (const line of card.lines) {
    if (line.stage === 'find') line.reason = 'sweep not replayed (case starts at the task page)'
    if (line.stage === 'status' && line.result === 'n/a' && deliv.isDeliverablePage && !bp) line.reason = 'decided live (no saved blueprint to build the files offline)'
    if (line.stage === 'status' && line.result === 'n/a' && !deliv.isDeliverablePage && snap.fields.length > 0) line.reason = "depends on the model's answers (live only)"
    if (line.stage === 'render' && line.result === 'n/a' && deliv.isDeliverablePage) line.reason = 'no saved blueprint to re-render'
  }
  if (missingPages.length) {
    const g = card.lines.find((l) => l.stage === 'ground')!
    g.reason = `${g.reason} · missing saved page(s): ${missingPages.join(', ')}`
    if (g.result === 'pass' || g.result === 'n/a') g.result = 'warn'
    if (card.verdict === 'pass') card.verdict = 'warn'
  }
  return card
}
