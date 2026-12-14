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

declare module 'nerdamer' {
  interface NerdamerExpression {
    text(option?: string): string
    evaluate(): NerdamerExpression
    expand(): NerdamerExpression
    simplify(): NerdamerExpression
    solveFor(variable: string): NerdamerExpression
    sub(variable: string, value: string | number): NerdamerExpression
  }
  interface NerdamerFn {
    (expr: string, scope?: Record<string, string | number>): NerdamerExpression
    diff(expr: string, variable?: string, order?: number): NerdamerExpression
    integrate(expr: string, variable?: string): NerdamerExpression
    solve(equation: string, variable?: string): NerdamerExpression
    solveEquations(equations: string[]): Array<[string, number]>
  }
  const nerdamer: NerdamerFn
  export default nerdamer
}
declare module 'nerdamer/Algebra' {}
declare module 'nerdamer/Calculus' {}
declare module 'nerdamer/Solve' {}
