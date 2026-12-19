/**
 * Splits the prompt of an `answer` model call into blocks, so the context scorer can tell the
 * assignment's own text, course material, the requirement list and other context apart
 * (eval/types.ts, docs/quality/process.md §0). Pure: no electron, no file system. Never throws.
 *
 * It parses what the app's prompt builders actually emit:
 *
 *  - dom-solver.ts `solveDomSnapshot` (fields, posts, short answers):
 *      `Page: …` + answer-style rules, `<reference_context>` (the caller's context, see below),
 *      optional `<writing_voice>`, `<target_fields>`, `<webpage_content>` (the page chunk).
 *  - controller.ts writing tasks put into `<reference_context>`, joined with "\n":
 *      profile text, `Course: … — …`, buildWritingSolverContext (open-writing.ts; untagged, ends with
 *      "Writing prompt as shown on the topic page:\n<prompt>"), buildWritingRequirementsContext
 *      (`<writing_requirements>`, writing-coverage.ts), the grounding block
 *      (`<course_materials course="…">`, course-model/source-store.ts formatContextBlock) and the
 *      writing-style block (writing-style.ts: `<writing_style kind="…">`, then a `<writing_voice>`
 *      block when the student has voice samples).
 *  - portal/deliver/deliverable-engine.ts `sharedContextBlocks` (decks, papers, scripts):
 *      `Course:` / `Assignment:` / `Deliverable Kind:` lines, `<student_topic_angle>`,
 *      `<student_notes>`, `<course_materials>` (buildCourseMaterialsPromptBlock: an
 *      "Indexed Course Sources: …" manifest line, then the controller's block: optional untagged
 *      OUTSIDE RESEARCH block (outside-research.ts buildResearchBlock) + the nested
 *      `<course_materials course="…">` grounding block), `<writing_voice>`,
 *      `<assignment_page_rubric>` (the page text), `<assignment_requirements source="…">`
 *      (spec-coverage.ts buildRequirementsChecklistBlock).
 *
 * Course sources inside a material block are delimited by a head line
 *   `[Source N | <kind>] <title>`  (course-model/source-store.ts formatContextBlock), and
 *   `[W<N>] <title> — <publisher>, <year>`  (outside-research.ts buildResearchBlock).
 */

export type PackageBlockKind = 'assignment' | 'material' | 'requirements' | 'voice' | 'fields' | 'other'

export interface PackageBlock {
  kind: PackageBlockKind
  /** Tag name without brackets (e.g. `course_materials`), or null for untagged text. */
  tag: string | null
  /** A short name for the block: the tag's `course` / `source` / `kind` attribute or a fixed label. */
  title?: string
  /** The block's inner text, trimmed (tags of the block itself removed). */
  text: string
}

export interface MaterialSource {
  /** The source's title from its head line ('' when the block has no head lines). */
  title: string
  /** The kind from the head line (`reading`, `slides`, …), `research` for outside sources, `unknown` otherwise. */
  kind: string
  /** The source's body, trimmed (head line excluded). */
  text: string
}

/** Tags the app emits, by what they hold. Anything else is `other`. */
const TAG_KIND: Record<string, PackageBlockKind> = {
  webpage_content: 'assignment',
  assignment_page_rubric: 'assignment',
  earlier_page_context: 'assignment',
  instructions: 'assignment',
  course_materials: 'material',
  course_terms_to_preserve: 'material',
  assignment_requirements: 'requirements',
  writing_requirements: 'requirements',
  requirements: 'requirements',
  writing_voice: 'voice',
  writing_style: 'voice',
  target_fields: 'fields'
}

/** Tags that only wrap other blocks: their content is parsed again. */
const CONTAINER_TAGS = new Set(['reference_context'])

/** The line open-writing.ts buildWritingSolverContext puts before the topic page's prompt. */
const WRITING_PROMPT_LINE_RE = /^Writing prompt as shown on the topic page:[ \t]*$/m
/** The first line of outside-research.ts buildResearchBlock. */
const RESEARCH_START_RE = /^OUTSIDE RESEARCH \(/

const OPEN_TAG_RE = /<([a-z][a-z0-9_]*)((?:\s+[a-z_][\w-]*="[^"]*")*)\s*>/gi

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Index just past the close tag that matches an open tag of `name` ending at `from`, or -1. */
function findClose(text: string, name: string, from: number): { start: number; end: number } | null {
  const re = new RegExp(`<(/?)${escapeRe(name)}((?:\\s+[a-z_][\\w-]*="[^"]*")*)\\s*>`, 'gi')
  re.lastIndex = from
  let depth = 1
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m[1] === '/') {
      depth -= 1
      if (depth === 0) return { start: m.index, end: m.index + m[0].length }
    } else {
      depth += 1
    }
  }
  return null
}

function attrOf(attrs: string, name: string): string | undefined {
  const m = new RegExp(`\\b${escapeRe(name)}="([^"]*)"`, 'i').exec(attrs || '')
  return m ? m[1] : undefined
}

/** Untagged text: the writing prompt and outside research are recognised, the rest is `other`. */
function untaggedBlocks(text: string): PackageBlock[] {
  const out: PackageBlock[] = []
  const push = (kind: PackageBlockKind, body: string, title?: string): void => {
    const t = body.trim()
    if (t) out.push({ kind, tag: null, ...(title ? { title } : {}), text: t })
  }
  const promptLine = WRITING_PROMPT_LINE_RE.exec(text)
  if (promptLine) {
    push('other', text.slice(0, promptLine.index))
    push('assignment', text.slice(promptLine.index + promptLine[0].length), 'writing prompt')
    return out
  }
  // Outside research may follow other untagged lines: split at its first line
  const lines = text.split('\n')
  const at = lines.findIndex((l) => RESEARCH_START_RE.test(l.trim()))
  if (at >= 0) {
    push('other', lines.slice(0, at).join('\n'))
    push('material', lines.slice(at).join('\n'), 'outside research')
    return out
  }
  push('other', text)
  return out
}

function parseSegment(text: string, depth: number): PackageBlock[] {
  const out: PackageBlock[] = []
  let cursor = 0
  const re = new RegExp(OPEN_TAG_RE.source, 'gi')
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const name = m[1].toLowerCase()
    const close = findClose(text, m[1], m.index + m[0].length)
    // An open tag without its close (page text such as "x <y> z") is plain text
    if (!close) continue
    out.push(...untaggedBlocks(text.slice(cursor, m.index)))
    const inner = text.slice(m.index + m[0].length, close.start)
    if (CONTAINER_TAGS.has(name) && depth < 4) {
      out.push(...parseSegment(inner, depth + 1))
    } else {
      const attrs = m[2] || ''
      const title = attrOf(attrs, 'course') ?? attrOf(attrs, 'source') ?? attrOf(attrs, 'kind')
      out.push({ kind: TAG_KIND[name] ?? 'other', tag: name, ...(title ? { title } : {}), text: inner.trim() })
    }
    cursor = close.end
    re.lastIndex = close.end
  }
  out.push(...untaggedBlocks(text.slice(cursor)))
  return out
}

/** Splits one prompt (system instruction or user text) into blocks, in document order. */
export function parsePackageBlocks(promptText: string): PackageBlock[] {
  try {
    return parseSegment(String(promptText ?? '').replace(/\r\n?/g, '\n'), 0)
  } catch {
    const t = String(promptText ?? '').trim()
    return t ? [{ kind: 'other', tag: null, text: t }] : []
  }
}

const SOURCE_HEAD_RE = /^\[Source \d+ \| ([^\]\n]+)\] ([^\n]*)$/
const RESEARCH_HEAD_RE = /^\[W\d+\] ([^\n]*)$/
const MANIFEST_RE = /^Indexed Course Sources: /

/**
 * Splits the text of a material block into its sources. Nested `<course_materials>` tags and the
 * "Indexed Course Sources:" manifest line are dropped (the manifest only names titles). Text before
 * the first head line (the research preamble) is not a source. A block with no head lines at all is
 * one untitled source.
 */
export function splitMaterialSources(blockText: string): MaterialSource[] {
  try {
    const lines = String(blockText ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/<\/?course_materials\b(?:\s+[a-z_][\w-]*="[^"]*")*\s*>/gi, '\n')
      .split('\n')
      .filter((l) => !MANIFEST_RE.test(l))
    const out: MaterialSource[] = []
    let current: { title: string; kind: string; body: string[] } | null = null
    const preamble: string[] = []
    let sawHead = false
    const flush = (): void => {
      if (current) out.push({ title: current.title, kind: current.kind, text: current.body.join('\n').trim() })
      current = null
    }
    for (const line of lines) {
      const src = SOURCE_HEAD_RE.exec(line)
      const web = src ? null : RESEARCH_HEAD_RE.exec(line)
      if (src || web) {
        flush()
        sawHead = true
        if (src) current = { title: src[2].trim(), kind: src[1].trim(), body: [] }
        else {
          // "[W1] Title — Publisher, 2021": the title is what precedes the last " — "
          const head = (web as RegExpExecArray)[1].trim()
          const cut = head.lastIndexOf(' — ')
          current = { title: (cut > 0 ? head.slice(0, cut) : head).trim(), kind: 'research', body: [] }
        }
        continue
      }
      if (current) (current as { body: string[] }).body.push(line)
      else preamble.push(line)
    }
    flush()
    if (!sawHead) {
      const text = preamble.join('\n').trim()
      return text ? [{ title: '', kind: 'unknown', text }] : []
    }
    return out
  } catch {
    return []
  }
}
