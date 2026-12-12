/**
 * One automatic repair pass when the requirement check finds gaps in a finished deliverable.
 *
 * Before this, a gap only became a note for the student ("Covers 12/13 — 1 missing"), so the app
 * shipped work it knew was incomplete — the opposite of beating a chatbot the student can simply
 * re-prompt. Now: one targeted revision names the missing/partial requirements, the check runs
 * again, and the revision is kept only if it covers MORE requirements; otherwise the original
 * files are restored. At most one extra writer call + one judge call per deliverable.
 *
 * Pure orchestration (no electron, no model code): the caller injects refine/check/restore.
 */
import { readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { CoverageSummary } from './spec-coverage'

/**
 * Byte-exact snapshot of a deliverable folder's files (pptx, script, blueprint, coverage report).
 * The returned function puts them back and removes files the revision added.
 */
export function snapshotDeliverableFolder(folderPath: string): () => Promise<void> {
  const saved = new Map<string, Buffer>()
  for (const name of readdirSync(folderPath)) {
    const p = join(folderPath, name)
    if (statSync(p).isFile()) saved.set(name, readFileSync(p))
  }
  return async () => {
    for (const name of readdirSync(folderPath)) {
      const p = join(folderPath, name)
      if (statSync(p).isFile() && !saved.has(name)) unlinkSync(p)
    }
    for (const [name, bytes] of saved) writeFileSync(join(folderPath, name), bytes)
  }
}

interface SlideLike {
  heading: string
  bullets?: string[]
  leftHeading?: string
  rightHeading?: string
  rightColumn?: string[]
  calloutHeading?: string
  callout?: string
  tableRows?: string[][]
}

const filled = (items?: string[]): boolean => (items || []).some((x) => String(x || '').trim())

/**
 * Labelled parts the model left empty: a column heading with nothing under it, a callout heading
 * without its text, a table with only its header row (benchmark D2: "Identified Harms & Who is
 * Harmed" rendered as a bare heading). Nothing is lost in rendering, so the integrity check can't
 * see it, and the requirement words appear elsewhere, so the coverage check can't either.
 */
export function findEmptySections(bp: { slides: SlideLike[] }): string[] {
  const out: string[] = []
  bp.slides.forEach((s, i) => {
    const where = `Slide ${i + 2} "${s.heading}"`
    const hasRight = filled(s.rightColumn)
    if (s.leftHeading?.trim() && !filled(s.bullets) && hasRight) out.push(`${where}: the "${s.leftHeading.trim()}" part has a heading but no content`)
    if (s.calloutHeading?.trim() && !s.callout?.trim()) out.push(`${where}: the "${s.calloutHeading.trim()}" part has a heading but no content`)
    if (Array.isArray(s.tableRows) && s.tableRows.length === 1) out.push(`${where}: the table has a header row but no rows`)
  })
  return out
}

/** More gaps than this means the draft missed the assignment, not a few items: don't patch. */
export const MAX_REPAIRABLE_GAPS = 5

export function buildCoverageRepairInstruction(missing: string[], kind: 'slides' | 'paper' | string, emptySections: string[] = []): string {
  const unit = kind === 'slides' ? 'slide' : 'section'
  return [
    ...(missing.length > 0
      ? [
          `Revise this ${kind === 'slides' ? 'deck' : 'deliverable'} so it fully answers these requirements from the instructor's assignment, which the current draft misses or only partly answers:`,
          ...missing.map((m) => `- ${m}`),
          `For each one: answer EVERY part it names, explicitly and in the assignment's own words, on the ${unit} where that topic belongs (add one ${unit} only if there is no natural place). If it asks for an overall assessment or verdict, state the verdict plainly with its reason. A softened or mitigated downside is not an upside.`
        ]
      : []),
    ...(emptySections.length > 0
      ? [
          'These labelled parts are empty — fill each with 3-4 concrete, specific points that answer its heading (for a column, put them in that column\'s list):',
          ...emptySections.map((m) => `- ${m}`)
        ]
      : []),
    `Keep everything else as it is: the business/case, the other ${unit}s, the course-material grounding and the citations.`
  ].join('\n')
}

export interface CoverageRepairResult<S> {
  summary: S
  coverage: CoverageSummary
  repaired: boolean
}

export async function repairCoverageGaps<S>(params: {
  summary: S
  coverage: CoverageSummary
  kind: string
  /** Labelled parts left empty in the first draft (findEmptySections). */
  emptySections?: string[]
  /** Counts empty labelled parts in a revised deliverable (0 when unknown). */
  countEmpty?: (summary: S) => number
  /** Rewrites the deliverable in place from the instruction; returns the new summary. */
  refine: (instruction: string) => Promise<S>
  /** Re-runs the requirement check on a summary. */
  check: (summary: S) => Promise<CoverageSummary | null>
  /** Puts the original files back (called whenever the revision is not kept). */
  restore: () => Promise<void>
  signal?: AbortSignal
  onLog?: (level: 'info' | 'warn' | 'success', message: string) => void
}): Promise<CoverageRepairResult<S>> {
  const { summary, coverage, kind, refine, check, restore, signal, onLog } = params
  const empty = params.emptySections ?? []
  const unchanged: CoverageRepairResult<S> = { summary, coverage, repaired: false }
  const gaps = coverage.missing.length
  if ((gaps === 0 && empty.length === 0) || signal?.aborted) return unchanged
  if (gaps > MAX_REPAIRABLE_GAPS) {
    onLog?.('warn', `[Coverage] ${gaps} requirements missing — too many to patch; leaving them for the student`)
    return unchanged
  }
  const what = [gaps > 0 ? `${gaps} missing/partial requirement(s)` : '', empty.length > 0 ? `${empty.length} empty labelled part(s)` : '']
    .filter(Boolean)
    .join(' and ')
  onLog?.('info', `[Coverage] Revising once to fix ${what}`)
  let revised: S
  try {
    revised = await refine(buildCoverageRepairInstruction(coverage.missing, kind, empty))
  } catch (err) {
    if (signal?.aborted) throw err
    onLog?.('warn', `[Coverage] Revision failed (${err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)}) — keeping the first draft`)
    await restore().catch(() => undefined)
    return unchanged
  }
  const after = await check(revised)
  const emptyAfter = params.countEmpty ? params.countEmpty(revised) : 0
  // Kept only if strictly better: more requirements covered, or as many with fewer empty parts
  const better =
    after !== null &&
    (after.covered > coverage.covered || (after.covered === coverage.covered && emptyAfter < empty.length))
  if (after && better) {
    onLog?.(
      'success',
      `[Coverage] Revision kept: covers ${after.covered}/${after.total} (was ${coverage.covered}/${coverage.total})${empty.length > 0 ? `, empty parts ${emptyAfter} (was ${empty.length})` : ''}`
    )
    return { summary: revised, coverage: after, repaired: true }
  }
  onLog?.(
    'warn',
    `[Coverage] Revision was not better (${after ? `${after.covered}/${after.total}` : 'check failed'}${empty.length > 0 ? `, empty parts ${emptyAfter}` : ''}) — restored the first draft`
  )
  await restore().catch(() => undefined)
  return unchanged
}
