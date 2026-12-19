/**
 * Evidence-Anchored "Outline → Draft" Planning Step (`portal/writing/evidence-outline.ts`).
 *
 * Runs a tiny cached planning call (~350 output tokens, reusing `cacheableContext`) before
 * drafting papers, presentations, or scripts so every section/slide is anchored to exact
 * course readings, concepts, and verified numbers BEFORE a single sentence of prose is written.
 * Automatically skipped during offline eval / mock runs and fails soft on any error.
 */
import { Type, type Schema } from '@google/genai'
import { detectProviderFromKey, generateStructuredJson } from '../../llm-router'
import { parseSolverJsonWithRepair } from '../../calc-engine'
import { isEvalMode } from '../../eval/eval-mode'
import { isMockSolverEnabled } from '../../mock-solver'

export interface EvidenceOutlineItem {
  heading: string
  keyClaim: string
  courseEvidence: string
  visualHint?: string
}

export interface EvidenceOutlinePlan {
  thesis: string
  items: EvidenceOutlineItem[]
}

const OUTLINE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    thesis: { type: Type.STRING },
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          heading: { type: Type.STRING },
          keyClaim: { type: Type.STRING },
          courseEvidence: { type: Type.STRING },
          visualHint: { type: Type.STRING }
        },
        required: ['heading', 'keyClaim', 'courseEvidence']
      }
    }
  },
  required: ['thesis', 'items']
}

export async function buildEvidenceAnchoredOutline(params: {
  apiKey: string
  backupApiKey?: string
  course: string
  assignmentTitle: string
  kind: string
  cacheableContext: string
  signal: AbortSignal
}): Promise<EvidenceOutlinePlan | null> {
  // Never add extra calls in offline eval or mock runs; only run when real course context exists
  if (isEvalMode() || isMockSolverEnabled()) return null
  if (!params.apiKey.trim() || params.cacheableContext.length < 400 || params.signal.aborted) {
    return null
  }

  const isDeck = params.kind === 'presentation' || params.kind === 'mixed'
  const systemInstruction = [
    'You are planning an outline BEFORE drafting so every section/slide is deeply grounded in <course_materials>.',
    'Return strict JSON: { "thesis": "1 crisp sentence", "items": [{ "heading": "4-8 word human heading with NO colon", "keyClaim": "1 concrete claim", "courseEvidence": "exact reading/term/figure from <course_materials>", "visualHint": "optional photo subject or numeric chart/flow idea" }] }.',
    `Plan ${isDeck ? '7-8 slide beats' : '5-6 section beats'}. Never invent statistics; cite only figures present in <course_materials>.`
  ].join('\n')

  try {
    const res = await generateStructuredJson({
      apiKey: params.apiKey,
      backupApiKey: params.backupApiKey,
      tier: 'turbo',
      taskRole: 'deliverable',
      systemInstruction,
      cacheableContext: params.cacheableContext,
      promptText: `Build a compact evidence-anchored outline for "${params.assignmentTitle}" (${params.course}, kind=${params.kind}).`,
      geminiSchema: detectProviderFromKey(params.apiKey) === 'gemini' ? OUTLINE_SCHEMA : undefined,
      thinkingLevel: 'LOW',
      maxOutputTokens: 700,
      signal: AbortSignal.any([params.signal, AbortSignal.timeout(18_000)])
    })
    const { parsed } = parseSolverJsonWithRepair(res.text)
    if (!parsed || typeof parsed !== 'object') return null
    const obj = parsed as { thesis?: unknown; items?: unknown[] }
    const thesis = typeof obj.thesis === 'string' ? obj.thesis.trim() : ''
    const rawItems = Array.isArray(obj.items) ? obj.items : []
    const items: EvidenceOutlineItem[] = rawItems
      .map((it) => {
        if (!it || typeof it !== 'object') return null
        const r = it as Record<string, unknown>
        const heading = typeof r.heading === 'string' ? r.heading.trim() : ''
        const keyClaim = typeof r.keyClaim === 'string' ? r.keyClaim.trim() : ''
        const courseEvidence = typeof r.courseEvidence === 'string' ? r.courseEvidence.trim() : ''
        const visualHint = typeof r.visualHint === 'string' && r.visualHint.trim() ? r.visualHint.trim() : undefined
        if (!heading || !keyClaim) return null
        return { heading, keyClaim, courseEvidence, ...(visualHint ? { visualHint } : {}) }
      })
      .filter((x): x is EvidenceOutlineItem => Boolean(x))
      .slice(0, 9)
    if (!thesis || items.length < 3) return null
    return { thesis, items }
  } catch {
    return null
  }
}

export function formatEvidenceOutlineBlock(plan: EvidenceOutlinePlan | null): string {
  if (!plan || plan.items.length === 0) return ''
  return [
    '<evidence_outline>',
    `CENTRAL THESIS: ${plan.thesis}`,
    ...plan.items.map(
      (it, idx) =>
        `${idx + 1}. ${it.heading} — Claim: ${it.keyClaim} | Evidence: ${it.courseEvidence}${
          it.visualHint ? ` | Visual: ${it.visualHint}` : ''
        }`
    ),
    '</evidence_outline>'
  ].join('\n')
}

