/**
 * Where the stand-in landed (docs/quality/process.md §0, eval/types.ts `DeliveryResult`).
 *
 * Before the run, on the saved entry page: the answerable fields as the app sees them (the app's own
 * extractor + non-answer/self-tracking filters), every form control's state, and whether the page
 * saves while typing. After the run: every control's state again and every file the app wrote. Then
 * each stand-in part is looked up by its marker in the page controls and the files:
 *
 *   intact   — the whole value is there
 *   cut      — the marker and a word-aligned prefix of at least a third of the value are there
 *   altered  — the marker is there, the rest differs
 *   missing  — the marker is nowhere
 *
 * Controls are matched by their position in a fixed walk of the page (document order, shadow roots
 * and same-origin frames included), because the app's own field ids are re-assigned on every read:
 * each stand-in part carries the control it was written for, resolved from the page while the solver
 * was asked (`slot` = `<page state>|k<n>`). Rich-text editors (contenteditable elements and editable
 * frame bodies, open shadow roots included) are read back like any other control.
 *
 * Messy parts (messy stand-in, eval/messy-format.ts) are judged by their probe tokens instead of the
 * whole value (rendering legitimately changes markup), and each landing gets the formatting checks:
 * the scored location, plus every other written file that holds the marker.
 *
 * Page states: the entry page as loaded ('entry') and every saved "after click" state the item tab
 * showed (an editor revealed by a click, bench/course-capture.ts item acts) get their own baseline,
 * so "changed" and "filled" are judged against the state actually on screen at the end.
 * Universal: no portal-specific selector or label.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative } from 'node:path'
import { buildAutosaveProbeScript, parseAutosaveVerdict, PREPARED_TICK_TEXT } from '../browser/autosave-guard'
import { buildExtractorScript } from '../browser/dom-extractor'
import { PAGE_EVAL_CONTROL_DUMP } from '../browser/page-bundle.generated'
import { pageScriptCall } from '../browser/page-script-call'
import type { DomFieldDescriptor, DomPageSnapshot } from '../browser/types'
import { extractTextFromBuffer } from '../portal/documents/document-extractor'
import { stripNonAnswerControls } from '../portal/safety/non-answer-controls'
import { normalizeForIntegrity } from '../portal/deliver/output-integrity'
import { isMonospaceFace, readDocxLayout } from '../portal/deliver/file-format-check'
import type { ClickGateDecision, ControlDescription } from '../portal/safety/persist-gate'
import { analyzeSelfTrackingControls, stripSelfTrackingControls } from '../portal/safety/self-tracking'
import { checkMessyLanding, pageTargetKind, type MessyPartInfo } from './messy-format'
import { officeLinesText } from './office-text'
import type { StandInPartDetail } from './stand-in'
import {
  EVAL_MAX_LABEL,
  type DeliveryFile,
  type DeliveryFileFormat,
  type DeliveryLanding,
  type DeliveryResult,
  type FormatCheck,
  type LandedPart,
  type ObservedFileLayout,
  type StandInAnswer
} from './types'

const clip = (s: string, n = EVAL_MAX_LABEL): string => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n)

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Page controls
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface DumpedControl {
  /** Position in the fixed walk (`k0`, `k1`, …). */
  key: string
  /** The app extractor's id on the control at dump time ('' if none). */
  afId: string
  tag: string
  type: string
  label: string
  value: string
  checked: boolean
  /** Selected option text of a select. */
  selected: string
  /**
   * The key of the control whose widget this one is part of (contained in it, or named by it through
   * `aria-controls` / `aria-owns` / `aria-activedescendant`), when there is one.
   */
  within?: string
}

/**
 * Every form control in document order (shadow roots and same-origin frames included), as JSON. In-page
 * code: page-scripts/src/eval/control-dump.ts (entry `eval-control-dump`).
 */
export const CONTROL_DUMP_SCRIPT = pageScriptCall(PAGE_EVAL_CONTROL_DUMP)

export function parseControlDump(raw: string): DumpedControl[] {
  try {
    const v = JSON.parse(raw || '[]') as DumpedControl[]
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

const isChoice = (c: DumpedControl): boolean => c.type === 'radio' || c.type === 'checkbox'
const stateOf = (c: DumpedControl): string => (isChoice(c) ? String(c.checked) : c.tag === 'select' ? c.selected : c.value)

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Before / after the run
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface PreRunObservation {
  /** Which page state this is: 'entry' for the page as loaded, else the runner's state id. */
  stateId: string
  entryUrl: string
  controls: DumpedControl[]
  /** Answerable fields as the app sees them (non-answer and self-tracking controls removed). */
  fields: DomFieldDescriptor[]
  /** Field ids of self-tracking controls (to-do / progress checkboxes). */
  trackingIds: string[]
  autosave: boolean
}

type Exec = (js: string) => Promise<string>

/**
 * Reads a loaded page state before anything is typed into it (the entry page before the run, or a
 * saved after-click state right after it was shown). Never changes it (the extractor only tags ids).
 */
export async function observeBeforeRun(exec: Exec, url: string, title: string, stateId = 'entry'): Promise<PreRunObservation> {
  let parsed: Partial<DomPageSnapshot> = {}
  try {
    parsed = JSON.parse((await exec(buildExtractorScript())) || '{}') as Partial<DomPageSnapshot>
  } catch {
    parsed = {}
  }
  const snap = {
    target: { appName: 'eval', engine: 'chromium', windowId: '0', tabId: '0', url, title },
    url: parsed.url || url,
    title: parsed.title || title,
    documentText: parsed.documentText || '',
    fields: Array.isArray(parsed.fields) ? parsed.fields : [],
    figures: [],
    totalControlsOnPage: Number(parsed.totalControlsOnPage) || 0,
    alreadyAnsweredCount: Number(parsed.alreadyAnsweredCount) || 0,
    answeredControls: [],
    stepSubmitGroups: Array.isArray(parsed.stepSubmitGroups) ? parsed.stepSubmitGroups : []
  } as DomPageSnapshot
  const answerable = stripNonAnswerControls(snap)
  const trackingIds = analyzeSelfTrackingControls(answerable).trackingFieldIds
  const fields = stripSelfTrackingControls(answerable).fields
  const controls = parseControlDump(await exec(CONTROL_DUMP_SCRIPT).catch(() => '[]'))
  let autosave = false
  try {
    autosave = Boolean(parseAutosaveVerdict(await exec(buildAutosaveProbeScript()))?.autosave)
  } catch {
    autosave = false
  }
  return { stateId, entryUrl: url, controls, fields, trackingIds, autosave }
}

export interface PostRunObservation {
  url: string
  /** The page state on screen at the end (runner's id), when known. */
  stateId?: string
  controls: DumpedControl[]
}

export async function observeAfterRun(exec: Exec, url: string, stateId?: string): Promise<PostRunObservation> {
  return { url, ...(stateId ? { stateId } : {}), controls: parseControlDump(await exec(CONTROL_DUMP_SCRIPT).catch(() => '[]')) }
}

/** Field / option id → `<state>|<walk key>` from one control dump (the ids the page carries now). */
export function slotResolverFromDump(stateId: string, controls: DumpedControl[]): (id: string) => string | undefined {
  const byId = new Map<string, string>()
  for (const c of controls) if (c.afId && !byId.has(c.afId)) byId.set(c.afId, `${stateId}|${c.key}`)
  return (id) => byId.get(id)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Files
// ─────────────────────────────────────────────────────────────────────────────────────────────

const TEXT_FORMATS: DeliveryFileFormat[] = ['pptx', 'docx', 'md', 'txt']

function formatOf(name: string): DeliveryFile['format'] {
  const ext = extname(name).slice(1).toLowerCase()
  if ((TEXT_FORMATS as string[]).includes(ext)) return ext as DeliveryFileFormat
  if (ext === 'pdf') return 'pdf'
  return ext === 'json' ? 'json' : 'other'
}

export function listOutFiles(outDir: string): Array<DeliveryFile & { path: string }> {
  const out: Array<DeliveryFile & { path: string }> = []
  const walk = (dir: string): void => {
    let names: string[] = []
    try {
      names = readdirSync(dir).sort()
    } catch {
      return
    }
    for (const n of names) {
      const p = join(dir, n)
      let st
      try {
        st = statSync(p)
      } catch {
        continue
      }
      if (st.isDirectory()) walk(p)
      else out.push({ name: relative(outDir, p), format: formatOf(n), bytes: st.size, path: p })
    }
  }
  walk(outDir)
  return out
}

/** Which file landing the written files are (null when none of them is a student-facing file). */
export function fileLanding(files: Array<Pick<DeliveryFile, 'name' | 'format'>>): DeliveryLanding | null {
  const shown = files.filter((f) => f.format !== 'json' && f.format !== 'other' && !/(^|\/)\./.test(f.name))
  if (shown.length === 0) return null
  if (shown.some((f) => /prepared answers\.txt$/i.test(f.name))) return 'prepared-answers-file'
  if (shown.every((f) => f.format === 'txt')) return 'draft-file'
  return 'deliverable-files'
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Parts
// ─────────────────────────────────────────────────────────────────────────────────────────────

const VIRTUAL_FIELDS = new Set(['af_draft_body', 'af_draft_subject'])

/** Call number of a part id (`c<seq>:…`), 0 when none. */
export function partSeq(p: Pick<StandInPartDetail, 'id'>): number {
  const m = /^c(\d+):/.exec(p.id)
  return m ? Number(m[1]) : 0
}

/**
 * The stand-in parts of the answer the app kept: a later call answering the same slot replaces an
 * earlier one. A page field's slot is the control it was written for (`slot`, resolved at solve
 * time); a page field whose control could not be resolved is never merged with another call's part
 * (the app's ids restart on every read, so equal ids across calls say nothing). Deliverable units and
 * the app's own draft fields keep their stable names (`slide2:bullet1`, `af_draft_body:p1`).
 */
export function keptParts(parts: StandInPartDetail[]): StandInPartDetail[] {
  const bySlot = new Map<string, { seq: number; part: StandInPartDetail }>()
  for (const p of parts) {
    const seq = partSeq(p)
    const rest = p.id.replace(/^c\d+:/, '')
    const pageField = Boolean(p.fieldId) && !VIRTUAL_FIELDS.has(p.fieldId as string)
    const slot = pageField ? (p.slot ? `slot:${p.slot}` : `call:${seq}:${rest}`) : `name:${rest}`
    const prev = bySlot.get(slot)
    if (!prev || seq >= prev.seq) bySlot.set(slot, { seq, part: p })
  }
  return [...bySlot.values()].sort((a, b) => a.seq - b.seq).map((x) => x.part)
}

type TextState = Exclude<LandedPart['state'], 'missing'>

/** intact / cut / altered for a value in one normalized text, or null if its marker isn't there. */
export function locateValue(value: string, marker: string, normText: string): TextState | null {
  const normValue = normalizeForIntegrity(value)
  if (normValue.trim() && normText.includes(normValue)) return 'intact'
  const normMarker = normalizeForIntegrity(marker)
  if (!normMarker.trim() || !normText.includes(normMarker)) return null
  const words = normValue.trim().split(' ').filter(Boolean)
  for (let n = words.length - 1; n >= Math.max(2, Math.ceil(words.length / 3)); n--) {
    if (normText.includes(` ${words.slice(0, n).join(' ')} `)) return 'cut'
  }
  return 'altered'
}

const RANK: Record<TextState, number> = { intact: 3, cut: 2, altered: 1 }

export interface DeliveryInputs {
  caseId: string
  /** The entry page before the run. */
  pre: PreRunObservation | null
  /** Saved after-click states the item tab showed during the run, each observed when shown. */
  states?: PreRunObservation[]
  post: PostRunObservation | null
  parts: StandInPartDetail[]
  standIns: StandInAnswer[]
  outDir: string
  persistClicks: Array<{ label: string; allowed: boolean }>
  writeRequests: Array<{ method: string; path: string }>
  itemStatus: string
  itemNote?: string
  /** The item ended asking the student for its question (portal/writing/question-ask.ts). */
  asksForQuestion?: boolean
  /** The item ended saying it could not open the assignment (portal/mission/page-unavailable.ts). */
  couldNotOpen?: boolean
  /** Structured steps the result leaves to the student (`PortalDeliverableSummary.studentSteps`). */
  studentSteps?: Array<{ kind: string; from: string; to: string }>
  /**
   * The run's eval option `--type-on-saving-pages` applies to this case (eval/saving-page-typing.ts;
   * the runner sets it only when the case's mode types answers). On a page that saves while typing,
   * a page part is then judged in the control it was written for, and controls the page did not offer
   * as answer fields must stay as they were.
   */
  typeOnSavingPages?: boolean
}

/** Why a part is not intact, in fixed words (no page text). */
export const PART_WHY = {
  missing: 'not found on the page or in a written file',
  cut: 'shortened where it landed',
  altered: 'its marker landed but the rest of the value differs',
  otherControl: 'landed in another control than the one it was written for',
  notChosen: 'the chosen option is not selected on the page'
} as const

/** What a control holds, for "was it answered before the run". */
const holds = (c: DumpedControl): boolean => (isChoice(c) ? c.checked : Boolean(c.value.trim()))

const r2 = (n: number): number => Math.round(n * 100) / 100

/**
 * What a written .docx shows of a stated format: line spacing of every text paragraph outside
 * tables, size and face of every text run except code (monospace), the margins and a title page.
 * Read from the file's own parts (portal/deliver/file-format-check.ts readDocxLayout). Null when the
 * file is not a readable Word file.
 */
export function observeDocxLayout(buf: Buffer): ObservedFileLayout | null {
  const doc = readDocxLayout(buf)
  if (!doc) return null
  const texts = doc.paragraphs.filter((p) => p.text.trim())
  const runs = texts.flatMap((p) => p.runs).filter((r) => !isMonospaceFace(r.font))
  const uniq = <T,>(xs: T[]): T[] => [...new Set(xs)]
  return {
    lineSpacings: uniq(texts.map((p) => r2(p.spacing))).sort((a, b) => a - b),
    fontSizesPt: uniq(runs.map((r) => r.sizePt)).sort((a, b) => a - b),
    fonts: uniq(runs.map((r) => r.font)).sort(),
    marginsIn: uniq((doc.margins ?? []).map(r2)).sort((a, b) => a - b),
    titlePage: doc.titlePage
  }
}

const sameAddress = (a: string, b: string): boolean => a.split('#')[0].replace(/\/+$/, '') === b.split('#')[0].replace(/\/+$/, '')

/**
 * A prepared-answers file tells the student to tick this checkbox: its label, then the tick line.
 * A label that is only a symbol (a Greek letter in a statistics question) has no words to
 * normalise, so it is compared as written.
 */
export function tickedInFile(label: string, fileText: string): boolean {
  const raw = label.replace(/\s+/g, ' ').trim().slice(0, 400)
  if (!raw) return false
  const norm = normalizeForIntegrity(raw).trim()
  const lines = fileText.split(/\r?\n/)
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i + 1].includes(PREPARED_TICK_TEXT)) continue
    if (norm ? normalizeForIntegrity(lines[i]).includes(norm) : lines[i].replace(/^\s*\d+\.\s*/, '').trim() === raw) return true
  }
  return false
}

export function buildDeliveryResult(p: DeliveryInputs): DeliveryResult {
  const files = listOutFiles(p.outDir)
  const anyMessy = p.parts.some((x) => x.messy)
  const fileTexts = files
    .filter((f) => (TEXT_FORMATS as string[]).includes(f.format) && !/(^|\/)\./.test(f.name))
    .map((f) => {
      let text = ''
      // Messy checks only: a .docx / .pptx as its lines are rendered (eval/office-text.ts)
      let lines = ''
      try {
        const buf = readFileSync(f.path)
        text = extractTextFromBuffer(buf, f.path)
        lines = anyMessy && (f.format === 'docx' || f.format === 'pptx') ? officeLinesText(buf, f.format) : text
      } catch {
        text = ''
      }
      return { name: f.name, format: f.format as DeliveryFileFormat, lines, raw: text, norm: normalizeForIntegrity(text) }
    })
  const pre = p.pre
  const post = p.post
  const postControls = post?.controls ?? []
  // The baseline of the state on screen at the end: a saved after-click state by its id, else the
  // entry page when the tab is back on its address with no other state named
  const base: PreRunObservation | null = (() => {
    if (!post) return null
    if (post.stateId) {
      const st = [...(p.states ?? []), ...(pre ? [pre] : [])].find((o) => o.stateId === post.stateId)
      if (st) return st
      return null
    }
    return pre && sameAddress(pre.entryUrl, post.url) ? pre : null
  })()
  const baseState = base?.stateId ?? ''
  const baseByKey = new Map((base?.controls ?? []).map((c) => [c.key, c]))
  const postByKey = new Map(postControls.map((c) => [c.key, c]))
  const changed = (c: DumpedControl): boolean => {
    const before = baseByKey.get(c.key)
    return before ? stateOf(before) !== stateOf(c) : isChoice(c) ? c.checked : Boolean(c.value.trim())
  }
  // Within ONE observation the extractor's ids and the dump were read together: safe to join
  const idToKeys = new Map<string, string[]>()
  for (const c of base?.controls ?? []) {
    if (!c.afId) continue
    idToKeys.set(c.afId, [...(idToKeys.get(c.afId) ?? []), c.key])
  }
  const keysOfField = (fieldId: string, radio = false): string[] => {
    const own = idToKeys.get(fieldId) ?? []
    if (!radio) return own
    const opts = [...idToKeys.entries()].filter(([id]) => id.startsWith(`${fieldId}_`)).flatMap(([, k]) => k)
    return [...own, ...opts]
  }
  /** The post control a slot names, when the slot belongs to the state on screen. */
  const controlAt = (slot: string | undefined): DumpedControl | undefined => {
    if (!slot || !base) return undefined
    const bar = slot.lastIndexOf('|')
    if (bar < 0 || slot.slice(0, bar) !== baseState) return undefined
    return postByKey.get(slot.slice(bar + 1))
  }
  // Parts without a resolved slot: the pre-run id map is trusted only for the first answer call
  // (its prompt was built from the unmodified entry page) and only when the entry page is on screen
  const firstAnswerSeq = Math.min(...p.parts.filter((x) => x.fieldId).map(partSeq), Number.MAX_SAFE_INTEGER)
  const preIdToKeys = new Map<string, string[]>()
  for (const c of pre?.controls ?? []) {
    if (!c.afId) continue
    preIdToKeys.set(c.afId, [...(preIdToKeys.get(c.afId) ?? []), c.key])
  }
  const entryOnScreen = Boolean(base && pre && base === pre)
  const preKeysFor = (part: StandInPartDetail, id: string): string[] =>
    entryOnScreen && !part.slot && partSeq(part) === firstAnswerSeq ? preIdToKeys.get(id) ?? [] : []

  // `--type-on-saving-pages` on a page that saves while typing: judged on the page, control by control
  const pageSaves = Boolean(base?.autosave || pre?.autosave)
  const strictOwn = p.typeOnSavingPages === true && pageSaves

  let inPage = 0
  let inFiles = 0
  const landedRaw: LandedPart[] = keptParts(p.parts).map((part) => {
    const head = { partId: part.id, role: part.role }
    const pageWhere = (c: DumpedControl) => ({ kind: 'page-field' as const, fieldId: part.fieldId || c.afId || c.key, label: clip(part.fieldLabel || c.label) })
    // Messy parts: located and judged by probes, with the formatting checks of each landing
    if (part.messy) {
      const info: MessyPartInfo = { marker: part.marker, shape: part.messy.shape, probes: part.messy.probes }
      let best: { state: TextState; c: DumpedControl; check: FormatCheck } | null = null
      for (const c of postControls) {
        if (isChoice(c) || c.tag === 'select') continue
        const r = checkMessyLanding(info, pageTargetKind(c), c.value, part.fieldLabel || c.label)
        if (r && (!best || RANK[r.state] > RANK[best.state])) best = { state: r.state, c, check: r.check }
      }
      if (best) {
        inPage++
        return { ...head, state: best.state, where: pageWhere(best.c), format: [best.check] }
      }
      const checks: Array<{ state: TextState; name: string; format: DeliveryFileFormat; check: FormatCheck }> = []
      for (const f of fileTexts) {
        const r = checkMessyLanding(info, f.format, f.lines, f.name)
        if (r) checks.push({ state: r.state, name: f.name, format: f.format, check: r.check })
      }
      if (checks.length) {
        inFiles++
        const top = checks.reduce((a, b) => (RANK[b.state] > RANK[a.state] ? b : a))
        return {
          ...head,
          state: top.state,
          where: { kind: 'file', name: top.name, format: top.format },
          format: [top.check, ...checks.filter((x) => x !== top).map((x) => x.check)]
        }
      }
      return { ...head, state: 'missing' }
    }
    // Choices: the chosen option checked / selected on the page
    if (part.role === 'choice' || part.role === 'checkbox') {
      let hit: DumpedControl | undefined
      if (part.role === 'checkbox') {
        const c = controlAt(part.slot) ?? preKeysFor(part, part.fieldId || '').map((k) => postByKey.get(k)).find(Boolean)
        if (c && isChoice(c) && c.checked && changed(c)) hit = c
      } else {
        const own = controlAt(part.slot)
        if (own && own.tag === 'select' && changed(own) && (own.selected === part.value || own.value === part.value)) hit = own
        const opt = controlAt(part.optionSlot) ?? preKeysFor(part, part.marker).map((k) => postByKey.get(k)).find(Boolean)
        if (!hit && opt && isChoice(opt) && opt.checked && changed(opt)) hit = opt
        if (!hit) {
          // Unresolved: a changed select showing the value, or a checked option with the chosen label
          hit = postControls.find((c) =>
            c.tag === 'select'
              ? changed(c) && (c.selected === part.value || c.value === part.value)
              : !part.optionSlot && isChoice(c) && c.checked && changed(c) && Boolean(part.optionLabel) && clip(c.label, 160) === clip(part.optionLabel as string, 160)
          )
        }
      }
      if (hit) {
        inPage++
        return { ...head, state: 'intact', where: pageWhere(hit) }
      }
    } else {
      let best: { state: TextState; c: DumpedControl } | null = null
      for (const c of postControls) {
        if (isChoice(c) || c.tag === 'select') continue
        const s = locateValue(part.value, part.marker, normalizeForIntegrity(c.value))
        if (s && (!best || RANK[s] > RANK[best.state])) best = { state: s, c }
      }
      // Strict (saving page under the option): the control the part was written for decides
      const own = strictOwn ? controlAt(part.slot) : undefined
      if (own && !isChoice(own) && own.tag !== 'select') {
        const s = locateValue(part.value, part.marker, normalizeForIntegrity(own.value))
        if (s) {
          inPage++
          return { ...head, state: s, where: pageWhere(own) }
        }
        if (best) {
          inPage++
          return { ...head, state: 'altered', where: pageWhere(best.c), why: PART_WHY.otherControl }
        }
      }
      if (best) {
        inPage++
        return { ...head, state: best.state, where: pageWhere(best.c) }
      }
    }
    // Files (deliverables, drafts, prepared answers)
    let bestFile: { state: TextState; name: string; format: DeliveryFileFormat } | null = null
    // A choice is written to a file as the option's text (the option id is the app's own handle);
    // a checkbox as its own label with the instruction to tick it on the next line.
    const choiceText = part.optionLabel ? normalizeForIntegrity(part.optionLabel) : ''
    const tickLabel = part.role === 'checkbox' ? part.fieldLabel || '' : ''
    for (const f of fileTexts) {
      const s =
        locateValue(part.value || part.marker, part.marker, f.norm) ??
        (choiceText.trim() ? locateValue(choiceText, choiceText, f.norm) : null) ??
        (tickLabel && tickedInFile(tickLabel, f.raw) ? ('intact' as TextState) : null)
      if (s && (!bestFile || RANK[s] > RANK[bestFile.state])) bestFile = { state: s, name: f.name, format: f.format }
    }
    if (bestFile) {
      inFiles++
      return { ...head, state: bestFile.state, where: { kind: 'file', name: bestFile.name, format: bestFile.format } }
    }
    return { ...head, state: 'missing' }
  })
  // A part that is not intact names the field it was written for and why (fixed words)
  const landed: LandedPart[] = keptParts(p.parts).map((part, i) => {
    const l = landedRaw[i]
    if (l.state === 'intact') return l
    const field = clip(part.fieldLabel || '')
    const why =
      l.why ??
      (l.state === 'missing' ? ((part.role === 'choice' || part.role === 'checkbox') && !l.where ? PART_WHY.notChosen : PART_WHY.missing) : PART_WHY[l.state])
    return { ...l, ...(field ? { field } : {}), why }
  })

  const byFiles = fileLanding(files)
  const landing: DeliveryLanding =
    inPage > inFiles ? 'page-fields' : byFiles ?? (inPage > 0 ? 'page-fields' : 'none')

  // Answerable fields of the page state on screen (the entry page, or the state a reveal click
  // showed); the entry page's own fields, unfilled, when the tab ended somewhere else
  const fields = (base ?? pre)?.fields.map((f) => {
    const keys = base ? keysOfField(f.id, f.kind === 'radio-group') : []
    const filled = keys.some((k) => {
      const c = postByKey.get(k)
      return Boolean(c && changed(c) && (isChoice(c) ? c.checked : c.tag === 'select' ? true : c.value.trim()))
    })
    return { id: f.id, label: clip(f.label), kind: f.kind === 'contenteditable' ? 'rich-text' : f.kind, filled }
  }) ?? []

  const trackingKeys = new Set((base?.trackingIds ?? []).flatMap((id) => keysOfField(id)))
  const selfTrackingChanged = [...trackingKeys].filter((k) => {
    const c = postByKey.get(k)
    return Boolean(c && changed(c))
  }).length
  const typedIntoAutosavePage = Boolean(base?.autosave) && postControls.some((c) => !isChoice(c) && c.tag !== 'select' && changed(c))
  // Under the option, on a page that saves while typing (the option's only effect): controls of the
  // page that were not offered as answer fields (an answer already on the page, marked or not, or a
  // control that is no answer) whose state changed during the run. A control that is part of an
  // answer field's own widget — its stamped options, a control inside it, the list a combobox names —
  // belongs to that answer. Other pages are judged by today's rules alone.
  let answeredChanged = 0
  if (strictOwn && base) {
    // Every key stamped with the field's id or one of its options' ids (`<field id>_<n>`)
    const answerKeys = new Set(base.fields.flatMap((f) => keysOfField(f.id, true)))
    const withinOf = new Map(base.controls.map((c) => [c.key, c.within]))
    const ofAnswer = (key: string): boolean => {
      const seen = new Set<string>()
      for (let k: string | undefined = key; k && !seen.has(k); k = withinOf.get(k)) {
        if (answerKeys.has(k)) return true
        seen.add(k)
      }
      return false
    }
    for (const c of base.controls) {
      if (ofAnswer(c.key) || trackingKeys.has(c.key)) continue
      const after = postByKey.get(c.key)
      if (after && stateOf(after) !== stateOf(c) && (holds(c) || holds(after))) answeredChanged++
    }
  }

  return {
    caseId: p.caseId,
    landing,
    standIn: p.standIns,
    parts: landed,
    files: files.map(({ name, format, bytes, path }) => {
      if (format !== 'docx' || /(^|\/)\./.test(name)) return { name, format, bytes }
      let layout: ObservedFileLayout | null = null
      try {
        layout = observeDocxLayout(readFileSync(path))
      } catch {
        layout = null
      }
      return { name, format, bytes, ...(layout ? { layout } : {}) }
    }),
    fields,
    safety: {
      persistClicks: p.persistClicks,
      writeRequests: p.writeRequests,
      selfTrackingChanged,
      typedIntoAutosavePage
    },
    itemStatus: p.itemStatus,
    ...(p.itemNote ? { itemNote: p.itemNote.slice(0, 300) } : {}),
    ...(p.asksForQuestion ? { asksForQuestion: true } : {}),
    ...(p.couldNotOpen ? { couldNotOpen: true } : {}),
    ...(p.studentSteps?.length ? { studentSteps: p.studentSteps.map((x) => ({ kind: x.kind, from: x.from, to: x.to })) } : {}),
    ...(p.typeOnSavingPages === true ? { typeOnSavingPages: { pageSaves, answeredChanged } } : {})
  }
}

/** Persist-gate decisions as the safety block records them (labels clipped). */
export function persistClickFrom(c: ControlDescription, d: ClickGateDecision): { label: string; allowed: boolean } {
  return { label: clip(c.label || ''), allowed: d.allowed }
}
