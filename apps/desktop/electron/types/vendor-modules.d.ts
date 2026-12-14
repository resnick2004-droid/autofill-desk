declare module 'write-good' {
  interface WriteGoodOptions {
    passive?: boolean
    illusion?: boolean
    so?: boolean
    thereIs?: boolean
    weasel?: boolean
    adverb?: boolean
    tooWordy?: boolean
    cliches?: boolean
    eprime?: boolean
  }
  interface WriteGoodSuggestion {
    index: number
    offset: number
    reason: string
  }
  export default function writeGood(text: string, opts?: WriteGoodOptions): WriteGoodSuggestion[]
}

declare module '@citation-js/core' {
  export class Cite {
    constructor(data?: unknown, options?: Record<string, unknown>)
    format(format: string, options?: Record<string, unknown>): string
  }
  export const plugins: Record<string, unknown>
}

declare module '@citation-js/plugin-csl' {}

