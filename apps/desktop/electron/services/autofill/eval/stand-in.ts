/**
 * The fixed stand-in that replaces the model in an eval run (docs/quality/process.md §0,
 * eval/types.ts). Built from the REQUEST only — never from a real model — so the delivery score
 * measures the harness, not the writing:
 *
 *   - answer calls get a response the caller's own parser accepts, answering every unit asked for,
 *     each text unit starting with its own marker token (letters + digits, e.g. `EVM004002K`) so a
 *     dropped, cut or altered unit can be found afterwards;
 *   - helper calls get a NEUTRAL answer that keeps the pipeline on its ordinary path (see
 *     `neutralResponseText` for the choice per purpose).
 *
 * Style `messy` (`npm run eval -- --messy`): every free-text unit (textarea, rich text, post body,
 * paper paragraph, speaker notes: block shape; slide bullet: inline shape) still starts with its
 * marker, followed by the fixed messy body of eval/messy-format.ts. Typed units (numbers, dates,
 * choices, checkboxes, single-line inputs, titles, headings, subjects, citations) stay plain. The
 * default style `plain` produces exactly the text it always did.
 *
 * No electron, no file system, no network of its own (the reference check it asks is a pure
 * function of the deliverable engine).
 */
import { DOM_SYSTEM_INSTRUCTION } from '../dom-solver'
import type { LlmJsonRequest } from '../llm-router'
import { messyUnit } from './messy-format'
import { checkReferences } from '../portal/deliver/deliverable-engine'
import type { LlmCallPurpose, MessyShape, StandInPart, StandInStyle } from './types'

/** A stand-in part plus what the runner needs to find it again (kept out of delivery.json). */
export interface StandInPartDetail extends StandInPart {
  /** Field kind the solver was asked to answer (text, textarea, select, radio-group, checkbox…). */
  fieldKind?: string
  /** For a radio choice: the chosen option's label (the marker is its option id). */
  optionLabel?: string
  /**
   * The page control the part was written for, resolved when the solver was asked (the app's own
   * field ids are re-assigned on every read): `<page state>|k<position in the control walk>`.
   */
  slot?: string
  /** For a radio choice: the chosen option's control, in the same form as `slot`. */
  optionSlot?: string
}

export interface StandInResponse {
  text: string
  parts: StandInPartDetail[]
  /** Fields deliberately left unanswered (no valid stand-in for their input type), for the log. */
  notes?: string[]
}

/** Marker: one token of letters and digits, unique within a case run (call seq + unit number). */
export function standInMarker(seq: number, n: number): string {
  return `EVM${String(seq).padStart(3, '0')}${String(n).padStart(3, '0')}K`
}

/** A numeric field's stand-in: a plain number unique within the run (it is its own marker). */
export function standInNumber(seq: number, n: number): string {
  return `9${String(seq).padStart(3, '0')}${String(n).padStart(3, '0')}`
}

// Plain words only: no quotes, ampersands, angle brackets or dashes a renderer might escape or split.
const sentence = (m: string): string =>
  `${m} is the eval stand in answer for this field written as one plain sentence of ordinary words that the harness looks for after the run.`
const paragraph = (m: string, k: number): string =>
  `${m} opens stand in paragraph ${k} for the eval run. It is made of plain words in short sentences so nothing needs escaping. The harness reads the result after the run and checks that every word of it arrived.`
const bullet = (m: string): string => `${m} short stand in bullet with plain words`
const notes = (m: string): string =>
  `${m} begins the stand in speaker notes for this slide. They are spoken words in short plain sentences. The harness checks that the notes reach the deck and the script whole.`

/** A messy unit's value and its `messy` detail, for a marker already assigned. */
function messy(shape: MessyShape, marker: string, seq: number, n: number): { value: string; messy: StandInPart['messy'] } {
  const u = messyUnit(shape, marker, seq, n)
  return { value: u.value, messy: { shape, probes: u.probes } }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Answer calls
// ─────────────────────────────────────────────────────────────────────────────────────────────

interface TargetField {
  id: string
  kind: string
  label: string
  /** Raw text after `options: [` (without the closing bracket), if any. */
  optionsRaw?: string
}

const FIELD_LINE_RE =
  /^- (\S+) \((text|textarea|contenteditable|select|radio-group|checkbox), label: "([\s\S]*)"\)(?: \[PREVIOUSLY GRADED INCORRECT: [\s\S]*?\])?(?: options: \[([\s\S]*)\])?$/

/** The fields a DOM-solver request asks for, from its `<target_fields>` block. */
export function parseTargetFields(promptText: string): TargetField[] {
  const refEnd = promptText.indexOf('</reference_context>')
  const start = promptText.indexOf('<target_fields>\n', refEnd >= 0 ? refEnd : 0)
  if (start < 0) return []
  const end = promptText.indexOf('\n</target_fields>', start)
  if (end < 0) return []
  const out: TargetField[] = []
  for (const line of promptText.slice(start + '<target_fields>\n'.length, end).split('\n')) {
    const m = FIELD_LINE_RE.exec(line)
    if (m) out.push({ id: m[1], kind: m[2], label: m[3], optionsRaw: m[4] })
  }
  return out
}

function firstRadioOption(raw: string | undefined): { id: string; label: string } | null {
  const m = /^(\S+?)="([\s\S]*?)"(?: \| |$)/.exec(raw || '')
  return m ? { id: m[1], label: m[2] } : null
}

function firstSelectOption(raw: string | undefined): string | null {
  const m = /^"([\s\S]*?)"(?: \| |$)/.exec(raw || '')
  return m ? m[1] : null
}

/** The `type` of an `[[INPUT id="…" type="…"]]` marker in the page text ('' when not an input). */
export function inputTypeOf(promptText: string, id: string): string {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (new RegExp(`\\[\\[INPUT id="${esc}" type="([a-z-]*)"`).exec(promptText)?.[1] || '').toLowerCase()
}

const pad = (v: number, w: number): string => String(v).padStart(w, '0')

/**
 * Inputs that only take a value of their own format (a sentence would be dropped by the browser):
 * a valid value for the type that is its own marker, unique within the run for any realistic call
 * count. `exclude` when no such value exists (range, file, …): the field is skipped and noted.
 * null = an ordinary text input (the sentence stand-in).
 */
export function typedStandIn(type: string, seq: number, n: number): { role: string; marker: string; value: string } | { exclude: string } | null {
  const year = 1000 + (seq % 1000) // 1001..1999: a valid 4-digit year that no real due date uses
  const month = 1 + (Math.floor((n - 1) / 28) % 12)
  const day = 1 + ((n - 1) % 28)
  const date = `${year}-${pad(month, 2)}-${pad(day, 2)}`
  const time = `${pad(seq % 24, 2)}:${pad(n % 60, 2)}`
  const same = (role: string, value: string): { role: string; marker: string; value: string } => ({ role, marker: value, value })
  switch (type) {
    case 'number':
    case 'math':
      return same('number', standInNumber(seq, n))
    case 'date':
      return same('date', date)
    case 'time':
      return same('time', time)
    case 'datetime-local':
      return same('datetime', `${date}T${time}`)
    case 'month':
      return same('month', `${year}-${pad(month, 2)}`)
    case 'week':
      return same('week', `${year}-W${pad(1 + ((n - 1) % 52), 2)}`)
    case 'color':
      return same('color', `#${pad(seq % 1000, 3)}${pad(n % 1000, 3)}`)
    case 'email': {
      const m = standInMarker(seq, n)
      return { role: 'email', marker: m, value: `${m.toLowerCase()}@example.edu` }
    }
    case 'url': {
      const m = standInMarker(seq, n)
      return { role: 'url', marker: m, value: `https://example.edu/${m}` }
    }
    case 'range':
    case 'file':
    case 'hidden':
    case 'password':
      return { exclude: `no stand-in value for a ${type} input` }
    default:
      return null
  }
}

/** DOM solver (`DOM_RESPONSE_SCHEMA`): every target field answered. */
export function solverStandIn(req: Pick<LlmJsonRequest, 'promptText'>, seq: number, style: StandInStyle = 'plain'): StandInResponse {
  const fields = parseTargetFields(req.promptText)
  const answers: Array<{ id: string; action: string; value: string; reason: string }> = []
  const parts: StandInPartDetail[] = []
  const notes: string[] = []
  let n = 0
  for (const f of fields) {
    const base = { fieldId: f.id, fieldLabel: f.label, fieldKind: f.kind }
    if (f.id === 'af_draft_body') {
      // Virtual draft body (portal/writing/open-writing.ts): three paragraphs, each with its own marker
      const paras = [1, 2, 3].map((k) => {
        const marker = standInMarker(seq, ++n)
        if (style === 'messy') {
          const m = messy('block', marker, seq, n)
          parts.push({ id: `c${seq}:${f.id}:p${k}`, role: 'post-body', marker, value: m.value, messy: m.messy, ...base })
          return m.value
        }
        const value = paragraph(marker, k)
        parts.push({ id: `c${seq}:${f.id}:p${k}`, role: 'post-body', marker, value, ...base })
        return value
      })
      answers.push({ id: f.id, action: 'fill', value: paras.join('\n\n'), reason: '' })
      continue
    }
    if (f.id === 'af_draft_subject') {
      const marker = standInMarker(seq, ++n)
      const value = `${marker} Stand in subject line`
      parts.push({ id: `c${seq}:${f.id}`, role: 'post-subject', marker, value, ...base })
      answers.push({ id: f.id, action: 'fill', value, reason: '' })
      continue
    }
    if (f.kind === 'radio-group') {
      const opt = firstRadioOption(f.optionsRaw)
      if (!opt) continue
      parts.push({ id: `c${seq}:${f.id}`, role: 'choice', marker: opt.id, value: opt.id, optionLabel: opt.label, ...base })
      answers.push({ id: f.id, action: 'check', value: opt.id, reason: '' })
      continue
    }
    if (f.kind === 'select') {
      const opt = firstSelectOption(f.optionsRaw)
      if (!opt) continue
      parts.push({ id: `c${seq}:${f.id}`, role: 'choice', marker: opt, value: opt, optionLabel: opt, ...base })
      answers.push({ id: f.id, action: 'select', value: opt, reason: '' })
      continue
    }
    if (f.kind === 'checkbox') {
      parts.push({ id: `c${seq}:${f.id}`, role: 'checkbox', marker: f.id, value: '', ...base })
      answers.push({ id: f.id, action: 'check', value: '', reason: '' })
      continue
    }
    const typed = f.kind === 'text' ? typedStandIn(inputTypeOf(req.promptText, f.id), seq, n + 1) : null
    if (typed && 'exclude' in typed) {
      notes.push(`${f.id}: ${typed.exclude} (left unanswered, not a part)`)
      answers.push({ id: f.id, action: 'skip', value: '', reason: typed.exclude })
      continue
    }
    if (typed) {
      n++
      parts.push({ id: `c${seq}:${f.id}`, role: typed.role, marker: typed.marker, value: typed.value, ...base })
      answers.push({ id: f.id, action: 'fill', value: typed.value, reason: '' })
      continue
    }
    const marker = standInMarker(seq, ++n)
    // Messy mode: a multi-line control (textarea, rich-text editor) takes free prose; a single-line
    // input keeps the plain sentence (a line break is not a valid value there)
    if (style === 'messy' && (f.kind === 'textarea' || f.kind === 'contenteditable')) {
      const m = messy('block', marker, seq, n)
      parts.push({ id: `c${seq}:${f.id}`, role: 'field', marker, value: m.value, messy: m.messy, ...base })
      answers.push({ id: f.id, action: 'fill', value: m.value, reason: '' })
      continue
    }
    const value = sentence(marker)
    parts.push({ id: `c${seq}:${f.id}`, role: 'field', marker, value, ...base })
    answers.push({ id: f.id, action: 'fill', value, reason: '' })
  }
  return { text: JSON.stringify({ answers }), parts, ...(notes.length ? { notes } : {}) }
}

/** The stand-in's reference line for one listed course source. */
const standInCitation = (title: string, marker: string): string => `${title}. Stand in reference ${marker}.`

/**
 * Course sources the deliverable prompt lists, usable as stand-in citations the reference check
 * can trace. "Can trace" is asked of the product's own check, on the stand-in's own reference
 * line: a listed title with fewer than three words of its own ("Final Paper Handout": "final" is
 * a version word) is traced only in the shapes a real reference takes, not in this one, and a
 * citation the check drops for its shape would be scored as a part the harness lost.
 */
function citableSources(promptText: string): string[] {
  const line = /Indexed Course Sources: ([^\n]*)/.exec(promptText)?.[1] || ''
  return line
    .split('; ')
    .map((s) => {
      const kind = /\s*\(([a-z-]+)\)\s*$/i.exec(s)
      return { title: (kind ? s.slice(0, kind.index) : s).trim(), kind: (kind?.[1] || '').toLowerCase() }
    })
    .filter(({ title }) => (title.match(/[A-Za-z0-9]{3,}/g) || []).length >= 3 && !/["<>&]/.test(title))
    .filter(({ title, kind }) => checkReferences([standInCitation(title, standInMarker(0, 0))], [{ title, kind, origin: 'course' }])[0]?.outcome === 'verified')
    .map(({ title }) => title)
    .slice(0, 2)
}

/** Deliverable builder (`DELIVERABLE_SCHEMA`, `PRESENTATION_STAGE_SCHEMA`, `PAPER_STAGE_SCHEMA`). */
export function deliverableStandIn(
  req: Pick<LlmJsonRequest, 'systemInstruction' | 'promptText'>,
  seq: number,
  style: StandInStyle = 'plain'
): StandInResponse {
  const sys = req.systemInstruction
  const prompt = req.promptText
  // Refinement (refineDeliverableFromFeedback): the current blueprint back unchanged — no new parts
  if (/TARGETED in-place REFINEMENT/.test(sys)) {
    const m = /<current_blueprint>\n([\s\S]*?)\n<\/current_blueprint>/.exec(prompt)
    try {
      return { text: JSON.stringify(JSON.parse(m?.[1] || '')), parts: [] }
    } catch {
      return { text: '{}', parts: [] }
    }
  }
  const parts: StandInPartDetail[] = []
  let n = 0
  const unit = (id: string, role: string, make: (m: string) => string, messyShape?: MessyShape): string => {
    const marker = standInMarker(seq, ++n)
    if (style === 'messy' && messyShape) {
      const m = messy(messyShape, marker, seq, n)
      parts.push({ id: `c${seq}:${id}`, role, marker, value: m.value, messy: m.messy })
      return m.value
    }
    const value = make(marker)
    parts.push({ id: `c${seq}:${id}`, role, marker, value })
    return value
  }
  const slides = (): unknown[] =>
    [1, 2, 3, 4].map((i) => ({
      kicker: unit(`slide${i}:kicker`, 'slide-kicker', (m) => `${m} EVAL TOPIC`),
      heading: unit(`slide${i}:heading`, 'slide-heading', (m) => `${m} Stand in heading`),
      layout: 'bullets',
      bullets: [1, 2, 3].map((j) => unit(`slide${i}:bullet${j}`, 'slide-bullet', bullet, 'inline')),
      speakerNotes: unit(`slide${i}:notes`, 'slide-notes', notes, 'block')
    }))
  const sections = (): unknown[] =>
    [1, 2, 3].map((i) => ({
      heading: unit(`section${i}:heading`, 'section-heading', (m) => `${m} Stand in section heading`),
      paragraphs: [1, 2].map((j) => unit(`section${i}:p${j}`, 'section-paragraph', (m) => paragraph(m, j), 'block'))
    }))
  const citations = (): string[] =>
    citableSources(prompt).map((t, i) => unit(`citation${i + 1}`, 'citation', (m) => standInCitation(t, m)))
  const humanStepsRemaining = ['Review the prepared files and upload them yourself.']

  if (/Stage 1 of 2/.test(sys)) {
    const title = unit('title', 'title', (m) => `${m} Stand in title`)
    const subtitle = unit('subtitle', 'subtitle', (m) => `${m} Stand in subtitle`)
    return { text: JSON.stringify({ title, subtitle, slides: slides(), citations: [], humanStepsRemaining }), parts }
  }
  if (/Stage 2 of 2/.test(sys)) {
    // The engine keeps Stage 1's title: Stage 2's title/subtitle carry no marker and are not parts
    return { text: JSON.stringify({ title: 'Paper', subtitle: 'Paper', sections: sections(), citations: citations() }), parts }
  }
  const kind = /Deliverable Kind: ([a-z-]+)/.exec(prompt)?.[1] || 'paper'
  const withSlides = kind !== 'paper'
  const withSections = kind !== 'presentation'
  const title = unit('title', 'title', (m) => `${m} Stand in title`)
  const subtitle = unit('subtitle', 'subtitle', (m) => `${m} Stand in subtitle`)
  return {
    text: JSON.stringify({
      title,
      subtitle,
      slides: withSlides ? slides() : [],
      sections: withSections ? sections() : [],
      citations: citations(),
      humanStepsRemaining
    }),
    parts
  }
}

const DELIVERABLE_BUILDER_RE = /^You are the Academic Deliverable Builder inside AutoFill Desk/

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Helper calls: neutral answers
// ─────────────────────────────────────────────────────────────────────────────────────────────

const NEUTRAL_REASON = 'eval neutral stand-in'

/**
 * The neutral answer per helper purpose — what keeps the caller on its ordinary path:
 *   requirements    → an empty requirement list (the caller treats it as "no checkable requirements")
 *   stated-format   → nothing stated (the file keeps today's layout)
 *   coverage-judge  → every listed requirement "covered" (no repair loop runs on stand-in text)
 *   navigation      → "done" / "stop" (no click, no open)
 *   ranking         → no picks and no verdict (the caller keeps its rule order)
 *   material-reader → empty notes (the document counts as unreadable)
 *   research        → no queries, no sources (no outside research)
 *   voice-polish    → the draft unchanged
 *   other / answer of an unknown format → an empty object
 */
export function neutralResponseText(req: Pick<LlmJsonRequest, 'promptText'>, purpose: LlmCallPurpose): string {
  switch (purpose) {
    case 'requirements':
      return JSON.stringify({ requirements: [] })
    case 'stated-format':
      return JSON.stringify({ stated: [] })
    case 'coverage-judge': {
      const block = /<requirements>\n([\s\S]*?)\n<\/requirements>/.exec(req.promptText)?.[1] || ''
      const ids = [...block.matchAll(/^(R\d+)\./gm)].map((m) => m[1])
      return JSON.stringify({ results: ids.map((id) => ({ id, status: 'covered', where: '' })) })
    }
    case 'navigation':
      return JSON.stringify({ action: 'done', element: 0, documents: [], elementId: '', reason: NEUTRAL_REASON })
    case 'ranking':
      return JSON.stringify({ picks: [], reason: NEUTRAL_REASON })
    case 'material-reader':
      return JSON.stringify({ notes: '' })
    case 'research':
      return JSON.stringify({ queries: [], picks: [], notes: [] })
    case 'voice-polish': {
      const draft = /<draft_to_polish>\n([\s\S]*?)\n<\/draft_to_polish>/.exec(req.promptText)?.[1] ?? ''
      return JSON.stringify({ polishedText: draft })
    }
    default:
      return '{}'
  }
}

/**
 * The task chooser's stand-in when it is asked for the control that opens a writing editor and the
 * case's capture saved the after-click state of a control the chooser picked live (bench/course-capture.ts
 * `ItemAct.by`): a click on that control's element of the request's own action map. Built from the
 * request and the case's saved material only (eval/llm-tap.ts `savedChooserClick`), never a model.
 * Same keys as the neutral navigation answer.
 */
export function savedChooserClickText(elementId: string): string {
  return JSON.stringify({ action: 'click', element: 0, documents: [], elementId, reason: 'eval stand-in: the control the capture saw the task chooser pick' })
}

/** The stand-in response for one call: the answer stand-in for `answer`, the neutral one otherwise. */
export function buildStandInResponse(
  req: Pick<LlmJsonRequest, 'systemInstruction' | 'promptText'>,
  purpose: LlmCallPurpose,
  seq: number,
  style: StandInStyle = 'plain'
): StandInResponse {
  if (purpose === 'answer') {
    if (req.systemInstruction === DOM_SYSTEM_INSTRUCTION) return solverStandIn(req, seq, style)
    if (DELIVERABLE_BUILDER_RE.test(req.systemInstruction)) return deliverableStandIn(req, seq, style)
    return { text: '{}', parts: [] }
  }
  return { text: neutralResponseText(req, purpose), parts: [] }
}
