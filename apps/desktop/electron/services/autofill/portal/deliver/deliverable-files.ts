import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'fs'
import { deliverablesRoot } from './deliverables-root'
import { basename, join } from 'path'
import { auditDeliverableFiles, type IntegrityFinding, type IntegrityReport } from './output-integrity'
import { exportDeliverablePdf } from './pdf-exporter'
import { buildRichPptxBuffer } from './pptx-builder'
import { type DeckThemeId } from './pptx-themes'
import { buildXlsxBuffer, extractQuantTablesFromBlueprint } from './xlsx-builder'
import { type DeliverableReferenceCounts, type PortalDeliverableSummary } from '@copilot/shared'
import { type VisualLanguageId } from '../writing/student-angle'
import { redactCrashText } from '../../../crash-guard'
import { buildDocxBuffer, buildSpeakerScriptMarkdown } from './deliverable-docx'
import { buildPptxBuffer } from './deliverable-pptx'
import { DeliverableBlueprint } from './deliverable-types'

export function cleanFileNameChars(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

export function sanitizeFileName(name: string): string {
  const clean = cleanFileNameChars(name)
  if (clean.length <= 72) return clean || 'Assignment Deliverable'
  // End at a word boundary so names never stop mid-word ("…for Informal Wor - Slides.pptx")
  const head = clean.slice(0, 72)
  const lastSpace = head.lastIndexOf(' ')
  return (lastSpace >= 36 ? head.slice(0, lastSpace) : head).replace(/[\s,;:(–—-]+$/, '') || 'Assignment Deliverable'
}

/** The file names this module gives a deliverable's files, by the title it writes them under. */
export const DELIVERABLE_FILE_ENDINGS: Array<{ ending: string; kind: PortalDeliverableSummary['files'][number]['kind'] }> = [
  { ending: 'Teleprompter Script.md', kind: 'script' },
  { ending: 'Talking Points.docx', kind: 'docx' },
  { ending: 'Study Guide.docx', kind: 'docx' },
  { ending: 'Quick-Review Cues.md', kind: 'script' },
  { ending: 'Slides.pptx', kind: 'pptx' },
  { ending: 'Speaker Script.md', kind: 'script' },
  { ending: 'Paper.docx', kind: 'docx' },
  { ending: 'Paper.pdf', kind: 'pdf' }
]

/**
 * The folder a deliverable is written to: the course and the assignment's own title, so every run
 * of the same assignment writes into the same folder (the model's title changes from run to run).
 */
export function deliverableFolderName(courseName: string, assignmentTitle: string): string {
  return sanitizeFileName(`${courseName ? `${courseName} - ` : ''}${assignmentTitle}`)
}

/**
 * The files an earlier run wrote into this folder, as this module recorded them in `.blueprint.json`
 * (older folders recorded no list: the names this module gives the stored title's files). Bare
 * names only; nothing else in the folder is ever listed.
 */
export function previousDeliverableFiles(folderPath: string): { files: Array<{ name: string; kind: string }>; writtenAt: number } {
  const stored = loadStoredBlueprint(folderPath) as (StoredBlueprint & { files?: unknown; updatedAt?: unknown }) | null
  if (!stored) return { files: [], writtenAt: 0 }
  const listed = Array.isArray(stored.files)
    ? (stored.files as unknown[])
        .map((f) => (f && typeof f === 'object' ? (f as Record<string, unknown>) : null))
        .filter((f): f is Record<string, unknown> => Boolean(f) && typeof f!.name === 'string' && typeof f!.kind === 'string')
        .map((f) => ({ name: String(f.name), kind: String(f.kind) }))
    : typeof stored.blueprint?.title === 'string'
      ? DELIVERABLE_FILE_ENDINGS.map((e) => ({ name: `${sanitizeFileName(stored.blueprint.title)} - ${e.ending}`, kind: e.kind }))
      : []
  return {
    files: listed.filter((f) => f.name && basename(f.name) === f.name && !f.name.startsWith('.')),
    writtenAt: typeof stored.updatedAt === 'number' && Number.isFinite(stored.updatedAt) ? stored.updatedAt : 0
  }
}

/** A file changed this long after the app wrote it was changed by the student: it is theirs now. */
export const STUDENT_EDIT_MARGIN_MS = 5_000

/**
 * Writes ready-to-review deliverables (.pptx, .docx, Teleprompter Speaker Script) to disk
 * and returns a clean UI summary object. The folder is named after the course and the assignment
 * (`assignmentTitle`, else the blueprint's title); a second run of the same assignment writes into
 * the same folder, and its files replace the earlier run's files of the same kind.
 */
export function writeDeliverableFiles(
  bp: DeliverableBlueprint,
  courseName: string,
  baseDir?: string,
  opts?: {
    exactFolderPath?: string
    contextFindings?: IntegrityFinding[]
    assignmentTitle?: string
    groundingSnapshot?: StoredGroundingSnapshot
  }
): PortalDeliverableSummary {
  const folderPath =
    opts?.exactFolderPath ||
    join(baseDir || deliverablesRoot(), deliverableFolderName(courseName, String(opts?.assignmentTitle || '').trim() || bp.title))
  mkdirSync(folderPath, { recursive: true })
  const existingStored = loadStoredBlueprint(folderPath)
  const { files: predecessors, writtenAt: predecessorsWrittenAt } = previousDeliverableFiles(folderPath)

  const safeTitle = sanitizeFileName(bp.title)
  const files: PortalDeliverableSummary['files'] = []

  if (bp.kind === 'video-script') {
    if (bp.slides.length > 0 || bp.sections.length > 0) {
      const scriptPath = join(folderPath, `${safeTitle} - Teleprompter Script.md`)
      writeFileSync(scriptPath, buildSpeakerScriptMarkdown(bp), 'utf8')
      files.push({ label: 'Teleprompter Script (.md)', path: scriptPath, kind: 'script' })

      const sheetPath = join(folderPath, `${safeTitle} - Talking Points.docx`)
      writeFileSync(sheetPath, buildDocxBuffer(bp))
      files.push({ label: 'Talking-Points Sheet (.docx)', path: sheetPath, kind: 'docx' })
    }
  } else if (bp.kind === 'study-guide') {
    if (bp.sections.length > 0 || bp.slides.length > 0) {
      const guidePath = join(folderPath, `${safeTitle} - Study Guide.docx`)
      writeFileSync(guidePath, buildDocxBuffer(bp))
      files.push({ label: 'Study Guide & Formulas (.docx)', path: guidePath, kind: 'docx' })

      const cuesPath = join(folderPath, `${safeTitle} - Quick-Review Cues.md`)
      writeFileSync(cuesPath, buildSpeakerScriptMarkdown(bp), 'utf8')
      files.push({ label: 'Quick-Review Cues (.md)', path: cuesPath, kind: 'script' })
    }
  } else {
    if (bp.slides.length > 0 && (bp.kind === 'presentation' || bp.kind === 'mixed' || bp.kind === 'project')) {
      const pptxPath = join(folderPath, `${safeTitle} - Slides.pptx`)
      writeFileSync(pptxPath, buildPptxBuffer(bp))
      files.push({ label: 'Slide Deck (.pptx)', path: pptxPath, kind: 'pptx' })

      const scriptPath = join(folderPath, `${safeTitle} - Speaker Script.md`)
      writeFileSync(scriptPath, buildSpeakerScriptMarkdown(bp), 'utf8')
      files.push({ label: 'Teleprompter Script (.md)', path: scriptPath, kind: 'script' })
    }

    if (bp.sections.length > 0 && (bp.kind === 'paper' || bp.kind === 'mixed' || bp.kind === 'project')) {
      const docxPath = join(folderPath, `${safeTitle} - Paper.docx`)
      writeFileSync(docxPath, buildDocxBuffer(bp))
      files.push({ label: 'Paper Draft (.docx)', path: docxPath, kind: 'docx' })
    }
  }

  // Persist a hidden blueprint so a finished deliverable can be refined in-app later with a
  // one-line tweak (no re-run, no copy-paste). Intentionally NOT added to `files` so that
  // summary.files stays strictly the .pptx/.docx/.md deliverables that tests & UI expect.
  // The earlier run's files of a kind this run wrote again are replaced: removed unless this run
  // wrote the same name. Only names this module recorded or gives; never anything else in the folder.
  const written = new Set(files.map((f) => basename(f.path)))
  const kindsWritten = new Set(files.map((f) => f.kind))
  for (const old of predecessors) {
    if (written.has(old.name) || !kindsWritten.has(old.kind as PortalDeliverableSummary['files'][number]['kind'])) continue
    try {
      const p = join(folderPath, old.name)
      const st = statSync(p)
      // A file the student changed after the app wrote it is never removed (when the app wrote it
      // is unknown for a folder from before this record: such a file is kept too)
      const studentChanged = predecessorsWrittenAt <= 0 || st.mtimeMs > predecessorsWrittenAt + STUDENT_EDIT_MARGIN_MS
      if (st.isFile() && !studentChanged) unlinkSync(p)
    } catch {
      // Already gone
    }
  }
  const kept = predecessors.filter((old) => !written.has(old.name) && !kindsWritten.has(old.kind as PortalDeliverableSummary['files'][number]['kind']) && existsSync(join(folderPath, old.name)))
  const preservedGrounding = opts?.groundingSnapshot ?? existingStored?.groundingSnapshot
  try {
    writeFileSync(
      join(folderPath, DELIVERABLE_BLUEPRINT_FILE),
      JSON.stringify(
        {
          blueprint: bp,
          courseName,
          updatedAt: Date.now(),
          ...(preservedGrounding ? { groundingSnapshot: preservedGrounding } : {}),
          // What this module wrote here (this run's files and earlier ones it kept), so the next run
          // replaces exactly these and nothing else
          files: [...files.map((f) => ({ name: basename(f.path), kind: f.kind })), ...kept]
        },
        null,
        2
      ),
      'utf8'
    )
  } catch {
    // Best-effort only; in-app refinement will gracefully fall back if this is unavailable.
  }

  // Output-integrity check: read the files back and confirm everything the model wrote reached
  // them (bucket D), plus any context the model was denied (bucket A). Saved beside the files.
  let humanSteps = bp.humanStepsRemaining
  try {
    const report = auditDeliverableFiles(bp, files, opts?.contextFindings ?? [])
    writeFileSync(join(folderPath, DELIVERABLE_INTEGRITY_FILE), JSON.stringify(report, null, 2), 'utf8')
    // Tell the student plainly where something had to be shortened or is missing, so they check it
    const outputIssues = report.findings.filter((f) => f.bucket === 'D')
    if (outputIssues.length > 0) {
      const places = [...new Set(outputIssues.map((f) => f.where.split(' · ').slice(0, 2).join(' ').replace(/ "[^"]*"?$/, '')))]
      humanSteps = [
        `Check ${places.slice(0, 4).join(', ')}${places.length > 4 ? ' and more' : ''}: some text had to be shortened to fit — read it over before you submit or present.`,
        ...humanSteps
      ]
    }
  } catch {
    // Diagnostic only — never block delivering the files.
  }

  const references = referenceCounts(bp)
  return {
    kind: bp.kind,
    folderPath,
    files,
    humanSteps,
    ...(references ? { references } : {})
  }
}

/** Where a deliverable step reports something the student or the logs should see. */
export type DeliverableLog = (level: 'info' | 'warn', message: string) => void

/** A step that failed soft (the deliverable is still made from its fallback): say so, never throw. */
export function warnSoftFailure(onLog: DeliverableLog | undefined, what: string, error: unknown): void {
  // Keys, auth headers, URL tokens and home-folder names never reach a log (AGENTS.md rule 3)
  const reason = redactCrashText(error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 200)
  const message = `${what} (${reason})`
  console.warn(`[deliverable] ${message}`)
  try {
    onLog?.('warn', message)
  } catch {
    // A broken logger never stops the deliverable
  }
}

/**
 * When the stated format asks to hand in a PDF and a paper `.docx` was built, renders a real
 * print-ready `.pdf` directly alongside it via Electron's `printToPDF()` and attaches it to the
 * summary. Keeps `writeDeliverableFiles` synchronous and degrades cleanly to the `.docx` +
 * `convert-file` fallback when PDF rendering is unavailable.
 */
export async function maybeAttachPdfDeliverable(
  bp: DeliverableBlueprint,
  summary: PortalDeliverableSummary,
  opts?: {
    course?: string
    themeId?: DeckThemeId
    visualLanguage?: VisualLanguageId
    customTemplatePath?: string
    allowNetworkMedia?: boolean
    contextFindings?: IntegrityFinding[]
    onLog?: DeliverableLog
  }
): Promise<PortalDeliverableSummary> {
  let currentSummary = summary

  // Upgrade generated `.pptx` decks with multi-language non-template visual engine (or custom `.pptx` master)
  // (keeps sync `writeDeliverableFiles` intact as an instant fallback).
  const pptxFile = currentSummary.files.find((f) => f.kind === 'pptx')
  let pptxUpgraded = false
  if (pptxFile && bp.slides.length > 0) {
    try {
      const rich = await buildRichPptxBuffer(bp, {
        course: opts?.course || bp.subtitle,
        themeId: opts?.themeId,
        visualLanguage: opts?.visualLanguage,
        customTemplatePath: opts?.customTemplatePath,
        allowNetworkMedia: opts?.allowNetworkMedia
      })
      if (rich.buffer.length > 4096) {
        writeFileSync(pptxFile.path, rich.buffer)
        pptxUpgraded = true
      }
    } catch (error) {
      // Non-fatal: sync `.pptx` written by writeDeliverableFiles remains intact
      warnSoftFailure(opts?.onLog, 'Designed slide deck could not be built; kept the plain .pptx', error)
    }
  }
  // Re-run output integrity audit AFTER the rich `.pptx` replaces the sync fallback so
  // `.integrity.json` and `.scorecard.json` reflect the actual file the student opens.
  if (pptxUpgraded) {
    try {
      const report = auditDeliverableFiles(bp, currentSummary.files, opts?.contextFindings ?? [])
      writeFileSync(join(currentSummary.folderPath, DELIVERABLE_INTEGRITY_FILE), JSON.stringify(report, null, 2), 'utf8')
      const cleanedSteps = currentSummary.humanSteps.filter(
        (step) => !/^Check .+: some text had to be shortened to fit/i.test(step)
      )
      const outputIssues = report.findings.filter((f) => f.bucket === 'D')
      if (outputIssues.length > 0) {
        const places = [...new Set(outputIssues.map((f) => f.where.split(' · ').slice(0, 2).join(' ').replace(/ "[^"]*"?$/, '')))]
        currentSummary = {
          ...currentSummary,
          humanSteps: [
            `Check ${places.slice(0, 4).join(', ')}${places.length > 4 ? ' and more' : ''}: some text had to be shortened to fit — read it over before you submit or present.`,
            ...cleanedSteps
          ]
        }
      } else if (cleanedSteps.length !== currentSummary.humanSteps.length) {
        currentSummary = { ...currentSummary, humanSteps: cleanedSteps }
      }
    } catch (error) {
      // Diagnostic only — never block delivering the files.
      warnSoftFailure(opts?.onLog, 'Output check of the designed deck failed; its report may be out of date', error)
    }
  }

  // Attach an editable multi-sheet `.xlsx` workbook with live Excel formulas whenever the
  // deliverable contains quantitative data tables.
  if (!currentSummary.files.some((f) => f.kind === 'xlsx')) {
    const quantTables = extractQuantTablesFromBlueprint(bp)
    if (quantTables.length > 0) {
      try {
        const xlsxBuf = await buildXlsxBuffer({
          title: bp.title,
          subtitle: bp.subtitle,
          tables: quantTables
        })
        if (xlsxBuf.length > 2048) {
          const xlsxPath = join(
            currentSummary.folderPath,
            `${sanitizeFileName(bp.title)} - Data & Model.xlsx`
          )
          writeFileSync(xlsxPath, xlsxBuf)
          currentSummary = {
            ...currentSummary,
            files: [
              ...currentSummary.files,
              { label: 'Data & Model (.xlsx)', path: xlsxPath, kind: 'xlsx' }
            ]
          }
        }
      } catch (error) {
        // Non-fatal: primary deck/paper files remain intact
        warnSoftFailure(opts?.onLog, 'Data workbook (.xlsx) could not be built; the other files are unchanged', error)
      }
    }
  }

  if (bp.statedFormat?.fileType !== 'pdf') return currentSummary
  if (bp.kind !== 'paper' && bp.kind !== 'mixed' && bp.kind !== 'project') return currentSummary
  if (currentSummary.files.some((f) => f.kind === 'pdf')) return currentSummary
  const docxFile = currentSummary.files.find((f) => f.kind === 'docx')
  if (!docxFile) return currentSummary

  const pdfPath = /\.docx$/i.test(docxFile.path)
    ? docxFile.path.replace(/\.docx$/i, '.pdf')
    : join(currentSummary.folderPath, `${sanitizeFileName(bp.title)} - Paper.pdf`)
  const res = await exportDeliverablePdf(bp, pdfPath)
  if (!res.ok || !res.path) return currentSummary

  const pdfFile: PortalDeliverableSummary['files'][number] = {
    label: 'Paper (.pdf)',
    path: res.path,
    kind: 'pdf'
  }
  try {
    const stored = loadStoredBlueprint(currentSummary.folderPath) as (StoredBlueprint & { files?: Array<{ name: string; kind: string }> }) | null
    if (stored && Array.isArray(stored.files)) {
      const pdfName = basename(res.path)
      const nextFiles = stored.files.some((f) => f.name === pdfName && f.kind === 'pdf')
        ? stored.files
        : [...stored.files, { name: pdfName, kind: 'pdf' }]
      writeFileSync(
        join(currentSummary.folderPath, DELIVERABLE_BLUEPRINT_FILE),
        JSON.stringify({ ...stored, files: nextFiles }, null, 2),
        'utf8'
      )
    }
  } catch {
    // Best-effort metadata sync only
  }
  return {
    ...currentSummary,
    files: [...currentSummary.files, pdfFile]
  }
}

/** The reference check's counts for a blueprint that went through it (undefined otherwise). */
export function referenceCounts(bp: Pick<DeliverableBlueprint, 'referenceCheck'>): DeliverableReferenceCounts | undefined {
  const r = bp.referenceCheck
  if (!r) return undefined
  return { verified: r.verified, titleMismatch: r.titleMismatch.length, noSentSource: r.noSentSource.length }
}

export const DELIVERABLE_BLUEPRINT_FILE = '.blueprint.json'
export const DELIVERABLE_INTEGRITY_FILE = '.integrity.json'

/** The output-integrity report written beside a deliverable (null if missing). */
export function readDeliverableIntegrityReport(folderPath: string): IntegrityReport | null {
  try {
    const raw = join(folderPath, DELIVERABLE_INTEGRITY_FILE)
    if (!existsSync(raw)) return null
    return JSON.parse(readFileSync(raw, 'utf8')) as IntegrityReport
  } catch {
    return null
  }
}

export interface StoredGroundingSnapshot {
  /** Bounded course-material excerpts so Refine can pull real evidence on demand */
  courseContextBlock?: string
  /** Course source titles & kinds attached at build time */
  courseSources?: Array<{ title: string; sourceKind: string }>
  /** Bounded rubric / requirement checklist + assignment instructions */
  assignmentSpecBlock?: string
}

export interface StoredBlueprint {
  blueprint: DeliverableBlueprint
  courseName?: string
  updatedAt?: number
  groundingSnapshot?: StoredGroundingSnapshot
  files?: Array<{ name: string; kind: string }>
}

export const UNDO_SNAPSHOT_DIR = '.undo-snapshot'

/** Counts total substantive words across a blueprint's sections and slides. */
export function countBlueprintTotalWords(bp: DeliverableBlueprint): number {
  const parts: string[] = []
  for (const sec of bp.sections || []) {
    if (sec.heading) parts.push(sec.heading)
    if (Array.isArray(sec.paragraphs)) parts.push(...sec.paragraphs)
  }
  for (const sl of bp.slides || []) {
    if (sl.heading) parts.push(sl.heading)
    if (Array.isArray(sl.bullets)) parts.push(...sl.bullets)
    if (sl.speakerNotes) parts.push(sl.speakerNotes)
  }
  return parts.join(' ').trim().split(/\s+/).filter(Boolean).length
}

/**
 * Saves a complete point-in-time backup of all files in a deliverable folder to `.undo-snapshot/`
 * before Refine rewrites them, enabling reliable 1-click Undo.
 */
export function saveDeliverableUndoSnapshot(folderPath: string): boolean {
  try {
    if (!existsSync(folderPath)) return false
    const snapDir = join(folderPath, UNDO_SNAPSHOT_DIR)
    if (existsSync(snapDir)) rmSync(snapDir, { recursive: true, force: true })
    mkdirSync(snapDir, { recursive: true })
    let copied = 0
    for (const entry of readdirSync(folderPath)) {
      if (entry === UNDO_SNAPSHOT_DIR) continue
      const src = join(folderPath, entry)
      try {
        if (!statSync(src).isFile()) continue
        copyFileSync(src, join(snapDir, entry))
        copied += 1
      } catch {
        // Ignore unreadable transient files
      }
    }
    return copied > 0
  } catch {
    return false
  }
}

/**
 * Restores the previous deliverable snapshot from `.undo-snapshot/` and removes the backup folder.
 * Returns the restored `PortalDeliverableSummary`, or `null` if no snapshot exists.
 */
export function restoreDeliverableUndoSnapshot(folderPath: string): PortalDeliverableSummary | null {
  const snapDir = join(folderPath, UNDO_SNAPSHOT_DIR)
  if (!existsSync(snapDir)) return null
  try {
    const snapEntries = readdirSync(snapDir).filter((e) => {
      try {
        return statSync(join(snapDir, e)).isFile()
      } catch {
        return false
      }
    })
    if (snapEntries.length === 0) return null
    const snapSet = new Set(snapEntries)

    // Remove any files added by the refined run that did not exist in the snapshot
    for (const cur of readdirSync(folderPath)) {
      if (cur === UNDO_SNAPSHOT_DIR || snapSet.has(cur)) continue
      const p = join(folderPath, cur)
      try {
        if (statSync(p).isFile()) unlinkSync(p)
      } catch {
        // Ignore
      }
    }
    // Restore backed-up files byte-for-byte
    for (const entry of snapEntries) {
      copyFileSync(join(snapDir, entry), join(folderPath, entry))
    }
    rmSync(snapDir, { recursive: true, force: true })

    const restored = loadStoredBlueprint(folderPath)
    if (!restored) return null
    const bp = restored.blueprint
    const labelForKind = (kind: string, name: string): string => {
      if (kind === 'pptx' || name.endsWith('.pptx')) return 'Presentation Deck (.pptx)'
      if (kind === 'pdf' || name.endsWith('.pdf')) return 'PDF Document (.pdf)'
      if (kind === 'script' || name.endsWith('.md')) return 'Teleprompter Script (.md)'
      if (kind === 'xlsx' || name.endsWith('.xlsx')) return 'Data Workbook (.xlsx)'
      return 'Paper Draft (.docx)'
    }
    const kindOf = (rawKind: string, name: string): PortalDeliverableSummary['files'][number]['kind'] => {
      if (rawKind === 'pptx' || name.endsWith('.pptx')) return 'pptx'
      if (rawKind === 'pdf' || name.endsWith('.pdf')) return 'pdf'
      if (rawKind === 'script' || name.endsWith('.md')) return 'script'
      if (rawKind === 'xlsx' || name.endsWith('.xlsx')) return 'xlsx'
      return 'docx'
    }
    const recorded = Array.isArray(restored.files) && restored.files.length > 0
      ? restored.files
          .filter((f) => existsSync(join(folderPath, f.name)))
          .map((f) => {
            const k = kindOf(f.kind, f.name)
            return { label: labelForKind(k, f.name), path: join(folderPath, f.name), kind: k }
          })
      : readdirSync(folderPath)
          .filter((name) => /\.(pptx|docx|pdf|md|xlsx)$/i.test(name))
          .map((name) => {
            const k = kindOf('', name)
            return { label: labelForKind(k, name), path: join(folderPath, name), kind: k }
          })
    return {
      kind: bp.kind,
      folderPath,
      files: recorded,
      humanSteps: bp.humanStepsRemaining || [],
      ...(restored.groundingSnapshot?.courseSources?.length
        ? { groundedSources: restored.groundingSnapshot.courseSources }
        : {})
    }
  } catch {
    return null
  }
}
export function loadStoredBlueprint(folderPath: string): StoredBlueprint | null {
  try {
    const raw = join(folderPath, DELIVERABLE_BLUEPRINT_FILE)
    if (!existsSync(raw)) return null
    const parsed = JSON.parse(readFileSync(raw, 'utf8')) as StoredBlueprint
    if (!parsed || typeof parsed !== 'object' || !parsed.blueprint) return null
    return parsed
  } catch {
    return null
  }
}
