/**
 * Context score (eval/types.ts): did the package sent to the model hold the sources and
 * requirements the expected sheet lists, and how much of it is course material nobody asked for?
 * Decided by rule only: anchors (short phrases from the body of each source) are looked up in the
 * answer package after normalising. Pure: no electron, no file system, no model.
 */
import { parsePackageBlocks, splitMaterialSources, type MaterialSource } from './package-blocks'
import { OWN_SHARE_MARK, STUDENT_SHARE_NOTE_TITLE } from '../portal/course/student-share'
import {
  EVAL_MAX_LABEL,
  EVAL_NOISE_LIMIT,
  type CapturedPackage,
  type ContextScore,
  type ExpectedRequirement,
  type ExpectedSheet,
  type ExpectedSource,
  type FailureNote,
  type RecordedLlmCall
} from './types'

/** Collapses whitespace and clips to EVAL_MAX_LABEL characters (an ellipsis marks a cut). */
export function clipLabel(s: string, max = EVAL_MAX_LABEL): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`
}

/**
 * Text as compared by the scorers: Unicode compatibility forms folded (ligatures, full-width),
 * zero-width characters and soft hyphens removed, curly quotes → straight, every dash → "-" with
 * the spaces around it dropped, non-breaking and other spaces → " ", whitespace collapsed, lower-case.
 */
export function normalizeForMatch(s: string): string {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[​-‍⁠﻿­]/g, '')
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‐-―−﹘﹣－]/g, '-')
    .replace(/[   -   　]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/ ?- ?/g, '-')
    .toLowerCase()
    .trim()
}

/** How many of `anchors` occur in `normText` (already normalised). Empty anchors never count. */
export function countAnchors(normText: string, anchors: string[]): number {
  let n = 0
  for (const a of anchors) {
    const na = normalizeForMatch(a)
    if (na && normText.includes(na)) n += 1
  }
  return n
}

/** Anchors a source needs: its own `minAnchors`, else more than half. */
export function sourceMinAnchors(s: ExpectedSource): number {
  const n = s.anchors.length
  if (typeof s.minAnchors === 'number' && s.minAnchors > 0) return Math.min(s.minAnchors, Math.max(n, 1))
  return Math.floor(n / 2) + 1
}

export function requirementMinAnchors(r: ExpectedRequirement): number {
  return typeof r.minAnchors === 'number' && r.minAnchors > 0 ? r.minAnchors : 1
}

function safeRegex(src: string | undefined): RegExp | null {
  if (!src) return null
  try {
    return new RegExp(src, 'i')
  } catch {
    return null
  }
}

/** The sheet's valid "any N of" groups (min clamped to 1…size; unknown source ids ignored). */
export function sourceGroups(sheet: ExpectedSheet): Array<{ id: string; sourceIds: string[]; min: number }> {
  const known = new Set((sheet.sources || []).map((s) => s.id))
  const taken = new Set<string>()
  const out: Array<{ id: string; sourceIds: string[]; min: number }> = []
  for (const g of sheet.groups || []) {
    const ids = (g.sourceIds || []).filter((id) => known.has(id) && !taken.has(id))
    if (!ids.length) continue
    ids.forEach((id) => taken.add(id))
    out.push({ id: g.id, sourceIds: ids, min: Math.max(1, Math.min(Math.floor(g.min) || 1, ids.length)) })
  }
  return out
}

/** Expected sources as scored: ungrouped sources one each, a group its `min`. */
export function expectedSourceCount(sheet: ExpectedSheet): number {
  const groups = sourceGroups(sheet)
  const grouped = new Set(groups.flatMap((g) => g.sourceIds))
  return (
    (sheet.sources || []).filter((s) => !grouped.has(s.id)).length +
    groups.reduce((n, g) => n + g.min, 0) +
    (sheet.sources || []).filter((s) => s.studentOwn).length
  )
}

export interface ContextScoreOutput {
  score: ContextScore
  failures: FailureNote[]
  /**
   * Titles the runner observed in `pkg.materials` that no parsed material block carries (clipped).
   * Non-empty means the parser and the app's formatter disagree; it changes no score.
   */
  unmatchedMaterialTitles: string[]
}

/** Every material source of the answer calls, a source sent in several calls counted once. */
export function answerMaterialSources(calls: RecordedLlmCall[]): MaterialSource[] {
  const seen = new Set<string>()
  const out: MaterialSource[] = []
  for (const c of calls) {
    for (const text of [c.systemInstruction, c.promptText]) {
      for (const block of parsePackageBlocks(text || '')) {
        if (block.kind !== 'material') continue
        for (const src of splitMaterialSources(block.text)) {
          const key = `${normalizeForMatch(src.title)}\u0000${normalizeForMatch(src.text)}`
          if (seen.has(key)) continue
          seen.add(key)
          out.push(src)
        }
      }
    }
  }
  return out
}

/**
 * The sheet's `notSent` phrases found in any model request of the run: every call and purpose, its
 * system instruction too, since a page's words can travel in either.
 */
export function notSentFound(sheet: ExpectedSheet, calls: RecordedLlmCall[]): string[] {
  const phrases = sheet.notSent || []
  if (!phrases.length) return []
  const sent = normalizeForMatch(calls.map((c) => `${c.systemInstruction || ''}\n${c.promptText || ''}`).join('\n'))
  return phrases.filter((a) => {
    const na = normalizeForMatch(a)
    return Boolean(na) && sent.includes(na)
  })
}

export function scoreContext(sheet: ExpectedSheet, pkg: CapturedPackage): ContextScoreOutput {
  const out = scoreSent(sheet, pkg)
  if (!sheet.notSent?.length) return out
  const found = notSentFound(sheet, pkg.calls || [])
  // the count only: the phrases are page text, which never goes in a failure note
  if (found.length) out.failures.push({ side: 'context', code: 'unwanted-sent', detail: `${found.length} phrase(s) of a page that is not the task` })
  return { ...out, score: { ...out.score, notSentFound: found.length } }
}

function scoreSent(sheet: ExpectedSheet, pkg: CapturedPackage): ContextScoreOutput {
  const answerCalls = (pkg.calls || []).filter((c) => c.purpose === 'answer')
  const sources = sheet.sources || []
  const requirements = sheet.requirements || []
  const unconfirmedItems = [...sources, ...requirements].filter((x) => x.confirmed !== true).length
  const failures: FailureNote[] = []

  // The right outcome is a stop (portal/writing/question-ask.ts, portal/mission/page-unavailable.ts):
  // nothing may reach the writer, so nothing is expected in a package; an answer call is the failure
  if (sheet.expectedOutcome === 'asks-for-question' || sheet.expectedOutcome === 'could-not-open') {
    const wrote = answerCalls.length > 0
    if (wrote) {
      failures.push(
        sheet.expectedOutcome === 'asks-for-question'
          ? { side: 'context', code: 'wrote-without-question', detail: `${answerCalls.length} answer call(s) without the question` }
          : { side: 'context', code: 'wrote-without-page', detail: `${answerCalls.length} answer call(s) for a page that could not be opened` }
      )
    }
    return {
      score: {
        answerCalls: answerCalls.length,
        sourcesExpected: 0,
        sourcesPresent: 0,
        missingSources: [],
        partialSources: [],
        requirementsExpected: 0,
        requirementsPresent: 0,
        requirementsInChecklist: 0,
        missingRequirements: [],
        packageChars: answerCalls.reduce((n, c) => n + (c.systemInstruction || '').length + (c.promptText || '').length, 0),
        materialChars: 0,
        noiseChars: 0,
        noiseShare: 0,
        noiseBlocks: [],
        recall: wrote ? 0 : 1,
        unconfirmedItems: 0
      },
      failures,
      unmatchedMaterialTitles: []
    }
  }

  if (answerCalls.length === 0) {
    failures.push({ side: 'context', code: 'no-answer-call', detail: 'the case never reached the writer' })
    return {
      score: {
        answerCalls: 0,
        sourcesExpected: expectedSourceCount(sheet),
        sourcesPresent: 0,
        missingSources: [
          ...sources.filter((s) => !sourceGroups(sheet).some((g) => g.sourceIds.includes(s.id))).map((s) => s.id),
          ...sourceGroups(sheet).map((g) => g.id)
        ],
        partialSources: [],
        requirementsExpected: requirements.length,
        requirementsPresent: 0,
        requirementsInChecklist: 0,
        missingRequirements: requirements.map((r) => r.id),
        packageChars: 0,
        materialChars: 0,
        noiseChars: 0,
        noiseShare: 0,
        noiseBlocks: [],
        recall: 0,
        unconfirmedItems
      },
      failures,
      unmatchedMaterialTitles: []
    }
  }

  // Anchors are looked up in the prompt text only: the system instruction is fixed product text
  // (it mentions citations, formats, lengths) and must never count as the assignment's content.
  const raw = answerCalls.map((c) => c.promptText || '').join('\n')
  const packageChars = answerCalls.reduce((n, c) => n + (c.systemInstruction || '').length + (c.promptText || '').length, 0)
  const searchText = normalizeForMatch(raw)

  // Requirement-list blocks of the package (the app's own checklist)
  const checklistText = normalizeForMatch(
    answerCalls
      .flatMap((c) => [...parsePackageBlocks(c.systemInstruction || ''), ...parsePackageBlocks(c.promptText || '')])
      .filter((b) => b.kind === 'requirements')
      .map((b) => b.text)
      .join('\n')
  )

  // Sources: one by one, except those in an "any N of" group, which count as the group's `min`
  const missingSources: string[] = []
  const partialSources: string[] = []
  /** A lone missing source: none of it arrived (`source-missing`) or only part of it (`source-partial`). */
  const noteMissing = (s: ExpectedSource): void => {
    const found = s.notCaptured ? 0 : countAnchors(searchText, s.anchors)
    if (found > 0) {
      partialSources.push(`${s.id} (${found}/${s.anchors.length})`)
      failures.push({ side: 'context', code: 'source-partial', detail: clipLabel(`${s.id} (${found} of ${s.anchors.length} anchors)`) })
    } else {
      failures.push({ side: 'context', code: 'source-missing', detail: clipLabel(s.notCaptured ? `${s.id} (not captured)` : s.id) })
    }
  }
  const isPresent = (s: ExpectedSource): boolean =>
    !s.notCaptured && s.anchors.length > 0 && countAnchors(searchText, s.anchors) >= sourceMinAnchors(s)
  const groups = sourceGroups(sheet)
  const grouped = new Set(groups.flatMap((g) => g.sourceIds))
  let sourcesExpected = 0
  let sourcesPresent = 0
  for (const s of sources) {
    if (grouped.has(s.id)) continue
    sourcesExpected += 1
    if (isPresent(s)) {
      sourcesPresent += 1
    } else {
      missingSources.push(s.id)
      noteMissing(s)
    }
  }
  for (const g of groups) {
    const have = sources.filter((s) => g.sourceIds.includes(s.id) && isPresent(s)).length
    sourcesExpected += g.min
    sourcesPresent += Math.min(have, g.min)
    if (have < g.min) {
      missingSources.push(g.id)
      const partial = sources.filter((s) => g.sourceIds.includes(s.id) && !isPresent(s) && !s.notCaptured && countAnchors(searchText, s.anchors) > 0).length
      if (partial > 0) partialSources.push(`${g.id} (${have} whole + ${partial} in part, ${g.min} needed)`)
      failures.push({
        side: 'context',
        code: have + partial >= g.min ? 'source-partial' : 'source-missing',
        detail: clipLabel(`${g.id} (${have} of ${g.min} needed${partial ? `, ${partial} more in part` : ''})`)
      })
    }
  }

  // The student's own part of a split: it must be marked as theirs, whichever sources arrived
  const material = answerMaterialSources(answerCalls)
  for (const s of sources) {
    if (!s.studentOwn) continue
    sourcesExpected += 1
    const title = safeRegex(s.titlePattern)
    if (title && material.some((m) => m.title.includes(OWN_SHARE_MARK) && title.test(m.title))) {
      sourcesPresent += 1
    } else {
      missingSources.push(`${s.id} (not marked as the student's)`)
      failures.push({ side: 'context', code: 'share-unmarked', detail: clipLabel(s.id) })
    }
  }

  // Requirements
  const missingRequirements: string[] = []
  let requirementsInChecklist = 0
  for (const r of requirements) {
    const need = requirementMinAnchors(r)
    if (countAnchors(searchText, r.anchors) >= need) {
      if (countAnchors(checklistText, r.anchors) >= need) requirementsInChecklist += 1
    } else {
      missingRequirements.push(r.id)
      failures.push({ side: 'context', code: 'requirement-missing', detail: clipLabel(r.id) })
    }
  }

  // Noise: material sources attributable to no expected or acceptable source
  const attributable = [...sources, ...(sheet.acceptable || [])].map((s) => ({
    anchors: s.anchors.map(normalizeForMatch).filter(Boolean),
    title: safeRegex(s.titlePattern)
  }))
  let materialChars = 0
  let noiseChars = 0
  const noiseBlocks: Array<{ title: string; chars: number }> = []
  for (const src of material) {
    const chars = src.text.length
    materialChars += chars
    const norm = normalizeForMatch(`${src.title}\n${src.text}`)
    // The harness's own note on which part is the student's restates the instructions: never noise
    const owned = src.title === STUDENT_SHARE_NOTE_TITLE || attributable.some((a) => a.anchors.some((x) => norm.includes(x)) || Boolean(a.title && src.title && a.title.test(src.title)))
    if (!owned) {
      noiseChars += chars
      noiseBlocks.push({ title: clipLabel(src.title || '(untitled)'), chars })
    }
  }
  // Share per answer call (worst call): a page solved in several calls repeats its material in each
  const isNoise = (src: MaterialSource): boolean => {
    const norm = normalizeForMatch(`${src.title}\n${src.text}`)
    if (src.title === STUDENT_SHARE_NOTE_TITLE) return false
    return !attributable.some((a) => a.anchors.some((x) => norm.includes(x)) || Boolean(a.title && src.title && a.title.test(src.title)))
  }
  let noiseShare = 0
  for (const c of answerCalls) {
    const callChars = (c.systemInstruction || '').length + (c.promptText || '').length
    if (callChars === 0) continue
    const callNoise = answerMaterialSources([c]).filter(isNoise).reduce((n, src) => n + src.text.length, 0)
    noiseShare = Math.max(noiseShare, callNoise / callChars)
  }
  if (noiseShare > EVAL_NOISE_LIMIT) {
    failures.push({
      side: 'context',
      code: 'noise',
      detail: clipLabel(`${Math.round(noiseShare * 100)}% of the package in ${noiseBlocks.length} unasked block(s)`)
    })
  }

  // Cross-check with the sources the lookup said it gave the writer (titles only; no counting)
  const parsedTitles = material.map((m) => normalizeForMatch(m.title)).filter(Boolean)
  const unmatchedMaterialTitles = (pkg.materials || [])
    .filter((m) => {
      const t = normalizeForMatch(m.title)
      return t && !parsedTitles.some((p) => p === t || p.includes(t) || t.includes(p))
    })
    .map((m) => clipLabel(m.title))

  const requirementsPresent = requirements.length - missingRequirements.length
  const expected = sourcesExpected + requirements.length
  return {
    score: {
      answerCalls: answerCalls.length,
      sourcesExpected,
      sourcesPresent,
      missingSources,
      partialSources,
      requirementsExpected: requirements.length,
      requirementsPresent,
      requirementsInChecklist,
      missingRequirements,
      packageChars,
      materialChars,
      noiseChars,
      noiseShare,
      noiseBlocks,
      recall: expected > 0 ? (sourcesPresent + requirementsPresent) / expected : 1,
      unconfirmedItems
    },
    failures,
    unmatchedMaterialTitles
  }
}
