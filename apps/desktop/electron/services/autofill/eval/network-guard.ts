/**
 * Network guard of an eval case run (docs/quality/process.md §0). Main-process code that fetches on
 * its own, outside the model router and the browser, goes through `globalThis.fetch`:
 *
 *   figure-loader.ts        fetchExternalFigureAsBase64 (figures referenced by URL in a question)
 *   portal/writing/open-research.ts fetchJsonPublic (OpenAlex / Wikipedia)
 *   portal/writing/outside-research fetchPublicPage (pages a web search returned)
 *   portal/documents/document-extractor fetchPublicDocument (only via the live grounding browser, which an eval
 *                           run replaces; guarded here anyway)
 *   llm-router.ts           OpenAI / Anthropic / OpenRouter calls and the @google/genai SDK (never
 *                           reached in replay: the model tap answers first)
 *
 * While installed, every fetch is refused and counted as "not captured", except calls to the model
 * providers in record mode (`allowHosts`).
 */
export const MODEL_PROVIDER_HOSTS = [
  'generativelanguage.googleapis.com',
  'openrouter.ai',
  'api.openai.com',
  'api.anthropic.com'
]

/**
 * `allowHosts` may be a function, read on every fetch: the eval runner installs ONE guard for the life
 * of the process and lets the current case decide (record mode allows the model providers).
 */
export function installFetchGuard(opts: { allowHosts: string[] | (() => string[]); onBlocked: (url: string) => void }): () => void {
  const real = globalThis.fetch
  const allowedNow = (): string[] => (typeof opts.allowHosts === 'function' ? opts.allowHosts() : opts.allowHosts)
  const guarded = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    let host = ''
    try {
      host = new URL(url).hostname
    } catch {
      host = ''
    }
    const allowed = allowedNow()
    if (host && allowed.includes(host)) return real(input, init)
    opts.onBlocked(url)
    throw new TypeError('network is off during an offline eval run (not in the saved pages)')
  }) as typeof fetch
  globalThis.fetch = guarded
  const mine = { guarded, allowedNow }
  installed = mine
  return () => {
    if (globalThis.fetch === guarded) globalThis.fetch = real
    if (installed === mine) installed = null
  }
}

/** The guard installed last (null once removed). */
let installed: { guarded: typeof fetch; allowedNow: () => string[] } | null = null

/**
 * The fetch guard is in force and lets nothing through right now: it is the process's `fetch` and
 * its allow list is empty (replay; record mode lets the model providers through during a case). Read
 * by the eval option that types into saved pages that save while typing (eval/saving-page-typing.ts).
 */
export function fetchGuardBlocksAll(): boolean {
  const g = installed
  if (!g || globalThis.fetch !== g.guarded) return false
  try {
    return g.allowedNow().length === 0
  } catch {
    return false
  }
}
