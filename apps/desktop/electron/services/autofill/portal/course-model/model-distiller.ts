/**
 * The Course Model's model-written distillation (owner choice "model-checked practice"): one model call
 * per source, through the router with pause and resume on rate limits (llm-router.ts, rate-limit.ts).
 * What it returns is only a draft: `ConceptStore.indexSource` keeps an entry only when its anchor is
 * found in the source (`verifyDistilledDrafts`), and asks once per source, however it turns out.
 * No `electron` import: the caller passes the keys.
 */
import { Type, type Schema } from '@google/genai'
import { parseSolverJsonWithRepair } from '../../calc-engine'
import { generateStructuredJson, type LlmJsonRequest } from '../../llm-router'
import { withRateLimitPause } from '../../rate-limit'
import { MODEL_READ_CHARS, type DistilledDraftEntry, type KnowledgeItemKind, type KnowledgeSourceInput, type ModelDistillerFn } from './concept-types'

const KINDS: readonly KnowledgeItemKind[] = ['concept', 'formula', 'definition', 'argument', 'exam-topic', 'worked-example']

const SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    entries: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          kind: { type: Type.STRING, enum: [...KINDS] },
          title: { type: Type.STRING },
          summary: { type: Type.STRING },
          anchor: { type: Type.STRING },
          keywords: { type: Type.ARRAY, items: { type: Type.STRING } }
        },
        required: ['kind', 'title', 'summary', 'anchor']
      }
    }
  },
  required: ['entries']
}

const SYSTEM = [
  "You turn ONE course document into the study entries a student of that course needs: its concepts, definitions, formulas, arguments and worked examples.",
  'Use only the document. Write each summary in your own words, one or two sentences, true of the document and nothing else.',
  'For every entry copy "anchor": 12 to 140 characters taken word for word from the document where the entry is stated. An entry without a real anchor is discarded.',
  'Skip navigation, instructions for handing work in, and anything that is not teaching. Return at most 24 entries, most important first.',
  'Return JSON: {"entries":[{"kind","title","summary","anchor","keywords"}]}.'
].join('\n')

export interface ModelDistillerDeps {
  apiKey: string
  backupApiKey?: string
  signal: AbortSignal
  onRateLimitWait?: (remainingSec: number) => void
  /**
   * False: one call, no waiting out a rate limit or an overload; a refusal throws and the source is asked
   * again later. For background learning, which must neither hold the student's key past a run's start
   * (a pause can last until a free daily limit resets) nor keep a pass waiting for hours.
   */
  pauseOnRateLimit?: boolean
  /** Local fake model endpoint (tests only). */
  endpointOverride?: LlmJsonRequest['endpointOverride']
}

export function createModelDistiller(deps: ModelDistillerDeps): ModelDistillerFn {
  return async (source: KnowledgeSourceInput): Promise<DistilledDraftEntry[] | null> => {
    const call = (): ReturnType<typeof generateStructuredJson> =>
      generateStructuredJson({
        apiKey: deps.apiKey,
        backupApiKey: deps.backupApiKey,
        tier: 'turbo',
        taskRole: 'scan',
        systemInstruction: SYSTEM,
        cacheableContext: `<document title="${source.title.replace(/"/g, "'")}">\n${source.text.slice(0, MODEL_READ_CHARS)}\n</document>`,
        promptText: 'Write the study entries for the document above.',
        geminiSchema: SCHEMA,
        thinkingLevel: 'LOW',
        maxOutputTokens: 6144,
        signal: deps.signal,
        endpointOverride: deps.endpointOverride
      })
    const res = deps.pauseOnRateLimit === false ? await call() : await withRateLimitPause(call, deps.signal, { onWait: (sec) => deps.onRateLimitWait?.(sec) })
    const { parsed } = parseSolverJsonWithRepair(res.text)
    const list = (parsed as { entries?: unknown } | null)?.entries
    if (!Array.isArray(list)) return null
    const drafts: DistilledDraftEntry[] = []
    for (const e of list) {
      if (!e || typeof e !== 'object') continue
      const r = e as Record<string, unknown>
      if (typeof r.title !== 'string' || typeof r.summary !== 'string' || typeof r.anchor !== 'string') continue
      drafts.push({
        kind: KINDS.includes(r.kind as KnowledgeItemKind) ? (r.kind as KnowledgeItemKind) : 'concept',
        title: r.title,
        summary: r.summary,
        anchor: r.anchor,
        keywords: Array.isArray(r.keywords) ? r.keywords.filter((k): k is string => typeof k === 'string') : undefined
      })
    }
    return drafts
  }
}
