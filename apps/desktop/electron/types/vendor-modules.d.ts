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

declare module 'text-readability' {
  interface TextReadability {
    fleschReadingEase(text: string): number
    fleschKincaidGrade(text: string): number
    gunningFog(text: string): number
    smogIndex(text: string): number
    colemanLiauIndex(text: string): number
    automatedReadabilityIndex(text: string): number
    daleChallReadabilityScore(text: string): number
    syllableCount(text: string): number
    sentenceCount(text: string): number
    lexiconCount(text: string, removePunctuation?: boolean): number
    difficultWords(text: string, syllableThreshold?: number): number
  }
  const readability: TextReadability
  export default readability
}

